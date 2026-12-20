import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { MediaInfo } from '@shared/types/media.types';

const state = vi.hoisted(() => ({
  downloadBulk: vi.fn(),
  downloadFailedEntries: vi.fn(),
  downloadSingle: vi.fn(),
  displayedIndex: 0 as number | null,
  getDownloadMedia: vi.fn(),
  notify: vi.fn(),
  notifySafely: vi.fn(),
  setDownloadStatus: vi.fn(),
  setBulkDownloadOutcome: vi.fn(),
  setSingleDownloadOutcome: vi.fn(),
  setError: vi.fn(),
  applyObservedDownloadSources: vi.fn(),
  resolveOriginals: vi.fn(),
  translate: vi.fn((key: string) => key),
  status: 'idle',
  bulkOutcome: null as object | null,
  singleOutcome: null as { observedFilename: string; filenameConforms?: boolean } | null,
  sessionRevision: 1,
  recoveryScope: null as 'visible-tile' | 'visible-article' | 'api-supported-subset' | null,
  mediaItems: [] as MediaInfo[],
}));

vi.mock('@platform/index', () => ({
  getNotificationAdapter: () => state.notify,
  notifySafely: state.notifySafely,
}));
vi.mock('@shared/services/download/download-orchestrator', () => ({
  getDownloadOrchestrator: () => ({
    downloadBulk: state.downloadBulk,
    downloadFailedEntries: state.downloadFailedEntries,
    downloadSingle: state.downloadSingle,
  }),
}));
vi.mock('@shared/services/language-service', () => ({
  getLanguageService: () => ({ translate: state.translate }),
}));
vi.mock('@shared/services/media-service', () => ({
  getGalleryMediaActions: () => ({ getDownloadMedia: state.getDownloadMedia }),
}));
vi.mock(
  '@shared/services/media-extraction/extractors/dom-image-original',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@shared/services/media-extraction/extractors/dom-image-original')
    >()),
    resolveDomImagesForDownload: state.resolveOriginals,
  })
);
vi.mock('@shared/state/signals/gallery.signals', () => ({
  gallerySignals: {
    get sessionRevision() {
      return state.sessionRevision;
    },
    currentIndex: 0,
    get mediaItems() {
      return state.mediaItems;
    },
    get recoveryScope() {
      return state.recoveryScope;
    },
  },
  applyObservedDownloadSources: state.applyObservedDownloadSources,
  getDisplayedMediaIndex: () => state.displayedIndex,
  setError: state.setError,
}));
vi.mock('@shared/state/signals/gallery-download-signals', () => ({
  downloadState: {
    get status() {
      return state.status;
    },
    get bulkOutcome() {
      return state.bulkOutcome;
    },
    get singleOutcome() {
      return state.singleOutcome;
    },
  },
  setDownloadStatus: (status: string) => {
    state.status = status;
    state.setDownloadStatus(status);
  },
  setBulkDownloadOutcome: (outcome: object | null) => {
    state.bulkOutcome = outcome;
    state.setBulkDownloadOutcome(outcome);
  },
  setSingleDownloadOutcome: (
    outcome: { observedFilename: string; filenameConforms?: boolean } | null
  ) => {
    state.singleOutcome = outcome;
    state.setSingleDownloadOutcome(outcome);
  },
}));
vi.mock('@features/gallery/hooks/dismiss-bulk-download-outcome', () => ({
  dismissBulkDownloadOutcome: () => {
    state.bulkOutcome = null;
  },
}));

import { createDownloadHandler } from '@features/gallery/hooks/use-gallery-download';

describe('createDownloadHandler bulk resource limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.displayedIndex = 0;
    state.status = 'idle';
    state.bulkOutcome = null;
    state.singleOutcome = null;
    state.sessionRevision = 1;
    state.recoveryScope = null;
    state.resolveOriginals.mockImplementation(async (items: MediaInfo[]) => [...items]);
    state.mediaItems = [
      { id: 'first', type: 'image', url: 'https://example.test/first.jpg' },
      { id: 'shown', type: 'image', url: 'https://example.test/shown.jpg' },
    ];
    state.translate.mockImplementation((key: string) => key);
  });

  it('shows resource-limit guidance when a partial ZIP was saved', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      code: 'RESOURCE_LIMIT',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setDownloadStatus.mock.calls.map(([status]) => status)).toEqual([
      'working',
      'handedOff',
    ]);
    expect(state.setError).toHaveBeenLastCalledWith('msg.dl.part.resourceLimit', 'bulkDownload');
    expect(state.notifySafely).toHaveBeenCalledWith(
      state.notify,
      'msg.dl.part.t',
      'msg.dl.part.resourceLimit'
    );
    expect(state.translate).toHaveBeenCalledWith('msg.dl.part.resourceLimit', {
      count: 1,
      failed: 1,
    });
    expect(state.setBulkDownloadOutcome).toHaveBeenLastCalledWith({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'resourceLimit',
      sourceUnavailable: false,
    });
  });

  it('downloads the displayed item after scroll focus moves beyond the manually selected item', async () => {
    state.displayedIndex = 1;
    state.downloadSingle.mockResolvedValue({ success: true });

    await createDownloadHandler().handleDownload('current');

    expect(state.downloadSingle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shown' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(state.setDownloadStatus).toHaveBeenLastCalledWith('handedOff');
  });

  it('reports a completed native filename mismatch without marking the download failed or saving again', async () => {
    state.downloadSingle.mockResolvedValue({
      success: true,
      requestedFilename: 'wanted.jpg',
      observedFilename: 'actual.jpg',
      filenameConforms: false,
    });

    await createDownloadHandler().handleDownload('current');

    expect(state.singleOutcome).toEqual({
      observedFilename: 'actual.jpg',
      filenameConforms: false,
    });
    expect(state.status).toBe('handedOff');
    expect(state.setError).toHaveBeenCalledExactlyOnceWith(null);
    expect(state.downloadSingle).toHaveBeenCalledOnce();
    expect(state.notifySafely).not.toHaveBeenCalled();
  });

  it('reports the actual name without a mismatch for browser conflict suffixes', async () => {
    state.downloadSingle.mockResolvedValue({
      success: true,
      requestedFilename: 'wanted.jpg',
      observedFilename: 'wanted (1).jpg',
      filenameConforms: true,
    });

    await createDownloadHandler().handleDownload('current');

    expect(state.singleOutcome).toEqual({
      observedFilename: 'wanted (1).jpg',
      filenameConforms: true,
    });
  });

  it.each([{ success: true }, { success: true, filename: 'requested.jpg' }])(
    'does not claim an actual filename without native observation: %j',
    async (result) => {
      state.downloadSingle.mockResolvedValue(result);

      await createDownloadHandler().handleDownload('current');

      expect(state.singleOutcome).toBeNull();
      expect(state.status).toBe('handedOff');
    }
  );

  it('does not expose a native path as an observed filename', async () => {
    state.downloadSingle.mockResolvedValue({
      success: true,
      requestedFilename: 'wanted.jpg',
      observedFilename: 'C:\\Users\\person\\wanted.jpg',
      filenameConforms: false,
    });

    await createDownloadHandler().handleDownload('current');

    expect(state.singleOutcome).toBeNull();
    expect(state.status).toBe('handedOff');
  });

  it('clears the prior filename on a new download and ignores an old session result', async () => {
    state.downloadSingle.mockResolvedValueOnce({ success: true, observedFilename: 'first.jpg' });
    const handler = createDownloadHandler();
    await handler.handleDownload('current');
    expect(state.singleOutcome?.observedFilename).toBe('first.jpg');

    let resolveLate: ((value: unknown) => void) | undefined;
    state.downloadSingle.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLate = resolve;
      })
    );
    const pending = handler.handleDownload('current');
    await vi.waitFor(() => expect(state.downloadSingle).toHaveBeenCalledTimes(2));
    expect(state.singleOutcome).toBeNull();
    state.sessionRevision += 1;
    resolveLate?.({ success: true, observedFilename: 'late.jpg', filenameConforms: false });
    await pending;
    expect(state.singleOutcome).toBeNull();
    expect(state.setSingleDownloadOutcome).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])(
    'discloses both unavailable originals and resource rejection, partial=%s',
    async (partial) => {
      state.downloadBulk.mockResolvedValue({
        success: partial,
        status: partial ? 'partial' : 'error',
        filesProcessed: 3,
        filesSuccessful: partial ? 1 : 0,
        code: 'RESOURCE_LIMIT',
        sourceUnavailable: true,
      });
      await createDownloadHandler().handleDownload('all');
      expect(state.setDownloadStatus).toHaveBeenLastCalledWith(partial ? 'handedOff' : 'error');
      expect(state.setError).toHaveBeenLastCalledWith(
        `${partial ? 'msg.dl.part.resourceLimit' : 'msg.dl.resourceLimit'} msg.dl.sourceUnavailable`,
        'bulkDownload'
      );
      expect(state.notifySafely).toHaveBeenCalledWith(
        state.notify,
        partial ? 'msg.dl.part.t' : 'msg.dl.one.err.t',
        `${partial ? 'msg.dl.part.resourceLimit' : 'msg.dl.resourceLimit'} msg.dl.sourceUnavailable`
      );
    }
  );

  it('discloses the original-source failure for a single photo', async () => {
    state.downloadSingle.mockResolvedValue({
      success: false,
      code: 'SOURCE_UNAVAILABLE',
      error: 'Original source is unverified',
    });
    await createDownloadHandler().handleDownload('current');
    expect(state.downloadSingle).toHaveBeenCalledOnce();
    expect(state.setError).toHaveBeenLastCalledWith('msg.dl.sourceUnavailable');
    expect(state.setDownloadStatus).toHaveBeenLastCalledWith('error');
  });

  it('shows localized recovery guidance for an over-budget single download', async () => {
    state.downloadSingle.mockResolvedValue({
      success: false,
      code: 'RESOURCE_LIMIT',
      error: 'Response requires 100 bytes (limit 10)',
    });
    await createDownloadHandler().handleDownload('current');
    expect(state.setDownloadStatus).toHaveBeenLastCalledWith('error');
    expect(state.setError).toHaveBeenLastCalledWith('msg.dl.resourceLimit');
    expect(state.notifySafely).toHaveBeenCalledWith(
      state.notify,
      'msg.dl.one.err.t',
      'msg.dl.resourceLimit'
    );
    expect(state.translate).not.toHaveBeenCalledWith('msg.dl.one.err.b', expect.anything());
  });

  it('passes only opened media items to the bulk ZIP boundary in their displayed order', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'success',
      filesProcessed: 2,
      filesSuccessful: 2,
      code: 'NONE',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.downloadBulk).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'first' }), expect.objectContaining({ id: 'shown' })],
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('keeps a resource-limit result with no saved files as a download failure', async () => {
    state.downloadBulk.mockResolvedValue({
      success: false,
      status: 'error',
      filesProcessed: 1,
      filesSuccessful: 0,
      code: 'RESOURCE_LIMIT',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setDownloadStatus.mock.calls.map(([status]) => status)).toEqual([
      'working',
      'error',
    ]);
    expect(state.setError).toHaveBeenLastCalledWith('msg.dl.resourceLimit', 'bulkDownload');
    expect(state.notifySafely).toHaveBeenCalledWith(
      state.notify,
      'msg.dl.one.err.t',
      'msg.dl.resourceLimit'
    );
  });

  it('does not report a cancelled bulk download as an error', async () => {
    state.downloadBulk.mockResolvedValue({
      success: false,
      status: 'error',
      filesProcessed: 0,
      filesSuccessful: 0,
      code: 'CANCELLED',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setDownloadStatus.mock.calls.map(([status]) => status)).toEqual([
      'working',
      'idle',
    ]);
    expect(state.setError).toHaveBeenCalledTimes(1);
    expect(state.setError).toHaveBeenLastCalledWith(null);
    expect(state.notifySafely).not.toHaveBeenCalled();
  });

  it('reports a successful adapter return as handed off without claiming a saved file', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'success',
      filesProcessed: 2,
      filesSuccessful: 2,
      code: 'NONE',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setDownloadStatus.mock.calls.map(([status]) => status)).toEqual([
      'working',
      'handedOff',
    ]);
  });

  it('ignores a cancelled gallery operation that settles after the next download', async () => {
    let resolvePrevious: ((value: unknown) => void) | undefined;
    const previousResult = new Promise((resolve) => {
      resolvePrevious = resolve;
    });
    state.downloadBulk.mockReturnValueOnce(previousResult).mockResolvedValueOnce({
      success: true,
      status: 'success',
      filesProcessed: 1,
      filesSuccessful: 1,
      code: 'NONE',
    });

    const handler = createDownloadHandler();
    const previousDownload = handler.handleDownload('all');
    await vi.waitFor(() => expect(state.downloadBulk).toHaveBeenCalledOnce());

    handler.cancelDownloads();
    await handler.handleDownload('all');

    resolvePrevious?.({
      success: false,
      status: 'error',
      filesProcessed: 1,
      filesSuccessful: 0,
      error: 'late failure from previous gallery',
      code: 'ALL_FAILED',
    });
    await previousDownload;

    expect(state.setDownloadStatus.mock.calls.map(([status]) => status)).toEqual([
      'working',
      'idle',
      'working',
      'handedOff',
    ]);
    expect(state.setError).toHaveBeenCalledTimes(2);
    expect(state.setError).toHaveBeenLastCalledWith(null);
    expect(state.notifySafely).not.toHaveBeenCalled();
    expect(state.setBulkDownloadOutcome).toHaveBeenLastCalledWith({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'none',
      sourceUnavailable: false,
    });
  });

  it('reports both source unavailability and resource limits in the persistent result', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      code: 'RESOURCE_LIMIT',
      sourceUnavailable: true,
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setBulkDownloadOutcome).toHaveBeenLastCalledWith({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'resourceLimit',
      sourceUnavailable: true,
    });
  });

  it('distinguishes a verified original HTTP rejection from an unverified original', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      failures: [{ url: 'https://pbs.twimg.com/media/first.jpg?name=orig', error: 'HTTP:403' }],
      sourceFetchStatuses: [403],
      code: 'NONE',
    });

    await createDownloadHandler().handleDownload('all');

    expect(state.setBulkDownloadOutcome).toHaveBeenLastCalledWith({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'sourceFetchFailed',
      sourceUnavailable: false,
      sourceFetchStatuses: [403],
    });
  });

  it.each(['complete', 'dismiss', 'cancel', 'replace', 'revision', 'interrupted', 'native cancel'])(
    'reconciles an unconfirmed ZIP only for the current owner (%s)',
    async (action) => {
      const terminal = Promise.withResolvers<unknown>();
      state.downloadBulk.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        filesProcessed: 2,
        filesSuccessful: 2,
        confirmation: terminal.promise,
      });
      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      expect(state.bulkOutcome).toMatchObject({ reason: 'zipSaveUnconfirmed' });
      expect(state.notifySafely).not.toHaveBeenCalled();
      expect(state.status).toBe('idle');
      if (action === 'dismiss') {
        handler.dismissOutcome();
      }
      if (action === 'cancel') {
        handler.cancelDownloads();
      }
      if (action === 'revision') {
        state.sessionRevision++;
      }
      if (action === 'replace') {
        state.downloadBulk.mockResolvedValueOnce({
          success: false,
          status: 'error',
          filesProcessed: 2,
          filesSuccessful: 0,
          code: 'RESOURCE_LIMIT',
        });
        await handler.handleDownload('all');
      }
      const previous = state.bulkOutcome;
      terminal.resolve({
        success: action !== 'interrupted' && action !== 'native cancel',
        status: action === 'interrupted' || action === 'native cancel' ? 'error' : 'success',
        filesProcessed: 2,
        filesSuccessful: 2,
        code: action === 'native cancel' ? 'CANCELLED' : 'NONE',
      });
      await Promise.resolve();
      if (action === 'native cancel') {
        expect(state.bulkOutcome).toBeNull();
        expect(state.status).toBe('idle');
        expect(state.notifySafely).not.toHaveBeenCalled();
      } else if (action === 'complete') {
        expect(state.bulkOutcome).toMatchObject({ handedOff: true, included: 2, omitted: 0 });
      } else if (action === 'interrupted') {
        expect(state.bulkOutcome).toMatchObject({ handedOff: false, reason: 'zipSaveFailed' });
      } else {
        expect(state.bulkOutcome).toBe(previous);
      }
    }
  );

  it.each(['timeout', 'stop'])(
    'keeps a refused retry unconfirmed after %s without publishing the previous result',
    async (action) => {
      const handler = createDownloadHandler();
      const terminal = Promise.withResolvers<unknown>();
      state.downloadBulk.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        confirmation: terminal.promise,
      });
      await handler.handleDownload('all');
      if (action === 'stop') {
        handler.cancelDownloads();
      }
      state.downloadBulk.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        code: 'ARCHIVE_UNCONFIRMED',
        filesSuccessful: 0,
        filesProcessed: 0,
        saveAttempted: false,
      });
      await handler.handleDownload('all');
      expect(state.downloadBulk).toHaveBeenCalledTimes(2);
      expect(state.bulkOutcome).toMatchObject({
        reason: 'zipSaveUnconfirmed',
        included: 0,
        omitted: 0,
        handedOff: false,
      });
      const retry = state.bulkOutcome;
      terminal.resolve({ success: true, status: 'success', filesSuccessful: 2 });
      await Promise.resolve();
      expect(state.bulkOutcome).toBe(retry);
      expect(state.status).toBe('idle');
      expect(state.notifySafely).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])(
    'offers recovery only after a confirmed partial ZIP and reconciles the supplementary ZIP (saved=%s)',
    async (saved) => {
      const handler = createDownloadHandler();
      const first = Promise.withResolvers<unknown>();
      const second = Promise.withResolvers<unknown>();
      state.downloadBulk.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        confirmation: first.promise,
      });
      await handler.handleDownload('all');
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).not.toHaveBeenCalled();
      first.resolve({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [
          {
            index: 0,
            url: 'https://example.test/first.jpg',
            filename: 'first-1.jpg',
            error: 'HTTP:503',
          },
        ],
        code: 'NONE',
      });
      await Promise.resolve();
      expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1 });
      state.downloadFailedEntries.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        confirmation: second.promise,
      });
      await handler.recoverFailedEntries();
      expect(state.bulkOutcome).toMatchObject({
        reason: 'zipSaveUnconfirmed',
        supplementary: true,
      });
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
      second.resolve({
        success: saved,
        status: saved ? 'success' : 'error',
        filesProcessed: 1,
        filesSuccessful: 1,
        code: saved ? 'NONE' : 'ALL_FAILED',
      });
      await Promise.resolve();
      expect(state.bulkOutcome).toMatchObject({
        handedOff: saved,
        supplementary: true,
        included: saved ? 1 : 0,
        omitted: saved ? 0 : 1,
        reason: saved ? 'none' : 'zipSaveFailed',
      });
      expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
    }
  );

  it.each([false, true])(
    'reports zero files after ZIP save rejection with source warning %s',
    async (sourceUnavailable) => {
      state.downloadBulk.mockResolvedValue({
        success: false,
        status: 'error',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [
          {
            index: 0,
            url: 'https://example.test/first.jpg',
            filename: 'first.jpg',
            error: 'failed',
          },
        ],
        code: 'ALL_FAILED',
        error: 'Save rejected',
        ...(sourceUnavailable ? { sourceUnavailable } : {}),
      });

      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).not.toHaveBeenCalled();

      expect(state.setBulkDownloadOutcome).toHaveBeenLastCalledWith({
        total: 2,
        included: 0,
        omitted: 2,
        handedOff: false,
        reason: 'zipSaveFailed',
        sourceUnavailable,
      });
    }
  );

  it('retries only the failed original identity and name in a separate action', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      filename: 'gallery.zip',
      failedEntries: [
        {
          index: 0,
          url: 'https://example.test/first.jpg',
          filename: 'first-1.jpg',
          error: 'HTTP:503',
        },
      ],
      code: 'NONE',
    });
    state.downloadFailedEntries.mockResolvedValue({
      success: true,
      status: 'success',
      filesProcessed: 1,
      filesSuccessful: 1,
      filename: 'gallery-missing.zip',
      failedEntries: [],
      code: 'NONE',
    });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1, included: 1, omitted: 1 });

    await handler.recoverFailedEntries();

    expect(state.downloadFailedEntries).toHaveBeenCalledExactlyOnceWith(
      [
        expect.objectContaining({
          index: 0,
          url: 'https://example.test/first.jpg',
          filename: 'first-1.jpg',
          media: expect.objectContaining({ id: 'first', url: 'https://example.test/first.jpg' }),
        }),
      ],
      'gallery.zip',
      1,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(state.bulkOutcome).toMatchObject({
      supplementary: true,
      total: 1,
      included: 1,
      omitted: 0,
    });
    expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
  });

  it.each(['ALL_FAILED', 'RESOURCE_LIMIT'])(
    'retains a complete proven pre-save %s failure across explicit attempts',
    async (code) => {
      const failed = {
        index: 0,
        url: 'https://example.test/first.jpg',
        filename: 'first-1.jpg',
        error: 'HTTP:503',
      };
      state.downloadBulk.mockResolvedValue({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [failed],
        code: 'NONE',
      });
      state.downloadFailedEntries
        .mockResolvedValueOnce({
          success: false,
          status: 'error',
          filesProcessed: 1,
          filesSuccessful: 0,
          failedEntries: [failed],
          code,
          saveAttempted: false,
        })
        .mockResolvedValueOnce({
          success: false,
          status: 'error',
          filesProcessed: 1,
          filesSuccessful: 0,
          failedEntries: [failed],
          code,
          saveAttempted: false,
        })
        .mockResolvedValueOnce({
          success: true,
          status: 'success',
          filesProcessed: 1,
          filesSuccessful: 1,
          failedEntries: [],
          code: 'NONE',
          filename: 'gallery-missing-3.zip',
        });
      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await handler.recoverFailedEntries();
        expect(state.status).toBe('error');
        expect(state.bulkOutcome).toMatchObject({
          recoverableCount: 1,
          total: 1,
          included: 0,
          omitted: 1,
          supplementary: true,
        });
      }
      await handler.recoverFailedEntries();
      expect(state.status).toBe('handedOff');
      expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
      const calls = state.downloadFailedEntries.mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls.map((call) => call[2])).toEqual([1, 2, 3]);
      expect(calls.map((call) => call[0])).toEqual([calls[0]![0], calls[0]![0], calls[0]![0]]);
      expect(calls[0]![0]).toEqual([
        expect.objectContaining({
          index: 0,
          url: failed.url,
          filename: failed.filename,
          media: expect.objectContaining({ id: 'first', url: failed.url }),
        }),
      ]);
    }
  );

  it.each([
    {},
    { saveAttempted: true },
    { saveAttempted: false, filesSuccessful: 1 },
    { saveAttempted: false, filesProcessed: 2 },
    { saveAttempted: false, failedEntries: [] },
    {
      saveAttempted: false,
      failedEntries: [{ index: 0, url: 'https://other.test/a', filename: 'first.jpg' }],
    },
    {
      saveAttempted: false,
      failedEntries: [{ index: 0, url: 'https://example.test/first.jpg', filename: 'changed.jpg' }],
    },
    {
      saveAttempted: false,
      failedEntries: [
        { index: 0, url: 'https://example.test/first.jpg', filename: 'first.jpg' },
        { index: 0, url: 'https://example.test/first.jpg', filename: 'first.jpg' },
      ],
    },
  ])('revokes recovery when pre-save proof or identity is incomplete: %j', async (override) => {
    const failed = {
      index: 0,
      url: 'https://example.test/first.jpg',
      filename: 'first.jpg',
      error: 'HTTP:503',
    };
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      filename: 'gallery.zip',
      failedEntries: [failed],
      code: 'NONE',
    });
    state.downloadFailedEntries.mockResolvedValue({
      success: false,
      status: 'error',
      filesProcessed: 1,
      filesSuccessful: 0,
      failedEntries: [failed],
      code: 'ALL_FAILED',
      ...override,
    });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    await handler.recoverFailedEntries();
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
    expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
  });

  it('keeps multiple missing identities ordered and retires only recovered entries', async () => {
    state.mediaItems = ['saved', 'missing-a', 'missing-b', 'last'].map((id) => ({
      id,
      type: 'image',
      url: `https://example.test/${id}.jpg`,
      tweetId: `owner-${id}`,
    }));
    const failedA = {
      index: 1,
      url: state.mediaItems[1]!.url,
      filename: 'assigned-a.jpg',
      error: 'HTTP:503',
    };
    const failedB = {
      index: 2,
      url: state.mediaItems[2]!.url,
      filename: 'assigned-b.jpg',
      error: 'HTTP:503',
    };
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 4,
      filesSuccessful: 2,
      filename: 'gallery.zip',
      failedEntries: [failedB, failedA],
      code: 'NONE',
    });
    state.downloadFailedEntries
      .mockResolvedValueOnce({
        success: false,
        status: 'error',
        filesProcessed: 2,
        filesSuccessful: 0,
        failedEntries: [
          { ...failedB, index: 1 },
          { ...failedA, index: 0 },
        ],
        code: 'ALL_FAILED',
        saveAttempted: false,
      })
      .mockResolvedValueOnce({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        failedEntries: [{ ...failedB, index: 1 }],
        code: 'NONE',
        filename: 'gallery-missing-2.zip',
      })
      .mockResolvedValueOnce({
        success: true,
        status: 'success',
        filesProcessed: 1,
        filesSuccessful: 1,
        failedEntries: [],
        code: 'NONE',
        filename: 'gallery-missing-3.zip',
      });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    state.mediaItems = []; // Recovery owns its original snapshot, not the live selection.
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 2 });
    await handler.recoverFailedEntries();
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1 });
    await handler.recoverFailedEntries();
    const entries = state.downloadFailedEntries.mock.calls.map((call) => call[0]);
    expect(entries[0]).toEqual(entries[1]);
    expect(
      entries[0].map((entry: { index: number; filename: string; media: MediaInfo }) => [
        entry.index,
        entry.filename,
        entry.media.tweetId,
      ])
    ).toEqual([
      [1, 'assigned-a.jpg', 'owner-missing-a'],
      [2, 'assigned-b.jpg', 'owner-missing-b'],
    ]);
    expect(entries[2]).toEqual([entries[0][1]]);
    expect(state.downloadFailedEntries.mock.calls.map((call) => call[2])).toEqual([1, 2, 3]);
    expect(state.downloadBulk).toHaveBeenCalledOnce();
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledTimes(3);
  });

  it.each([
    { reason: 'neither prerequisite', probe: false, savedNames: undefined },
    { reason: 'no probe candidate', probe: false, savedNames: ['saved.jpg'] },
    { reason: 'no record of saved filenames', probe: true, savedNames: undefined },
  ])('retries other entries with $reason', async ({ probe, savedNames }) => {
    const source = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    state.mediaItems = [
      { id: 'saved', type: 'image', url: 'https://example.test/saved.jpg' },
      {
        id: 'unverified',
        type: 'image',
        url: 'https://example.test/small.jpg',
        ...(probe
          ? {
              originalUrl: source,
              metadata: { originalSourceResolution: { requestedUrl: source } },
            }
          : {}),
        downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
      },
      { id: 'missing', type: 'image', url: 'https://example.test/missing.jpg' },
    ];
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 3,
      filesSuccessful: 1,
      successfulFilenames: savedNames,
      filename: 'gallery.zip',
      code: 'SOURCE_UNAVAILABLE',
      sourceUnavailable: true,
      failedEntries: [
        { index: 1, url: '', filename: 'unverified.jpg', error: 'Unverified original' },
        {
          index: 2,
          url: 'https://example.test/missing.jpg',
          filename: 'missing.jpg',
          error: 'HTTP:503',
        },
      ],
    });
    state.downloadFailedEntries.mockResolvedValue({
      success: true,
      status: 'success',
      filesProcessed: 1,
      filesSuccessful: 1,
      filename: 'gallery-missing.zip',
      code: 'NONE',
      failedEntries: [],
    });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1, included: 1, omitted: 2 });
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledExactlyOnceWith(
      [
        expect.objectContaining({
          index: 2,
          filename: 'missing.jpg',
          media: expect.objectContaining({ id: 'missing' }),
        }),
      ],
      'gallery.zip',
      1,
      expect.any(Object)
    );
  });

  it('offers only the unresolved twentieth photo after a saved 19-entry ZIP and resolves its format before retry', async () => {
    const source = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    const saved = Array.from({ length: 19 }, (_, index): MediaInfo => ({
      id: `saved-${index}`,
      type: 'image',
      url: `https://pbs.twimg.com/media/SAVED${index}.jpg`,
      tweetId: '222',
      tweetUsername: 'author',
      attachmentOrdinal: index,
    }));
    const deferred: MediaInfo = {
      id: 'late',
      type: 'image',
      url: 'https://pbs.twimg.com/media/LATE?format=webp&name=small',
      originalUrl: source,
      tweetId: '222',
      tweetUsername: 'author',
      attachmentOrdinal: 19,
      downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
      metadata: {
        originalSourceResolution: {
          requestedUrl: source,
          selectedUrl: null,
          attempts: [{ url: source, status: 403, mime: null }],
          reason: 'probe-failed',
        },
      },
    };
    state.mediaItems = [...saved, deferred];
    const committed = saved.map((_, index) => `author_222_${index}.jpg`);
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 20,
      filesSuccessful: 19,
      successfulFilenames: committed,
      filename: 'gallery.zip',
      code: 'SOURCE_UNAVAILABLE',
      sourceUnavailable: true,
      failedEntries: [
        { index: 19, url: '', filename: 'author_222_19.webp', error: 'Unverified original' },
      ],
    });
    state.downloadFailedEntries.mockResolvedValue({
      success: true,
      status: 'success',
      filesProcessed: 1,
      filesSuccessful: 1,
      successfulFilenames: ['author_222_19.jpg'],
      filename: 'gallery-missing.zip',
      code: 'NONE',
      failedEntries: [],
    });
    const selectedJpeg = source.replace('format=webp', 'format=jpg');
    state.resolveOriginals
      .mockImplementationOnce(async (items: MediaInfo[]) => [...items])
      .mockImplementationOnce(async (items: MediaInfo[]) => [
        {
          ...items[0]!,
          originalUrl: selectedJpeg,
          downloadSource: { url: selectedJpeg, quality: 'cdn-original', provenance: 'dom' },
          metadata: {
            originalSourceResolution: {
              requestedUrl: source,
              selectedUrl: selectedJpeg,
              attempts: [],
            },
          },
        },
      ]);
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1, included: 19, omitted: 1 });
    await handler.recoverFailedEntries();
    expect(state.downloadBulk).toHaveBeenCalledOnce();
    expect(state.downloadFailedEntries).toHaveBeenCalledExactlyOnceWith(
      [
        expect.objectContaining({
          index: 19,
          unresolvedOriginal: true,
          media: expect.objectContaining({
            id: 'late',
            originalUrl: selectedJpeg,
            downloadSource: { url: selectedJpeg, quality: 'cdn-original', provenance: 'dom' },
          }),
        }),
      ],
      'gallery.zip',
      1,
      expect.objectContaining({
        domOriginalsResolved: true,
        reservedZipFilenames: committed,
      })
    );
    expect(state.applyObservedDownloadSources).toHaveBeenCalledTimes(2);
  });

  async function failSupplementaryArchive(format?: 'jpg' | 'png') {
    const source = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    const late: MediaInfo = {
      id: 'late',
      type: 'image',
      url: 'https://pbs.twimg.com/media/LATE?format=webp&name=small',
      originalUrl: source,
      downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
      metadata: { originalSourceResolution: { requestedUrl: source } },
    };
    const missing = { ...state.mediaItems[1]!, filename: 'missing.jpg' };
    state.mediaItems = [state.mediaItems[0]!, late, missing];
    const frozen = { index: 2, url: missing.url, filename: 'missing.jpg', error: 'HTTP:503' };
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 3,
      filesSuccessful: 1,
      successfulFilenames: ['saved.jpg'],
      filename: 'gallery.zip',
      code: 'SOURCE_UNAVAILABLE',
      failedEntries: [
        { index: 1, url: '', filename: 'late.webp', error: 'Unverified original' },
        frozen,
      ],
    });

    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    expect(state.bulkOutcome).toMatchObject({ recoverableCount: 2 });
    const url = format ? source.replace('format=webp', 'format=' + format) : missing.url;
    if (format) {
      state.resolveOriginals.mockResolvedValueOnce([
        {
          ...late,
          originalUrl: url,
          downloadSource: { url, quality: 'cdn-original', provenance: 'dom' },
        },
        missing,
      ]);
    }
    const filename = format ? 'saved-1.' + format : 'late.webp';
    state.downloadFailedEntries.mockResolvedValueOnce({
      success: false,
      status: 'error',
      filesProcessed: 2,
      filesSuccessful: 0,
      saveAttempted: false,
      code: 'ALL_FAILED',
      failedEntries: [
        {
          index: 0,
          url,
          filename,
          error: 'HTTP:503',
        },
        { ...frozen, index: 1 },
      ],
    });
    await handler.recoverFailedEntries();
    return { handler, url, filename, missing };
  }

  it('withdraws the entire pre-save retry when an unresolved entry reports another URL', async () => {
    const { handler } = await failSupplementaryArchive();
    expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
  });

  it.each(['jpg', 'png'] as const)(
    'freezes a late %s name after all supplementary entries fail before save',
    async (format) => {
      const { handler, url, filename, missing } = await failSupplementaryArchive(format);
      expect(state.bulkOutcome).toMatchObject({ recoverableCount: 2, supplementary: true });
      state.downloadFailedEntries.mockResolvedValueOnce({
        success: true,
        status: 'success',
        filesProcessed: 2,
        filesSuccessful: 2,
        code: 'NONE',
        filename: 'gallery-missing-2.zip',
      });
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).toHaveBeenNthCalledWith(
        2,
        [
          {
            index: 1,
            url,
            filename,
            media: expect.objectContaining({ id: 'late', originalUrl: url }),
          },
          {
            index: 2,
            url: missing.url,
            filename: 'missing.jpg',
            media: expect.objectContaining({ id: 'shown' }),
          },
        ],
        'gallery.zip',
        2,
        expect.objectContaining({ reservedZipFilenames: ['saved.jpg'] })
      );
      expect(state.status).toBe('handedOff');
      expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
    }
  );

  it('does not apply a late unresolved-source recovery after cancellation', async () => {
    const source = 'https://pbs.twimg.com/media/LATE?format=webp&name=orig';
    const deferred: MediaInfo = {
      id: 'late',
      type: 'image',
      url: 'https://pbs.twimg.com/media/LATE?format=webp&name=small',
      originalUrl: source,
      tweetId: '222',
      attachmentOrdinal: 1,
      downloadSource: { url: '', quality: 'unverified-original', provenance: 'dom' },
      metadata: {
        originalSourceResolution: {
          requestedUrl: source,
          selectedUrl: null,
          attempts: [{ url: source, status: 403, mime: null }],
          reason: 'probe-failed',
        },
      },
    };
    state.mediaItems = [
      { id: 'saved', type: 'image', url: 'https://pbs.twimg.com/media/SAVED.jpg' },
      deferred,
    ];
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      successfulFilenames: ['saved.jpg'],
      filename: 'gallery.zip',
      code: 'SOURCE_UNAVAILABLE',
      failedEntries: [{ index: 1, url: '', filename: 'late.jpg', error: 'Unverified original' }],
    });
    let finishProbe: ((items: MediaInfo[]) => void) | undefined;
    state.resolveOriginals
      .mockImplementationOnce(async (items: MediaInfo[]) => [...items])
      .mockImplementationOnce(
        () =>
          new Promise<MediaInfo[]>((resolve) => {
            finishProbe = resolve;
          })
      );
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    const pending = handler.recoverFailedEntries();
    await vi.waitFor(() => expect(finishProbe).toBeDefined());
    handler.cancelDownloads();
    finishProbe?.([
      { ...deferred, downloadSource: { url: source, quality: 'cdn-original', provenance: 'dom' } },
    ]);
    await pending;
    expect(state.downloadFailedEntries).not.toHaveBeenCalled();
    expect(state.applyObservedDownloadSources).toHaveBeenCalledOnce();
  });

  it('does not create missing-entry recovery for an initially all-failed selection', async () => {
    state.downloadBulk.mockResolvedValue({
      success: false,
      status: 'error',
      filesProcessed: 2,
      filesSuccessful: 0,
      saveAttempted: false,
      code: 'ALL_FAILED',
      filename: 'gallery.zip',
      failedEntries: [
        {
          index: 0,
          url: 'https://example.test/first.jpg',
          filename: 'first.jpg',
          error: 'HTTP:503',
        },
        {
          index: 1,
          url: 'https://example.test/shown.jpg',
          filename: 'shown.jpg',
          error: 'HTTP:503',
        },
      ],
    });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).not.toHaveBeenCalled();
    expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
  });

  it.each(['cancel', 'dismiss', 'replace'] as const)(
    'revokes a retained pre-save failure on %s',
    async (action) => {
      const failed = {
        index: 0,
        url: 'https://example.test/first.jpg',
        filename: 'first.jpg',
        error: 'HTTP:503',
      };
      state.downloadBulk.mockResolvedValue({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [failed],
        code: 'NONE',
      });
      state.downloadFailedEntries.mockResolvedValue({
        success: false,
        status: 'error',
        filesProcessed: 1,
        filesSuccessful: 0,
        saveAttempted: false,
        failedEntries: [failed],
        code: 'ALL_FAILED',
      });
      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      await handler.recoverFailedEntries();
      expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1 });
      if (action === 'cancel') {
        handler.cancelDownloads();
      } else if (action === 'dismiss') {
        handler.dismissOutcome();
      } else {
        state.sessionRevision += 1;
      }
      await handler.recoverFailedEntries();
      expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
    }
  );

  it('revokes failed-entry recovery on gallery replacement or dismissal', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      filename: 'gallery.zip',
      failedEntries: [
        { index: 0, url: 'https://example.test/first.jpg', filename: 'first.jpg', error: 'failed' },
      ],
      code: 'NONE',
    });
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    state.sessionRevision += 1;
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).not.toHaveBeenCalled();

    state.sessionRevision += 1;
    await handler.handleDownload('all');
    handler.dismissOutcome();
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).not.toHaveBeenCalled();
  });

  it('aborts an unresolved recovery on dismissal and ignores a late adapter handoff', async () => {
    state.downloadBulk.mockResolvedValue({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      filename: 'gallery.zip',
      failedEntries: [
        { index: 0, url: 'https://example.test/first.jpg', filename: 'first.jpg', error: 'failed' },
      ],
      code: 'NONE',
    });
    let resolveRecovery: ((value: unknown) => void) | undefined;
    state.downloadFailedEntries.mockReturnValue(
      new Promise((resolve) => {
        resolveRecovery = resolve;
      })
    );
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    const pending = handler.recoverFailedEntries();
    await vi.waitFor(() => expect(state.downloadFailedEntries).toHaveBeenCalledOnce());
    const signal = state.downloadFailedEntries.mock.calls[0]?.[3]?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    handler.dismissOutcome();
    expect(signal.aborted).toBe(true);
    expect(state.status).toBe('idle');
    expect(state.bulkOutcome).toBeNull();
    const outcomeCalls = state.setBulkDownloadOutcome.mock.calls.length;
    resolveRecovery?.({
      success: true,
      status: 'success',
      filesProcessed: 1,
      filesSuccessful: 1,
      filename: 'gallery-missing.zip',
      failedEntries: [],
      code: 'NONE',
    });
    await pending;
    expect(state.setBulkDownloadOutcome).toHaveBeenCalledTimes(outcomeCalls);
    expect(state.bulkOutcome).toBeNull();
    await handler.recoverFailedEntries();
    expect(state.downloadFailedEntries).toHaveBeenCalledOnce();
  });

  it.each(['close', 'session replacement'] as const)(
    'propagates %s to a supplementary archive after its UI wait times out',
    async (sessionEnd) => {
      state.downloadBulk.mockResolvedValueOnce({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [
          {
            index: 0,
            url: 'https://example.test/first.jpg',
            filename: 'first.jpg',
            error: 'failed',
          },
        ],
        code: 'NONE',
      });
      const terminal = Promise.withResolvers<unknown>();
      state.downloadFailedEntries.mockResolvedValueOnce({
        success: false,
        status: 'unconfirmed',
        confirmation: terminal.promise,
        filesProcessed: 1,
        filesSuccessful: 1,
        error: 'Browser archive download state is unknown',
        code: 'ARCHIVE_UNCONFIRMED',
      });
      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      await handler.recoverFailedEntries();
      expect(state.status).toBe('idle');
      expect(state.bulkOutcome).toMatchObject({
        reason: 'zipSaveUnconfirmed',
        supplementary: true,
      });
      const signal = state.downloadFailedEntries.mock.calls[0]?.[3]?.signal as AbortSignal;
      expect(signal.aborted).toBe(false);

      if (sessionEnd === 'session replacement') {
        state.sessionRevision += 1;
      }
      handler.cancelDownloads();
      expect(signal.aborted).toBe(true);
      expect(state.bulkOutcome).toBeNull();

      state.downloadBulk.mockResolvedValueOnce({
        success: true,
        status: 'success',
        filesProcessed: 2,
        filesSuccessful: 2,
        filename: 'next.zip',
        code: 'NONE',
      });
      await handler.handleDownload('all');
      expect(state.downloadBulk.mock.calls[1]?.[1]?.signal.aborted).toBe(false);
      expect(state.status).toBe('handedOff');
      const nextOutcome = state.bulkOutcome;
      terminal.resolve({
        success: true,
        status: 'success',
        filesProcessed: 1,
        filesSuccessful: 1,
        code: 'NONE',
      });
      await Promise.resolve();
      expect(state.bulkOutcome).toBe(nextOutcome);
      expect(state.bulkOutcome).toMatchObject({ included: 2, omitted: 0 });
    }
  );

  it.each(['throw', 'cancel'] as const)(
    'retires the in-flight recovery marker after an adapter %s before another ZIP starts',
    async (result) => {
      state.downloadBulk.mockResolvedValueOnce({
        success: true,
        status: 'partial',
        filesProcessed: 2,
        filesSuccessful: 1,
        filename: 'gallery.zip',
        failedEntries: [
          {
            index: 0,
            url: 'https://example.test/first.jpg',
            filename: 'first.jpg',
            error: 'failed',
          },
        ],
        code: 'NONE',
      });
      if (result === 'throw') {
        state.downloadFailedEntries.mockRejectedValueOnce(new Error('recovery adapter failed'));
      } else {
        state.downloadFailedEntries.mockResolvedValueOnce({ code: 'CANCELLED' });
      }
      const handler = createDownloadHandler();
      await handler.handleDownload('all');
      expect(state.bulkOutcome).toMatchObject({ recoverableCount: 1 });

      await handler.recoverFailedEntries();
      expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');

      let resolveOrdinary: ((value: unknown) => void) | undefined;
      state.downloadBulk.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOrdinary = resolve;
        })
      );
      const ordinary = handler.handleDownload('all');
      await vi.waitFor(() => expect(state.downloadBulk).toHaveBeenCalledTimes(2));
      expect(state.status).toBe('working');
      expect(state.bulkOutcome).not.toHaveProperty('recoverableCount');
      resolveOrdinary?.({
        success: true,
        status: 'success',
        filesProcessed: 2,
        filesSuccessful: 2,
        filename: 'next.zip',
        code: 'NONE',
      });
      await ordinary;
      expect(state.bulkOutcome).toMatchObject({ included: 2, omitted: 0 });
    }
  );

  it('dismissing a previous result does not cancel a separate ordinary download', async () => {
    state.downloadBulk.mockResolvedValueOnce({
      success: true,
      status: 'partial',
      filesProcessed: 2,
      filesSuccessful: 1,
      filename: 'gallery.zip',
      failedEntries: [
        { index: 0, url: 'https://example.test/first.jpg', filename: 'first.jpg', error: 'failed' },
      ],
      code: 'NONE',
    });
    let resolveOrdinary: ((value: unknown) => void) | undefined;
    state.downloadBulk.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOrdinary = resolve;
      })
    );
    const handler = createDownloadHandler();
    await handler.handleDownload('all');
    const pending = handler.handleDownload('all');
    await vi.waitFor(() => expect(state.downloadBulk).toHaveBeenCalledTimes(2));
    const signal = state.downloadBulk.mock.calls[1]?.[1]?.signal as AbortSignal;
    handler.dismissOutcome();
    expect(signal.aborted).toBe(false);
    expect(state.status).toBe('working');
    resolveOrdinary?.({
      success: true,
      status: 'success',
      filesProcessed: 2,
      filesSuccessful: 2,
      filename: 'next.zip',
      code: 'NONE',
    });
    await pending;
    expect(state.bulkOutcome).toMatchObject({ included: 2, omitted: 0 });
  });
});
