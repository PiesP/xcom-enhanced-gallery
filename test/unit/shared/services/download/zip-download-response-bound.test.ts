// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { HttpResponseSizeLimitError } from '@shared/error/http-response-size-limit-error';
import { CRC32_CHUNK_SIZE } from '@shared/external/zip/streaming-zip-writer';
import {
  downloadLiveByteBudget,
  LiveByteBudget,
  reserveBinaryResponse,
  type LiveByteLease,
} from '@shared/services/download/live-byte-budget';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const fetchOwnedArrayBufferWithRetry = vi.hoisted(() => vi.fn());

vi.mock('@shared/network/retry-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/network/retry-fetch')>()),
  fetchOwnedArrayBufferWithRetry,
}));

import type { DownloadOptions, OrchestratorItem, ZipResult } from '@shared/services/download/types';
import { downloadAsZip as assembleZip } from '@shared/services/download/zip-download';

const results: ZipResult[] = [];
async function downloadAsZip(
  items: readonly OrchestratorItem[],
  options: DownloadOptions = {}
): Promise<ZipResult> {
  const result = await assembleZip(items, options);
  results.push(result);
  return result;
}
afterEach(() => {
  for (const result of results.splice(0)) {
    result.dispose();
  }
});

describe('downloadAsZip response bounds', () => {
  beforeEach(() => {
    fetchOwnedArrayBufferWithRetry.mockReset();
    fetchOwnedArrayBufferWithRetry.mockImplementation(
      async (_url, _retry, _signal, _backoff, cap, budget) => ({
        value: new Uint8Array(Math.min(3, cap)),
        lease: budget.reserve(Math.min(3, cap)),
      })
    );
  });

  it('passes the per-entry byte budget to the network boundary', async () => {
    fetchOwnedArrayBufferWithRetry.mockResolvedValue({
      value: new Uint8Array([1, 2, 3]),
      lease: downloadLiveByteBudget.reserve(3),
    });

    await expect(
      downloadAsZip(
        [
          {
            url: 'https://pbs.twimg.com/media/valid.jpg',
            desiredName: 'valid.jpg',
          },
        ],
        { retries: 2, maxBufferedBytes: 8, maxEntryBytes: 5 }
      )
    ).resolves.toMatchObject({ filesSuccessful: 1, resourceLimitExceeded: false });

    expect(fetchOwnedArrayBufferWithRetry).toHaveBeenCalledWith(
      'https://pbs.twimg.com/media/valid.jpg',
      2,
      undefined,
      expect.any(Number),
      5,
      downloadLiveByteBudget
    );
  });

  it('returns a structured resource-limit result for an oversized network response', async () => {
    fetchOwnedArrayBufferWithRetry.mockRejectedValue(new HttpResponseSizeLimitError(5, 6));

    await expect(
      downloadAsZip(
        [
          {
            url: 'https://pbs.twimg.com/media/oversized.jpg',
            desiredName: 'oversized.jpg',
          },
        ],
        { maxBufferedBytes: 5, maxEntryBytes: 5 }
      )
    ).resolves.toMatchObject({
      filesSuccessful: 0,
      resourceLimitExceeded: true,
      failures: [{ error: expect.stringContaining('limit') }],
    });
  });

  it('reduces the next network limit to exact remaining stored-archive capacity', async () => {
    fetchOwnedArrayBufferWithRetry
      .mockResolvedValueOnce({ value: new Uint8Array(4), lease: downloadLiveByteBudget.reserve(4) })
      .mockResolvedValueOnce({
        value: new Uint8Array(2),
        lease: downloadLiveByteBudget.reserve(2),
      });

    const result = await downloadAsZip(
      [
        { url: 'https://pbs.twimg.com/media/first.jpg', desiredName: 'a' },
        { url: 'https://pbs.twimg.com/media/second.jpg', desiredName: 'b' },
      ],
      {
        concurrency: 2,
        maxBufferedBytes: 4,
        maxEntryBytes: 4,
        // EOCD 22 + two stored entries (local 30 + central 46 + 2*filename 1) + data 4 + 2.
        maxArchiveBytes: 22 + 78 + 4 + 78 + 2,
      }
    );

    expect(result).toMatchObject({ filesSuccessful: 2, resourceLimitExceeded: false });
    expect(fetchOwnedArrayBufferWithRetry.mock.calls.map((call) => call[4])).toEqual([4, 2]);
  });

  it('does not fetch another unknown response when entry overhead exhausts the archive', async () => {
    fetchOwnedArrayBufferWithRetry.mockResolvedValue({
      value: new Uint8Array(4),
      lease: downloadLiveByteBudget.reserve(4),
    });
    const getBlob = vi.fn(async () => ({
      value: new Blob([new Uint8Array(1)]),
      lease: downloadLiveByteBudget.reserve(1),
    }));

    const result = await downloadAsZip(
      [
        { url: 'https://pbs.twimg.com/media/first.jpg', desiredName: 'a' },
        { url: 'https://pbs.twimg.com/media/second.jpg', desiredName: 'b', getBlob },
      ],
      {
        concurrency: 2,
        maxBufferedBytes: 4,
        maxEntryBytes: 4,
        // Exactly one stored entry: EOCD 22 + local/central/name overhead 78 + data 4.
        maxArchiveBytes: 22 + 78 + 4,
      }
    );

    expect(fetchOwnedArrayBufferWithRetry).toHaveBeenCalledOnce();
    expect(getBlob).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      filesSuccessful: 1,
      resourceLimitExceeded: true,
      failures: [{ url: 'https://pbs.twimg.com/media/second.jpg' }],
    });
  });

  it('passes reduced remaining capacity to a lazy Blob provider before it fetches', async () => {
    fetchOwnedArrayBufferWithRetry.mockResolvedValueOnce({
      value: new Uint8Array(4),
      lease: downloadLiveByteBudget.reserve(4),
    });
    const getBlob = vi.fn(async () => ({
      value: new Blob([new Uint8Array(2)]),
      lease: downloadLiveByteBudget.reserve(2),
    }));

    const result = await downloadAsZip(
      [
        { url: 'https://pbs.twimg.com/media/first.jpg', desiredName: 'a' },
        { url: 'https://pbs.twimg.com/media/cached.jpg', desiredName: 'b', getBlob },
      ],
      {
        concurrency: 2,
        maxBufferedBytes: 4,
        maxEntryBytes: 4,
        maxArchiveBytes: 22 + 78 + 4 + 78 + 2,
      }
    );

    expect(result).toMatchObject({ filesSuccessful: 2, resourceLimitExceeded: false });
    expect(getBlob).toHaveBeenCalledWith(undefined, 2);
  });

  it('admits the exact native-Blob cap while both transport charges are still retained', async () => {
    const entryBytes = CRC32_CHUNK_SIZE + 3;
    const entryAvailable = 3 * entryBytes + CRC32_CHUNK_SIZE;
    // Two 22-byte EOCD units and two (256 + 8) metadata units for a one-byte filename.
    const overhead = 2 * (22 + 256 + 8);
    const onUsage = vi.fn<(bytes: number) => void>();
    const budget = new LiveByteBudget(undefined, onUsage);
    const competingOwner = budget.reserve(budget.limitBytes - entryAvailable - overhead);
    const blob = new Blob([new Uint8Array(entryBytes)]);
    let transport: LiveByteLease | undefined;
    const provider = vi.fn(async (_signal?: AbortSignal, cap = 0) => {
      const response = reserveBinaryResponse(budget, cap);
      expect(response.maxBytes).toBe(entryBytes);
      expect(budget.availableBytes).toBe(0);
      transport = response.lease;
      return { value: blob, lease: transport.fork() };
    });
    const item = {
      url: 'https://pbs.twimg.com/media/photo.jpg',
      desiredName: 'a',
      expectedSizeBytes: entryBytes,
    };

    try {
      const ordinary = await downloadAsZip([{ ...item, getBlob: provider }], {
        liveBudget: budget,
      });
      expect(ordinary).toMatchObject({ filesSuccessful: 0, resourceLimitExceeded: true });
      expect(provider).not.toHaveBeenCalled();
      ordinary.dispose();

      const admitted = await downloadAsZip(
        [{ ...item, getBlob: provider, nativeBlobProvider: true }],
        { liveBudget: budget }
      );
      expect(admitted).toMatchObject({ filesSuccessful: 1, resourceLimitExceeded: false });
      expect(provider).toHaveBeenCalledWith(undefined, entryBytes);
      expect(onUsage.mock.calls.every(([bytes]) => bytes <= budget.limitBytes)).toBe(true);
      expect(fetchOwnedArrayBufferWithRetry).not.toHaveBeenCalled();
      admitted.dispose();
      expect(budget.usedBytes).toBe(competingOwner.bytes + 2 * entryBytes);
    } finally {
      transport?.release();
      competingOwner.release();
    }
    expect(budget.usedBytes).toBe(0);
  });

  it('keeps a custom reader and URL fallback on their permitted paths', async () => {
    const budget = new LiveByteBudget(800);
    const customRead = vi.fn(async () => new Uint8Array([3]).buffer);
    const value = new Blob(['x']);
    Object.defineProperty(value, 'arrayBuffer', { value: customRead });
    const getBlob = vi.fn(async () => ({ value, lease: budget.reserve(1) }));
    const item = { url: 'https://pbs.twimg.com/media/photo.jpg', desiredName: 'a' };

    const generic = await downloadAsZip([{ ...item, getBlob }], { liveBudget: budget });
    expect(generic.filesSuccessful).toBe(1);
    expect(getBlob).toHaveBeenCalledWith(undefined, 57);
    expect(customRead).toHaveBeenCalledOnce();
    generic.dispose();

    const unexpected = await downloadAsZip([{ ...item, getBlob, nativeBlobProvider: true }], {
      liveBudget: budget,
    });
    expect(unexpected).toMatchObject({
      filesSuccessful: 0,
      failures: [
        { error: expect.stringContaining('Native ZIP Blob provider returned a custom Blob') },
      ],
    });
    expect(customRead).toHaveBeenCalledOnce();
    expect(fetchOwnedArrayBufferWithRetry).not.toHaveBeenCalled();
    unexpected.dispose();
    expect(budget.usedBytes).toBe(0);

    const fallback = await downloadAsZip(
      [{ ...item, getBlob: () => null, nativeBlobProvider: true }],
      { liveBudget: budget }
    );
    expect(fallback.filesSuccessful).toBe(1);
    expect(fetchOwnedArrayBufferWithRetry.mock.calls[0]?.[4]).toBe(57);
    fallback.dispose();

    const direct = await downloadAsZip([{ ...item, nativeBlobProvider: true }], {
      liveBudget: budget,
    });
    expect(direct.filesSuccessful).toBe(1);
    expect(fetchOwnedArrayBufferWithRetry.mock.calls[1]?.[4]).toBe(76);
    direct.dispose();
    expect(budget.usedBytes).toBe(0);
  });
});
