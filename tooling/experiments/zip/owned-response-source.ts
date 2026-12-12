// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { type Source, UnsettledSourceAcquisition } from './seekable-store.ts';

async function settleAcquisition(release: () => Promise<void> | undefined) {
  try {
    await release();
  } catch (cause) {
    throw new UnsettledSourceAcquisition('Response acquisition cleanup failed', { cause });
  }
}

/** The experiment's caller admits the request and supplies a fresh, unlocked body. */
export async function openOwnedResponseSource(
  acquire: (signal: AbortSignal) => Promise<Response>,
  owner: AbortSignal
): Promise<Source> {
  owner.throwIfAborted();
  let response: Response;
  try {
    response = await acquire(owner);
  } catch (error) {
    if (error instanceof UnsettledSourceAcquisition) {
      throw error;
    }
    owner.throwIfAborted();
    throw error;
  }
  const body = response.body;
  if (body?.locked) {
    throw new UnsettledSourceAcquisition('Response body is already owned');
  }
  if (!response.ok || !body || response.bodyUsed) {
    await settleAcquisition(() => body?.cancel(owner.reason));
    owner.throwIfAborted();
    throw new TypeError('Expected a successful response with a fresh body');
  }

  const reader = body.getReader();
  const streamEnd = reader.closed.then(
    () => ({ status: 'closed' as const }),
    (error: unknown) => ({ status: 'errored' as const, error })
  );
  let terminal: Promise<void> | undefined;
  let chunk: Uint8Array | undefined;
  let offset = 0;
  let reading = false;
  let ended = false;

  const finish = (cancel: boolean, reason?: unknown) => {
    terminal ??= Promise.resolve().then(async () => {
      chunk = undefined;
      try {
        if (cancel) {
          try {
            await reader.cancel(reason);
          } catch (error) {
            // Cancelling an already errored stream rethrows its terminal error.
            // A failure of the underlying cancel operation has a closed stream
            // and must be reported to the archive owner.
            const end = await streamEnd;
            if (end.status !== 'errored' || end.error !== error) {
              throw error;
            }
          }
        }
      } finally {
        owner.removeEventListener('abort', abort);
        reader.releaseLock();
      }
    });
    return terminal;
  };
  const abort = () => {
    // release() awaits this same operation and surfaces any cleanup failure.
    void finish(true, owner.reason).catch(() => {});
  };
  owner.addEventListener('abort', abort, { once: true });
  if (owner.aborted) {
    await settleAcquisition(() => finish(true, owner.reason));
    owner.throwIfAborted();
  }

  return {
    async readInto(view, signal) {
      if (signal !== owner) {
        throw new TypeError('Response body owner changed');
      }
      owner.throwIfAborted();
      if (ended) {
        return 0;
      }
      if (terminal || reading || view.byteLength === 0) {
        throw new TypeError('Response body cannot accept this read');
      }
      reading = true;
      try {
        while (!chunk || offset === chunk.byteLength) {
          const next = await reader.read();
          owner.throwIfAborted();
          if (terminal) {
            throw new TypeError('Response body released during read');
          }
          if (next.done) {
            ended = true;
            await finish(false);
            return 0;
          }
          chunk = next.value;
          offset = 0;
        }
        const count = Math.min(view.byteLength, chunk.byteLength - offset);
        view.set(chunk.subarray(offset, offset + count));
        offset += count;
        if (offset === chunk.byteLength) {
          chunk = undefined;
        }
        return count;
      } catch (error) {
        owner.throwIfAborted();
        throw error;
      } finally {
        reading = false;
      }
    },
    release() {
      return finish(!ended, owner.reason);
    },
  };
}
