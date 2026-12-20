// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import {
  CENTRAL_DIRECTORY_ENTRY_BYTES,
  END_OF_CENTRAL_DIRECTORY_BYTES,
  LOCAL_FILE_HEADER_BYTES,
  encodeStoredDirectoryEnd,
  encodeStoredLocalHeader,
  writeStoredCentralRecord,
} from '../../../src/shared/external/zip/stored-zip-records.ts';

const ZIP32_LIMIT = 0xfffffffe;

/** A pending read owns the supplied slab view until it settles. Zero means EOF. */
export interface Source {
  readInto(view: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<number>;
  release(): Promise<void>;
}

/** Acquisition rejected without proof that its owned input had settled. */
export class UnsettledSourceAcquisition extends Error {}

interface Member {
  readonly id: string;
  readonly name: string;
  readonly maxBytes: number;
  readonly expectedBytes?: number;
  /** Use UnsettledSourceAcquisition when rejection cannot prove settlement. */
  open(signal: AbortSignal): Promise<Source>;
}

interface Artifact {
  readonly byteLength: number;
  release(): Promise<void>;
}

interface Sink<T extends Artifact> {
  /** Fulfillment acknowledges the entire write and relinquishes the input view. */
  writeAt(offset: number, data: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<void>;
  /** Fulfillment transfers scratch to the artifact; on rejection the sink still owns it. */
  seal(signal: AbortSignal): Promise<T>;
  discard(): Promise<void>;
}

interface Limits {
  readonly slabBytes: number;
  readonly maxEntries: number;
  readonly maxDirectoryBytes: number;
  readonly maxArchiveBytes: number;
}

type End = 'completed' | 'cancelled';
type Retained<T> = {
  readonly artifact: T;
  readonly kind: 'terminal-unknown' | 'release-failed';
};

interface Adapters<T extends Artifact> {
  /** On rejection the adapter has settled acquisition. */
  createSink(signal: AbortSignal): Promise<Sink<T>>;
  /** Resolve with the actual terminal outcome, after all use of the archive ends. */
  consume(artifact: T, signal: AbortSignal): Promise<End>;
  /** Independently verify the exact retained artifact's terminal event; undefined means unknown. */
  observeTerminal?(artifact: T, signal: AbortSignal): Promise<End | undefined>;
  /** One incremental unsigned ZIP CRC32 update with initial value zero. */
  checksum(bytes: Uint8Array<ArrayBuffer>, previous: number): number;
}

function requireInteger(value: number, min: number, max: number, message: string): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(message);
  }
}

function isTerminal(value: unknown): value is End {
  return value === 'completed' || value === 'cancelled';
}

function planMembers(members: readonly Member[], limits: Limits) {
  requireInteger(limits.slabBytes, 1, ZIP32_LIMIT, 'Invalid slab size');
  requireInteger(limits.maxEntries, 1, 0xfffe, 'Invalid member limit');
  requireInteger(limits.maxDirectoryBytes, 0, ZIP32_LIMIT, 'Invalid directory limit');
  requireInteger(
    limits.maxArchiveBytes,
    END_OF_CENTRAL_DIRECTORY_BYTES,
    ZIP32_LIMIT,
    'Invalid archive limit'
  );
  requireInteger(members.length, 1, limits.maxEntries, 'Member count exceeds limit');
  const ids = new Set<string>();
  const names = new Set<string>();
  const encoder = new TextEncoder();
  let directoryBytes = 0;
  let recordBytes = END_OF_CENTRAL_DIRECTORY_BYTES;
  const plan = Array.from({ length: members.length }, (_, index) => {
    const member = members[index];
    if (!member) {
      throw new TypeError('Missing archive member');
    }
    const { id, name, maxBytes, expectedBytes } = member;
    if (!id || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
      throw new TypeError('Invalid member identity or name');
    }
    requireInteger(name.length, 1, 0xffff, 'Filename exceeds limit');
    const filename = encoder.encode(name);
    // Compare the on-wire spelling, including replacement of unmatched surrogates.
    const wireName = new TextDecoder('utf-8', { ignoreBOM: true }).decode(filename);
    if (ids.has(id) || names.has(wireName)) {
      throw new TypeError('Duplicate member identity or name');
    }
    ids.add(id);
    names.add(wireName);
    requireInteger(filename.byteLength, 1, 0xffff, 'Filename exceeds limit');
    requireInteger(maxBytes, 0, ZIP32_LIMIT, 'Invalid member size limit');
    if (expectedBytes !== undefined) {
      requireInteger(expectedBytes, 0, maxBytes, 'Expected size exceeds member limit');
    }
    directoryBytes += CENTRAL_DIRECTORY_ENTRY_BYTES + filename.byteLength;
    recordBytes += LOCAL_FILE_HEADER_BYTES + filename.byteLength;
    requireInteger(directoryBytes, 0, limits.maxDirectoryBytes, 'Central directory exceeds limit');
    requireInteger(
      recordBytes + directoryBytes,
      0,
      limits.maxArchiveBytes,
      'Archive records exceed limit'
    );
    return { open: member.open.bind(member), filename, maxBytes, expectedBytes };
  });
  return { plan, directoryBytes, localRecordBytes: recordBytes - END_OF_CENTRAL_DIRECTORY_BYTES };
}

/** A separate bounded archive attempt, with no shipping route selected. */
export class SeekableStoreHandoff<T extends Artifact> {
  private busy = false;
  private unsettled = false;
  private retained: Retained<T> | undefined;
  private readonly adapters: Adapters<T>;
  private readonly limits: Limits;

  constructor(adapters: Adapters<T>, limits: Limits) {
    this.adapters = adapters;
    this.limits = { ...limits };
  }

  async run(members: readonly Member[], signal: AbortSignal): Promise<End> {
    if (this.busy || this.unsettled || this.retained) {
      throw new Error('Previous archive ownership is unsettled');
    }
    this.busy = true;
    try {
      signal.throwIfAborted();
      const { plan, directoryBytes, localRecordBytes } = planMembers(members, this.limits);
      const directory = new Uint8Array(directoryBytes);
      const slab = new Uint8Array(this.limits.slabBytes);
      let directoryPosition = 0;
      let trailingHeaders = localRecordBytes;
      let position = 0;
      const sink = await this.adapters.createSink(signal);
      let transferred = false;
      return await this.withRelease(
        async () => {
          const write = async (offset: number, data: Uint8Array<ArrayBuffer>) => {
            signal.throwIfAborted();
            requireInteger(
              offset + data.byteLength,
              0,
              this.limits.maxArchiveBytes,
              'Archive exceeds limit'
            );
            await sink.writeAt(offset, data, signal);
            signal.throwIfAborted();
          };
          for (const { open, filename, maxBytes, expectedBytes } of plan) {
            const offset = position;
            const header = encodeStoredLocalHeader(filename, { size: 0, crc32: 0 });
            trailingHeaders -= header.byteLength;
            const payloadStart = offset + header.byteLength;
            const payloadCap = Math.min(
              maxBytes,
              expectedBytes ?? maxBytes,
              this.limits.maxArchiveBytes -
                payloadStart -
                directoryBytes -
                END_OF_CENTRAL_DIRECTORY_BYTES -
                trailingHeaders
            );
            requireInteger(payloadCap, 0, ZIP32_LIMIT, 'No archive capacity for member');
            await write(offset, header);
            signal.throwIfAborted();
            let source: Source;
            try {
              source = await open(signal);
            } catch (error) {
              if (error instanceof UnsettledSourceAcquisition) {
                this.unsettled = true;
              }
              throw error;
            }
            const { size, crc32 } = await this.withRelease(
              async () => {
                let size = 0;
                let crc32 = 0;
                for (;;) {
                  signal.throwIfAborted();
                  // The one-byte probe distinguishes exact EOF from overflow at the cap.
                  const view = slab.subarray(0, Math.min(slab.byteLength, payloadCap - size + 1));
                  const count = await source.readInto(view, signal);
                  signal.throwIfAborted();
                  requireInteger(count, 0, view.byteLength, 'Source violated read allowance');
                  if (count === 0) {
                    break;
                  }
                  if (count > payloadCap - size) {
                    throw new RangeError('Member exceeds limit');
                  }
                  const bytes = view.subarray(0, count);
                  crc32 = this.adapters.checksum(bytes, crc32);
                  requireInteger(crc32, 0, 0xffffffff, 'Invalid checksum');
                  await write(payloadStart + size, bytes);
                  size += count;
                }
                if (expectedBytes !== undefined && size !== expectedBytes) {
                  throw new RangeError('Member size differs from expected size');
                }
                return { size, crc32 };
              },
              () => source.release()
            );
            await write(offset, encodeStoredLocalHeader(filename, { size, crc32 }));
            directoryPosition = writeStoredCentralRecord(directory, directoryPosition, filename, {
              offset,
              size,
              crc32,
            });
            position = payloadStart + size;
          }
          await write(position, directory);
          const end = encodeStoredDirectoryEnd(plan.length, directoryBytes, position);
          await write(position + directoryBytes, end);
          signal.throwIfAborted();
          const artifact = await sink.seal(signal);
          transferred = true;
          return this.withRelease(
            async () => {
              signal.throwIfAborted();
              if (artifact.byteLength !== position + directoryBytes + end.byteLength) {
                throw new RangeError('Sealed artifact has unexpected size');
              }
              // A terminal completion can win over an earlier cancellation request.
              this.retained = { artifact, kind: 'terminal-unknown' };
              const terminal = await this.adapters.consume(artifact, signal);
              if (!isTerminal(terminal)) {
                throw new Error('Archive terminal result is unknown');
              }
              this.retained = undefined;
              return terminal;
            },
            async () => {
              if (!this.retained) {
                await this.releaseArtifact(artifact);
              }
            }
          );
        },
        async () => {
          if (!transferred) {
            await sink.discard();
          }
        }
      );
    } finally {
      this.busy = false;
    }
  }

  /** Release a quarantined artifact only after separately observing its exact terminal result. */
  async reconcile(signal: AbortSignal): Promise<End | undefined> {
    if (this.busy) {
      throw new Error('Previous archive ownership is unsettled');
    }
    const retained = this.retained;
    if (retained?.kind !== 'terminal-unknown' || !this.adapters.observeTerminal) {
      return undefined;
    }
    this.busy = true;
    try {
      signal.throwIfAborted();
      const terminal = await this.adapters.observeTerminal(retained.artifact, signal);
      if (!isTerminal(terminal)) {
        return undefined;
      }
      await this.releaseArtifact(retained.artifact);
      this.retained = undefined;
      return terminal;
    } finally {
      this.busy = false;
    }
  }

  private async releaseArtifact(artifact: T): Promise<void> {
    try {
      await artifact.release();
    } catch (error) {
      this.retained = { artifact, kind: 'release-failed' };
      throw error;
    }
  }

  private async withRelease<R>(work: () => Promise<R>, release: () => Promise<void>): Promise<R> {
    let result: { ok: true; value: R } | { ok: false; error: unknown };
    try {
      result = { ok: true, value: await work() };
    } catch (error) {
      result = { ok: false, error };
    }
    try {
      await release();
    } catch (error) {
      this.unsettled = true;
      if (!result.ok) {
        throw new AggregateError([result.error, error], 'Archive operation and release failed');
      }
      throw error;
    }
    if (!result.ok) {
      throw result.error;
    }
    return result.value;
  }
}
