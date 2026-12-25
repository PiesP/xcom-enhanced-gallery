// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { schedulerYield } from '@piesp/browser-core/util';

import {
  CENTRAL_DIRECTORY_ENTRY_BYTES,
  encodeStoredDirectoryEnd,
  encodeStoredLocalHeader,
  END_OF_CENTRAL_DIRECTORY_BYTES,
  LOCAL_FILE_HEADER_BYTES,
  writeStoredCentralRecord,
} from './stored-zip-records';

const textEncoder = new TextEncoder();
export const CRC32_CHUNK_SIZE = 1024 * 1024;
const CRC32_WASM_MIN_BYTES = 64 * 1024;
const CRC32_JS32_MIN_BYTES = 16 * 1024;

let crc32Table: Uint32Array | null = null;

/**
 * Lazily initialize and cache CRC32 lookup table (polynomial 0xEDB88320)
 * @returns Cached 256-element Uint32Array
 * @internal
 */
function ensureCRC32Table(): Uint32Array {
  if (crc32Table) {
    return crc32Table;
  }

  const table = new Uint32Array(256);
  const polynomial = 0xedb88320;

  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ polynomial : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }

  crc32Table = table;
  return table;
}

/**
 * Encode UTF-8 string to byte array
 * @param value - String to encode
 * @returns Uint8Array with UTF-8 bytes
 */
function encodeUtf8(value: string): Uint8Array {
  return textEncoder.encode(value);
}

const blobPrototype = Blob.prototype;
const readBlob = blobPrototype.arrayBuffer;
const sliceBlob = blobPrototype.slice;
const streamBlob = blobPrototype.stream;
const blobSize = Object.getOwnPropertyDescriptor(blobPrototype, 'size')?.get;

/** An immutable part whose checksum reads refer to the same native Blob bytes. */
export class BorrowedZipBlob {
  readonly #source: Blob;

  private constructor(
    source: Blob,
    readonly byteLength: number
  ) {
    this.#source = source;
    Object.freeze(this);
  }

  get value(): Blob {
    return this.#source;
  }

  static from(value: Blob): BorrowedZipBlob | undefined {
    try {
      if (
        Object.getPrototypeOf(value) !== blobPrototype ||
        !blobSize ||
        Object.hasOwn(value, 'size') ||
        Object.hasOwn(value, 'arrayBuffer') ||
        Object.hasOwn(value, 'slice') ||
        value.arrayBuffer !== readBlob ||
        value.slice !== sliceBlob
      ) {
        return undefined;
      }
      // The native accessor also checks the Blob brand (a wrapper may share its prototype).
      const size: unknown = blobSize.call(value);
      return typeof size === 'number' && size === value.size
        ? new BorrowedZipBlob(value, size)
        : undefined;
    } catch {
      return undefined;
    }
  }

  async openByteReader(): Promise<ReadableStreamBYOBReader | undefined> {
    if (
      typeof streamBlob !== 'function' ||
      Object.hasOwn(this.#source, 'stream') ||
      this.#source.stream !== streamBlob
    ) {
      return undefined;
    }
    const stream = streamBlob.call(this.#source);
    try {
      return stream.getReader({ mode: 'byob' });
    } catch {
      // No stream bytes have been consumed. Settle this source before using native slices.
      await stream.cancel();
      return undefined;
    }
  }

  async read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
    const part =
      start === 0 && end === this.byteLength ? this.value : sliceBlob.call(this.value, start, end);
    const bytes = new Uint8Array(await readBlob.call(part));
    if (bytes.byteLength !== end - start) {
      throw new RangeError('ZIP member read returned an unexpected byte count');
    }
    return bytes;
  }
}

type EntryBody = Uint8Array | BorrowedZipBlob;

function hasResizableBacking(data: Uint8Array): boolean {
  const backing = data.buffer;
  return 'resizable' in backing ? backing.resizable === true : backing.growable === true;
}

// Slice k advances one byte by k additional zero bytes using the
// reflected IEEE polynomial. Allocate only on the first complete stripe.
let crc32Slices: Uint32Array | null = null;

function getCRC32Slices(base: Uint32Array): Uint32Array {
  if (crc32Slices) {
    return crc32Slices;
  }
  const slices = new Uint32Array(8192);
  slices.set(base);
  for (let index = 256; index < slices.length; index++) {
    const previous = slices[index - 256] as number;
    slices[index] = (previous >>> 8) ^ (base[previous & 0xff] as number);
  }
  crc32Slices = slices;
  return slices;
}

type StripeKernel = { scratch: Uint8Array; update: (crc: number, len: number) => number };
let stripeKernel: StripeKernel | null | undefined;
let stripeDirtyEnd = 0;
let lastUpdateUsedWasm = false;

function clearWasmScratch(): void {
  if (stripeKernel && stripeDirtyEnd > 0) {
    stripeKernel.scratch.fill(0, 0, stripeDirtyEnd);
    stripeDirtyEnd = 0;
  }
}

function wasmStripe(
  initial: number,
  bytes: Uint8Array,
  start: number,
  length: number
): number | undefined {
  if (stripeKernel === null) {
    return undefined;
  }
  try {
    if (!stripeKernel) {
      // Only the Chromium content build embeds this import-free module.
      const binary = Uint8Array.from(atob(__CRC32_WASM__), (c) => c.charCodeAt(0));
      const instance = new WebAssembly.Instance(new WebAssembly.Module(binary));
      const api = instance.exports as {
        memory: WebAssembly.Memory;
        scratch_ptr: () => number;
        crc_update: (crc: number, len: number) => number;
      };
      stripeKernel = {
        scratch: new Uint8Array(api.memory.buffer, api.scratch_ptr(), CRC32_CHUNK_SIZE),
        update: api.crc_update,
      };
    }
    // Stage and consume synchronously before another reader can reuse scratch.
    stripeKernel.scratch.set(new Uint8Array(bytes.buffer, bytes.byteOffset + start, length));
    if (length > stripeDirtyEnd) {
      stripeDirtyEnd = length;
    }
    return stripeKernel.update(initial, length);
  } catch {
    // Clear any staged bytes immediately on trap/error before disabling WASM.
    clearWasmScratch();
    stripeKernel = null;
    return undefined;
  }
}

function updateCRC32(
  initial: number,
  bytes: Uint8Array,
  start: number,
  end: number,
  table: Uint32Array
): number {
  if (typeof __CRC32_WASM__ !== 'undefined' && __CRC32_WASM__) {
    lastUpdateUsedWasm = false;
  }
  let crc = initial;
  let i = start;
  const length = end - start;
  if (
    typeof __CRC32_WASM__ !== 'undefined' &&
    __CRC32_WASM__ &&
    length >= CRC32_WASM_MIN_BYTES &&
    length <= CRC32_CHUNK_SIZE
  ) {
    const result = wasmStripe(initial, bytes, start, length);
    if (result !== undefined) {
      lastUpdateUsedWasm = true;
      return result;
    }
  }
  if (length >= CRC32_JS32_MIN_BYTES) {
    const slices = getCRC32Slices(table);
    // One synchronous read only. Respect the subview offset, and never
    // retain a view across a yield, BYOB transfer or resize.
    const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (; i + 32 <= end; i += 32) {
      const first = crc ^ words.getUint32(i, true);
      const second = words.getUint32(i + 4, true);
      const third = words.getUint32(i + 8, true);
      const fourth = words.getUint32(i + 12, true);
      const fifth = words.getUint32(i + 16, true);
      const sixth = words.getUint32(i + 20, true);
      const seventh = words.getUint32(i + 24, true);
      const eighth = words.getUint32(i + 28, true);
      crc =
        (slices[7936 + (first & 255)] as number) ^
        (slices[7680 + ((first >>> 8) & 255)] as number) ^
        (slices[7424 + ((first >>> 16) & 255)] as number) ^
        (slices[7168 + (first >>> 24)] as number) ^
        (slices[6912 + (second & 255)] as number) ^
        (slices[6656 + ((second >>> 8) & 255)] as number) ^
        (slices[6400 + ((second >>> 16) & 255)] as number) ^
        (slices[6144 + (second >>> 24)] as number) ^
        (slices[5888 + (third & 255)] as number) ^
        (slices[5632 + ((third >>> 8) & 255)] as number) ^
        (slices[5376 + ((third >>> 16) & 255)] as number) ^
        (slices[5120 + (third >>> 24)] as number) ^
        (slices[4864 + (fourth & 255)] as number) ^
        (slices[4608 + ((fourth >>> 8) & 255)] as number) ^
        (slices[4352 + ((fourth >>> 16) & 255)] as number) ^
        (slices[4096 + (fourth >>> 24)] as number) ^
        (slices[3840 + (fifth & 255)] as number) ^
        (slices[3584 + ((fifth >>> 8) & 255)] as number) ^
        (slices[3328 + ((fifth >>> 16) & 255)] as number) ^
        (slices[3072 + (fifth >>> 24)] as number) ^
        (slices[2816 + (sixth & 255)] as number) ^
        (slices[2560 + ((sixth >>> 8) & 255)] as number) ^
        (slices[2304 + ((sixth >>> 16) & 255)] as number) ^
        (slices[2048 + (sixth >>> 24)] as number) ^
        (slices[1792 + (seventh & 255)] as number) ^
        (slices[1536 + ((seventh >>> 8) & 255)] as number) ^
        (slices[1280 + ((seventh >>> 16) & 255)] as number) ^
        (slices[1024 + (seventh >>> 24)] as number) ^
        (slices[768 + (eighth & 255)] as number) ^
        (slices[512 + ((eighth >>> 8) & 255)] as number) ^
        (slices[256 + ((eighth >>> 16) & 255)] as number) ^
        (slices[eighth >>> 24] as number);
    }
  }
  for (; i < end; i++) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- The loop bounds keep this byte index in range.
    crc = (crc >>> 8) ^ (table[(crc ^ bytes[i]!) & 0xff] as number);
  }
  return crc;
}

// A single native Blob read can stop making progress even before its first byte.
// Bound each read (including EOF), not total archive time or scheduler yields.
const ZIP_READ_IDLE_MS = 4000;

/** Read one native byte stream into a transferred and reused checksum scratch buffer. */
async function calculateStreamCRC32(
  reader: ReadableStreamBYOBReader,
  size: number,
  table: Uint32Array,
  signal?: AbortSignal
): Promise<number | undefined> {
  let cancellation: Promise<void> | undefined;
  const cancel = (): void => {
    cancellation ??= reader.cancel(signal?.reason).catch(() => undefined);
  };
  let stalled = false;
  const onStall = (): void => {
    stalled = true;
    cancel();
  };
  const read = async (view: Uint8Array<ArrayBuffer>, min?: number) => {
    const timer = setTimeout(onStall, ZIP_READ_IDLE_MS);
    try {
      return await reader.read(view, min === undefined ? undefined : { min });
    } finally {
      clearTimeout(timer);
    }
  };
  signal?.addEventListener('abort', cancel, { once: true });

  let crc = 0xffffffff;
  let complete = false;
  let usedWasm = false;
  try {
    let scratch = new ArrayBuffer(CRC32_CHUNK_SIZE);
    let consumed = 0;
    let nextYield = CRC32_CHUNK_SIZE;
    while (consumed < size) {
      signal?.throwIfAborted();
      const requested = Math.min(size, nextYield) - consumed;
      const { done, value } = await read(new Uint8Array(scratch, 0, requested), requested);
      signal?.throwIfAborted();
      if (stalled) {
        return undefined;
      }
      if (done || !value.byteLength || value.byteLength > requested) {
        throw new RangeError('ZIP member stream returned an unexpected byte count');
      }
      crc = updateCRC32(crc, value, 0, value.byteLength, table);
      if (typeof __CRC32_WASM__ !== 'undefined' && __CRC32_WASM__ && lastUpdateUsedWasm) {
        usedWasm = true;
      }
      consumed += value.byteLength;
      scratch = value.buffer;
      if (consumed === nextYield && consumed < size) {
        await schedulerYield();
        nextYield += CRC32_CHUNK_SIZE;
      }
    }
    signal?.throwIfAborted();
    const end = await read(new Uint8Array(scratch, 0, 1));
    signal?.throwIfAborted();
    if (stalled) {
      return undefined;
    }
    if (!end.done || end.value?.byteLength) {
      throw new RangeError('ZIP member stream exceeded its source size');
    }
    complete = true;
    return (crc ^ 0xffffffff) >>> 0;
  } finally {
    if (typeof __CRC32_WASM__ !== 'undefined' && __CRC32_WASM__ && usedWasm) {
      clearWasmScratch();
    }
    signal?.removeEventListener('abort', cancel);
    if (!complete) {
      cancel();
    }
    if (cancellation) {
      await cancellation;
    }
    reader.releaseLock();
  }
}

/** Consume one bounded range at a time and yield between checksum ranges. */
async function calculateCRC32(
  data: EntryBody,
  ensureCapacity: (size: number) => void,
  signal?: AbortSignal
): Promise<{ crc32: number; size: number }> {
  const table = ensureCRC32Table();
  const size = data.byteLength;
  if (!ArrayBuffer.isView(data) && size > CRC32_CHUNK_SIZE) {
    signal?.throwIfAborted();
    const reader = await data.openByteReader();
    if (reader) {
      const crc32 = await calculateStreamCRC32(reader, size, table, signal);
      if (crc32 !== undefined) {
        return { crc32, size };
      }
      // Cancellation has settled and the lock is released. Discard partial
      // state and checksum the same immutable Blob once using bounded slices.
    }
  }
  let crc = 0xffffffff;
  let consumed = 0;
  let usedWasm = false;
  try {
    while (consumed < data.byteLength) {
      const start = consumed;
      signal?.throwIfAborted();
      const end = Math.min(start + CRC32_CHUNK_SIZE, data.byteLength);
      if (ArrayBuffer.isView(data)) {
        crc = updateCRC32(crc, data, start, end, table);
      } else {
        const bytes = await data.read(start, end);
        signal?.throwIfAborted();
        crc = updateCRC32(crc, bytes, 0, bytes.length, table);
      }
      if (typeof __CRC32_WASM__ !== 'undefined' && __CRC32_WASM__ && lastUpdateUsedWasm) {
        usedWasm = true;
      }
      consumed = end;
      const beforeYield = data.byteLength;
      if (end < beforeYield) {
        await schedulerYield();
        signal?.throwIfAborted();
        if (data.byteLength !== beforeYield) {
          ensureCapacity(data.byteLength);
          if (data.byteLength < consumed) {
            // A truncated prefix no longer has the accumulated checksum. Re-read the live
            // bytes in cooperative stripes without retaining checkpoints for fixed inputs.
            consumed = 0;
            crc = 0xffffffff;
          }
        }
      }
    }
    return { crc32: (crc ^ 0xffffffff) >>> 0, size: consumed };
  } finally {
    if (typeof __CRC32_WASM__ !== 'undefined' && __CRC32_WASM__ && usedWasm) {
      clearWasmScratch();
    }
  }
}

const ZIP_CONST = {
  MAX_UINT16: 0xffff,
  MAX_UINT32: 0xffff_ffff,
  ZIP32_ERROR: 'Zip32 limit exceeded',
} as const;

function assertZip32(condition: boolean, message: string): asserts condition {
  if (condition) {
    return;
  }
  if (__DEV__) {
    throw new Error(`ZIP format limit exceeded (Zip64 not supported): ${message}`);
  }
  throw new Error(ZIP_CONST.ZIP32_ERROR);
}

/** @internal */
interface FileEntry {
  readonly filename: string;
  readonly size: number;
  readonly offset: number;
  readonly crc32: number;
  readonly resizableBody?: Uint8Array;
}

export class ZipResourceLimitError extends Error {
  override readonly name = 'ZipResourceLimitError';
}

export interface ZipEntryReservation {
  readonly maxDataBytes: number;
  commit(data: EntryBody, options?: { signal?: AbortSignal }): Promise<void>;
  release(): void;
}

/** Assemble checked STORE members in commit order and append the directory at finalization. */
export class StreamingZipWriter {
  private readonly chunks: (Uint8Array | Blob)[] = [];
  private readonly entries: FileEntry[] = [];
  private pendingAdd: Promise<void> = Promise.resolve();
  private currentOffset = 0;
  private centralDirectorySize = 0;
  private reservedArchiveBytes = 0;

  /** Call only after all queued entry writes have settled. */
  dispose(): void {
    this.chunks.length = 0;
    this.entries.length = 0;
  }

  constructor(private readonly maxArchiveBytes = Number.MAX_SAFE_INTEGER) {}

  /**
   * Add file to archive (streaming mode)
   * Queues the checked Local File Header and body as archive parts.
   * @param filename - Name of file in archive
   * @param data - File content bytes
   * @param options - Optional cancellation signal checked between CRC32 chunks
   * @throws Error if archive/entry would exceed Zip32 limits
   */
  addFile(
    filename: string,
    data: Uint8Array,
    options: { signal?: AbortSignal } = {}
  ): Promise<void> {
    let reservation: ZipEntryReservation;
    try {
      reservation = this.reserve(filename, data.length, hasResizableBacking(data));
    } catch (error) {
      return Promise.reject(error);
    }
    if (reservation.maxDataBytes < data.length) {
      reservation.release();
      return Promise.reject(
        new ZipResourceLimitError(
          `Bulk ZIP limit exceeded: ${filename} requires ${data.length} bytes ` +
            `(remaining ${reservation.maxDataBytes})`
        )
      );
    }
    return reservation.commit(data, options);
  }

  /**
   * Reserve exact stored-entry capacity before a caller materializes its body.
   * Active reservations include the local header, central-directory record,
   * UTF-8 filename bytes, and final EOCD so concurrent callers cannot observe
   * the same stale remaining capacity.
   */
  reserveEntry(filename: string, requestedMaxDataBytes: number): ZipEntryReservation {
    return this.reserve(filename, requestedMaxDataBytes, false);
  }

  private availableArchiveBytes(): number {
    return (
      this.maxArchiveBytes -
      this.currentOffset -
      this.centralDirectorySize -
      END_OF_CENTRAL_DIRECTORY_BYTES -
      this.reservedArchiveBytes
    );
  }

  private reserve(
    filename: string,
    requestedMaxDataBytes: number,
    allowGrowth: boolean
  ): ZipEntryReservation {
    if (!Number.isSafeInteger(requestedMaxDataBytes) || requestedMaxDataBytes < 0) {
      throw new RangeError('requestedMaxDataBytes must be a non-negative safe integer');
    }

    const filenameBytes = encodeUtf8(filename);
    assertZip32(
      filenameBytes.length <= ZIP_CONST.MAX_UINT16,
      `filename too large (size=${filenameBytes.length})`
    );

    const entryOverheadBytes =
      LOCAL_FILE_HEADER_BYTES + CENTRAL_DIRECTORY_ENTRY_BYTES + filenameBytes.length * 2;
    const remainingArchiveBytes = this.availableArchiveBytes();

    if (remainingArchiveBytes < entryOverheadBytes) {
      throw new ZipResourceLimitError(
        `Bulk ZIP limit exceeded: no archive capacity remains for ${filename}`
      );
    }

    let maxDataBytes = Math.min(requestedMaxDataBytes, remainingArchiveBytes - entryOverheadBytes);
    this.reservedArchiveBytes += entryOverheadBytes + maxDataBytes;
    const ensureCapacity = (size: number): void => {
      if (size <= maxDataBytes) {
        return;
      }
      const extra = size - maxDataBytes;
      if (!allowGrowth || extra > this.availableArchiveBytes()) {
        throw new ZipResourceLimitError(
          `Bulk ZIP limit exceeded: ${filename} is ${size} bytes (remaining ${maxDataBytes})`
        );
      }
      assertZip32(size < ZIP_CONST.MAX_UINT32, `file too large (size=${size})`);
      this.reservedArchiveBytes += extra;
      maxDataBytes = size;
    };

    let committed = false;
    let released = false;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      this.reservedArchiveBytes -= entryOverheadBytes + maxDataBytes;
    };

    return {
      maxDataBytes,
      commit: async (data, options = {}) => {
        if (committed || released) {
          throw new Error('ZIP entry reservation is no longer active');
        }
        committed = true;
        try {
          ensureCapacity(data.byteLength);

          // Independent Blob reads may finish in any order. Only a complete immutable
          // member can enter the ordered writer with its checksum already computed.
          const checksum = ArrayBuffer.isView(data)
            ? undefined
            : await calculateCRC32(data, ensureCapacity, options.signal);
          const operation = this.pendingAdd.then(() =>
            this.addFileInOrder(
              filename,
              filenameBytes,
              data,
              ensureCapacity,
              options.signal,
              checksum
            )
          );
          this.pendingAdd = operation.catch(() => undefined);
          await operation;
        } finally {
          release();
        }
      },
      release,
    };
  }

  private async addFileInOrder(
    filename: string,
    filenameBytes: Uint8Array,
    data: EntryBody,
    ensureCapacity: (size: number) => void,
    signal?: AbortSignal,
    checksum?: { crc32: number; size: number }
  ): Promise<void> {
    signal?.throwIfAborted();
    // Zip32-only: entry count fits in 16-bit EOCD fields, sizes in 32-bit fields
    assertZip32(
      this.entries.length < ZIP_CONST.MAX_UINT16 - 1,
      `too many entries (count=${this.entries.length + 1})`
    );

    assertZip32(data.byteLength < ZIP_CONST.MAX_UINT32, `file too large (size=${data.byteLength})`);
    assertZip32(
      this.currentOffset < ZIP_CONST.MAX_UINT32,
      `offset overflow (offset=${this.currentOffset})`
    );

    const centralDirectoryEntrySize = CENTRAL_DIRECTORY_ENTRY_BYTES + filenameBytes.length;
    ensureCapacity(data.byteLength);
    const { crc32, size } = checksum ?? (await calculateCRC32(data, ensureCapacity, signal));
    signal?.throwIfAborted();
    ensureCapacity(size);
    if (size !== data.byteLength) {
      throw new RangeError('ZIP member size changed after its checksum');
    }

    const localHeader = encodeStoredLocalHeader(filenameBytes, { size, crc32 });

    assertZip32(
      this.currentOffset + localHeader.length + size < ZIP_CONST.MAX_UINT32,
      `archive too large (offset=${this.currentOffset}, add=${localHeader.length + size})`
    );

    // Fix the published view length without copying its bytes if the backing grows again.
    const resizableBody =
      ArrayBuffer.isView(data) && hasResizableBacking(data)
        ? new Uint8Array(data.buffer, data.byteOffset, size)
        : undefined;
    this.chunks.push(localHeader, resizableBody ?? (ArrayBuffer.isView(data) ? data : data.value));
    this.entries.push({
      filename,
      size,
      offset: this.currentOffset,
      crc32,
      ...(resizableBody && { resizableBody }),
    });
    this.currentOffset += localHeader.length + size;
    this.centralDirectorySize += centralDirectoryEntrySize;
  }

  /**
   * Finalize ZIP file (add Central Directory).
   *
   * Returns an array of parts suitable for `new Blob(parts, {type:'application/zip'})`.
   * Avoids a monolithic Uint8Array. Callers must still reserve storage for the
   * Blob snapshot while these entry and directory buffers remain reachable.
   *
   * @returns BlobPart[] — file data chunks followed by central directory + EOCD
   * @throws Error if archive exceeds Zip32 limits
   */
  finalize(): BlobPart[] {
    // Zip32-only: entry count must fit in 16-bit EOCD fields
    assertZip32(
      this.entries.length < ZIP_CONST.MAX_UINT16,
      `too many entries (count=${this.entries.length})`
    );

    const centralDirStart = this.currentOffset;
    assertZip32(
      centralDirStart < ZIP_CONST.MAX_UINT32,
      `central directory offset overflow (${centralDirStart})`
    );

    // Build central directory as a separate buffer
    const centralDirSize = this.centralDirectorySize;
    const eocdSize = END_OF_CENTRAL_DIRECTORY_BYTES;
    if (centralDirStart + centralDirSize + eocdSize > this.maxArchiveBytes) {
      throw new ZipResourceLimitError(
        `Bulk ZIP limit exceeded: archive would exceed ${this.maxArchiveBytes} bytes`
      );
    }
    assertZip32(
      centralDirStart + centralDirSize + eocdSize <= ZIP_CONST.MAX_UINT32,
      `final archive size overflow (${centralDirStart + centralDirSize + eocdSize})`
    );

    const centralDir = new Uint8Array(centralDirSize);
    let pos = 0;

    for (const entry of this.entries) {
      if (entry.resizableBody && entry.resizableBody.byteLength !== entry.size) {
        throw new RangeError('ZIP member was truncated after its checksum');
      }
      const filenameBytes = encodeUtf8(entry.filename);
      assertZip32(entry.offset < ZIP_CONST.MAX_UINT32, `entry offset overflow (${entry.offset})`);
      assertZip32(entry.size < ZIP_CONST.MAX_UINT32, `entry too large (size=${entry.size})`);

      pos = writeStoredCentralRecord(centralDir, pos, filenameBytes, entry);
    }

    const eocd = encodeStoredDirectoryEnd(this.entries.length, centralDirSize, centralDirStart);

    // Return parts: file data chunks + central directory + EOCD.
    // The caller accounts for both these parts and the Blob snapshot.
    // Cast required: Uint8Array<ArrayBufferLike> is not assignable to BlobPart
    // because SharedArrayBuffer lacks resizable/resize/transfer/etc.
    return [...this.chunks, centralDir, eocd] as unknown as BlobPart[];
  }
}
