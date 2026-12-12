// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { setImmediate } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vite-plus/test';

import { openOwnedResponseSource } from '../../../../../tooling/experiments/zip/owned-response-source';
import {
  SeekableStoreHandoff,
  UnsettledSourceAcquisition,
} from '../../../../../tooling/experiments/zip/seekable-store';

describe('owned response source experiment', () => {
  it('preserves bytes across smaller slab views and relinquishes the body after EOF', async () => {
    const response = new Response(Uint8Array.of(1, 2, 3, 4, 5));
    const owner = new AbortController();
    const source = await openOwnedResponseSource(async () => response, owner.signal);
    const slab = new Uint8Array([77, 0, 0, 88]);
    const view = slab.subarray(1, 3);
    const received: number[] = [];
    for (let i = 0; i <= 5; i++) {
      const count = await source.readInto(view, owner.signal);
      if (count === 0) {
        break;
      }
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(view.length);
      received.push(...view.subarray(0, count));
    }
    expect(received).toEqual([1, 2, 3, 4, 5]);
    expect([slab[0], slab[3]]).toEqual([77, 88]);
    await source.release();
    await source.release();
    expect(response.body?.locked).toBe(false);
  });

  it('forwards the exact Stop reason to a pending transport after headers', async () => {
    const owner = new AbortController();
    const pulling = Promise.withResolvers<void>();
    const transportAborted = Promise.withResolvers<unknown>();
    const acquire = vi.fn(async (signal: AbortSignal) => {
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            start(controller) {
              signal.addEventListener(
                'abort',
                () => {
                  transportAborted.resolve(signal.reason);
                  controller.error(signal.reason);
                },
                { once: true }
              );
            },
            pull() {
              pulling.resolve();
            },
          },
          { highWaterMark: 0 }
        )
      );
    });
    const source = await openOwnedResponseSource(acquire, owner.signal);
    const response = await acquire.mock.results[0]?.value;
    const reason = new Error('caller stopped this response');
    const read = source.readInto(new Uint8Array(3), owner.signal);
    const rejected = expect(read).rejects.toBe(reason);
    await pulling.promise;
    owner.abort(reason);
    expect(await transportAborted.promise).toBe(reason);
    await rejected;
    await source.release();
    expect(response?.body?.locked).toBe(false);
  });

  it('waits for one underlying cancellation when released twice during a read', async () => {
    const owner = new AbortController();
    const pulling = Promise.withResolvers<void>();
    const cancelStarted = Promise.withResolvers<void>();
    const cancelFinished = Promise.withResolvers<void>();
    const cancel = vi.fn(() => {
      cancelStarted.resolve();
      return cancelFinished.promise;
    });
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulling.resolve();
        },
        cancel,
      },
      { highWaterMark: 0 }
    );
    const source = await openOwnedResponseSource(async () => new Response(body), owner.signal);
    const slab = Uint8Array.of(77);
    const read = source.readInto(slab, owner.signal).then(
      (count) => expect(count).toBe(0),
      () => undefined
    );
    await pulling.promise;
    const released = vi.fn();
    const release = Promise.all([source.release(), source.release()]).then(released);
    await cancelStarted.promise;
    await setImmediate();
    expect(released).not.toHaveBeenCalled();
    cancelFinished.resolve();
    await Promise.all([read, release]);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect([...slab]).toEqual([77]);
    expect(body.locked).toBe(false);
  });

  it('rejects a pre-aborted owner before acquisition', async () => {
    const reason = new Error('already stopped');
    const acquire = vi.fn(async () => new Response());
    await expect(openOwnedResponseSource(acquire, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(acquire).not.toHaveBeenCalled();
  });

  it('settles a body returned by a late acquisition before rejecting Stop', async () => {
    const owner = new AbortController();
    const entered = Promise.withResolvers<void>();
    const late = Promise.withResolvers<Response>();
    const cancelStarted = Promise.withResolvers<void>();
    const cancelFinished = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelStarted.resolve();
        return cancelFinished.promise;
      },
    });
    const reason = new Error('stop before the response arrives');
    const pending = openOwnedResponseSource(async () => {
      entered.resolve();
      return late.promise;
    }, owner.signal);
    const verified = expect(pending).rejects.toBe(reason);
    const settled = vi.fn();
    void pending.then(settled, settled);
    await entered.promise;
    owner.abort(reason);
    late.resolve(new Response(body));
    await cancelStarted.promise;
    await setImmediate();
    expect(settled).not.toHaveBeenCalled();
    cancelFinished.resolve();
    await verified;
    expect(body.locked).toBe(false);
  });

  it('preserves acquisition and reader failures and unlocks the failed body', async () => {
    const owner = new AbortController();
    const failure = new Error('transport failed');
    await expect(
      openOwnedResponseSource(async () => {
        throw failure;
      }, owner.signal)
    ).rejects.toBe(failure);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(failure);
      },
    });
    const source = await openOwnedResponseSource(async () => new Response(body), owner.signal);
    await expect(source.readInto(new Uint8Array(1), owner.signal)).rejects.toBe(failure);
    await source.release();
    expect(body.locked).toBe(false);
  });

  it('preserves unsettled acquisition evidence when the caller also stops', async () => {
    const owner = new AbortController();
    const failure = new UnsettledSourceAcquisition('response transport failed to settle');
    await expect(
      openOwnedResponseSource(async () => {
        owner.abort(new Error('caller stopped'));
        throw failure;
      }, owner.signal)
    ).rejects.toBe(failure);
  });

  it('settles an unsuccessful HTTP response body before rejecting acquisition', async () => {
    const owner = new AbortController();
    const cancelStarted = Promise.withResolvers<void>();
    const cancelFinished = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelStarted.resolve();
        return cancelFinished.promise;
      },
    });
    const opened = openOwnedResponseSource(
      async () => new Response(body, { status: 404 }),
      owner.signal
    );
    const rejected = expect(opened).rejects.toBeInstanceOf(TypeError);
    const settled = vi.fn();
    void opened.then(settled, settled);
    await cancelStarted.promise;
    await setImmediate();
    expect(settled).not.toHaveBeenCalled();
    cancelFinished.resolve();
    await rejected;
    expect(body.locked).toBe(false);
  });

  it('reports the same failed cancellation on duplicate release and unlocks the local reader', async () => {
    const failure = new Error('underlying cancellation failed');
    const cancel = vi.fn(async () => {
      throw failure;
    });
    const body = new ReadableStream<Uint8Array>({ cancel });
    const owner = new AbortController();
    const source = await openOwnedResponseSource(async () => new Response(body), owner.signal);
    await expect(source.release()).rejects.toBe(failure);
    await expect(source.release()).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it('rejects a partially consumed unlocked response instead of accepting its suffix', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(1));
        controller.enqueue(Uint8Array.of(2));
      },
      cancel,
    });
    const response = new Response(body);
    const prior = body.getReader();
    expect((await prior.read()).value).toEqual(Uint8Array.of(1));
    prior.releaseLock();
    expect(response.bodyUsed).toBe(true);
    expect(body.locked).toBe(false);
    await expect(
      openOwnedResponseSource(async () => response, new AbortController().signal)
    ).rejects.toBeInstanceOf(TypeError);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it('leaves a foreign active reader and its source intact on rejected acquisition', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(42));
      },
      cancel,
    });
    const response = new Response(body);
    const foreign = body.getReader();
    try {
      await expect(
        openOwnedResponseSource(async () => response, new AbortController().signal)
      ).rejects.toBeInstanceOf(UnsettledSourceAcquisition);
      expect(body.locked).toBe(true);
      expect(cancel).not.toHaveBeenCalled();
      expect((await foreign.read()).value).toEqual(Uint8Array.of(42));
    } finally {
      await foreign.cancel();
      foreign.releaseLock();
    }
  });

  it.each(['late-success', 'http-error'] as const)(
    'blocks the same archive owner after %s acquisition cleanup fails',
    async (mode) => {
      const failure = new Error('unconfirmed acquisition cleanup');
      const owner = new AbortController();
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          throw failure;
        },
      });
      const acquire = vi.fn(async () => {
        if (mode === 'late-success') {
          owner.abort(new Error('stop during acquisition'));
        }
        return new Response(body, { status: mode === 'http-error' ? 404 : 200 });
      });
      const discard = vi.fn(async () => undefined);
      const createSink = vi.fn(async () => ({
        writeAt: async () => undefined,
        seal: async () => {
          throw new Error('unexpected seal');
        },
        discard,
      }));
      const archive = new SeekableStoreHandoff(
        {
          createSink,
          consume: async () => {
            throw new Error('unexpected consumer');
          },
          checksum: () => 0,
        },
        { slabBytes: 2, maxArchiveBytes: 200, maxEntries: 1, maxDirectoryBytes: 100 }
      );
      const member = {
        id: 'a',
        name: 'a',
        maxBytes: 1,
        open: (signal: AbortSignal) => openOwnedResponseSource(acquire, signal),
      };
      await expect(archive.run([member], owner.signal)).rejects.toHaveProperty('cause', failure);
      expect(discard).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      await expect(archive.run([member], new AbortController().signal)).rejects.toThrow(
        /unsettled/u
      );
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(createSink).toHaveBeenCalledTimes(1);
    }
  );
});
