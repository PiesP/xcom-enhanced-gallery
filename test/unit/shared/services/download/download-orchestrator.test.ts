import { BLOB_URL_REVOKE_DELAY_MS, DOWNLOAD_TIMEOUT_MS } from '@constants/performance';
import type {
  DownloadArchiveCapabilityRequestMessage,
  DownloadBlobStatusRequestMessage,
  DownloadBlobUrlRequestMessage,
} from '@extension/extension-message-types';
import {
  ArchiveConfirmationPending,
  type ArchiveTerminal,
} from '@shared/error/archive-confirmation';
import { MV3DownloadAdapter } from '@platform/mv3-download-adapters';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { HttpRequestDetails, HttpRequestResponse } from '@platform/types';
import { markDomImageOriginalProbeLimit } from '@shared/services/media-extraction/extractors/dom-image-original';

const state = vi.hoisted(() => ({
  downloadBlob: vi.fn(),
  archiveAdmission: vi.fn(),
  headRequest: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('@platform/index', () => ({
  getHttpRequestAdapter: () => ({ request: state.headRequest }),
  getDownloadAdapter: () => ({
    download: vi.fn(),
    downloadBlob: state.downloadBlob,
    archiveAdmission: state.archiveAdmission,
    needsBlobFallback: () => false,
  }),
}));

vi.mock('@platform/chrome-runtime', () => ({
  browserApi: { runtime: { sendMessage: state.sendMessage } },
}));

import { DownloadOrchestrator } from '@shared/services/download/download-orchestrator';
import { HttpRequestError } from '@shared/services/http-request-service';
import {
  downloadLiveByteBudget,
  LiveByteBudget,
  type OwnedBlob,
} from '@shared/services/download/live-byte-budget';
import type { MediaInfo } from '@shared/types/media.types';
import { verifyStoredZip } from '../../../../../validation/windows/download-memory.ts';

const inputOwners: OwnedBlob[] = [];
function ownedBlob(value: Blob, budget = downloadLiveByteBudget): OwnedBlob {
  const owner = { value, lease: budget.reserve(value.size) };
  inputOwners.push(owner);
  return owner;
}
afterEach(() => {
  for (const owner of inputOwners.splice(0)) {
    owner.lease.release();
  }
});

describe('DownloadOrchestrator bulk resource limits', () => {
  beforeEach(() => {
    state.headRequest.mockReset();
    state.downloadBlob
      .mockReset()
      .mockImplementation(async (_blob, _filename, _signal, released) => {
        released?.();
      });
  });

  it('resolves a deferred JPEG before ZIP filename planning and preserves both owner entries', async () => {
    const original = 'https://pbs.twimg.com/media/SHARED?format=webp&name=orig';
    const deferred = (id: string, tweetId: string, ordinal: number): MediaInfo =>
      markDomImageOriginalProbeLimit(
        {
          id,
          tweetId,
          tweetUsername: 'shinchilla_',
          attachmentOrdinal: ordinal,
          type: 'image',
          url: 'https://pbs.twimg.com/media/SHARED?format=webp&name=small',
          originalUrl: original,
          downloadSource: { url: original, quality: 'cdn-original', provenance: 'dom' },
        },
        original
      );
    state.headRequest.mockImplementation((details: HttpRequestDetails) => {
      const isWebp = new URL(details.url).searchParams.get('format') === 'webp';
      const response: HttpRequestResponse = {
        finalUrl: details.url,
        readyState: 4,
        status: isWebp ? 404 : 200,
        statusText: '',
        responseHeaders: `Content-Type: ${isWebp ? 'text/html' : 'image/jpeg'}`,
        response: '',
        responseText: '',
        readable: true,
      };
      queueMicrotask(() => details.onload?.(response));
      return { abort: vi.fn() };
    });
    let saved: Buffer | undefined;
    state.downloadBlob.mockImplementation(async (blob: Blob, _name, _signal, released) => {
      saved = Buffer.from(await blob.arrayBuffer());
      released?.();
    });
    const provider = vi.fn(async (item: MediaInfo) =>
      ownedBlob(new Blob([`bytes-${item.tweetId}`]))
    );
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const result = await orchestrator.downloadBulk(
      [deferred('B', '222', 0), deferred('A', '111', 19)],
      { mediaBlobProvider: provider, retries: 0 }
    );
    expect(result).toMatchObject({ success: true, filesSuccessful: 2, filesProcessed: 2 });
    expect(state.headRequest).toHaveBeenCalledTimes(2);
    expect(
      provider.mock.calls.map(([item]) => [item.id, item.tweetId, item.attachmentOrdinal])
    ).toEqual([
      ['B', '222', 0],
      ['A', '111', 19],
    ]);
    verifyStoredZip(saved!, [
      { filename: 'shinchilla__222_0.jpg', bytes: Buffer.from('bytes-222') },
      { filename: 'shinchilla__111_19.jpg', bytes: Buffer.from('bytes-111') },
    ]);
    orchestrator.destroy();
  });

  it('retries only a twentieth unresolved original into a collision-safe JPEG supplementary ZIP', async () => {
    const source = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    const saved = Array.from({ length: 19 }, (_, index): MediaInfo => {
      const url = `https://pbs.twimg.com/media/SAVED${index}.jpg?name=orig`;
      return {
        id: `saved-${index}`,
        type: 'image',
        url,
        tweetId: '222',
        tweetUsername: 'author',
        attachmentOrdinal: index,
        ...(index === 18 ? { filename: 'author_222_19.webp' } : {}),
        downloadSource: { url, quality: 'cdn-original', provenance: 'api' },
      };
    });
    const deferred = markDomImageOriginalProbeLimit(
      {
        id: 'late',
        type: 'image',
        url: 'https://pbs.twimg.com/media/LATE?format=webp&name=small',
        originalUrl: source,
        tweetId: '222',
        tweetUsername: 'author',
        attachmentOrdinal: 19,
        downloadSource: { url: source, quality: 'cdn-original', provenance: 'dom' },
      },
      source
    );
    let phase: 'failed' | 'recovered' = 'failed';
    state.headRequest.mockImplementation((details: HttpRequestDetails) => {
      const format = new URL(details.url).searchParams.get('format');
      const status = phase === 'failed' ? 403 : format === 'webp' ? 404 : 200;
      const response: HttpRequestResponse = {
        finalUrl: details.url,
        readyState: 4,
        status,
        statusText: '',
        responseHeaders: `Content-Type: ${status === 200 ? 'image/jpeg' : 'text/html'}`,
        response: '',
        responseText: '',
        readable: true,
      };
      queueMicrotask(() => details.onload?.(response));
      return { abort: vi.fn() };
    });
    const savedZips: Buffer[] = [];
    state.downloadBlob.mockImplementation(async (blob: Blob, _name, _signal, released) => {
      savedZips.push(Buffer.from(await blob.arrayBuffer()));
      released?.();
    });
    const cache = new Map(
      saved.map((item, index) => [item.url, ownedBlob(new Blob([`saved-${index}`]))] as const)
    );
    const provider = vi.fn(async () => ownedBlob(new Blob(['late-jpeg'])));
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const first = await orchestrator.downloadBulk([...saved, deferred], {
      cachedBlobs: cache,
      mediaBlobProvider: provider,
      retries: 0,
    });
    expect(first).toMatchObject({
      success: true,
      status: 'partial',
      filesSuccessful: 19,
      filesProcessed: 20,
      sourceUnavailable: true,
    });
    expect(first.successfulFilenames).toHaveLength(19);
    expect(first.failedEntries).toEqual([
      expect.objectContaining({ index: 19, url: '', filename: 'author_222_19-1.jpg' }),
    ]);
    verifyStoredZip(
      savedZips[0]!,
      saved.map((_, index) => ({
        filename: index === 18 ? 'author_222_19.webp' : `author_222_${index}.jpg`,
        bytes: Buffer.from(`saved-${index}`),
      }))
    );
    phase = 'recovered';
    const second = await orchestrator.downloadFailedEntries(
      [{ index: 19, media: deferred, unresolvedOriginal: true }],
      first.filename!,
      1,
      {
        mediaBlobProvider: provider,
        reservedZipFilenames: first.successfulFilenames ?? [],
        retries: 0,
      }
    );
    expect(second).toMatchObject({ success: true, filesSuccessful: 1, filesProcessed: 1 });
    expect(second.filename).toContain('-missing');
    expect(second.successfulFilenames).toHaveLength(1);
    expect(second.successfulFilenames?.[0]).toMatch(/^author_222_19.*\.jpg$/u);
    expect(second.successfulFilenames?.[0]).not.toBe('author_222_19.jpg');
    expect(state.headRequest).toHaveBeenCalledTimes(3);
    expect(provider).toHaveBeenCalledOnce();
    verifyStoredZip(savedZips[1]!, [
      { filename: second.successfulFilenames![0]!, bytes: Buffer.from('late-jpeg') },
    ]);
    orchestrator.destroy();
  });

  it('keeps a frozen failed-entry name when an earlier unresolved entry resolves to the same stem', async () => {
    const original = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    const late = markDomImageOriginalProbeLimit(
      {
        id: 'late',
        type: 'image',
        url: 'https://pbs.twimg.com/media/LATE?format=webp&name=small',
        originalUrl: original,
        tweetId: '222',
        tweetUsername: 'author',
        attachmentOrdinal: 19,
        downloadSource: { url: original, quality: 'cdn-original', provenance: 'dom' },
      },
      original
    );
    const fixedUrl = 'https://pbs.twimg.com/media/FIXED.jpg?name=orig';
    const fixed: MediaInfo = { id: 'fixed', type: 'image', url: fixedUrl };
    state.headRequest.mockImplementation((details: HttpRequestDetails) => {
      const isWebp = new URL(details.url).searchParams.get('format') === 'webp';
      queueMicrotask(() =>
        details.onload?.({
          finalUrl: details.url,
          readyState: 4,
          status: isWebp ? 404 : 200,
          statusText: '',
          responseHeaders: `Content-Type: ${isWebp ? 'text/html' : 'image/jpeg'}`,
          response: '',
          responseText: '',
          readable: true,
        })
      );
      return { abort: vi.fn() };
    });
    let saved: Buffer | undefined;
    state.downloadBlob.mockImplementation(async (blob: Blob, _name, _signal, released) => {
      saved = Buffer.from(await blob.arrayBuffer());
      released?.();
    });
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const result = await orchestrator.downloadFailedEntries(
      [
        { index: 19, media: late, unresolvedOriginal: true },
        { index: 20, media: fixed, url: fixedUrl, filename: 'author_222_19.jpg' },
      ],
      'gallery.zip',
      1,
      {
        cachedBlobs: new Map([[fixedUrl, ownedBlob(new Blob(['fixed-bytes']))]]),
        mediaBlobProvider: vi.fn(async () => ownedBlob(new Blob(['late-bytes']))),
        retries: 0,
      }
    );
    expect(result).toMatchObject({ success: true, filesSuccessful: 2 });
    expect(result.successfulFilenames).toContain('author_222_19.jpg');
    const lateName = result.successfulFilenames?.find((name) => name !== 'author_222_19.jpg');
    expect(lateName).toMatch(/^author_222_19.*\.jpg$/u);
    verifyStoredZip(saved!, [
      { filename: lateName!, bytes: Buffer.from('late-bytes') },
      { filename: 'author_222_19.jpg', bytes: Buffer.from('fixed-bytes') },
    ]);
    orchestrator.destroy();
  });

  it('does not invoke a provider, fetch a substitute, or save a ZIP for unverified original photos', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const provider = vi.fn();
    const fetch = vi.spyOn(globalThis, 'fetch');
    const result = await orchestrator.downloadBulk(
      [
        {
          id: '222_dom_0',
          type: 'image',
          url: 'https://pbs.twimg.com/media/photo.jpg?name=small&name=large',
          downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
        },
      ],
      { mediaBlobProvider: provider }
    );
    expect(result).toMatchObject({
      success: false,
      code: 'SOURCE_UNAVAILABLE',
      filesSuccessful: 0,
      filesProcessed: 1,
    });
    expect(provider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.downloadBlob).not.toHaveBeenCalled();
    expect(downloadLiveByteBudget.usedBytes).toBe(0);
    fetch.mockRestore();
    orchestrator.destroy();
  });

  it.each([
    ['accepted', 'SOURCE_UNAVAILABLE'],
    ['rejected', 'ALL_FAILED'],
    ['cancelled', 'CANCELLED'],
  ] as const)(
    'reports an excluded unverified original when the prepared ZIP save is %s',
    async (save, code) => {
      const orchestrator = new DownloadOrchestrator();
      orchestrator.initialize();
      const controller = new AbortController();
      const safeUrl = 'https://pbs.twimg.com/media/verified.jpg?name=orig';
      if (save !== 'accepted') {
        state.downloadBlob.mockImplementationOnce(async (_blob, _filename, _signal, released) => {
          released?.();
          if (save === 'cancelled') {
            controller.abort();
          }
          throw new Error('ZIP save rejected');
        });
      }
      const result = await orchestrator.downloadBulk(
        [
          {
            id: '222_dom_0',
            type: 'image',
            url: 'https://pbs.twimg.com/media/photo.jpg?name=small&name=large',
            downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
          },
          {
            id: '222_dom_1',
            type: 'image',
            url: safeUrl,
            downloadSource: { url: safeUrl, quality: 'cdn-original', provenance: 'dom' },
          },
        ],
        {
          cachedBlobs: new Map([[safeUrl, ownedBlob(new Blob(['verified original bytes']))]]),
          signal: controller.signal,
        }
      );
      const handedOff = save === 'accepted';
      expect(result).toMatchObject({
        success: handedOff,
        status: handedOff ? 'partial' : 'error',
        code,
        sourceUnavailable: true,
        filesSuccessful: 1,
        filesProcessed: 2,
        failures: [{ url: '', error: expect.stringContaining('original image') }],
        failedEntries: [{ index: 0, url: '' }],
      });
      expect(result).not.toHaveProperty('saveAttempted');
      if (!handedOff) {
        expect(result).not.toHaveProperty('successfulFilenames');
      }
      expect(state.downloadBlob).toHaveBeenCalledOnce();
      orchestrator.destroy();
    }
  );

  it('makes a failed-only ZIP with the original assigned name and no success refetch', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo[] = ['first', 'missing', 'last'].map((id) => ({
      id,
      type: 'image',
      url: `https://pbs.twimg.com/media/${id}.jpg?name=orig`,
      filename: 'same.jpg',
    }));
    const saved: Array<{ filename: string; bytes: Buffer }> = [];
    state.downloadBlob.mockImplementation(
      async (blob: Blob, filename: string, _signal, released) => {
        saved.push({ filename, bytes: Buffer.from(await blob.arrayBuffer()) });
        released?.();
      }
    );
    const provider = Object.assign(
      vi
        .fn()
        .mockRejectedValueOnce(new HttpRequestError(503, true, 'http'))
        .mockRejectedValueOnce(new HttpRequestError(503, true, 'http'))
        .mockRejectedValueOnce(new HttpRequestError(503, true, 'http'))
        .mockImplementationOnce(async () => ownedBlob(new Blob(['recovered']))),
      { supports: (item: MediaInfo) => item.id === 'missing' }
    );
    const cachedBlobs = new Map([
      [media[0]!.url, ownedBlob(new Blob(['first']))],
      [media[2]!.url, ownedBlob(new Blob(['last']))],
    ]);
    const first = await orchestrator.downloadBulk(media, {
      zipFilename: 'gallery.zip',
      cachedBlobs,
      mediaBlobProvider: provider,
      retries: 0,
    });
    expect(first).toMatchObject({ success: true, status: 'partial', filesSuccessful: 2 });
    expect(first.failedEntries).toEqual([
      {
        index: 1,
        url: media[1]!.url,
        filename: 'same-1.jpg',
        error: 'HTTP:503',
      },
    ]);
    expect(
      verifyStoredZip(saved[0]!.bytes, [
        { filename: 'same.jpg', bytes: Buffer.from('first') },
        { filename: 'same-2.jpg', bytes: Buffer.from('last') },
      ]).entryOrder
    ).toEqual(['same.jpg', 'same-2.jpg']);

    const entries = [{ index: 1, media: media[1]!, url: media[1]!.url, filename: 'same-1.jpg' }];
    for (const attempt of [1, 2]) {
      const failed = await orchestrator.downloadFailedEntries(entries, first.filename!, attempt, {
        mediaBlobProvider: provider,
        retries: 0,
      });
      expect(failed).toMatchObject({
        success: false,
        status: 'error',
        saveAttempted: false,
        filesProcessed: 1,
        filesSuccessful: 0,
        failedEntries: [
          { index: 0, url: media[1]!.url, filename: 'same-1.jpg', error: 'HTTP:503' },
        ],
      });
      expect(state.downloadBlob).toHaveBeenCalledOnce();
    }

    const recovered = await orchestrator.downloadFailedEntries(
      [{ index: 1, media: media[1]!, url: media[1]!.url, filename: 'same-1.jpg' }],
      first.filename!,
      3,
      { mediaBlobProvider: provider, retries: 0 }
    );
    expect(recovered).toMatchObject({
      success: true,
      status: 'success',
      filename: 'gallery-missing-3.zip',
      filesSuccessful: 1,
    });
    expect(saved[1]!.filename).toBe('gallery-missing-3.zip');
    expect(
      verifyStoredZip(saved[1]!.bytes, [
        { filename: 'same-1.jpg', bytes: Buffer.from('recovered') },
      ]).entryOrder
    ).toEqual(['same-1.jpg']);
    expect(provider).toHaveBeenCalledTimes(4);
    expect(state.downloadBlob).toHaveBeenCalledTimes(2);
    provider.mockImplementationOnce(async () => ownedBlob(new Blob(['recovered again'])));
    const repeated = await orchestrator.downloadFailedEntries(
      [{ index: 1, media: media[1]!, url: media[1]!.url, filename: 'same-1.jpg' }],
      first.filename!,
      2,
      { mediaBlobProvider: provider, retries: 0 }
    );
    expect(repeated.filename).toBe('gallery-missing-2.zip');
    expect(
      verifyStoredZip(saved[2]!.bytes, [
        { filename: 'same-1.jpg', bytes: Buffer.from('recovered again') },
      ]).entryOrder
    ).toEqual(['same-1.jpg']);
    orchestrator.destroy();
  });

  it('retains long generated identity through ZIP collision, failure, and recovery', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo[] = ['first', 'missing'].map((id) => ({
      id: 'photo_media_0',
      type: 'image',
      url: `https://pbs.twimg.com/media/${id}.jpg?name=orig`,
      tweetUsername: 'a'.repeat(260),
      tweetId: '123456789',
    }));
    const saved: Array<{ filename: string; bytes: Buffer }> = [];
    state.downloadBlob.mockImplementation(
      async (blob: Blob, filename: string, _signal, released) => {
        saved.push({ filename, bytes: Buffer.from(await blob.arrayBuffer()) });
        released?.();
      }
    );
    const provider = Object.assign(
      vi
        .fn()
        .mockRejectedValueOnce(new HttpRequestError(503, true, 'http'))
        .mockImplementationOnce(async () => ownedBlob(new Blob(['recovered']))),
      { supports: (item: MediaInfo) => item.url === media[1]!.url }
    );
    const first = await orchestrator.downloadBulk(media, {
      zipFilename: `${'z'.repeat(250)}.zip`,
      cachedBlobs: new Map([[media[0]!.url, ownedBlob(new Blob(['first']))]]),
      mediaBlobProvider: provider,
      retries: 0,
    });
    expect(first).toMatchObject({ success: true, status: 'partial', filesSuccessful: 1 });
    const assigned = first.failedEntries?.[0]?.filename;
    expect(assigned).toBe(`${'a'.repeat(237)}_123456789_1-1.jpg`);
    expect(assigned).toHaveLength(255);
    expect(
      verifyStoredZip(saved[0]!.bytes, [
        {
          filename: `${'a'.repeat(239)}_123456789_1.jpg`,
          bytes: Buffer.from('first'),
        },
      ]).entryOrder
    ).toHaveLength(1);

    const recovered = await orchestrator.downloadFailedEntries(
      [{ index: 1, media: media[1]!, url: media[1]!.url, filename: assigned! }],
      first.filename!,
      2,
      { mediaBlobProvider: provider, retries: 0 }
    );
    expect(recovered).toMatchObject({ success: true, status: 'success' });
    expect(recovered.filename).toHaveLength(255);
    expect(recovered.filename?.endsWith('-missing-2.zip')).toBe(true);
    expect(
      verifyStoredZip(saved[1]!.bytes, [
        {
          filename: assigned!,
          bytes: Buffer.from('recovered'),
        },
      ]).entryOrder
    ).toEqual([assigned]);
    orchestrator.destroy();
  });

  it('allocates extension-independent names around an existing numeric suffix', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const names = ['Alpha.JPG', 'alpha-1.png', 'alpha.foo-bar', 'ALPHA.JPG', 'alpha.png'];
    const media: MediaInfo[] = names.map((filename, index) => ({
      id: `${index}`,
      type: 'image',
      url: `https://pbs.twimg.com/media/${index}.${filename.split('.').pop()!.toLowerCase()}`,
      filename,
    }));
    let saved: Buffer | undefined;
    state.downloadBlob.mockImplementation(async (blob: Blob, _filename, _signal, released) => {
      saved = Buffer.from(await blob.arrayBuffer());
      released?.();
    });
    const result = await orchestrator.downloadBulk(media, {
      cachedBlobs: new Map(media.map((item) => [item.url, ownedBlob(new Blob([item.id]))])),
    });
    expect(result).toMatchObject({ success: true, filesSuccessful: 5 });
    const entries = verifyStoredZip(saved!, [
      { filename: 'Alpha.JPG', bytes: Buffer.from('0') },
      { filename: 'alpha-1.png', bytes: Buffer.from('1') },
      { filename: 'alpha-2.foo-bar', bytes: Buffer.from('2') },
      { filename: 'ALPHA-3.JPG', bytes: Buffer.from('3') },
      { filename: 'alpha-4.png', bytes: Buffer.from('4') },
    ]).entryOrder;
    expect(entries).toEqual([
      'Alpha.JPG',
      'alpha-1.png',
      'alpha-2.foo-bar',
      'ALPHA-3.JPG',
      'alpha-4.png',
    ]);
    expect(new Set(entries.map((name) => name.replace(/\.[^.]+$/, '').toLowerCase())).size).toBe(5);
    orchestrator.destroy();
  });

  it('keeps collision counters distinct when their digit width grows at the length limit', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo[] = Array.from({ length: 11 }, (_, index) => ({
      id: String(index),
      type: 'image',
      url: `https://pbs.twimg.com/media/counter-${index}.jpg`,
      filename: `${'a'.repeat(251)}.jpg`,
    }));
    let saved: Buffer | undefined;
    state.downloadBlob.mockImplementation(async (blob: Blob, _filename, _signal, released) => {
      saved = Buffer.from(await blob.arrayBuffer());
      released?.();
    });
    const result = await orchestrator.downloadBulk(media, {
      concurrency: 1,
      cachedBlobs: new Map(
        media.map((item, index) => [item.url, ownedBlob(new Blob([`content-${index}`]))])
      ),
    });
    expect(result).toMatchObject({ success: true, filesSuccessful: 11 });
    const expectedNames = [
      `${'a'.repeat(251)}.jpg`,
      `${'a'.repeat(249)}-1.jpg`,
      `${'a'.repeat(249)}-2.jpg`,
      `${'a'.repeat(249)}-3.jpg`,
      `${'a'.repeat(249)}-4.jpg`,
      `${'a'.repeat(249)}-5.jpg`,
      `${'a'.repeat(249)}-6.jpg`,
      `${'a'.repeat(249)}-7.jpg`,
      `${'a'.repeat(249)}-8.jpg`,
      `${'a'.repeat(249)}-9.jpg`,
      `${'a'.repeat(248)}-10.jpg`,
    ];
    const entries = verifyStoredZip(
      saved!,
      expectedNames.map((filename, index) => ({
        filename,
        bytes: Buffer.from(`content-${index}`),
      }))
    ).entryOrder;
    expect(new Set(entries.map((name) => name.replace(/\.[^.]+$/, '').toLowerCase())).size).toBe(
      11
    );
    orchestrator.destroy();
  });

  it('rejects a collision whose generated identity cannot retain any counter', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo[] = ['first', 'second'].map((id) => ({
      id,
      type: 'image',
      url: `https://pbs.twimg.com/media/${id}.jpg`,
      tweetUsername: 'alice',
      tweetId: '1'.repeat(247),
      attachmentOrdinal: 0,
    }));
    const result = await orchestrator.downloadBulk(media, {
      cachedBlobs: new Map(
        media.map((item, index) => [item.url, ownedBlob(new Blob([String(index)]))])
      ),
    });
    expect(result).toMatchObject({ success: false, status: 'error', filesProcessed: 2 });
    expect(result.error).toMatch(/identity leaves no room/);
    expect(state.downloadBlob).not.toHaveBeenCalled();
    orchestrator.destroy();
  });

  it('rejects legacy recovery entries with conflicting extensionless assigned names', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo[] = ['jpg', 'png'].map((extension) => ({
      id: extension,
      type: 'image',
      url: `https://pbs.twimg.com/media/same.${extension}`,
    }));
    const result = await orchestrator.downloadFailedEntries(
      media.map((item, index) => ({
        index,
        media: item,
        url: item.url,
        filename: `same.${index === 0 ? 'jpg' : 'png'}`,
      })),
      'gallery.zip',
      1
    );
    expect(result).toMatchObject({
      success: false,
      status: 'error',
      filesProcessed: 0,
      error: 'Failed entries have conflicting assigned filenames',
    });
    expect(state.downloadBlob).not.toHaveBeenCalled();
    orchestrator.destroy();
  });

  it('does not recover a changed or unverified source identity', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const media: MediaInfo = {
      id: 'missing',
      type: 'image',
      url: 'https://pbs.twimg.com/media/missing.jpg?name=small',
      downloadSource: {
        url: '',
        quality: 'unverified-original',
        provenance: 'dom',
      },
    };
    const provider = vi.fn();
    const result = await orchestrator.downloadFailedEntries(
      [{ index: 0, media, url: media.url, filename: 'missing.jpg' }],
      'gallery.zip',
      1,
      { mediaBlobProvider: provider }
    );
    expect(result).toMatchObject({ success: false, code: 'EMPTY_INPUT' });
    expect(provider).not.toHaveBeenCalled();
    expect(state.downloadBlob).not.toHaveBeenCalled();
    orchestrator.destroy();
  });

  it.each([403, 404])(
    'reports HTTP %i rejection of a verified original separately from source verification',
    async (status) => {
      const orchestrator = new DownloadOrchestrator();
      orchestrator.initialize();
      const deniedUrl = 'https://pbs.twimg.com/media/denied.jpg?name=orig';
      const acceptedUrl = 'https://pbs.twimg.com/media/accepted.jpg?name=orig';
      const denied = {
        id: 'denied',
        type: 'image' as const,
        url: deniedUrl,
        downloadSource: {
          url: deniedUrl,
          quality: 'cdn-original' as const,
          provenance: 'dom' as const,
        },
      };
      const accepted = {
        id: 'accepted',
        type: 'image' as const,
        url: acceptedUrl,
        downloadSource: {
          url: acceptedUrl,
          quality: 'cdn-original' as const,
          provenance: 'dom' as const,
        },
      };
      const provider = Object.assign(
        vi.fn(async () => {
          throw new HttpRequestError(status, true, 'http');
        }),
        { supports: (media: MediaInfo) => media.id === denied.id }
      );
      const result = await orchestrator.downloadBulk([denied, accepted], {
        mediaBlobProvider: provider,
        cachedBlobs: new Map([[acceptedUrl, ownedBlob(new Blob(['ok']))]]),
      });

      expect(result).toMatchObject({
        success: true,
        status: 'partial',
        code: 'NONE',
        filesSuccessful: 1,
        sourceFetchStatuses: [status],
      });
      expect(result.sourceUnavailable).toBeUndefined();
      expect(result.failures).toEqual([{ url: deniedUrl, error: `HTTP:${status}` }]);
      orchestrator.destroy();
    }
  );

  it.each([false, true])(
    'retains unverified originals alongside resource rejection, with successful entry=%s',
    async (includeSuccess) => {
      const orchestrator = new DownloadOrchestrator();
      orchestrator.initialize();
      const safeUrl = 'https://pbs.twimg.com/media/verified.jpg?name=orig';
      const unverified = {
        id: '222_dom_0',
        type: 'image' as const,
        url: 'https://pbs.twimg.com/media/photo.jpg?name=small&name=large',
        downloadSource: {
          url: '' as const,
          quality: 'unverified-original' as const,
          provenance: 'dom' as const,
        },
      };
      const oversized = {
        id: '222_dom_1',
        type: 'image' as const,
        url: 'https://pbs.twimg.com/media/oversized.jpg?name=orig',
        fileSize: 6,
      };
      const denied = {
        id: 'denied',
        type: 'image' as const,
        url: 'https://pbs.twimg.com/media/denied.jpg?name=orig',
        fileSize: 4,
      };
      const deniedProvider = Object.assign(
        vi.fn(async () => {
          throw new Error('HTTP 403');
        }),
        { supports: (media: MediaInfo) => media.id === denied.id }
      );
      const accepted = {
        id: '222_dom_2',
        type: 'image' as const,
        url: safeUrl,
        filename: 'verified.jpg',
      };
      const result = await orchestrator.downloadBulk(
        [unverified, oversized, denied, ...(includeSuccess ? [accepted] : [])],
        {
          maxEntryBytes: 5,
          cachedBlobs: new Map([[safeUrl, ownedBlob(new Blob(['safe']))]]),
          mediaBlobProvider: deniedProvider,
        }
      );
      expect(result).toMatchObject({
        success: includeSuccess,
        status: includeSuccess ? 'partial' : 'error',
        code: 'RESOURCE_LIMIT',
        sourceUnavailable: true,
        filesSuccessful: includeSuccess ? 1 : 0,
        filesProcessed: includeSuccess ? 4 : 3,
      });
      expect(result.failures).toHaveLength(3);
      expect(result.failures).toEqual(
        expect.arrayContaining([
          { url: '', error: expect.stringContaining('original image') },
          { url: oversized.url, error: expect.stringContaining('limit') },
          { url: denied.url, error: expect.stringContaining('HTTP 403') },
        ])
      );
      expect(deniedProvider).toHaveBeenCalledOnce();
      if (includeSuccess) {
        expect(state.downloadBlob).toHaveBeenCalledOnce();
        const saved = state.downloadBlob.mock.calls[0]?.[0];
        if (!(saved instanceof Blob)) {
          throw new Error('Partial ZIP was not passed to the native adapter');
        }
        const archive = verifyStoredZip(Buffer.from(await saved.arrayBuffer()), [
          { filename: accepted.filename, bytes: Buffer.from('safe') },
        ]);
        expect(archive.entryOrder).toEqual([accepted.filename]);
      } else {
        expect(state.downloadBlob).not.toHaveBeenCalled();
      }
      orchestrator.destroy();
    }
  );

  it.each(['interrupted', 'never-started', 'complete', 'cancelled'] as const)(
    'keeps missing-source evidence when a pending ZIP becomes %s',
    async (status) => {
      const terminal = Promise.withResolvers<ArchiveTerminal>();
      state.downloadBlob.mockImplementationOnce(async (_blob, _name, _signal, release) => {
        void terminal.promise.then(() => release());
        throw new ArchiveConfirmationPending(terminal.promise);
      });
      const orchestrator = new DownloadOrchestrator();
      orchestrator.initialize();
      const url = 'https://pbs.twimg.com/media/ready.jpg?name=orig';
      const result = await orchestrator.downloadBulk(
        [
          { id: 'ready', type: 'image', url, filename: 'ready.jpg' },
          {
            id: 'unverified',
            type: 'image',
            url: 'https://pbs.twimg.com/media/photo.jpg?name=small&name=large',
            downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
          },
        ],
        { domOriginalsResolved: true, cachedBlobs: new Map([[url, ownedBlob(new Blob(['ok']))]]) }
      );
      expect(result.status).toBe('unconfirmed');
      expect(result.confirmation).toBeDefined();
      terminal.resolve(status);
      const receipt = await result.confirmation;
      expect(receipt?.sourceUnavailable).toBe(true);
      expect(receipt).toMatchObject({
        success: status === 'complete',
        status: status === 'complete' ? 'partial' : 'error',
        code:
          status === 'complete'
            ? 'SOURCE_UNAVAILABLE'
            : status === 'cancelled'
              ? 'CANCELLED'
              : 'ALL_FAILED',
        filesProcessed: 2,
        filesSuccessful: 1,
        failedEntries: [{ index: 1, url: '' }],
      });
      expect(receipt).not.toHaveProperty('saveAttempted', false);
      expect(state.downloadBlob).toHaveBeenCalledOnce();
      orchestrator.destroy();
    }
  );

  it('returns a dedicated error code when every selected item exceeds the ZIP memory limit', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();

    const result = await orchestrator.downloadBulk(
      [
        {
          id: 'oversized',
          url: 'https://pbs.twimg.com/media/oversized.jpg',
          type: 'image',
          fileSize: 6,
        },
      ],
      { maxBufferedBytes: 5, maxEntryBytes: 5 }
    );

    expect(result).toMatchObject({
      success: false,
      code: 'RESOURCE_LIMIT',
      error: expect.stringContaining('reload this page'),
      filesSuccessful: 0,
    });
    expect(state.downloadBlob).not.toHaveBeenCalled();
  });

  it('preserves the resource limit code when a partial ZIP is saved', async () => {
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    const safeUrl = 'https://pbs.twimg.com/media/safe.jpg';

    const result = await orchestrator.downloadBulk(
      [
        { id: 'safe', url: safeUrl, type: 'image', fileSize: 4 },
        {
          id: 'oversized',
          url: 'https://pbs.twimg.com/media/oversized.jpg',
          type: 'image',
          fileSize: 6,
        },
      ],
      {
        cachedBlobs: new Map([[safeUrl, ownedBlob(new Blob(['safe']))]]),
        maxBufferedBytes: 5,
        maxEntryBytes: 5,
      }
    );

    expect(result).toMatchObject({
      success: true,
      status: 'partial',
      code: 'RESOURCE_LIMIT',
      filesProcessed: 2,
      filesSuccessful: 1,
    });
    expect(state.downloadBlob).toHaveBeenCalledOnce();
  });

  it.each(['caller', 'orchestrator', 'no caller', 'late caller'] as const)(
    'keeps the %s Stop source connected to the native archive after the UI times out',
    async (source) => {
      vi.useFakeTimers();
      const adapter = new MV3DownloadAdapter();
      const budget = new LiveByteBudget(4096);
      const orchestrator = new DownloadOrchestrator();
      const caller = new AbortController();
      const objectUrl = 'blob:https://x.com/unknown-archive';
      vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
      const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const release = vi.fn();
      state.downloadBlob.mockImplementation(
        (blob: Blob, filename: string, signal: AbortSignal, released: () => void) =>
          adapter.downloadBlob(blob, filename, signal, () => {
            release();
            released();
          })
      );
      const dispatched = Promise.withResolvers<unknown>();
      const stopped = Promise.withResolvers<unknown>();
      let stopQueries = 0;
      state.sendMessage
        .mockReset()
        .mockImplementation(
          (
            message:
              | DownloadArchiveCapabilityRequestMessage
              | DownloadBlobStatusRequestMessage
              | DownloadBlobUrlRequestMessage
          ) => {
            if (message.type === 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST') {
              return Promise.resolve({
                success: true,
                data: { requestId: message.payload.requestId, archiveProtocol: 1 },
              });
            }
            if (message.type === 'DOWNLOAD_ARCHIVE_REQUEST') {
              return dispatched.promise;
            }
            if (message.type !== 'DOWNLOAD_ARCHIVE_STATUS_REQUEST') {
              throw new Error('Unexpected legacy Blob message');
            }
            if (message.payload.cancelRequested && ++stopQueries === 1) {
              return stopped.promise;
            }
            return Promise.resolve({
              success: true,
              data: { ...message.payload, status: 'unknown' },
            });
          }
        );

      const entries = [
        { filename: 'second.jpg', bytes: Buffer.from('second') },
        { filename: 'first.jpg', bytes: Buffer.from('first') },
      ];
      const media: MediaInfo[] = entries.map(({ filename }, index) => ({
        id: String(index + 1),
        type: 'image',
        url: `https://pbs.twimg.com/media/${filename}`,
        filename,
      }));
      const cachedBlobs = new Map(
        media.map(({ url }, index) => [url, ownedBlob(new Blob([entries[index]!.bytes]), budget)])
      );
      try {
        const pending = orchestrator.downloadBulk(media, {
          domOriginalsResolved: true,
          cachedBlobs,
          liveBudget: budget,
          zipFilename: 'archive.zip',
          ...(source === 'no caller' ? {} : { signal: caller.signal }),
        });
        await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS + 100);
        expect(await pending).toMatchObject({
          success: false,
          error: 'Browser archive download state is unknown',
          status: 'unconfirmed',
          code: 'ARCHIVE_UNCONFIRMED',
          filesSuccessful: 2,
        });
        expect(state.downloadBlob).toHaveBeenCalledOnce();
        const archive = state.downloadBlob.mock.calls[0]![0] as Blob;
        verifyStoredZip(Buffer.from(await archive.arrayBuffer()), entries);
        for (const input of cachedBlobs.values()) {
          input.lease.release();
        }
        expect(budget.usedBytes).toBe(archive.size);
        expect(revoke).not.toHaveBeenCalled();

        const { requestId } = state.sendMessage.mock.calls[1]![0].payload;
        if (source === 'caller' || source === 'late caller') {
          caller.abort();
        } else {
          orchestrator.destroy();
        }
        expect(state.sendMessage).toHaveBeenLastCalledWith({
          type: 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
          payload: { requestId, objectUrl, archive: true, cancelRequested: true },
        });
        expect(budget.usedBytes).toBe(archive.size);
        const terminal = {
          success: true,
          data: { requestId, objectUrl, downloadId: 1403, status: 'cancelled' },
        };
        if (source === 'late caller') {
          await vi.advanceTimersByTimeAsync(11_000);
          expect(stopQueries).toBeGreaterThan(1);
          expect(revoke).not.toHaveBeenCalled();
          expect(budget.usedBytes).toBe(archive.size);
        }
        stopped.resolve(terminal);
        await expect((await pending).confirmation).resolves.toMatchObject({
          success: false,
          code: 'CANCELLED',
        });
        await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
        expect(budget.usedBytes).toBe(0);
        dispatched.resolve(terminal);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
        expect(release).toHaveBeenCalledOnce();
        expect(budget.usedBytes).toBe(0);
        expect(
          state.sendMessage.mock.calls.filter(
            ([message]) => message.type === 'DOWNLOAD_ARCHIVE_REQUEST'
          )
        ).toHaveLength(1);
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    }
  );

  it('returns the archive budget and permits retry when an older receiver refuses discovery', async () => {
    const adapter = new MV3DownloadAdapter();
    const budget = new LiveByteBudget(4096);
    const orchestrator = new DownloadOrchestrator();
    const url = 'https://pbs.twimg.com/media/a.jpg';
    const media: MediaInfo = { id: 'media-a', type: 'image', url };
    const cachedBlobs = new Map([[url, ownedBlob(new Blob(['original']), budget)]]);
    const options = { domOriginalsResolved: true, cachedBlobs, liveBudget: budget };
    const initial = budget.usedBytes;
    const create = vi.spyOn(URL, 'createObjectURL');
    state.downloadBlob.mockImplementation(adapter.downloadBlob.bind(adapter));
    state.sendMessage
      .mockReset()
      .mockResolvedValue({ success: false, error: 'Unknown message type' });
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        await expect(orchestrator.downloadBulk([media], options)).resolves.toMatchObject({
          success: false,
          error: 'Browser archive protocol unavailable',
          filesSuccessful: 1,
        });
        expect(state.sendMessage).toHaveBeenCalledTimes(attempt);
        expect(state.sendMessage).toHaveBeenLastCalledWith({
          type: 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST',
          payload: { requestId: expect.any(String) },
        });
        expect(create).not.toHaveBeenCalled();
        expect(budget.usedBytes).toBe(initial);
      }
    } finally {
      create.mockRestore();
      for (const blob of cachedBlobs.values()) {
        blob.lease.release();
      }
    }
    expect(budget.usedBytes).toBe(0);
  });

  it.each(['cancelled', 'interrupted', 'complete', 'never-started'])(
    'waits for ZIP bytes after %s before admitting the same selection',
    async (status) => {
      vi.useFakeTimers();
      const adapter = new MV3DownloadAdapter();
      const budget = new LiveByteBudget(4096);
      const orchestrator = new DownloadOrchestrator();
      const media: MediaInfo = {
        id: 'one',
        type: 'image',
        url: 'https://pbs.twimg.com/media/one.jpg',
      };
      const peer: MediaInfo = {
        id: 'two',
        type: 'image',
        url: 'https://pbs.twimg.com/media/two.jpg',
      };
      const options = {
        domOriginalsResolved: true,
        liveBudget: budget,
        cachedBlobs: new Map(
          [media, peer].map((item) => [item.url, ownedBlob(new Blob(['one']), budget)])
        ),
      };
      const reserve = vi.spyOn(budget, 'reserve');
      const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      let count = 0;
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:https://x.com/' + ++count);
      state.downloadBlob.mockImplementation(adapter.downloadBlob.bind(adapter));
      state.archiveAdmission.mockImplementation((key: string) => adapter.archiveAdmission(key));
      state.sendMessage.mockImplementation(
        async (
          message: DownloadArchiveCapabilityRequestMessage | DownloadBlobUrlRequestMessage
        ) => {
          if (message.type === 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST') {
            return {
              success: true,
              data: { requestId: message.payload.requestId, archiveProtocol: 1 },
            };
          }
          const { requestId, objectUrl } = message.payload;
          return {
            success: true,
            data: {
              requestId,
              objectUrl,
              downloadId: count,
              status: count === 1 ? status : 'complete',
            },
          };
        }
      );
      try {
        const first = orchestrator.downloadBulk([media], options);
        await vi.advanceTimersByTimeAsync(100);
        expect(await first).toMatchObject({ success: status === 'complete' });
        expect(count).toBe(1);
        reserve.mockClear();
        const stop = new AbortController();
        const waiting = orchestrator.downloadBulk([{ ...media }], {
          ...options,
          signal: stop.signal,
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(reserve).not.toHaveBeenCalled();
        stop.abort();
        await vi.advanceTimersByTimeAsync(1);
        expect(await waiting).toMatchObject({ success: false, code: 'CANCELLED' });
        const retry = orchestrator.downloadBulk([media], options);
        const other = orchestrator.downloadBulk([peer], options);
        await vi.advanceTimersByTimeAsync(100);
        expect(await other).toMatchObject({ success: true });
        expect(count).toBe(2);
        expect(revoke).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
        expect(await retry).toMatchObject({ success: true });
        expect(count).toBe(3);
        await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
        expect(revoke).toHaveBeenCalledTimes(3);
        expect(budget.usedBytes).toBe(6);
      } finally {
        state.archiveAdmission.mockReset();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    }
  );

  it('reconciles a metadata-free archive retry even when the planner changes its fallback filename', async () => {
    vi.useFakeTimers();
    const adapter = new MV3DownloadAdapter();
    const budget = new LiveByteBudget(4096);
    const orchestrator = new DownloadOrchestrator();
    const source = 'https://pbs.twimg.com/media/a.jpg';
    const peerSource = 'https://pbs.twimg.com/media/peer.jpg';
    const media: MediaInfo = { id: 'media-a', type: 'image', url: source };
    const peer: MediaInfo = { id: 'media-peer', type: 'image', url: peerSource };
    const cachedBlobs = new Map(
      [source, peerSource].map((url) => [url, ownedBlob(new Blob(['original']), budget)])
    );
    const ownerUrl = 'blob:https://x.com/archive-owner';
    const peerUrl = 'blob:https://x.com/archive-peer';
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const newUrl = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce(ownerUrl)
      .mockReturnValueOnce(peerUrl)
      .mockReturnValue('blob:https://x.com/archive-retry');
    const ownerReply = Promise.withResolvers<unknown>();
    state.downloadBlob.mockImplementation(adapter.downloadBlob.bind(adapter));
    state.archiveAdmission.mockImplementation((key: string) => adapter.archiveAdmission(key));
    state.sendMessage
      .mockReset()
      .mockImplementation(
        (
          message:
            | DownloadArchiveCapabilityRequestMessage
            | DownloadBlobStatusRequestMessage
            | DownloadBlobUrlRequestMessage
        ) => {
          if (message.type === 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST') {
            return Promise.resolve({
              success: true,
              data: { requestId: message.payload.requestId, archiveProtocol: 1 },
            });
          }
          const { requestId, objectUrl } = message.payload;
          if (message.type === 'DOWNLOAD_ARCHIVE_REQUEST') {
            return objectUrl === ownerUrl
              ? ownerReply.promise
              : Promise.resolve({
                  success: true,
                  data: { requestId, objectUrl, downloadId: 1405, status: 'complete' },
                });
          }
          return Promise.resolve({
            success: true,
            data: { requestId, objectUrl, status: 'unknown' },
          });
        }
      );
    const options = { domOriginalsResolved: true, cachedBlobs, liveBudget: budget };
    try {
      const first = orchestrator.downloadBulk([media], options);
      await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS + 100);
      expect(await first).toMatchObject({
        success: false,
        error: 'Browser archive download state is unknown',
        status: 'unconfirmed',
        code: 'ARCHIVE_UNCONFIRMED',
      });
      const [ownerBlob, ownerFilename] = state.downloadBlob.mock.calls[0]!;
      expect(ownerFilename).toMatch(/^xcom_gallery_\d+\.zip$/u);
      const baselineCharge = budget.usedBytes;

      const reserve = vi.spyOn(budget, 'reserve');
      const duplicate = orchestrator.downloadBulk([{ ...media }], options);
      await vi.advanceTimersByTimeAsync(100);
      expect(reserve).not.toHaveBeenCalled();
      expect(state.downloadBlob).toHaveBeenCalledOnce();
      expect(await duplicate).toMatchObject({
        success: false,
        error: expect.stringContaining('still being reconciled'),
        status: 'unconfirmed',
        code: 'ARCHIVE_UNCONFIRMED',
        filesProcessed: 0,
        saveAttempted: false,
      });
      expect(newUrl).toHaveBeenCalledOnce();
      expect(budget.usedBytes).toBe(baselineCharge);

      // A distinct selected attachment can share the requested display basename.
      const peerResult = orchestrator.downloadBulk([peer], {
        ...options,
        zipFilename: ownerFilename,
      });
      await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS + 100);
      expect(await peerResult).toMatchObject({ success: true, filename: ownerFilename });
      expect(revoke).toHaveBeenCalledExactlyOnceWith(peerUrl);
      expect(budget.usedBytes).toBe(baselineCharge);

      const { requestId } = state.sendMessage.mock.calls[1]![0].payload;
      ownerReply.resolve({
        success: true,
        data: { requestId, objectUrl: ownerUrl, downloadId: 1404, status: 'complete' },
      });
      await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
      await expect((await first).confirmation).resolves.toMatchObject({
        success: true,
        status: 'success',
        filename: ownerFilename,
        filesSuccessful: 1,
      });
      expect(revoke.mock.calls).toEqual([[peerUrl], [ownerUrl]]);
      expect(budget.usedBytes).toBe(baselineCharge - (ownerBlob as Blob).size);

      const fresh = orchestrator.downloadBulk([media], options);
      await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS + 100);
      expect(await fresh).toMatchObject({ success: true });
      expect(newUrl).toHaveBeenCalledTimes(3);
    } finally {
      state.archiveAdmission.mockReset();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('keeps a handed-off ZIP charged across orchestrators until its native owner releases it', async () => {
    const budget = new LiveByteBudget(700);
    const url = 'https://pbs.twimg.com/media/a.jpg';
    const media: MediaInfo = { id: '1', type: 'image', url, filename: 'a.jpg' };
    const first = new DownloadOrchestrator();
    first.initialize();
    const firstInput = ownedBlob(new Blob(['a']), budget);
    let releaseNative: (() => void) | undefined;
    let heldZipSize = 0;
    state.downloadBlob.mockImplementationOnce((blob, _filename, signal, released) => {
      heldZipSize = blob.size;
      releaseNative = released;
      return new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });
    });

    const pending = first.downloadBulk([media], {
      liveBudget: budget,
      cachedBlobs: new Map([[url, firstInput]]),
      maxBufferedBytes: 16,
      maxEntryBytes: 16,
    });
    await vi.waitFor(() => expect(releaseNative).toBeTypeOf('function'));
    firstInput.lease.release();
    first.destroy();
    const cancelled = await pending;
    expect(cancelled).toMatchObject({ success: false, code: 'CANCELLED' });
    expect(cancelled).not.toHaveProperty('saveAttempted');
    expect(budget.usedBytes).toBe(heldZipSize);

    const second = new DownloadOrchestrator();
    second.initialize();
    const blockedInput = ownedBlob(new Blob(['b']), budget);
    const blockedAdmissions: number[] = [];
    const blocked = await second.downloadBulk([media], {
      liveBudget: budget,
      cachedBlobs: new Map([[url, blockedInput]]),
      maxBufferedBytes: 16,
      maxEntryBytes: 16,
      onEntryAdmission: ({ index }) => blockedAdmissions.push(index),
    });
    blockedInput.lease.release();
    expect(blocked).toMatchObject({ success: false, code: 'RESOURCE_LIMIT' });
    expect(blockedAdmissions).toEqual([]);
    expect(state.downloadBlob).toHaveBeenCalledOnce();
    expect(budget.usedBytes).toBe(heldZipSize);

    releaseNative?.();
    expect(budget.usedBytes).toBe(0);
    const freshInput = ownedBlob(new Blob(['c']), budget);
    const fresh = await second.downloadBulk([media], {
      liveBudget: budget,
      cachedBlobs: new Map([[url, freshInput]]),
      maxBufferedBytes: 16,
      maxEntryBytes: 16,
    });
    freshInput.lease.release();
    expect(fresh).toMatchObject({ success: true, filesSuccessful: 1 });
    expect(state.downloadBlob).toHaveBeenCalledTimes(2);
    expect(budget.usedBytes).toBe(0);
    second.destroy();
  });

  it('forwards gallery cancellation after an ambiguous ZIP handoff until native release', async () => {
    const budget = new LiveByteBudget(4096);
    const url = 'https://pbs.twimg.com/media/a.jpg';
    const media: MediaInfo = { id: '1', type: 'image', url, filename: 'a.jpg' };
    const input = ownedBlob(new Blob(['a']), budget);
    const gallery = new AbortController();
    const orchestrator = new DownloadOrchestrator();
    const cancelNative = vi.fn();
    let releaseNative: (() => void) | undefined;
    let heldZipSize = 0;
    state.downloadBlob.mockImplementationOnce(async (blob, _filename, signal, released) => {
      heldZipSize = blob.size;
      releaseNative = released;
      signal?.addEventListener('abort', cancelNative, { once: true });
      throw new Error('Background response channel closed');
    });

    const result = await orchestrator.downloadBulk([media], {
      liveBudget: budget,
      cachedBlobs: new Map([[url, input]]),
      signal: gallery.signal,
    });
    input.lease.release();
    expect(result).toMatchObject({ success: false });
    expect(budget.usedBytes).toBe(heldZipSize);
    expect(cancelNative).not.toHaveBeenCalled();

    gallery.abort();
    expect(cancelNative).toHaveBeenCalledOnce();
    expect(budget.usedBytes).toBe(heldZipSize);

    releaseNative?.();
    expect(budget.usedBytes).toBe(0);
  });

  it('keeps a cancelled failed-entry ZIP owned until the native handoff settles', async () => {
    const budget = new LiveByteBudget(4096);
    const url = 'https://pbs.twimg.com/media/missing.jpg?name=orig';
    const media: MediaInfo = { id: 'missing', type: 'image', url, filename: 'missing.jpg' };
    const input = ownedBlob(new Blob(['recovered']), budget);
    const controller = new AbortController();
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    let releaseNative: (() => void) | undefined;
    let heldZipSize = 0;
    state.downloadBlob.mockImplementationOnce((blob, _filename, signal, released) => {
      heldZipSize = blob.size;
      releaseNative = released;
      return new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });
    });
    const pending = orchestrator.downloadFailedEntries(
      [{ index: 0, media, url, filename: 'missing.jpg' }],
      'gallery.zip',
      1,
      { liveBudget: budget, cachedBlobs: new Map([[url, input]]), signal: controller.signal }
    );
    await vi.waitFor(() => expect(releaseNative).toBeTypeOf('function'));
    input.lease.release();
    controller.abort();
    expect(await pending).toMatchObject({ success: false, code: 'CANCELLED' });
    expect(budget.usedBytes).toBe(heldZipSize);
    expect(state.downloadBlob).toHaveBeenCalledOnce();
    releaseNative?.();
    expect(budget.usedBytes).toBe(0);
    orchestrator.destroy();
  });

  it('waits for a cancelled ZIP Blob copy to settle before draining and admitting fresh work', async () => {
    const budget = new LiveByteBudget(8192);
    const firstUrl = 'https://pbs.twimg.com/media/first.jpg';
    const queuedUrl = 'https://pbs.twimg.com/media/queued.jpg';
    const first: MediaInfo = { id: 'first', type: 'image', url: firstUrl, filename: 'a.jpg' };
    const queued: MediaInfo = { id: 'queued', type: 'image', url: queuedUrl, filename: 'b.jpg' };
    let finishCopy: ((bytes: ArrayBuffer) => void) | undefined;
    class PendingBlob extends Blob {
      override arrayBuffer(): Promise<ArrayBuffer> {
        return new Promise((resolve) => {
          finishCopy = resolve;
        });
      }
    }
    const firstInput = ownedBlob(new PendingBlob(['held']), budget);
    const queuedInput = ownedBlob(new Blob(['queued']), budget);
    const admitted: number[] = [];
    const progress: string[] = [];
    const orchestrator = new DownloadOrchestrator();
    orchestrator.initialize();
    let settled = false;
    const pending = orchestrator.downloadBulk([first, queued], {
      liveBudget: budget,
      cachedBlobs: new Map([
        [firstUrl, firstInput],
        [queuedUrl, queuedInput],
      ]),
      concurrency: 1,
      onEntryAdmission: ({ index }) => admitted.push(index),
      onProgress: ({ phase }) => progress.push(phase),
    });
    const observed = pending.finally(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(finishCopy).toBeTypeOf('function'));
    orchestrator.destroy();
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(budget.usedBytes).toBeGreaterThan(firstInput.lease.bytes + queuedInput.lease.bytes);
    expect(admitted).toEqual([0]);
    expect(state.downloadBlob).not.toHaveBeenCalled();

    finishCopy?.(new Uint8Array([1, 2, 3, 4]).buffer);
    expect(await observed).toMatchObject({ success: false, code: 'CANCELLED' });
    expect(settled).toBe(true);
    firstInput.lease.release();
    queuedInput.lease.release();
    expect(admitted).toEqual([0]);
    expect(progress).not.toContain('complete');
    expect(state.downloadBlob).not.toHaveBeenCalled();
    expect(budget.usedBytes).toBe(0);

    orchestrator.initialize();
    const freshInput = ownedBlob(new Blob(['fresh']), budget);
    const fresh = await orchestrator.downloadBulk([first], {
      liveBudget: budget,
      cachedBlobs: new Map([[firstUrl, freshInput]]),
    });
    freshInput.lease.release();
    expect(fresh).toMatchObject({ success: true, filesSuccessful: 1 });
    expect(state.downloadBlob).toHaveBeenCalledOnce();
    expect(budget.usedBytes).toBe(0);
    orchestrator.destroy();
  });
});
