// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS } from '@constants/performance';
import { DownloadTrackingStore, type PersistedDownloadRecord } from '@extension/download-tracking';
import type { MV3StorageAdapter } from '@platform/mv3-storage-adapters';
import { describe, expect, it, vi } from 'vite-plus/test';

const SHARED_KEY = 'xeg.download-tracking.v1';
const ARCHIVE_KEY = 'xeg.archive-tracking.v1';

function createStorage(): {
  storage: MV3StorageAdapter;
  values: Record<string, unknown>;
  failNextRead: (error: unknown) => void;
  failNextWrite: (error: unknown, key?: string) => void;
  deferNextRead: () => Promise<unknown>;
  resolveDeferredRead: (value: unknown) => void;
} {
  const values: Record<string, unknown> = {};
  let readError: unknown;
  let writeFailure: { error: unknown; key?: string } | undefined;
  let deferredRead:
    | {
        resolveStarted: () => void;
        resolveValue?: (value: unknown) => void;
      }
    | undefined;
  const failNextRead = (error: unknown): void => {
    readError = error;
  };
  const failNextWrite = (error: unknown, key?: string): void => {
    writeFailure = { error, ...(key === undefined ? {} : { key }) };
  };
  const deferNextRead = (): Promise<unknown> =>
    new Promise((resolve) => {
      deferredRead = { resolveStarted: () => resolve(undefined) };
    });
  const resolveDeferredRead = (value: unknown): void => {
    const pendingRead = deferredRead;
    deferredRead = undefined;
    pendingRead?.resolveValue?.(value);
  };

  return {
    values,
    failNextRead,
    failNextWrite,
    deferNextRead,
    resolveDeferredRead,
    storage: {
      get: async <T>(key: string): Promise<T | undefined> => values[key] as T | undefined,
      getMany: async (keys) => {
        if (readError !== undefined) {
          const error = readError;
          readError = undefined;
          throw error;
        }
        if (deferredRead !== undefined) {
          const pendingRead = deferredRead;
          pendingRead.resolveStarted();
          return (await new Promise<unknown>((resolve) => {
            pendingRead.resolveValue = resolve;
          })) as Record<string, unknown>;
        }
        return Object.fromEntries(keys.map((key) => [key, values[key]]));
      },
      set: async <T>(key: string, value: T): Promise<void> => {
        if (writeFailure && (writeFailure.key === undefined || writeFailure.key === key)) {
          const { error } = writeFailure;
          writeFailure = undefined;
          throw error;
        }
        values[key] = value;
      },
      remove: async (key: string): Promise<void> => {
        delete values[key];
      },
      listKeys: async (): Promise<string[]> => Object.keys(values),
    },
  };
}

describe('DownloadTrackingStore', () => {
  const urlHash = 'a'.repeat(64);

  it('replaces an expired Firefox ZIP receipt with the new native owner', async ({
    onTestFinished,
  }) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const worker = createStorage();
    let now = 1_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    const original = {
      tabId: 7,
      frameId: 0,
      origin: 'https://x.com',
      objectUrl: 'blob:moz-extension://test/original',
      createdAt: now,
    };
    await store.registerRequest('zip-1', original);
    await store.bindDownload('zip-1', 41);
    await store.markFirefoxZipComplete('zip-1', 41);
    await store.finishBlobWithoutCompletion('zip-1');
    expect(store.get('zip-1')).toMatchObject({ terminalState: 'complete' });

    now += 10 * 60_000;
    expect(store.get('zip-1')).toBeUndefined();
    const replacement = {
      ...original,
      tabId: 8,
      documentId: 'new-document',
      objectUrl: 'blob:moz-extension://test/replacement',
      createdAt: now,
    };
    await store.registerRequest('zip-1', replacement);
    await store.bindDownload('zip-1', 42);
    const restarted = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await restarted.ready();
    expect(restarted.get('zip-1')).toEqual({
      downloadId: 42,
      firefoxZip: replacement,
      cancellationRequested: false,
    });
  });

  it('keeps a direct owner and terminal result across worker restart without storing a media URL', async () => {
    const worker = createStorage();
    const first = new DownloadTrackingStore(worker.storage);
    expect(await first.registerOwnedRequest('direct-1', 7, urlHash)).toBe('new');
    expect(await first.bindOwnedDownload('direct-1', 42, 7, urlHash)).toBe(false);
    first.finishOwnedAllocation('direct-1');
    await first.markOwnedTerminal('direct-1', 'complete');

    const restarted = new DownloadTrackingStore(worker.storage);
    await restarted.ready();
    expect(restarted.get('direct-1')).toMatchObject({
      route: 'direct',
      ownerTabId: 7,
      urlHash,
      downloadId: 42,
      terminalState: 'complete',
      cancellationRequested: false,
    });
    expect(JSON.stringify(worker.values)).not.toContain('pbs.twimg.com');
    expect(await restarted.registerOwnedRequest('direct-1', 7, urlHash)).toBe('existing');
    expect(await restarted.registerOwnedRequest('direct-1', 8, urlHash)).toBe('wrong-owner');
    expect(await restarted.registerOwnedRequest('direct-1', 7, 'b'.repeat(64))).toBe('wrong-owner');
  });

  it('restores a safe requested filename bound to the exact native ID and URL hash', async () => {
    const worker = createStorage();
    const first = new DownloadTrackingStore(worker.storage);
    await first.registerOwnedRequest('filename-1', 7, urlHash);
    expect(first.get('filename-1')?.requestedFilename).toBeUndefined();
    await first.bindOwnedDownload('filename-1', 42, 7, urlHash, 'owner_123_1.jpg');
    const restarted = new DownloadTrackingStore(worker.storage);
    await restarted.ready();
    expect(restarted.get('filename-1')).toMatchObject({
      downloadId: 42,
      urlHash,
      requestedFilename: 'owner_123_1.jpg',
    });
    const raw = worker.values[SHARED_KEY] as Record<string, Record<string, unknown>>;
    raw['filename-1']!.requestedFilename = '../unrelated.jpg';
    const invalid = new DownloadTrackingStore(worker.storage);
    await invalid.ready();
    expect(invalid.get('filename-1')?.requestedFilename).toBeUndefined();
    expect(invalid.get('filename-1')?.downloadId).toBe(42);
  });

  it('honors same-owner cancellation before an ID without allowing a second dispatch', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    expect(await store.requestOwnedCancellation('direct-2', 3, urlHash)).toBe(true);
    expect(await store.registerOwnedRequest('direct-2', 3, urlHash)).toBe('cancelled');
    expect(await store.requestOwnedCancellation('direct-2', 4, urlHash)).toBe(false);
    expect(await store.bindOwnedDownload('direct-2', 55, 3, urlHash)).toBe(true);
    expect(store.get('direct-2')?.ownerTabId).toBe(3);
  });

  it('expires direct terminal tombstones but keeps an active assigned download', async () => {
    const worker = createStorage();
    let now = 1_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await store.registerOwnedRequest('direct-terminal', 1, urlHash);
    await store.markOwnedTerminal('direct-terminal', 'never-started');
    await store.registerOwnedRequest('direct-active', 1, 'b'.repeat(64));
    await store.bindOwnedDownload('direct-active', 72, 1, 'b'.repeat(64));

    now += 10 * 60_000;

    const restarted = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await restarted.ready();
    expect(restarted.get('direct-terminal')).toBeUndefined();
    expect(restarted.get('direct-active')?.downloadId).toBe(72);
  });

  it('preserves a live delayed direct allocation and its cancellation past the pre-ID TTL', async () => {
    const worker = createStorage();
    let now = 5_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    expect(await store.registerOwnedRequest('slow', 9, urlHash)).toBe('new');
    now += 10 * 60_000 + 1;
    // A separate operation must not prune the live native allocation.
    expect(await store.registerOwnedRequest('other', 9, 'b'.repeat(64))).toBe('new');
    expect(await store.requestOwnedCancellation('slow', 9, urlHash)).toBe(true);
    expect(await store.bindOwnedDownload('slow', 77, 9, urlHash)).toBe(true);
    store.finishOwnedAllocation('slow');
    expect(store.get('slow')).toMatchObject({
      route: 'direct',
      ownerTabId: 9,
      urlHash,
      downloadId: 77,
      cancellationRequested: true,
    });
    expect(await store.bindOwnedDownload('missing', 78, 9, urlHash)).toBeUndefined();
    expect(store.get('missing')).toBeUndefined();
  });

  it('restores the request-to-download relationship in a new worker instance', async () => {
    const firstWorker = createStorage();
    const firstStore = new DownloadTrackingStore(firstWorker.storage);
    await firstStore.registerRequest('request-1');
    await firstStore.bindDownload('request-1', 42);

    const secondStore = new DownloadTrackingStore(firstWorker.storage);
    await secondStore.ready();

    expect(secondStore.get('request-1')).toEqual({
      downloadId: 42,
      cancellationRequested: false,
    });
  });

  it('persists cancellation intent before a download ID is available', async () => {
    const worker = createStorage();
    const now = 1_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);

    await store.requestCancellation('request-2');

    const restored = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await restored.ready();
    expect(restored.get('request-2')).toEqual({
      cancellationRequested: true,
      cancellationRequestedAt: now,
    });
  });

  it('persists a Firefox owner cancellation once without changing a removed or replaced request', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    const owner = {
      tabId: 7,
      frameId: 0,
      origin: 'https://x.com',
      objectUrl: 'blob:moz-extension://test/original',
      createdAt: Date.now(),
    };
    await store.registerRequest('zip', owner);
    const set = vi.spyOn(worker.storage, 'set');
    await store.requestCancellation('zip', owner);
    await store.requestCancellation('zip', owner);
    expect(set).toHaveBeenCalledTimes(1);
    expect(store.get('zip')?.cancellationRequested).toBe(true);

    await store.remove('zip');
    set.mockClear();
    await store.requestCancellation('zip', owner);
    expect(store.get('zip')).toBeUndefined();
    expect(set).not.toHaveBeenCalled();

    const replacement = { ...owner, objectUrl: 'blob:moz-extension://test/replacement' };
    await store.registerRequest('zip', replacement);
    set.mockClear();
    await store.requestCancellation('zip', owner);
    expect(store.get('zip')?.cancellationRequested).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });

  it('serializes a reload before a concurrent mutation', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    await store.registerRequest('request-existing');

    const pendingRead = worker.deferNextRead();
    const reload = store.reload();
    await pendingRead;

    const register = store.registerRequest('request-new');
    worker.resolveDeferredRead({
      [SHARED_KEY]: { 'request-existing': { cancellationRequested: false } },
    });

    await Promise.all([reload, register]);
    expect(store.get('request-new')).toEqual({ cancellationRequested: false });
  });

  it('rejects storage write failures without reporting a successful transition', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    worker.failNextWrite(new Error('quota exceeded'));

    await expect(store.requestCancellation('request-write-failure')).rejects.toThrow(
      'Download tracking storage write failed: quota exceeded'
    );
    expect(store.get('request-write-failure')).toEqual(
      expect.objectContaining({ cancellationRequested: true })
    );

    await store.requestCancellation('request-write-failure');
    const restored = new DownloadTrackingStore(worker.storage);
    await restored.ready();
    expect(restored.get('request-write-failure')).toEqual(
      expect.objectContaining({ cancellationRequested: true })
    );
  });

  it.each(['live allocation', 'queued Stop', 'same nonce', 'same ID', 'reloaded row'])(
    'refuses closed archive recovery after %s',
    async (condition) => {
      const { storage } = createStorage();
      const store = new DownloadTrackingStore(storage);
      const hash = 'a'.repeat(64);
      const nonce = crypto.randomUUID();
      await store.registerOwnedRequest('save', 2, hash, 'blob', undefined, nonce);
      const observed = store.get('save')!;
      if (condition !== 'live allocation') {
        store.finishOwnedAllocation('save');
      }
      if (condition === 'same nonce') {
        await store.registerOwnedRequest('peer', 3, 'b'.repeat(64), 'blob', undefined, nonce);
      }
      if (condition === 'same ID') {
        await store.registerRequest('peer');
        await store.bindDownload('peer', 42);
      }
      if (condition === 'reloaded row') {
        await store.reload();
      }
      const stop =
        condition === 'queued Stop'
          ? store.requestOwnedCancellation('save', 2, hash, 'blob')
          : undefined;
      await store.recordClosedArchiveTerminal('save', observed, 42, 'interrupted');
      await stop;
      const restored = new DownloadTrackingStore(storage);
      await restored.ready();
      expect(restored.get('save')).toMatchObject({
        cancellationRequested: condition === 'queued Stop',
        archiveNonce: nonce,
      });
      expect(restored.get('save')).not.toHaveProperty('downloadId');
      expect(restored.get('save')).not.toHaveProperty('terminalState');
    }
  );

  it('retries the complete ID and terminal pair after a failed recovery write', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    await store.registerOwnedRequest(
      'save',
      2,
      'a'.repeat(64),
      'blob',
      undefined,
      crypto.randomUUID()
    );
    store.finishOwnedAllocation('save');
    worker.failNextWrite(new Error('quota exceeded'));
    await expect(
      store.recordClosedArchiveTerminal('save', store.get('save')!, 42, 'complete')
    ).rejects.toThrow('quota exceeded');
    const cold = new DownloadTrackingStore(worker.storage);
    await cold.ready();
    expect(cold.get('save')).not.toHaveProperty('downloadId');
    expect(cold.get('save')).not.toHaveProperty('terminalState');
    await store.reload();
    await cold.reload();
    expect(cold.get('save')).toMatchObject({
      downloadId: 42,
      terminalState: 'complete',
      cancellationRequested: false,
    });
  });

  it.each([0, 1, 2])(
    'serializes a status read during the first terminal write with %i refusals',
    async (failures) => {
      const worker = createStorage();
      const store = new DownloadTrackingStore(worker.storage);
      await store.registerOwnedRequest('save', 2, urlHash, 'blob');
      await store.bindOwnedDownload('save', 42, 2, urlHash, undefined, 'blob');
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const repaired = Promise.withResolvers<void>();
      const set = worker.storage.set;
      const writes: string[] = [];
      worker.storage.set = async (key, value) => {
        writes.push(key);
        started.resolve();
        await release.promise;
        if (writes.length <= failures) {
          throw new Error('write refused');
        }
        await set(key, value);
        repaired.resolve();
      };
      const mark = store.markOwnedTerminal('save', 'interrupted', 'blob');
      await started.promise;
      const observed = store.get('save');
      if (!observed) {
        throw new Error('missing terminal');
      }
      store.repairArchiveTerminal('save', observed);
      store.repairArchiveTerminal('save', observed);
      expect(writes).toEqual([ARCHIVE_KEY]);
      release.resolve();
      if (failures === 2) {
        await expect(mark).rejects.toThrow('write refused');
      } else {
        await expect(mark).resolves.toBe(true);
      }
      await repaired.promise;
      await store.ready();
      expect(writes).toEqual(Array.from({ length: failures + 1 }, () => ARCHIVE_KEY));
      expect(worker.values[ARCHIVE_KEY]).toEqual({ save: observed });
    }
  );

  it('does not let a delayed terminal read retry a different archive write', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    await store.registerOwnedRequest('first', 2, urlHash, 'blob');
    await store.bindOwnedDownload('first', 42, 2, urlHash, undefined, 'blob');
    await store.registerOwnedRequest('next', 3, 'b'.repeat(64), 'blob');
    await store.bindOwnedDownload('next', 43, 3, 'b'.repeat(64), undefined, 'blob');
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const set = worker.storage.set;
    let writes = 0;
    worker.storage.set = async (key, value) => {
      writes++;
      if (writes === 1) {
        started.resolve();
        await release.promise;
      } else if (writes <= 3) {
        throw new Error('second owner refused');
      }
      await set(key, value);
    };
    const first = store.markOwnedTerminal('first', 'complete', 'blob');
    await started.promise;
    const second = store.markOwnedTerminal('next', 'interrupted', 'blob');
    const observed = store.get('first');
    if (!observed) {
      throw new Error('missing first terminal');
    }
    store.repairArchiveTerminal('first', observed);
    release.resolve();
    await expect(first).resolves.toBe(true);
    await expect(second).rejects.toThrow('second owner refused');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toBe(3);
    expect(worker.values[ARCHIVE_KEY]).not.toHaveProperty(['next', 'terminalState']);
    const next = store.get('next');
    if (!next) {
      throw new Error('missing second terminal');
    }
    store.repairArchiveTerminal('next', next);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toBe(4);
    expect(worker.values[ARCHIVE_KEY]).toEqual({ first: observed, next });
  });

  it.each([1, 2])('bounds the retry after %i failed archive terminal writes', async (failures) => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    await store.registerOwnedRequest('save', 2, urlHash, 'blob');
    await store.bindOwnedDownload('save', 42, 2, urlHash, undefined, 'blob');
    await store.registerOwnedRequest('peer', 3, 'b'.repeat(64), 'blob');
    const peer = store.get('peer');
    const observed = store.get('save');
    const set = worker.storage.set;
    const writes: string[] = [];
    worker.storage.set = async (key, value) => {
      writes.push(key);
      if (writes.length <= failures) {
        throw new Error('write refused');
      }
      await set(key, value);
    };

    const mark = store.markOwnedTerminal('save', 'complete', 'blob', observed);
    if (failures === 1) {
      await expect(mark).resolves.toBe(true);
    } else {
      await expect(mark).rejects.toThrow('write refused');
      expect(worker.values[ARCHIVE_KEY]).not.toHaveProperty(['save', 'terminalState']);
    }
    expect(writes).toEqual([ARCHIVE_KEY, ARCHIVE_KEY]);
    expect(store.get('save')).toMatchObject({ downloadId: 42, terminalState: 'complete' });
    if (failures === 2) {
      await store.ready();
      expect(writes).toHaveLength(3);
    }
    const restored = new DownloadTrackingStore(worker.storage);
    await restored.ready();
    expect(restored.get('save')).toEqual(store.get('save'));
    expect(restored.get('peer')).toEqual(peer);
  });

  it.each(['direct', 'blob'] as const)(
    'does not retry a %s write without a bound archive',
    async (route) => {
      const worker = createStorage();
      const store = new DownloadTrackingStore(worker.storage);
      await store.registerOwnedRequest('other', 2, urlHash, route);
      if (route === 'direct') {
        await store.bindOwnedDownload('other', 42, 2, urlHash);
      }
      worker.failNextWrite(new Error('write refused'));
      await expect(
        store.markOwnedTerminal('other', route === 'direct' ? 'complete' : 'never-started', route)
      ).rejects.toThrow('write refused');
    }
  );

  it('rejects a stale archive observation queued behind Stop', async () => {
    const { storage } = createStorage();
    const store = new DownloadTrackingStore(storage);
    const hash = 'a'.repeat(64);
    await store.registerOwnedRequest('save', 2, hash, 'blob');
    await store.bindOwnedDownload('save', 42, 2, hash, undefined, 'blob');
    const observed = store.get('save');
    expect(observed).toBeDefined();
    const stop = store.requestOwnedCancellation('save', 2, hash, 'blob');
    const stale = store.markOwnedTerminal('save', 'interrupted', 'blob', observed);
    await expect(stop).resolves.toBe(true);
    await expect(stale).resolves.toBe(false);
    const restored = new DownloadTrackingStore(storage);
    await restored.ready();
    expect(restored.get('save')).toMatchObject({ cancellationRequested: true, downloadId: 42 });
    expect(restored.get('save')).not.toHaveProperty('terminalState');
  });

  it.each([true, false])(
    'durably retires a refused fresh archive registration with Stop=%s',
    async (stopped) => {
      const worker = createStorage();
      const first = new DownloadTrackingStore(worker.storage);
      const peerHash = 'b'.repeat(64);
      await first.registerOwnedRequest('peer', 2, peerHash, 'blob');
      await first.bindOwnedDownload('peer', 42, 2, peerHash, undefined, 'blob');
      await first.markOwnedTerminal('peer', 'complete', 'blob');
      const peer = first.get('peer');
      const pendingWrite = Promise.withResolvers<void>();
      const writeStarted = Promise.withResolvers<void>();
      const set = worker.storage.set;
      worker.storage.set = () => {
        worker.storage.set = set;
        writeStarted.resolve();
        return pendingWrite.promise;
      };
      let cancelled = false;

      const registration = first.registerOwnedRequest(
        'refused',
        1,
        urlHash,
        'blob',
        () => cancelled
      );
      const result = expect(registration).resolves.toBe('never-started');
      await writeStarted.promise;
      cancelled = stopped;
      const stop = stopped
        ? first.requestOwnedCancellation('refused', 1, urlHash, 'blob')
        : undefined;
      pendingWrite.reject(new Error('transient write failure'));

      await result;
      if (stop) {
        expect(await stop).toBe(true);
      }
      const restored = new DownloadTrackingStore(worker.storage);
      await restored.ready();
      expect(restored.get('refused')).toMatchObject({
        route: 'blob',
        ownerTabId: 1,
        urlHash,
        cancellationRequested: stopped,
        terminalState: 'never-started',
      });
      expect(restored.get('refused')?.downloadId).toBeUndefined();
      expect(restored.get('peer')).toEqual(peer);
      expect(await restored.registerOwnedRequest('refused', 1, urlHash, 'blob')).toBe('existing');
    }
  );

  it('does not acknowledge a durable archive transition if recovery storage also refuses', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    const set = worker.storage.set;
    worker.storage.set = async () => {
      throw new Error('quota exceeded');
    };

    await expect(
      store.registerOwnedRequest('refused', 1, urlHash, 'blob', () => false)
    ).rejects.toThrow('Download tracking storage write failed: quota exceeded');
    expect(store.hasLiveAllocation('refused')).toBe(false);
    expect(worker.values).toEqual({});

    worker.storage.set = set;
    await store.reload();
    const restored = new DownloadTrackingStore(worker.storage);
    await restored.ready();
    expect(restored.get('refused')).toMatchObject({
      cancellationRequested: false,
      terminalState: 'never-started',
    });
  });

  it('preserves storage contents across a read failure and retries later', async () => {
    const worker = createStorage();
    worker.values[SHARED_KEY] = {
      'request-read-failure': { downloadId: 41, cancellationRequested: false },
    };
    worker.failNextRead(new Error('storage unavailable'));
    const store = new DownloadTrackingStore(worker.storage);

    await expect(store.ready()).rejects.toThrow(
      'Download tracking storage read failed: storage unavailable'
    );
    expect(worker.values[SHARED_KEY]).toEqual({
      'request-read-failure': { downloadId: 41, cancellationRequested: false },
    });

    await store.reload();
    expect(store.get('request-read-failure')).toEqual({
      downloadId: 41,
      cancellationRequested: false,
    });
  });

  it('does not replace an unpersisted snapshot with an older reload', async () => {
    const worker = createStorage();
    const store = new DownloadTrackingStore(worker.storage);
    worker.failNextWrite(new Error('temporary write failure'));

    await expect(store.registerRequest('request-dirty')).rejects.toThrow('temporary write failure');
    await store.reload();

    expect(store.get('request-dirty')).toEqual({ cancellationRequested: false });
  });

  it('expires and removes a pre-ID cancellation marker after its bounded lifetime', async () => {
    const worker = createStorage();
    let now = 1_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await store.requestCancellation('request-expired');

    now += DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS;
    const restored = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await restored.ready();

    expect(restored.get('request-expired')).toBeUndefined();
    expect(worker.values[SHARED_KEY]).toEqual({});
  });

  it('does not apply an expired pre-ID cancellation to a late download ID', async () => {
    const worker = createStorage();
    let now = 2_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await store.requestCancellation('request-late-id');

    now += DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS;
    await expect(store.bindDownload('request-late-id', 77)).resolves.toBe(false);
    expect(store.get('request-late-id')).toEqual({
      downloadId: 77,
      cancellationRequested: false,
    });
  });

  it('keeps an active download relationship beyond the pre-ID TTL', async () => {
    const worker = createStorage();
    let now = 3_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await store.registerRequest('request-active');
    await store.bindDownload('request-active', 88);
    await store.requestCancellation('request-active');

    now += DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS * 2;
    const restored = new DownloadTrackingStore(worker.storage, undefined, () => now);
    await restored.ready();

    expect(restored.get('request-active')).toEqual({
      downloadId: 88,
      cancellationRequested: true,
      cancellationRequestedAt: 3_000,
    });
  });

  it('normalizes legacy pre-ID markers with a bounded grace timestamp', async () => {
    const worker = createStorage();
    worker.values[SHARED_KEY] = {
      'request-legacy': { cancellationRequested: true },
    };
    const now = 4_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, () => now);

    await store.ready();

    expect(store.get('request-legacy')).toEqual({
      cancellationRequested: true,
      cancellationRequestedAt: now,
    });
    expect(worker.values[SHARED_KEY]).toEqual({
      'request-legacy': { cancellationRequested: true, cancellationRequestedAt: now },
    });
  });
});

describe('DownloadTrackingStore archive persistence', () => {
  const now = () => 2_000;
  const urlHash = 'a'.repeat(64);
  const nonce = '10000000-0000-4000-8000-000000000001';
  const peerHash = 'b'.repeat(64);
  const peerNonce = '20000000-0000-4000-8000-000000000002';
  const owner: PersistedDownloadRecord = {
    route: 'blob',
    ownerTabId: 7,
    urlHash,
    archiveNonce: nonce,
    downloadId: 41,
    cancellationRequested: false,
    createdAt: 1_000,
  };
  const stoppedOwner: PersistedDownloadRecord = {
    ...owner,
    cancellationRequested: true,
    cancellationRequestedAt: now(),
  };
  const peer: PersistedDownloadRecord = {
    ...owner,
    ownerTabId: 8,
    urlHash: peerHash,
    archiveNonce: peerNonce,
    downloadId: 42,
    terminalState: 'complete',
    terminalAt: now(),
  };
  const direct: PersistedDownloadRecord = {
    route: 'direct',
    ownerTabId: 9,
    urlHash: 'c'.repeat(64),
    downloadId: 43,
    requestedFilename: 'direct.jpg',
    cancellationRequested: false,
    createdAt: 1_000,
  };
  const legacy = { cancellationRequested: false };

  const firefoxZip = {
    tabId: 7,
    frameId: 0,
    documentId: 'original-document',
    origin: 'https://x.com',
    objectUrl: 'blob:moz-extension://fixture/archive',
    createdAt: 1,
    bytes: 8192,
  };

  it('preserves a Firefox Stop through a Chromium write and restores the original owner in Firefox', async ({
    onTestFinished,
  }) => {
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const worker = createStorage();
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const firefox = new DownloadTrackingStore(worker.storage, undefined, now);
    await firefox.registerRequest('zip', firefoxZip);
    await firefox.requestCancellation('zip', firefoxZip);
    const later = () => now() + DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS + 1;

    vi.stubGlobal('__FIREFOX_EXTENSION__', false);
    const chromium = new DownloadTrackingStore(worker.storage, undefined, later);
    await chromium.registerRequest('ordinary');
    await chromium.bindDownload('ordinary', 90);
    await expect(chromium.registerRequest('zip')).rejects.toThrow('ownership');
    await chromium.remove('ordinary');
    expect(
      await chromium.registerOwnedRequest('archive', 8, urlHash, 'blob', undefined, nonce)
    ).toBe('new');
    await chromium.bindOwnedDownload('archive', 42, 8, urlHash, undefined, 'blob');
    chromium.finishOwnedAllocation('archive');

    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const restarted = new DownloadTrackingStore(worker.storage, undefined, later);
    await restarted.ready();
    expect(restarted.get('zip')).toMatchObject({ firefoxZip, cancellationRequested: true });
    expect(await restarted.bindDownload('zip', 91)).toBe(true);
    await restarted.finishBlobWithoutCompletion('zip');
    expect(restarted.get('zip')?.terminalState).toBe('settled');
    expect(worker.values[ARCHIVE_KEY]).toEqual({ archive: chromium.get('archive') });
  });

  it('preserves Firefox ownership across shared writes, archive migration and fresh reads', async () => {
    const worker = createStorage();
    const rows = {
      preparing: { firefoxZip, cancellationRequested: true, cancellationRequestedAt: 1 },
      active: { firefoxZip, downloadId: 55, cancellationRequested: false },
      complete: {
        firefoxZip,
        downloadId: 56,
        cancellationRequested: false,
        terminalState: 'complete',
        terminalAt: 5,
      },
      settled: {
        firefoxZip,
        downloadId: 57,
        cancellationRequested: true,
        terminalState: 'settled',
        terminalAt: 6,
      },
      incomplete: { firefoxZip: null, downloadId: 58, cancellationRequested: false },
    };
    worker.values[SHARED_KEY] = structuredClone({ ...rows, owner });
    const clock = () => DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS + 1_000_000;
    const store = new DownloadTrackingStore(worker.storage, undefined, clock);
    await store.ready();
    expect(worker.values[SHARED_KEY]).toEqual(rows);
    expect(worker.values[ARCHIVE_KEY]).toEqual({ owner });
    await store.registerRequest('other');
    await store.bindDownload('other', 99);
    const fresh = new DownloadTrackingStore(worker.storage, undefined, clock);
    await fresh.ready();
    await fresh.remove('other');
    expect(worker.values[SHARED_KEY]).toEqual(rows);
  });

  it('reserves both the Firefox request and native ID without adopting the request', async () => {
    const worker = createStorage();
    const active = { firefoxZip, downloadId: 55, cancellationRequested: false };
    worker.values[SHARED_KEY] = { active };
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await store.ready();
    await expect(store.registerRequest('active')).rejects.toThrow('ownership');
    await expect(store.requestCancellation('active')).rejects.toThrow('ownership');
    expect(await store.registerOwnedRequest('active', 7, urlHash)).toBe('wrong-owner');
    await store.remove('active');
    await expect(store.bindDownload('other', 55)).rejects.toThrow('ownership');
    expect(worker.values[SHARED_KEY]).toEqual({ active });
    expect(await store.registerOwnedRequest('other', 7, urlHash)).toBe('new');
    expect(await store.bindOwnedDownload('other', 55, 7, urlHash)).toBeUndefined();
    expect(store.get('other')?.downloadId).toBeUndefined();
  });

  it.each(['legacy', 'direct', 'archive'])(
    'refuses a shared Firefox ID claimed by %s',
    async (kind) => {
      const worker = createStorage();
      worker.values[SHARED_KEY] = {
        held: { firefoxZip, downloadId: 41, cancellationRequested: false },
        ...(kind === 'legacy' ? { legacy: { ...legacy, downloadId: 41 } } : {}),
        ...(kind === 'direct' ? { direct: { ...direct, downloadId: 41 } } : {}),
      };
      if (kind === 'archive') {
        worker.values[ARCHIVE_KEY] = { owner };
      }
      const before = structuredClone(worker.values);
      const store = new DownloadTrackingStore(worker.storage, undefined, now);
      await expect(store.ready()).rejects.toThrow('Conflicting native download ownership');
      expect(worker.values).toEqual(before);
    }
  );

  it('keeps pending archive Stop and peer completion across an old shared-snapshot write', async () => {
    const worker = createStorage();
    const first = new DownloadTrackingStore(worker.storage, undefined, now);
    expect(await first.registerOwnedRequest('owner', 7, urlHash, 'blob', undefined, nonce)).toBe(
      'new'
    );
    await first.bindOwnedDownload('owner', 41, 7, urlHash, undefined, 'blob');
    first.finishOwnedAllocation('owner');
    expect(await first.requestOwnedCancellation('owner', 7, urlHash, 'blob')).toBe(true);
    await first.registerOwnedRequest('peer', 8, peerHash, 'blob', undefined, peerNonce);
    await first.bindOwnedDownload('peer', 42, 8, peerHash, undefined, 'blob');
    first.finishOwnedAllocation('peer');
    await first.markOwnedTerminal('peer', 'complete', 'blob');
    const expectedArchives = { owner: first.get('owner'), peer: first.get('peer') };
    expect(worker.values[ARCHIVE_KEY]).toEqual(expectedArchives);
    expect(worker.values[SHARED_KEY] ?? {}).toEqual({});

    // A master writer replaces the shared snapshot with only records it understands.
    await worker.storage.set(SHARED_KEY, { unrelated: legacy });

    const restored = new DownloadTrackingStore(worker.storage, undefined, now);
    await restored.ready();
    expect(restored.get('owner')).toMatchObject({
      route: 'blob',
      ownerTabId: 7,
      urlHash,
      archiveNonce: nonce,
      downloadId: 41,
      cancellationRequested: true,
      cancellationRequestedAt: now(),
    });
    expect(restored.get('owner')).not.toHaveProperty('terminalState');
    expect(restored.get('peer')).toEqual(expectedArchives.peer);
    expect(restored.get('peer')).toMatchObject({ downloadId: 42, terminalState: 'complete' });
    expect(restored.get('unrelated')).toEqual(legacy);
    expect(worker.values[ARCHIVE_KEY]).toEqual(expectedArchives);
    expect(worker.values[SHARED_KEY]).toEqual({ unrelated: legacy });
  });

  it.each(['shared then archive', 'archive then shared'])(
    'preserves both updates from separately cached writers with %s',
    async (order) => {
      const worker = createStorage();
      worker.values[ARCHIVE_KEY] = {
        owner: { ...owner, requestedFilename: 'previous.zip' },
        peer,
      };
      worker.values[SHARED_KEY] = { direct };
      const archiveWriter = new DownloadTrackingStore(worker.storage, undefined, now);
      const sharedWriter = new DownloadTrackingStore(worker.storage, undefined, now);
      await Promise.all([archiveWriter.ready(), sharedWriter.ready()]);
      // Archives never use this name. A parse-time normalization is not a new archive write.
      expect(sharedWriter.get('owner')).toEqual(owner);

      if (order === 'shared then archive') {
        await sharedWriter.registerRequest('unrelated');
        expect(worker.values[ARCHIVE_KEY]).toEqual({
          owner: { ...owner, requestedFilename: 'previous.zip' },
          peer,
        });
        expect(await archiveWriter.requestOwnedCancellation('owner', 7, urlHash, 'blob')).toBe(
          true
        );
      } else {
        expect(await archiveWriter.requestOwnedCancellation('owner', 7, urlHash, 'blob')).toBe(
          true
        );
        expect(worker.values[SHARED_KEY]).toEqual({ direct });
        await sharedWriter.registerRequest('unrelated');
      }

      expect(worker.values[ARCHIVE_KEY]).toEqual({ owner: stoppedOwner, peer });
      expect(worker.values[SHARED_KEY]).toEqual({ direct, unrelated: legacy });
      const restored = new DownloadTrackingStore(worker.storage, undefined, now);
      await restored.ready();
      expect(restored.get('owner')).toEqual(stoppedOwner);
      expect(restored.get('peer')).toEqual(peer);
      expect(restored.get('direct')).toEqual(direct);
      expect(restored.get('unrelated')).toEqual(legacy);
    }
  );

  it.each([ARCHIVE_KEY, SHARED_KEY])(
    'retries migration in a fresh store after a write failure on %s',
    async (failedKey) => {
      const worker = createStorage();
      worker.values[SHARED_KEY] = { owner: stoppedOwner, peer, direct, legacy };
      worker.failNextWrite(new Error('temporary migration write failure'), failedKey);

      const first = new DownloadTrackingStore(worker.storage, undefined, now);
      await expect(first.ready()).rejects.toThrow(
        'Download tracking storage write failed: temporary migration write failure'
      );
      expect(worker.values[SHARED_KEY]).toEqual({ owner: stoppedOwner, peer, direct, legacy });
      if (failedKey === ARCHIVE_KEY) {
        expect(worker.values[ARCHIVE_KEY]).toBeUndefined();
      } else {
        expect(worker.values[ARCHIVE_KEY]).toEqual({ owner: stoppedOwner, peer });
      }

      const restored = new DownloadTrackingStore(worker.storage, undefined, now);
      await restored.ready();
      expect(restored.get('owner')).toEqual(stoppedOwner);
      expect(restored.get('peer')).toEqual(peer);
      expect(restored.get('direct')).toEqual(direct);
      expect(restored.get('legacy')).toEqual(legacy);
      expect(worker.values).toEqual({
        [ARCHIVE_KEY]: { owner: stoppedOwner, peer },
        [SHARED_KEY]: { direct, legacy },
      });
    }
  );

  it.each([false, true])(
    'migrates a distinct archive written by the previous draft with an existing peer=%s',
    async (hasPeer) => {
      const worker = createStorage();
      worker.values[ARCHIVE_KEY] = hasPeer ? { peer } : {};
      worker.values[SHARED_KEY] = { owner: stoppedOwner, direct };
      await new DownloadTrackingStore(worker.storage, undefined, now).ready();

      const restored = new DownloadTrackingStore(worker.storage, undefined, now);
      await restored.ready();
      expect(restored.get('owner')).toEqual(stoppedOwner);
      expect(restored.get('peer')).toEqual(hasPeer ? peer : undefined);
      expect(restored.get('direct')).toEqual(direct);
      expect(worker.values).toEqual({
        [ARCHIVE_KEY]: { owner: stoppedOwner, ...(hasPeer ? { peer } : {}) },
        [SHARED_KEY]: { direct },
      });
    }
  );

  it.each([false, true])(
    'retains Stop across interrupted archive copy with fresh store=%s',
    async (fresh) => {
      const worker = createStorage();
      worker.values[SHARED_KEY] = { owner, direct };
      worker.values[ARCHIVE_KEY] = { peer };
      const write = worker.storage.set;
      worker.storage.set = async (key, value) => {
        await write(key, value);
        if (key === ARCHIVE_KEY) {
          worker.storage.set = write;
          worker.values[SHARED_KEY] = { owner: stoppedOwner, direct };
        }
      };
      const store = new DownloadTrackingStore(worker.storage, undefined, now);
      await expect(store.ready()).rejects.toThrow('changed during migration');
      expect(worker.values[ARCHIVE_KEY]).toEqual({ owner, peer });
      const retry = fresh ? new DownloadTrackingStore(worker.storage, undefined, now) : store;
      await retry.ready();
      expect(retry.get('owner')).toEqual(stoppedOwner);
      expect(worker.values).toEqual({
        [ARCHIVE_KEY]: { owner: stoppedOwner, peer },
        [SHARED_KEY]: { direct },
      });
    }
  );

  it('removes the older shared copy without rewriting a dedicated Stop', async () => {
    const worker = createStorage();
    worker.values[ARCHIVE_KEY] = { owner: stoppedOwner, peer };
    worker.values[SHARED_KEY] = { owner, direct };
    const write = worker.storage.set;
    worker.storage.set = async (key, value) => {
      expect(key).toBe(SHARED_KEY);
      await write(key, value);
    };
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await store.ready();
    expect(store.get('owner')).toEqual(stoppedOwner);
    expect(worker.values[SHARED_KEY]).toEqual({ direct });
  });

  it.each([true, false])(
    'checks terminal conflicts before expiry, shared terminal=%s',
    async (shared) => {
      const worker = createStorage();
      const complete = { ...owner, terminalState: 'complete', terminalAt: now() };
      worker.values[ARCHIVE_KEY] = { owner: shared ? owner : complete };
      worker.values[SHARED_KEY] = { owner: shared ? complete : owner };
      const before = structuredClone(worker.values);
      const store = new DownloadTrackingStore(worker.storage, undefined, () => now() + 600_000);
      await expect(store.ready()).rejects.toThrow('Conflicting archive tracking records');
      expect(worker.values).toEqual(before);
    }
  );

  it.each([
    { label: 'different tab', row: { ...stoppedOwner, ownerTabId: 10 } },
    { label: 'different hash', row: { ...stoppedOwner, urlHash: 'd'.repeat(64) } },
    { label: 'different nonce', row: { ...stoppedOwner, archiveNonce: peerNonce } },
    { label: 'different creation time', row: { ...stoppedOwner, createdAt: 999 } },
    { label: 'different native ID', row: { ...stoppedOwner, downloadId: 44 } },
    {
      label: 'terminal outcome',
      row: { ...stoppedOwner, terminalState: 'complete', terminalAt: now() },
    },
    { label: 'legacy ownership', row: legacy },
    { label: 'direct ownership', row: direct },
  ])('does not mutate either snapshot when one ID has $label', async ({ row }) => {
    const worker = createStorage();
    worker.values[ARCHIVE_KEY] = { owner, peer };
    worker.values[SHARED_KEY] = { owner: row, unrelated: legacy };
    const oldValues = structuredClone(worker.values);

    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await expect(store.ready()).rejects.toThrow('Download tracking storage read failed');
    expect(worker.values).toEqual(oldValues);
    await expect(store.registerRequest('would-overwrite')).rejects.toThrow(
      'Download tracking storage read failed'
    );
    expect(worker.values).toEqual(oldValues);
  });
  it.each([true, false])(
    'does not prune another writer’s partition after expiry, archive first=%s',
    async (archiveFirst) => {
      const worker = createStorage();
      let time = now();
      worker.values[ARCHIVE_KEY] = { owner, peer };
      worker.values[SHARED_KEY] = {
        old: { ...direct, terminalState: 'complete', terminalAt: time },
      };
      const archiveWriter = new DownloadTrackingStore(worker.storage, undefined, () => time);
      const directWriter = new DownloadTrackingStore(worker.storage, undefined, () => time);
      await Promise.all([archiveWriter.ready(), directWriter.ready()]);
      time += 601_000;
      const stop = () => archiveWriter.requestOwnedCancellation('owner', 7, urlHash, 'blob');
      const register = () => directWriter.registerOwnedRequest('fresh', 10, 'd'.repeat(64));
      if (archiveFirst) {
        await stop();
        await register();
      } else {
        await register();
        await stop();
      }
      const restored = new DownloadTrackingStore(worker.storage, undefined, () => time);
      await restored.ready();
      expect(restored.get('owner')?.cancellationRequested).toBe(true);
      expect(restored.get('fresh')?.ownerTabId).toBe(10);
      expect(restored.get('old')).toBeUndefined();
      expect(restored.get('peer')).toBeUndefined();
    }
  );

  it('restores both generations at capacity without allowing a new allocation', async () => {
    const worker = createStorage();
    const existing = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        'pending-' + i,
        {
          route: 'blob',
          ownerTabId: 10,
          createdAt: now(),
          urlHash: i.toString(16).padStart(64, '0'),
          cancellationRequested: false,
        },
      ])
    );
    worker.values[ARCHIVE_KEY] = existing;
    worker.values[SHARED_KEY] = { owner: stoppedOwner };
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await store.ready();
    expect(store.get('owner')).toEqual(stoppedOwner);
    const register = () => store.registerOwnedRequest('new', 4, peerHash, 'blob');
    expect(await register()).toBe('capacity');
    await store.retireOrphanedArchives([['pending-0', store.get('pending-0')!]]);
    expect(await register()).toBe('capacity');
    await store.retireOrphanedArchives([['pending-1', store.get('pending-1')!]]);
    expect(await register()).toBe('new');
    expect(store.get('owner')).toEqual(stoppedOwner);
  });

  it.each([true, false])(
    'refuses legacy cancellation of the same native archive ID after migration=%s',
    async (migrated) => {
      const worker = createStorage();
      worker.values[ARCHIVE_KEY] = migrated ? { owner } : {};
      worker.values[SHARED_KEY] = {
        ...(!migrated ? { owner } : {}),
        other: { downloadId: 41, cancellationRequested: true },
      };
      const before = structuredClone(worker.values);
      await expect(
        new DownloadTrackingStore(worker.storage, undefined, now).ready()
      ).rejects.toThrow('Download tracking storage read failed');
      expect(worker.values).toEqual(before);
    }
  );

  it('treats a null archive partition as absent when restoring legacy owners', async () => {
    const worker = createStorage();
    worker.values[SHARED_KEY] = { owner };
    worker.values[ARCHIVE_KEY] = null;
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await store.ready();
    expect(worker.values).toEqual({ [ARCHIVE_KEY]: { owner }, [SHARED_KEY]: {} });
  });

  it('preserves both copies when the migration recheck fails and retries cleanup', async () => {
    const worker = createStorage();
    worker.values[SHARED_KEY] = { owner, direct };
    const read = worker.storage.get;
    worker.storage.get = async () => {
      throw new Error('recheck failed');
    };
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await expect(store.ready()).rejects.toThrow('storage read failed: recheck failed');
    expect(worker.values).toEqual({ [ARCHIVE_KEY]: { owner }, [SHARED_KEY]: { owner, direct } });
    worker.storage.get = read;
    await store.ready();
    expect(worker.values).toEqual({ [ARCHIVE_KEY]: { owner }, [SHARED_KEY]: { direct } });
  });

  it.each([
    { label: 'malformed marker', marker: 'invalid', otherMarker: 'other', stopped: false },
    { label: 'missing marker', marker: undefined, otherMarker: undefined, stopped: false },
    { label: 'different Stop time', marker: nonce, otherMarker: nonce, stopped: true },
  ])('rejects competing archive rows with $label', async ({ marker, otherMarker, stopped }) => {
    const worker = createStorage();
    const current = stopped ? { ...stoppedOwner, cancellationRequestedAt: now() - 1 } : owner;
    worker.values[ARCHIVE_KEY] = { owner: { ...current, archiveNonce: marker } };
    worker.values[SHARED_KEY] = { owner: { ...stoppedOwner, archiveNonce: otherMarker } };
    const before = structuredClone(worker.values);
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await expect(store.ready()).rejects.toThrow('Conflicting archive tracking records');
    expect(worker.values).toEqual(before);
  });

  it('keeps expired terminal evidence until the shared migration has settled', async () => {
    const worker = createStorage();
    const later = () => now() + 600_000;
    const completed = { ...owner, terminalState: 'complete', terminalAt: now() };
    const other = { ...peer, terminalAt: later() };
    worker.values[ARCHIVE_KEY] = { owner: completed };
    worker.values[SHARED_KEY] = { peer: other };
    const write = worker.storage.set;
    worker.storage.set = async (key, value) => {
      await write(key, value);
      if (key === ARCHIVE_KEY) {
        worker.storage.set = write;
        worker.values[SHARED_KEY] = { peer: other, owner };
      }
    };
    const first = new DownloadTrackingStore(worker.storage, undefined, later);
    await expect(first.ready()).rejects.toThrow('changed during migration');
    const retry = new DownloadTrackingStore(worker.storage, undefined, later);
    await expect(retry.ready()).rejects.toThrow('Conflicting archive tracking records');
    expect(worker.values[ARCHIVE_KEY]).toEqual({ owner: completed, peer: other });
    worker.values[SHARED_KEY] = { peer: other };
    await retry.ready();
    expect(retry.get('owner')).toBeUndefined();
    expect(worker.values).toEqual({ [ARCHIVE_KEY]: { peer: other }, [SHARED_KEY]: {} });
  });

  it('keeps an intervening legacy write and retries interrupted cleanup from storage', async () => {
    const worker = createStorage();
    worker.values[SHARED_KEY] = { owner };
    const write = worker.storage.set;
    worker.storage.set = async (key, value) => {
      await write(key, value);
      if (key === ARCHIVE_KEY) {
        worker.values[SHARED_KEY] = { owner, other: legacy };
      }
    };
    const store = new DownloadTrackingStore(worker.storage, undefined, now);
    await expect(store.ready()).rejects.toThrow('changed during migration');
    expect(worker.values[SHARED_KEY]).toEqual({ owner, other: legacy });
    await store.ready();
    expect(worker.values).toEqual({ [ARCHIVE_KEY]: { owner }, [SHARED_KEY]: { other: legacy } });
  });
});
