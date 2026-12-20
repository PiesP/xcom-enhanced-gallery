// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

import { StreamingZipWriter } from '@shared/external/zip/streaming-zip-writer';
import { describe, expect, it } from 'vite-plus/test';

import { SeekableStoreHandoff } from '../../../../../tooling/experiments/zip/seekable-store';
import { verifyStoredZip } from '../../../../../validation/windows/download-memory.ts';

const stock = [
  { filename: '고양이.jpg', bytes: Buffer.from('123456789') },
  { filename: '고양이-1.jpg', bytes: Buffer.from([0, 1, 2, 255]) },
];
const limits = { slabBytes: 3, maxEntries: 2, maxDirectoryBytes: 160, maxArchiveBytes: 260 };
const stop = new Error('cancel requested');

function hold() {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    resume: resume.resolve,
    wait: (): Promise<void> => {
      entered.resolve();
      return resume.promise;
    },
  };
}

type Stage =
  | 'sink.open'
  | 'source.open'
  | 'read'
  | 'write'
  | 'seal'
  | 'consume'
  | 'source.release'
  | 'sink.discard'
  | 'artifact.release';
type Hooks = Partial<Record<Stage, () => Promise<void>>>;
interface TestArtifact {
  byteLength: number;
  bytes: Buffer;
  release: () => Promise<void>;
}

function setup(
  hooks: Hooks = {},
  overrides: Partial<typeof limits> = {},
  settings: {
    fakePartialWrite?: boolean;
    observeTerminal?: (value: TestArtifact) => Promise<'completed' | 'cancelled' | undefined>;
  } = {}
) {
  const history: Stage[] = [];
  const slabs = new Set<ArrayBuffer>();
  let captured: Buffer | undefined;
  let partialBytes = 0;
  let sealed: TestArtifact | undefined;
  const step = async (stage: Stage) => {
    history.push(stage);
    await hooks[stage]?.();
  };
  const members = stock.map(({ filename, bytes }) => ({
    id: filename,
    name: filename,
    maxBytes: bytes.length,
    expectedBytes: bytes.length,
    async open() {
      await step('source.open');
      let offset = 0;
      return {
        async readInto(view: Uint8Array<ArrayBuffer>) {
          slabs.add(view.buffer);
          await step('read');
          const part = bytes.subarray(offset, offset + view.length);
          view.set(part);
          offset += part.length;
          return part.length;
        },
        release: () => step('source.release'),
      };
    },
  }));
  const handoff = new SeekableStoreHandoff(
    {
      checksum: crc32,
      async createSink() {
        await step('sink.open');
        const scratch = Buffer.alloc(limits.maxArchiveBytes);
        let byteLength = 0;
        return {
          async writeAt(offset: number, bytes: Uint8Array<ArrayBuffer>) {
            if (settings.fakePartialWrite) {
              scratch.set(bytes.subarray(0, 1), offset);
              partialBytes++;
            }
            await step('write');
            scratch.set(bytes, offset);
            byteLength = Math.max(byteLength, offset + bytes.length);
          },
          async seal() {
            await step('seal');
            sealed = {
              byteLength,
              bytes: scratch.subarray(0, byteLength),
              release: () => step('artifact.release'),
            };
            return sealed;
          },
          discard: () => step('sink.discard'),
        };
      },
      async consume(artifact) {
        await step('consume');
        captured = Buffer.from(artifact.bytes);
        return 'completed';
      },
      ...(settings.observeTerminal ? { observeTerminal: settings.observeTerminal } : {}),
    },
    { ...limits, ...overrides }
  );
  return {
    handoff,
    members,
    history,
    slabs,
    captured: () => captured,
    partialBytes: () => partialBytes,
    sealed: () => sealed,
  };
}

describe('seekable STORE ownership', () => {
  it('shares one slab across member reads and preserves shipping bytes, CRC and order', async () => {
    const { handoff, members, history, slabs, captured } = setup();
    expect(await handoff.run(members, new AbortController().signal)).toBe('completed');
    const writer = new StreamingZipWriter();
    for (const { filename, bytes } of stock) {
      await writer.addFile(filename, bytes);
    }
    const result = captured()!;
    expect(result).toEqual(Buffer.from(await new Blob(writer.finalize()).arrayBuffer()));
    expect(verifyStoredZip(result, stock).entryOrder).toEqual(stock.map((entry) => entry.filename));
    expect(slabs.size).toBe(1);
    expect(history.filter((event) => event === 'source.open')).toHaveLength(2);
    expect(history.filter((event) => event === 'source.release')).toHaveLength(2);
    expect(history.slice(-3)).toEqual(['seal', 'consume', 'artifact.release']);
    expect(history).not.toContain('sink.discard');
  });

  it.each(['source.open', 'read', 'write'] as const)(
    'keeps the old attempt exclusive until a late %s settles and discards before retry',
    async (stage) => {
      const pending = hold();
      let writes = 0;
      const { handoff, members, history } = setup({
        [stage]: () => (stage === 'write' && ++writes === 1 ? Promise.resolve() : pending.wait()),
      });
      const controller = new AbortController();
      const first = handoff.run(members, controller.signal);
      const failed = expect(first).rejects.toBe(stop);
      await pending.entered;
      controller.abort(stop);
      await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
      expect(history).not.toContain('source.release');
      expect(history).not.toContain('sink.discard');
      pending.resume();
      await failed;
      expect(history.at(-1)).toBe('sink.discard');
      expect(history.filter((event) => event === 'source.release')).toHaveLength(1);
      expect(history.filter((event) => event === 'sink.open')).toHaveLength(1);
      expect(await handoff.run(members, new AbortController().signal)).toBe('completed');
      expect(history.filter((event) => event === 'sink.open')).toHaveLength(2);
    }
  );

  it('releases a late sealed artifact without consuming it or discarding transferred scratch', async () => {
    const pending = hold();
    const { handoff, members, history } = setup({ seal: pending.wait });
    const controller = new AbortController();
    const first = handoff.run(members, controller.signal);
    const failed = expect(first).rejects.toBe(stop);
    await pending.entered;
    controller.abort(stop);
    await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
    expect(history).not.toContain('artifact.release');
    pending.resume();
    await failed;
    expect(history.slice(-2)).toEqual(['seal', 'artifact.release']);
    expect(history).not.toContain('consume');
    expect(history).not.toContain('sink.discard');
  });

  it('holds scratch through both consumer terminal acknowledgement and actual release', async () => {
    const consumer = hold();
    const release = hold();
    const { handoff, members, history } = setup({
      consume: consumer.wait,
      'artifact.release': release.wait,
    });
    const controller = new AbortController();
    const first = handoff.run(members, controller.signal);
    await consumer.entered;
    controller.abort(stop);
    expect(history).not.toContain('artifact.release');
    await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
    consumer.resume();
    await release.entered;
    await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
    release.resume();
    expect(await first).toBe('completed');
    expect(history.filter((event) => event === 'artifact.release')).toHaveLength(1);
    expect(await handoff.run(members, new AbortController().signal)).toBe('completed');
  });

  it('preserves both failures and blocks retry when scratch discard cannot settle', async () => {
    const writeError = new Error('write failed after accepting a prefix');
    const discardError = new Error('discard did not settle');
    const { handoff, members, history, partialBytes } = setup(
      {
        write: () => Promise.reject(writeError),
        'sink.discard': () => Promise.reject(discardError),
      },
      {},
      { fakePartialWrite: true }
    );
    await expect(handoff.run(members, new AbortController().signal)).rejects.toMatchObject({
      errors: [writeError, discardError],
    });
    await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
    expect(partialBytes()).toBe(1);
    expect(history).toEqual(['sink.open', 'write', 'sink.discard']);
  });

  it('quarantines an artifact after bare consumer rejection with no terminal observer', async () => {
    const consumerError = new Error('native completion became unknown');
    const { handoff, members, history } = setup({ consume: () => Promise.reject(consumerError) });
    const signal = new AbortController().signal;
    await expect(handoff.run(members, signal)).rejects.toBe(consumerError);
    expect(await handoff.reconcile(signal)).toBeUndefined();
    await expect(handoff.run(members, signal)).rejects.toThrow(/unsettled/);
    expect(history.slice(-2)).toEqual(['seal', 'consume']);
    expect(history.filter((event) => event === 'sink.open')).toHaveLength(1);
  });

  it('recovers only after observing the exact retained artifact terminal and releasing it', async () => {
    const consumerError = new Error('native status observation failed');
    const observerError = new Error('terminal identity could not be resolved');
    const observed: TestArtifact[] = [];
    let first = true;
    const { handoff, members, history, sealed } = setup(
      {
        async consume() {
          if (first) {
            first = false;
            throw consumerError;
          }
        },
      },
      {},
      {
        async observeTerminal(artifact) {
          observed.push(artifact);
          if (observed.length === 1) {
            throw observerError;
          }
          return observed.length === 3 ? 'completed' : undefined;
        },
      }
    );
    const signal = new AbortController().signal;
    await expect(handoff.run(members, signal)).rejects.toBe(consumerError);
    const retained = sealed();
    await expect(handoff.reconcile(signal)).rejects.toBe(observerError);
    expect(await handoff.reconcile(signal)).toBeUndefined();
    expect(history).not.toContain('artifact.release');
    await expect(handoff.run(members, signal)).rejects.toThrow(/unsettled/);
    expect(await handoff.reconcile(signal)).toBe('completed');
    expect(observed).toHaveLength(3);
    for (const artifact of observed) {
      expect(artifact).toBe(retained);
    }
    expect(history.filter((event) => event === 'artifact.release')).toHaveLength(1);
    expect(await handoff.run(members, signal)).toBe('completed');
  });

  it('retains a known-terminal artifact after failed release without blindly releasing again', async () => {
    const releaseError = new Error('release did not settle');
    const { handoff, members, history } = setup(
      { 'artifact.release': () => Promise.reject(releaseError) },
      {},
      { observeTerminal: () => Promise.reject(new Error('already observed terminal')) }
    );
    const signal = new AbortController().signal;
    await expect(handoff.run(members, signal)).rejects.toBe(releaseError);
    expect(await handoff.reconcile(signal)).toBeUndefined();
    await expect(handoff.run(members, signal)).rejects.toThrow(/unsettled/);
    expect(history.filter((event) => event === 'artifact.release')).toHaveLength(1);
    expect(history).not.toContain('sink.discard');
  });

  it.each([
    ['short EOF', 'Member size differs'],
    ['overrun', 'Member exceeds limit'],
  ])('discards rather than publishing after %s', async (variant, message) => {
    const { handoff, members, history } = setup();
    const one = { ...members[0]!, expectedBytes: variant === 'short EOF' ? 10 : 8, maxBytes: 10 };
    await expect(handoff.run([one], new AbortController().signal)).rejects.toThrow(message);
    expect(history.slice(-2)).toEqual(['source.release', 'sink.discard']);
    expect(history).not.toContain('seal');
  });

  it('refuses duplicate identities, central-directory overflow and path names before opening owners', async () => {
    const a = setup();
    await expect(
      a.handoff.run([a.members[0]!, a.members[0]!], new AbortController().signal)
    ).rejects.toThrow(/Duplicate/);
    await expect(
      a.handoff.run([{ ...a.members[0]!, name: '../photo.jpg' }], new AbortController().signal)
    ).rejects.toThrow(/Invalid/);
    const b = setup({}, { maxDirectoryBytes: 1 });
    await expect(b.handoff.run(b.members, new AbortController().signal)).rejects.toThrow(
      /directory/
    );
    expect(a.history).toEqual([]);
    expect(b.history).toEqual([]);
  });

  it('rejects a hole after a valid member before acquiring the sink or any source', async () => {
    const { handoff, members, history } = setup();
    const sparse = members.slice(0, 1);
    sparse.length = 2;
    await expect(handoff.run(sparse, new AbortController().signal)).rejects.toBeInstanceOf(
      TypeError
    );
    expect(history).toEqual([]);
  });

  it('releases a provider that resolves after cancellation and blocks the next owner until cleanup', async () => {
    const acquired = hold();
    const cleaned = hold();
    const { handoff, members, history } = setup({
      'source.open': acquired.wait,
      'source.release': cleaned.wait,
    });
    const controller = new AbortController();
    const attempt = handoff.run(members, controller.signal);
    const failed = expect(attempt).rejects.toBe(stop);
    await acquired.entered;
    controller.abort(stop);
    acquired.resume();
    await cleaned.entered;
    expect(history).not.toContain('read');
    expect(history).not.toContain('sink.discard');
    await expect(handoff.run(members, new AbortController().signal)).rejects.toThrow(/unsettled/);
    cleaned.resume();
    await failed;
    expect(history.at(-1)).toBe('sink.discard');
  });

  it('keeps the plan order even when the second provider is ready first', async () => {
    const slow = hold();
    const readiness = Promise.withResolvers<void>();
    const { handoff, members, history, captured } = setup();
    const first = members[0]!;
    const second = members[1]!;
    const opened: string[] = [];
    const run = handoff.run(
      [
        {
          ...first,
          async open() {
            opened.push(first.id);
            await slow.wait();
            return first.open();
          },
        },
        {
          ...second,
          async open() {
            opened.push(second.id);
            await readiness.promise;
            return second.open();
          },
        },
      ],
      new AbortController().signal
    );
    await slow.entered;
    readiness.resolve();
    expect(opened).toEqual([first.id]);
    expect(history).not.toContain('read');
    slow.resume();
    expect(await run).toBe('completed');
    expect(opened).toEqual([first.id, second.id]);
    expect(verifyStoredZip(captured()!, stock).entryOrder).toEqual(
      stock.map(({ filename }) => filename)
    );
  });

  it('produces the same physical bytes through an acknowledged seekable file sink', async () => {
    const root = await mkdtemp(join(tmpdir(), 'seekable-606-'));
    const path = join(root, 'attempt.zip');
    const file = await open(path, 'wx');
    try {
      const { members } = setup();
      let exact = Buffer.alloc(0);
      const handoff = new SeekableStoreHandoff(
        {
          checksum: crc32,
          createSink: async () => ({
            async writeAt(offset, bytes) {
              let consumed = 0;
              while (consumed < bytes.byteLength) {
                const { bytesWritten } = await file.write(
                  bytes,
                  consumed,
                  bytes.byteLength - consumed,
                  offset + consumed
                );
                if (bytesWritten <= 0) {
                  throw new Error('Seekable write did not progress');
                }
                consumed += bytesWritten;
              }
            },
            async seal() {
              const { size } = await file.stat();
              await file.close();
              return { path, byteLength: size, release: async () => {} };
            },
            discard: () => file.close(),
          }),
          async consume(artifact) {
            exact = await readFile(artifact.path);
            return 'completed';
          },
        },
        limits
      );
      expect(await handoff.run(members, new AbortController().signal)).toBe('completed');
      const writer = new StreamingZipWriter();
      for (const { filename, bytes } of stock) {
        await writer.addFile(filename, bytes);
      }
      expect(exact).toEqual(Buffer.from(await new Blob(writer.finalize()).arrayBuffer()));
      expect(verifyStoredZip(exact, stock).entryOrder).toEqual(
        stock.map(({ filename }) => filename)
      );
    } finally {
      // File close is idempotent. Only the attempt-owned temporary directory is removed.
      await file.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
