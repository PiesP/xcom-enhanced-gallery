// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import {
  BorrowedZipBlob,
  StreamingZipWriter,
  ZipResourceLimitError,
} from '@shared/external/zip/streaming-zip-writer';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { verifyStoredZip } from '../../../../../validation/windows/download-memory.ts';

const BASELINE_ZIP_HEX =
  '504b0304140000080000000000002639f4cb09000000090000000900000066697273742e747874313233343536373839504b0304140000080000000000002438b23f04000000040000000a0000007365636f6e642e62696e000102ff504b01021400140000080000000000002639f4cb090000000900000009000000000000000000000000000000000066697273742e747874504b01021400140000080000000000002438b23f04000000040000000a00000000000000000000000000300000007365636f6e642e62696e504b050600000000020002006f0000005c0000000000';

async function archiveBytes(writer: StreamingZipWriter): Promise<Uint8Array> {
  return new Uint8Array(await new Blob(writer.finalize()).arrayBuffer());
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
}

describe('StreamingZipWriter cooperative CRC32', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('preserves the existing ZIP bytes and CRC32 values', async () => {
    const writer = new StreamingZipWriter();
    await writer.addFile('first.txt', new TextEncoder().encode('123456789'));
    await writer.addFile('second.bin', new Uint8Array([0, 1, 2, 255]));

    const bytes = await archiveBytes(writer);
    expect(toHex(bytes)).toBe(BASELINE_ZIP_HEX);
  });

  it('rejects same-length archive defects in the acceptance verifier', async () => {
    const entries = [
      { filename: 'first.txt', bytes: Buffer.from('123456789') },
      { filename: '두 번째.bin', bytes: Buffer.from([0, 31, 128, 255]) },
    ];
    const writer = new StreamingZipWriter();
    for (const entry of entries) {
      await writer.addFile(entry.filename, entry.bytes);
    }
    const clean = Buffer.from(await archiveBytes(writer));
    const verified = verifyStoredZip(clean, entries);
    expect(verified.entryOrder).toEqual(['first.txt', '두 번째.bin']);
    expect(verified.entries[0]?.crc32).toBe(0xcbf43926);

    const localPayloadOffset = 30 + Buffer.byteLength('first.txt');
    const centralHeaderOffset = clean.readUInt32LE(clean.length - 22 + 16);
    const variants = [
      [localPayloadOffset, /ZIP contents differ for first\.txt/],
      [14, /ZIP CRC differs for first\.txt/],
      [centralHeaderOffset + 16, /Central CRC differs from local header/],
    ] as const;
    for (const [offset, diagnostic] of variants) {
      const corrupt = Buffer.from(clean);
      corrupt.writeUInt8(corrupt.readUInt8(offset) ^ 1, offset);
      expect(() => verifyStoredZip(corrupt, entries)).toThrow(diagnostic);
    }
    expect(() => verifyStoredZip(clean, [...entries].reverse())).toThrow(
      /ZIP entry order differs from fixture order/
    );
  });

  it.each([
    [15, 0x5e7c4095],
    [31, 0xefd50db4],
  ])('publishes the live length and CRC after a shrink to a %i-byte tail', async (tail, crc) => {
    const stripe = 1024 * 1024;
    const offset = 7;
    const backing = new ArrayBuffer(offset + 2 * stripe + 257, { maxByteLength: 4 * stripe });
    const source = new Uint8Array(backing, offset);
    for (let i = 0; i < source.length; i++) {
      source[i] = (i * 13 + (i >>> 9)) & 0xff;
    }
    const size = stripe + tail;
    const yieldOnce = vi.fn(async () => backing.resize(offset + size));
    vi.stubGlobal('scheduler', { yield: yieldOnce });
    const writer = new StreamingZipWriter();
    await writer.addFile('v', source);
    const bytes = await archiveBytes(writer);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(yieldOnce).toHaveBeenCalledOnce();
    expect(header.getUint32(18, true)).toBe(size);
    expect(header.getUint32(14, true)).toBe(crc);
    expect(header.getUint32(31 + size, true)).toBe(0x02014b50);
    expect(header.getUint32(31 + size + 16, true)).toBe(crc);
    expect(header.getUint32(31 + size + 24, true)).toBe(size);
    expect(header.getUint32(bytes.length - 6, true)).toBe(31 + size);
  });

  it.each([0, 1, 3, 7])('checksums offset %i across full stripes and tails', async (offset) => {
    const stripe = 1024 * 1024;
    const storage = new Uint8Array(2 * stripe + 64);
    let seed = 1729;
    for (let i = 0; i < storage.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      storage[i] = seed >>> 24;
    }
    const writer = new StreamingZipWriter();
    const entries = [];
    for (const length of [stripe - 1, stripe, stripe + 1, 2 * stripe + 31]) {
      const data = storage.subarray(offset, offset + length);
      const filename = 'stripe-' + length + '.bin';
      await writer.addFile(filename, data);
      entries.push({ filename, bytes: Buffer.from(data.buffer, data.byteOffset, data.byteLength) });
    }
    // The verifier recomputes the CRC with node:zlib and checks both ZIP records.
    verifyStoredZip(Buffer.from(await archiveBytes(writer)), entries);
  });

  it('cancels a borrowed Blob after a complete stripe and retries the same member', async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 19, 0xa7);
    const borrowed = BorrowedZipBlob.from(new Blob([bytes]));
    if (!borrowed) {
      throw new Error('Expected native Blob');
    }
    const filename = 'retry.bin';
    const budget = bytes.length + 98 + 2 * filename.length;
    const writer = new StreamingZipWriter(budget);
    const abort = new AbortController();
    const yieldOnce = vi.fn(async () => abort.abort());
    vi.stubGlobal('scheduler', { yield: yieldOnce });
    await expect(
      writer.reserveEntry(filename, bytes.length).commit(borrowed, { signal: abort.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(yieldOnce).toHaveBeenCalledOnce();
    await writer.reserveEntry(filename, bytes.length).commit(borrowed);
    verifyStoredZip(Buffer.from(await archiveBytes(writer)), [{ filename, bytes }]);
  });

  it('uses only the declared bytes of a fixed subview with a larger backing', async () => {
    const data = new Uint8Array(1024 * 1024 + 79);
    data.fill(247);
    const source = data.subarray(7, 1024 * 1024 + 38);
    for (let i = 0; i < source.length; i++) {
      source[i] = (i * 13 + (i >>> 9)) & 0xff;
    }
    const writer = new StreamingZipWriter();
    await writer.addFile('v', source);
    const bytes = await archiveBytes(writer);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(header.getUint32(18, true)).toBe(source.length);
    expect(header.getUint32(14, true)).toBe(0xefd50db4);
    expect(header.getUint32(31 + source.length + 16, true)).toBe(0xefd50db4);
  });

  it('can grow an added view using only unreserved archive capacity', async () => {
    const stripe = 1024 * 1024;
    const offset = 7;
    const initial = stripe + 33;
    const length = 2 * stripe + 31;
    const backing = new ArrayBuffer(offset + initial, { maxByteLength: 4 * stripe });
    const source = new Uint8Array(backing, offset);
    for (let i = 0; i < source.length; i++) {
      source[i] = (i * 13 + (i >>> 9)) & 0xff;
    }
    const yieldToBrowser = vi.fn(async () => {
      if (source.length === initial) {
        backing.resize(offset + length);
        source.fill(0x4d, initial);
      }
    });
    vi.stubGlobal('scheduler', { yield: yieldToBrowser });
    const writer = new StreamingZipWriter(512 * stripe);
    await writer.addFile('v', source);
    const bytes = await archiveBytes(writer);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(yieldToBrowser).toHaveBeenCalledTimes(2);
    expect(bytes.length).toBe(length + 100);
    expect(header.getUint32(18, true)).toBe(length);
    expect(header.getUint32(14, true)).toBe(0x0bbce28b);
    expect(header.getUint32(31 + length + 16, true)).toBe(0x0bbce28b);
  });

  it.each([
    [1024 * 1024 - 1, 0xca03d70e],
    [0, 0],
  ])('rechecks a truncated prefix of %i bytes before publication', async (length, crc) => {
    const stripe = 1024 * 1024;
    const backing = new ArrayBuffer(2 * stripe + 38, { maxByteLength: 4 * stripe });
    const source = new Uint8Array(backing, 7);
    for (let i = 0; i < source.length; i++) {
      source[i] = (i * 13 + (i >>> 9)) & 0xff;
    }
    const truncate = vi.fn(async () => backing.resize(7 + length));
    vi.stubGlobal('scheduler', { yield: truncate });
    const writer = new StreamingZipWriter();
    await writer.addFile('v', source);
    const bytes = await archiveBytes(writer);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(truncate).toHaveBeenCalledOnce();
    expect(header.getUint32(18, true)).toBe(length);
    expect(header.getUint32(14, true)).toBe(crc);
    expect(header.getUint32(31 + length + 16, true)).toBe(crc);
  });

  it.each(['explicit', 'reserved'])(
    'preserves the %s capacity when the view grows',
    async (limit) => {
      const stripe = 1024 * 1024;
      const backing = new ArrayBuffer(stripe + 16, { maxByteLength: 2 * stripe });
      const data = new Uint8Array(backing);
      vi.stubGlobal('scheduler', { yield: async () => backing.resize(stripe + 17) });
      const writer = new StreamingZipWriter(stripe + 195);
      // Two one-character entries, 22 EOCD bytes, and one byte reserved for the peer.
      const peer = writer.reserveEntry('p', 1);
      const rejected =
        limit === 'explicit'
          ? writer.reserveEntry('v', data.length).commit(data)
          : writer.addFile('v', data);
      await expect(rejected).rejects.toBeInstanceOf(ZipResourceLimitError);
      await peer.commit(new Uint8Array([42]));
      const bytes = await archiveBytes(writer);
      expect(bytes.length).toBe(101);
      expect(bytes[30]).toBe('p'.charCodeAt(0));
    }
  );

  it('keeps a completed resizable member within its committed length', async () => {
    const backing = new ArrayBuffer(4, { maxByteLength: 8 });
    const source = new Uint8Array(backing);
    source.set([1, 2, 3, 4]);
    const writer = new StreamingZipWriter();
    await writer.addFile('v', source);
    backing.resize(8);
    const bytes = await archiveBytes(writer);
    expect(bytes.length).toBe(104);
    expect(Array.from(bytes.subarray(31, 35))).toEqual([1, 2, 3, 4]);
    backing.resize(3);
    expect(() => writer.finalize()).toThrow(/truncated/u);
  });

  it('can cancel a repeated checksum pass after a truncated prefix', async () => {
    const stripe = 1024 * 1024;
    const backing = new ArrayBuffer(4 * stripe, { maxByteLength: 5 * stripe });
    const source = new Uint8Array(backing);
    const controller = new AbortController();
    let yieldCount = 0;
    vi.stubGlobal('scheduler', {
      yield: async () => {
        if (++yieldCount === 3) {
          backing.resize(stripe + 3);
        } else if (yieldCount === 4) {
          controller.abort();
        }
      },
    });
    const writer = new StreamingZipWriter();
    await expect(
      writer.addFile('invalid.bin', source, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    await writer.addFile('next.bin', new Uint8Array([42]));
    const bytes = await archiveBytes(writer);
    expect(findBytes(bytes, new TextEncoder().encode('invalid.bin'))).toBe(-1);
    expect(findBytes(bytes, new TextEncoder().encode('next.bin'))).toBe(30);
  });

  it('produces the same archive across Blob checksum boundaries', async () => {
    const data = new Uint8Array(1024 * 1024 + 1);
    data[0] = 3;
    data[data.length - 2] = 127;
    data[data.length - 1] = 251;
    const control = new StreamingZipWriter();
    const candidate = new StreamingZipWriter();
    const source = new Blob([data]);
    await control.addFile('boundary.bin', data);
    const retained = BorrowedZipBlob.from(source);
    expect(retained).toBeDefined();
    if (!retained) {
      throw new Error('Expected a native Blob');
    }
    // A later replacement cannot substitute bytes for the already admitted native body.
    const shadowedStream = vi.spyOn(source, 'stream').mockImplementation(() => {
      throw new Error('custom stream called');
    });
    vi.spyOn(source, 'slice').mockReturnValue(new Blob(['changed']));
    vi.spyOn(source, 'arrayBuffer').mockResolvedValue(new Uint8Array([99]).buffer);
    const reads = vi.spyOn(BorrowedZipBlob.prototype, 'read');
    await candidate.reserveEntry('boundary.bin', data.length).commit(retained);
    expect(reads.mock.calls).toEqual([
      [0, 1024 * 1024],
      [1024 * 1024, data.length],
    ]);
    expect(shadowedStream).not.toHaveBeenCalled();
    expect(candidate.finalize()).toContain(source);
    expect(Buffer.compare(await archiveBytes(candidate), await archiveBytes(control))).toBe(0);
  });

  it('reads a native Blob through one bounded byte stream and preserves exact tail bytes', async () => {
    const chunk = 1024 * 1024;
    const data = new Uint8Array(2 * chunk + 17);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 251;
    }
    const source = new Blob([data]);
    const retained = BorrowedZipBlob.from(source);
    if (!retained) {
      throw new Error('Expected a native Blob');
    }
    const slices = vi.spyOn(BorrowedZipBlob.prototype, 'read');
    slices.mockClear();
    const read = vi.spyOn(ReadableStreamBYOBReader.prototype, 'read');
    const control = new StreamingZipWriter();
    await control.addFile('body.bin', data);
    const archive = new StreamingZipWriter();
    await archive.reserveEntry('body.bin', data.length).commit(retained);
    const argumentsSeen = read.mock.calls.map(([view, options]) => [view.byteOffset, options?.min]);
    expect(argumentsSeen).toEqual([
      [0, chunk],
      [0, chunk],
      [0, 17],
      [0, undefined],
    ]);
    expect(slices).not.toHaveBeenCalled();
    expect(archive.finalize()).toContain(source);
    expect(Buffer.compare(await archiveBytes(archive), await archiveBytes(control))).toBe(0);
    read.mockRestore();
  });

  it('settles an unsupported byte reader before falling back to bounded native slices', async () => {
    const size = 1024 * 1024 + 3;
    const source = new Blob([new Uint8Array(size)]);
    const body = BorrowedZipBlob.from(source);
    if (!body) {
      throw new Error('Expected a native Blob');
    }
    vi.spyOn(ReadableStream.prototype, 'getReader').mockImplementationOnce(() => {
      throw new TypeError('BYOB unavailable');
    });
    const canceled = vi.spyOn(ReadableStream.prototype, 'cancel');
    const slices = vi.spyOn(BorrowedZipBlob.prototype, 'read');
    const writer = new StreamingZipWriter();
    await writer.reserveEntry('fallback.bin', size).commit(body);
    expect(canceled).toHaveBeenCalledOnce();
    expect(slices.mock.calls).toEqual([
      [0, 1024 * 1024],
      [1024 * 1024, size],
    ]);
    expect(writer.finalize()).toContain(source);
  });

  it('rejects premature stream end and extra bytes before publishing an entry', async () => {
    const size = 1024 * 1024 + 3;
    const source = new Blob([new Uint8Array(size)]);
    const body = BorrowedZipBlob.from(source);
    if (!body) {
      throw new Error('Expected a native Blob');
    }
    for (const actual of [size - 1, size + 1]) {
      const stream = new ReadableStream<Uint8Array>({
        type: 'bytes',
        start(controller) {
          controller.enqueue(new Uint8Array(actual));
          controller.close();
        },
      });
      const reader = stream.getReader({ mode: 'byob' });
      vi.spyOn(BorrowedZipBlob.prototype, 'openByteReader').mockResolvedValueOnce(reader);
      const writer = new StreamingZipWriter();
      // Engines may reject the read themselves when EOF arrives below its requested minimum.
      await expect(writer.reserveEntry('bad.bin', size).commit(body)).rejects.toThrow(
        actual < size ? Error : /source size/u
      );
      expect(stream.locked).toBe(false);
      expect(writer.finalize()).not.toContain(source);
    }
  });

  it.each(['start', 'middle', 'eof', 'abort'] as const)(
    'settles a stalled BYOB read before bounded recovery (%s)',
    async (phase) => {
      const chunk = 1024 * 1024;
      const bytes = Buffer.alloc(chunk + 17, 0x3b);
      const body = BorrowedZipBlob.from(new Blob([bytes]));
      if (!body) {
        throw new Error('Expected native Blob');
      }
      const blocked = Promise.withResolvers<void>();
      const settled = Promise.withResolvers<void>();
      const cancel = vi.fn(() => settled.promise);
      const stream = new ReadableStream<Uint8Array>({
        type: 'bytes',
        start(controller) {
          if (phase === 'middle' || phase === 'eof') {
            controller.enqueue(
              new Uint8Array(phase === 'middle' ? chunk : bytes.length).fill(0x3b)
            );
          }
        },
        pull() {
          blocked.resolve();
        },
        cancel,
      });
      const reader = stream.getReader({ mode: 'byob' });
      vi.spyOn(BorrowedZipBlob.prototype, 'openByteReader').mockResolvedValueOnce(reader);
      const slices = vi.spyOn(BorrowedZipBlob.prototype, 'read');
      const writer = new StreamingZipWriter(bytes.length + 100);
      const abort = new AbortController();
      vi.stubGlobal('scheduler', { yield: async () => {} });
      vi.useFakeTimers();
      try {
        const commit = () =>
          writer.reserveEntry('x', bytes.length).commit(body, { signal: abort.signal });
        const pending = commit();
        await blocked.promise;
        await vi.advanceTimersByTimeAsync(5000);
        expect(cancel).toHaveBeenCalledOnce();
        expect(stream.locked).toBe(true);
        expect(slices).not.toHaveBeenCalled();
        expect(() => writer.reserveEntry('x', bytes.length)).toThrow(ZipResourceLimitError);
        if (phase === 'abort') {
          abort.abort();
        }
        settled.resolve();
        if (phase === 'abort') {
          await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
          expect(slices).not.toHaveBeenCalled();
          await writer.reserveEntry('x', bytes.length).commit(body);
        } else {
          await pending;
          expect(slices.mock.calls).toEqual([
            [0, chunk],
            [chunk, bytes.length],
          ]);
        }
        expect(stream.locked).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        verifyStoredZip(Buffer.from(await archiveBytes(writer)), [{ filename: 'x', bytes }]);
      } finally {
        settled.resolve();
        vi.useRealTimers();
      }
    }
  );

  it('settles stream cancellation before releasing the active reservation', async () => {
    const size = 1024 * 1024 + 3;
    const source = new Blob([new Uint8Array(size)]);
    const body = BorrowedZipBlob.from(source);
    if (!body) {
      throw new Error('Expected a native Blob');
    }
    const reading = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>({
      type: 'bytes',
      pull() {
        reading.resolve();
      },
      async cancel() {
        cancelled.resolve();
        await settled.promise;
      },
    });
    const reader = stream.getReader({ mode: 'byob' });
    vi.spyOn(BorrowedZipBlob.prototype, 'openByteReader').mockResolvedValueOnce(reader);
    const writer = new StreamingZipWriter();
    const controller = new AbortController();
    const pending = writer
      .reserveEntry('cancelled.bin', size)
      .commit(body, { signal: controller.signal });
    const result = pending.then(
      () => false,
      (error) => error instanceof DOMException && error.name === 'AbortError'
    );
    await reading.promise;
    controller.abort();
    await cancelled.promise;
    expect(stream.locked).toBe(true);
    settled.resolve();
    expect(await result).toBe(true);
    expect(stream.locked).toBe(false);
    expect(writer.finalize()).not.toContain(source);
  });

  it('yields during a large single file and preserves overlapping call order', async () => {
    const schedulerYield = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('scheduler', { yield: schedulerYield });
    const writer = new StreamingZipWriter();
    const first = writer.addFile('first-large.bin', new Uint8Array(2 * 1024 * 1024 + 1));
    const second = writer.addFile('second-small.bin', new Uint8Array([1, 2, 3]));

    await Promise.all([first, second]);

    expect(schedulerYield).toHaveBeenCalledTimes(2);
    const bytes = await archiveBytes(writer);
    const encoder = new TextEncoder();
    expect(findBytes(bytes, encoder.encode('first-large.bin'))).toBeLessThan(
      findBytes(bytes, encoder.encode('second-small.bin'))
    );
  });

  it('aborts between CRC32 chunks without adding a partial entry', async () => {
    const controller = new AbortController();
    vi.stubGlobal('scheduler', {
      yield: vi.fn(async () => {
        controller.abort();
      }),
    });
    const writer = new StreamingZipWriter();

    await expect(
      writer.addFile('cancelled.bin', new Uint8Array(2 * 1024 * 1024), {
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    await writer.addFile('after.txt', new TextEncoder().encode('ok'));

    const archiveText = new TextDecoder().decode(await archiveBytes(writer));
    expect(archiveText).not.toContain('cancelled.bin');
    expect(archiveText).toContain('after.txt');
  });

  it('accounts for stored local headers, central directory records, names, and EOCD', async () => {
    const filename = 'a';
    const exactArchiveBytes = 22 + 30 + filename.length + 4 + 46 + filename.length;
    const exactWriter = new StreamingZipWriter(exactArchiveBytes);
    await expect(exactWriter.addFile(filename, new Uint8Array(4))).resolves.toBeUndefined();
    expect((await archiveBytes(exactWriter)).byteLength).toBe(exactArchiveBytes);

    const shortWriter = new StreamingZipWriter(exactArchiveBytes - 1);
    await expect(shortWriter.addFile(filename, new Uint8Array(4))).rejects.toBeInstanceOf(
      ZipResourceLimitError
    );
  });

  it('subtracts active reservations so parallel entries cannot overbook capacity', async () => {
    const exactArchiveBytes = 22 + (78 + 4) + (78 + 2);
    const writer = new StreamingZipWriter(exactArchiveBytes);

    const first = writer.reserveEntry('a', 4);
    const second = writer.reserveEntry('b', 4);

    expect(first.maxDataBytes).toBe(4);
    expect(second.maxDataBytes).toBe(2);
    await Promise.all([first.commit(new Uint8Array(4)), second.commit(new Uint8Array(2))]);
    expect((await archiveBytes(writer)).byteLength).toBe(exactArchiveBytes);
  });
});
