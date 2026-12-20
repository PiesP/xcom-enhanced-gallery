import { ArchiveConfirmationPending } from '@shared/error/archive-confirmation';
import { BLOB_URL_REVOKE_DELAY_MS, DOWNLOAD_TIMEOUT_MS } from '@constants/performance';
import type {
  DownloadArchiveStatusResponse,
  DownloadBlobStatusRequestMessage,
  DownloadBlobUrlRequestMessage,
} from '@extension/extension-message-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const { sendMessage } = vi.hoisted(() => ({
  sendMessage: vi.fn(),
}));

vi.mock('@platform/chrome-runtime', () => ({
  browserApi: {
    runtime: { sendMessage },
  },
}));

import { MV3DownloadAdapter } from '@platform/mv3-download-adapters';

describe('MV3DownloadAdapter', () => {
  beforeEach(() => {
    sendMessage.mockReset();
    sendMessage.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function mockBlobUrls(): { revoke: ReturnType<typeof vi.fn> } {
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(): string {
          return 'blob:https://x.com/native-resource';
        }
        static override revokeObjectURL(url: string): void {
          revoke(url);
        }
      }
    );
    return { revoke };
  }

  it('transfers the Firefox ZIP Blob without creating a page URL', async () => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const create = vi.spyOn(URL, 'createObjectURL');
    const released = vi.fn();
    const blob = new Blob(['zip'], { type: 'application/zip' });
    try {
      sendMessage.mockResolvedValueOnce({ success: true, data: 'issued-ticket' });
      await new MV3DownloadAdapter().downloadBlob(blob, 'fixture.zip', undefined, released);
      expect(sendMessage).toHaveBeenNthCalledWith(1, {
        type: 'PREPARE_FIREFOX_ZIP_REQUEST',
        payload: {},
      });
      expect(sendMessage).toHaveBeenNthCalledWith(2, {
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: { blob, filename: 'fixture.zip', requestId: 'issued-ticket' },
      });
      expect(create).not.toHaveBeenCalled();
      expect(released).toHaveBeenCalledOnce();
    } finally {
      create.mockRestore();
    }
  });

  it.each(['resolve', 'reject'] as const)(
    'releases a Firefox ZIP on Stop before a late ticket can %s',
    async (outcome) => {
      vi.useFakeTimers();
      vi.stubGlobal('__FIREFOX_EXTENSION__', true);
      const controller = new AbortController();
      const released = vi.fn();
      const ticket = Promise.withResolvers<unknown>();
      sendMessage.mockReturnValueOnce(ticket.promise);
      const save = new MV3DownloadAdapter().downloadBlob(
        new Blob(['zip'], { type: 'application/zip' }),
        'fixture.zip',
        controller.signal,
        released
      );
      const observed = save.catch((error: unknown) => error);
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'PREPARE_FIREFOX_ZIP_REQUEST',
        payload: {},
      });
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(released).toHaveBeenCalledOnce();
      expect(await observed).toMatchObject({ name: 'AbortError' });

      if (outcome === 'resolve') {
        ticket.resolve({ success: true, data: 'late-ticket' });
      } else {
        ticket.reject(new Error('Background closed'));
      }
      await vi.advanceTimersByTimeAsync(500);
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(released).toHaveBeenCalledOnce();
    }
  );

  it.each(['complete', 'interrupted', 'abort'] as const)(
    'reconciles a lost Firefox response through %s without resending the ZIP',
    async (outcome) => {
      vi.useFakeTimers();
      vi.stubGlobal('__FIREFOX_EXTENSION__', true);
      const controller = new AbortController();
      const released = vi.fn();
      let state: 'active' | 'terminal' = 'active';
      sendMessage
        .mockResolvedValueOnce({ success: true, data: 'issued-ticket' })
        .mockRejectedValueOnce(new Error('Background closed'))
        .mockImplementation(async (message: { payload: { requestId: string } }) => ({
          success: true,
          data: {
            requestId: message.payload.requestId,
            status: state,
            ...(state === 'terminal' && outcome === 'complete' ? { completed: true } : {}),
          },
        }));
      const save = new MV3DownloadAdapter().downloadBlob(
        new Blob(['zip'], { type: 'application/zip' }),
        'fixture.zip',
        controller.signal,
        released
      );
      const observed = save.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(released).not.toHaveBeenCalled();
      if (outcome === 'abort') {
        controller.abort();
        expect(await observed).toMatchObject({ name: 'AbortError' });
        expect(released).not.toHaveBeenCalled();
      }
      state = 'terminal';
      await vi.advanceTimersByTimeAsync(500);
      if (outcome === 'complete') {
        expect(await observed).toBeUndefined();
      } else if (outcome === 'interrupted') {
        expect(await observed).toMatchObject({ message: 'Background closed' });
      }
      expect(released).toHaveBeenCalledOnce();
      expect(
        sendMessage.mock.calls.filter(
          ([message]) => message.type === 'DOWNLOAD_FIREFOX_ZIP_REQUEST'
        )
      ).toHaveLength(1);
    }
  );

  it('cancels locally and reconciles when sending the native cancel throws synchronously', async () => {
    vi.useFakeTimers();
    const { revoke } = mockBlobUrls();
    const released = vi.fn();
    const controller = new AbortController();
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_BLOB_URL_REQUEST') {
        return new Promise(() => undefined);
      }
      if (message.type === 'DOWNLOAD_CANCEL_REQUEST') {
        throw new Error('Runtime unavailable');
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'terminal' },
      });
    });
    const pending = new MV3DownloadAdapter().downloadBlob(
      new Blob(['a']),
      'a.txt',
      controller.signal,
      released
    );
    const observed = pending.catch((error: unknown) => error);
    controller.abort();
    expect(await observed).toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(revoke).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
  });

  it('retains the object URL and owner through an active native download after a failed response', async () => {
    vi.useFakeTimers();
    const { revoke } = mockBlobUrls();
    const released = vi.fn();
    let status = 'active';
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_BLOB_URL_REQUEST') {
        return Promise.resolve({
          success: false,
          error: 'Download timed out',
          data: { requestId: message.payload.requestId, terminal: false },
        });
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status },
      });
    });

    const adapter = new MV3DownloadAdapter();
    await expect(
      adapter.downloadBlob(new Blob(['native']), 'native.txt', undefined, released)
    ).rejects.toThrow('Download timed out');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(revoke).not.toHaveBeenCalled();
    expect(released).not.toHaveBeenCalled();

    status = 'terminal';
    await vi.advanceTimersByTimeAsync(1_000);
    expect(revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(7_000);
    expect(revoke).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
    expect(
      sendMessage.mock.calls.some(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_BLOB_STATUS_REQUEST'
      )
    ).toBe(true);
  });

  it('holds an ambiguous abort until an exact terminal status is confirmed', async () => {
    vi.useFakeTimers();
    const { revoke } = mockBlobUrls();
    const released = vi.fn();
    const controller = new AbortController();
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_BLOB_URL_REQUEST') {
        return new Promise(() => undefined);
      }
      if (message.type === 'DOWNLOAD_CANCEL_REQUEST') {
        return Promise.resolve({ success: true });
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'unknown' },
      });
    });

    const adapter = new MV3DownloadAdapter();
    const pending = adapter.downloadBlob(
      new Blob(['native']),
      'native.txt',
      controller.signal,
      released
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(revoke).not.toHaveBeenCalled();
    expect(released).not.toHaveBeenCalled();
    expect(
      sendMessage.mock.calls.some(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_CANCEL_REQUEST'
      )
    ).toBe(true);
    expect(
      sendMessage.mock.calls.some(
        ([message]) =>
          (message as { type: string; payload: { cancelRequested?: boolean } }).type ===
            'DOWNLOAD_BLOB_STATUS_REQUEST' &&
          (message as { payload: { cancelRequested?: boolean } }).payload.cancelRequested === true
      )
    ).toBe(true);
  });

  it('releases a known terminal failure once after the delay', async () => {
    vi.useFakeTimers();
    const { revoke } = mockBlobUrls();
    const released = vi.fn();
    sendMessage.mockImplementation((message: { payload: { requestId: string } }) =>
      Promise.resolve({
        success: false,
        error: 'Download interrupted',
        data: { requestId: message.payload.requestId, terminal: true },
      })
    );

    await expect(
      new MV3DownloadAdapter().downloadBlob(new Blob(['native']), 'native.txt', undefined, released)
    ).rejects.toThrow('Download interrupted');
    await vi.advanceTimersByTimeAsync(1_999);
    expect(revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(revoke).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
  });

  it('releases an aborted or undispatched Blob without starting a native request', async () => {
    vi.useFakeTimers();
    const { revoke } = mockBlobUrls();
    const adapter = new MV3DownloadAdapter();
    const controller = new AbortController();
    controller.abort();
    const abortedRelease = vi.fn();
    await expect(
      adapter.downloadBlob(new Blob(['native']), 'native.txt', controller.signal, abortedRelease)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortedRelease).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();

    const undispatchedRelease = vi.fn();
    sendMessage.mockImplementationOnce(() => {
      throw new Error('No message channel');
    });
    await expect(
      adapter.downloadBlob(new Blob(['native']), 'native.txt', undefined, undispatchedRelease)
    ).rejects.toThrow('No message channel');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(revoke).toHaveBeenCalledOnce();
    expect(undispatchedRelease).toHaveBeenCalledOnce();
  });

  it('releases ownership when createObjectURL fails before dispatch', async () => {
    const released = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(): string {
          throw new Error('Blob URL unavailable');
        }
      }
    );

    await expect(
      new MV3DownloadAdapter().downloadBlob(new Blob(['native']), 'native.txt', undefined, released)
    ).rejects.toThrow('Blob URL unavailable');
    expect(released).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('does not send a cancellation for a download that never started', async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = new MV3DownloadAdapter();

    await expect(
      adapter.download(
        'https://pbs.twimg.com/media/example.jpg',
        'example.jpg',
        undefined,
        controller.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reconciles a lost reply to the original completed ID without redispatch', async () => {
    const url = 'https://pbs.twimg.com/media/example.jpg';
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'complete' },
      });
    });

    await expect(new MV3DownloadAdapter().download(url, 'example.jpg')).resolves.toBeUndefined();
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
      type: 'DOWNLOAD_REQUEST',
      payload: { url, filename: 'example.jpg', mode: 'direct' },
    });
  });

  it('returns the observed CDN basename separately from a successful requested name', async () => {
    sendMessage.mockImplementation(
      (message: { type: string; payload: { requestId: string; filename: string } }) =>
        Promise.resolve({
          success: true,
          data: {
            requestId: message.payload.requestId,
            status: 'complete',
            requestedFilename: message.payload.filename,
            observedFilename: 'HWXMF0bbcAEnfk6.jpg',
            filenameConforms: false,
          },
        })
    );

    await expect(
      new MV3DownloadAdapter().download(
        'https://pbs.twimg.com/media/HWXMF0bbcAEnfk6.jpg',
        'author_222_1.jpg'
      )
    ).resolves.toEqual({
      requestedFilename: 'author_222_1.jpg',
      observedFilename: 'HWXMF0bbcAEnfk6.jpg',
      filenameConforms: false,
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({ type: 'DOWNLOAD_REQUEST' });
  });

  it('preserves a conforming native conflict suffix without a second request', async () => {
    sendMessage.mockImplementation(
      (message: { payload: { requestId: string; filename: string } }) =>
        Promise.resolve({
          success: true,
          data: {
            requestId: message.payload.requestId,
            status: 'complete',
            requestedFilename: message.payload.filename,
            observedFilename: 'author_222_1 (1).jpg',
            filenameConforms: true,
          },
        })
    );

    await expect(
      new MV3DownloadAdapter().download(
        'https://pbs.twimg.com/media/example.jpg',
        'author_222_1.jpg'
      )
    ).resolves.toEqual({
      requestedFilename: 'author_222_1.jpg',
      observedFilename: 'author_222_1 (1).jpg',
      filenameConforms: true,
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('forwards native name metadata after a lost completion reply via status', async () => {
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      return Promise.resolve({
        success: true,
        data: {
          requestId: message.payload.requestId,
          status: 'complete',
          requestedFilename: 'author_222_1.jpg',
          observedFilename: 'HWXMF0bbcAEnfk6.jpg',
          filenameConforms: false,
        },
      });
    });

    await expect(
      new MV3DownloadAdapter().download(
        'https://pbs.twimg.com/media/example.jpg',
        'author_222_1.jpg'
      )
    ).resolves.toEqual({
      requestedFilename: 'author_222_1.jpg',
      observedFilename: 'HWXMF0bbcAEnfk6.jpg',
      filenameConforms: false,
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
    expect(
      sendMessage.mock.calls.some(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_DIRECT_STATUS_REQUEST'
      )
    ).toBe(true);
  });

  it('drops untrusted name metadata that does not match the request or is not a basename', async () => {
    const adapter = new MV3DownloadAdapter();
    sendMessage.mockImplementation((message: { payload: { requestId: string } }) =>
      Promise.resolve({
        success: true,
        data: {
          requestId: message.payload.requestId,
          status: 'complete',
          requestedFilename: 'another.jpg',
          observedFilename: 'another.jpg',
          filenameConforms: true,
        },
      })
    );
    await expect(
      adapter.download('https://pbs.twimg.com/media/example.jpg', 'author_222_1.jpg')
    ).resolves.toBeUndefined();

    sendMessage.mockImplementation((message: { payload: { requestId: string } }) =>
      Promise.resolve({
        success: true,
        data: {
          requestId: message.payload.requestId,
          status: 'complete',
          requestedFilename: 'author_222_1.jpg',
          observedFilename: 'C:\\Downloads\\other.jpg',
          filenameConforms: false,
        },
      })
    );
    await expect(
      adapter.download('https://pbs.twimg.com/media/example.jpg', 'author_222_1.jpg')
    ).resolves.toEqual({ requestedFilename: 'author_222_1.jpg' });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(2);
  });

  it.each(['active reply', 'lost reply'])(
    'waits past the initial checks for one %s download to complete',
    async (replyKind) => {
      vi.useFakeTimers();
      let nativeStatus = 'active';
      const url = 'https://pbs.twimg.com/media/example.jpg';
      sendMessage.mockImplementation(
        (message: { type: string; payload: { requestId: string } }) => {
          if (message.type === 'DOWNLOAD_REQUEST') {
            return replyKind === 'lost reply'
              ? Promise.reject(new Error('Worker reply lost'))
              : Promise.resolve({
                  success: false,
                  data: { requestId: message.payload.requestId, status: 'active' },
                });
          }
          return Promise.resolve({
            success: true,
            data: { requestId: message.payload.requestId, status: nativeStatus },
          });
        }
      );

      let settled = false;
      const pending = new MV3DownloadAdapter().download(url, 'example.jpg').finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(4_000);
      expect(settled).toBe(false);
      expect(
        sendMessage.mock.calls.filter(
          ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
        )
      ).toHaveLength(1);

      nativeStatus = 'complete';
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toBeUndefined();
      expect(
        sendMessage.mock.calls.filter(
          ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
        )
      ).toHaveLength(1);
    }
  );

  it('reports a terminal interrupted download without a Blob replacement', async () => {
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'interrupted' },
      });
    });

    await expect(
      new MV3DownloadAdapter().download('https://pbs.twimg.com/media/example.jpg', 'example.jpg')
    ).rejects.toThrow('Browser download was interrupted');
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
  });

  it('cancels the original request while an active download remains pending', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      if (message.type === 'DOWNLOAD_CANCEL_REQUEST') {
        return Promise.resolve({ success: true });
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'active' },
      });
    });
    const adapter = new MV3DownloadAdapter();
    const pending = adapter.download(
      'https://pbs.twimg.com/media/example.jpg',
      'example.jpg',
      undefined,
      controller.signal
    );
    let settled = false;
    const outcome = pending.catch((error: unknown) => {
      settled = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(settled).toBe(false);

    const firstMessage = sendMessage.mock.calls[0]?.[0] as {
      payload: { requestId: string };
    };
    controller.abort();
    expect(await outcome).toMatchObject({ name: 'AbortError' });

    expect(
      sendMessage.mock.calls.find(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_CANCEL_REQUEST'
      )?.[0]
    ).toEqual({
      type: 'DOWNLOAD_CANCEL_REQUEST',
      payload: {
        requestId: firstMessage.payload.requestId,
        url: 'https://pbs.twimg.com/media/example.jpg',
      },
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
  });

  it('keeps an unknown original request cancellable after the bounded checks settle', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      if (message.type === 'DOWNLOAD_CANCEL_REQUEST') {
        return Promise.resolve({ success: true });
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'unknown' },
      });
    });

    const pending = new MV3DownloadAdapter().download(
      'https://pbs.twimg.com/media/example.jpg',
      'example.jpg',
      undefined,
      controller.signal
    );
    const outcome = expect(pending).rejects.toThrow('Browser download state is unknown');
    await vi.advanceTimersByTimeAsync(4_000);
    await outcome;

    const request = sendMessage.mock.calls[0]?.[0] as { payload: { requestId: string } };
    controller.abort();
    expect(
      sendMessage.mock.calls.find(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_CANCEL_REQUEST'
      )?.[0]
    ).toEqual({
      type: 'DOWNLOAD_CANCEL_REQUEST',
      payload: {
        requestId: request.payload.requestId,
        url: 'https://pbs.twimg.com/media/example.jpg',
      },
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
  });

  it('requests cancellation of the active original when the deadline expires', async () => {
    vi.useFakeTimers();
    sendMessage.mockImplementation((message: { type: string; payload: { requestId: string } }) => {
      if (message.type === 'DOWNLOAD_REQUEST') {
        return Promise.reject(new Error('Worker reply lost'));
      }
      if (message.type === 'DOWNLOAD_CANCEL_REQUEST') {
        return Promise.resolve({ success: true });
      }
      return Promise.resolve({
        success: true,
        data: { requestId: message.payload.requestId, status: 'active' },
      });
    });

    const pending = new MV3DownloadAdapter().download(
      'https://pbs.twimg.com/media/example.jpg',
      'example.jpg'
    );
    const outcome = expect(pending).rejects.toThrow('Browser download state is unknown');
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    await outcome;

    const request = sendMessage.mock.calls[0]?.[0] as { payload: { requestId: string } };
    expect(
      sendMessage.mock.calls.find(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_CANCEL_REQUEST'
      )?.[0]
    ).toEqual({
      type: 'DOWNLOAD_CANCEL_REQUEST',
      payload: {
        requestId: request.payload.requestId,
        url: 'https://pbs.twimg.com/media/example.jpg',
      },
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === 'DOWNLOAD_REQUEST'
      )
    ).toHaveLength(1);
  });
});

const capability = 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST';
const supported = ({ payload }: { payload: { requestId: string } }) =>
  Promise.resolve({ success: true, data: { requestId: payload.requestId, archiveProtocol: 1 } });

it.each([
  'unsupported',
  'empty',
  'wrong request',
  'wrong version',
  'rejected',
  'thrown',
  'timeout',
  'Stop',
  'Stop after reply',
])('releases an archive before URL creation on failed discovery (%s)', async (scenario) => {
  vi.useFakeTimers();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://x.com/unexpected');
  const release = vi.fn();
  const duplicate = vi.fn();
  const abort = new AbortController();
  const reply = Promise.withResolvers<unknown>();
  sendMessage.mockReset().mockImplementationOnce(() => {
    if (scenario === 'thrown') {
      throw new Error('runtime unavailable');
    }
    return reply.promise;
  });
  try {
    const adapter = new MV3DownloadAdapter();
    const zip = new Blob(['zip'], { type: 'application/zip' });
    const outcome = adapter
      .downloadBlob(zip, 'Owner.zip', abort.signal, release)
      .catch((error: unknown) => error);
    const [probe] = sendMessage.mock.calls[0]!;
    expect(probe).toEqual({ type: capability, payload: { requestId: expect.any(String) } });
    if (scenario !== 'thrown') {
      await expect(adapter.downloadBlob(zip, 'owner.zip', undefined, duplicate)).rejects.toThrow(
        'still being reconciled'
      );
      expect(duplicate).toHaveBeenCalledOnce();
    }
    const data = { requestId: probe.payload.requestId, archiveProtocol: 1 };
    if (scenario === 'Stop after reply') {
      reply.resolve({ success: true, data });
      abort.abort();
    } else if (scenario === 'Stop') {
      abort.abort();
    } else if (scenario === 'rejected') {
      reply.reject(new Error('runtime disconnected'));
    } else if (scenario === 'timeout') {
      await vi.advanceTimersByTimeAsync(5000);
    } else if (scenario === 'empty') {
      reply.resolve(undefined);
    } else if (scenario === 'wrong version') {
      reply.resolve({ success: true, data: { ...data, archiveProtocol: 2 } });
    } else if (scenario === 'wrong request') {
      reply.resolve({ success: true, data: { ...data, requestId: 'peer' } });
    } else {
      reply.resolve({ success: false, error: 'Unknown message type' });
    }
    expect(await outcome).toBeInstanceOf(Error);
    if (scenario.startsWith('Stop')) {
      expect(await outcome).toMatchObject({ name: 'AbortError' });
    }
    reply.resolve({ success: true, data });
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    sendMessage.mockResolvedValueOnce({ success: false });
    await expect(adapter.downloadBlob(zip, 'owner.zip')).rejects.toThrow('archive protocol');
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('starts the archive admission window after a suspended discovery', async () => {
  vi.useFakeTimers();
  const objectUrl = 'blob:https://x.com/after-suspend';
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const reply = Promise.withResolvers<unknown>();
  sendMessage
    .mockReset()
    .mockReturnValueOnce(reply.promise)
    .mockImplementationOnce(async ({ payload }: DownloadBlobUrlRequestMessage) => ({
      success: true,
      data: { requestId: payload.requestId, objectUrl, downloadId: 901, status: 'complete' },
    }));
  try {
    const result = new MV3DownloadAdapter().downloadBlob(
      new Blob(['zip'], { type: 'application/zip' }),
      'resume.zip'
    );
    const [probe] = sendMessage.mock.calls[0]!;
    vi.setSystemTime(Date.now() + 60_001);
    reply.resolve(await supported(probe));
    await result;
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({
      type: 'DOWNLOAD_ARCHIVE_REQUEST',
      payload: { requestId: String(Date.now()) + ':' + probe.payload.requestId },
    });
    await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('reconciles a lost archive response and releases the original Blob URL exactly once', async () => {
  vi.useFakeTimers();
  const archiveType = 'application/zip';
  const objectUrl = 'blob:https://x.com/archive-recovery';
  const revoke = vi.fn();
  const release = vi.fn();
  const retryRelease = vi.fn();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
  let terminal = false;
  sendMessage
    .mockReset()
    .mockImplementation(
      async (message: { type: string; payload: { requestId: string; archive?: boolean } }) => {
        if (message.type === capability) {
          return supported(message);
        }
        expect(message.payload.archive).toBe(true);
        if (message.type === 'DOWNLOAD_ARCHIVE_REQUEST') {
          throw new Error('Worker restarted while browser held allocation');
        }
        return {
          success: true,
          data: {
            requestId: message.payload.requestId,
            objectUrl: terminal ? objectUrl : objectUrl + '-peer',
            downloadId: 1401,
            status: 'complete',
          },
        };
      }
    );
  try {
    const adapter = new MV3DownloadAdapter();
    const archive = new Blob(['zip'], { type: archiveType });
    const pending = adapter.downloadBlob(archive, 'Owned.zip', undefined, release);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(
      adapter.downloadBlob(archive, 'owned.zip', undefined, retryRelease)
    ).rejects.toThrow('still being reconciled');
    expect(retryRelease).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    terminal = true;
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toBeUndefined();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
    expect(release).toHaveBeenCalledOnce();
    expect(
      sendMessage.mock.calls.filter(([message]) => message.type === 'DOWNLOAD_ARCHIVE_REQUEST')
    ).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('never retries an unknown archive command as an ordinary Blob save', async () => {
  vi.useFakeTimers();
  const release = vi.fn();
  const objectUrl = 'blob:https://x.com/mixed-version';
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  sendMessage
    .mockReset()
    .mockImplementationOnce(supported)
    .mockResolvedValue({ success: false, error: 'Unknown message type' });
  try {
    const adapter = new MV3DownloadAdapter();
    const zip = new Blob(['zip'], { type: 'application/zip' });
    const result = adapter
      .downloadBlob(zip, 'Owner.zip', undefined, release)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS + 1);
    const pending = await result;
    expect(pending).toBeInstanceOf(ArchiveConfirmationPending);
    expect(pending).toMatchObject({ message: 'Browser archive download state is unknown' });
    await expect(adapter.downloadBlob(zip, 'Owner.zip')).rejects.toThrow('still being reconciled');
    expect(revoke).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    const [probe, first, ...polls] = sendMessage.mock.calls.map(([message]) => message);
    expect(probe).toEqual({
      type: capability,
      payload: { requestId: first.payload.requestId.split(':')[1] },
    });
    expect(first.type).toBe('DOWNLOAD_ARCHIVE_REQUEST');
    expect(polls.length).toBeGreaterThan(0);
    for (const poll of polls) {
      expect(poll).toMatchObject({
        type: 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
        payload: { requestId: first.payload.requestId, objectUrl, archive: true },
      });
    }
    sendMessage.mockResolvedValue({
      success: true,
      data: { requestId: first.payload.requestId, objectUrl, downloadId: 1402, status: 'complete' },
    });
    await vi.advanceTimersByTimeAsync(5000 + BLOB_URL_REVOKE_DELAY_MS);
    await expect((pending as ArchiveConfirmationPending).terminal).resolves.toBe('complete');
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it.each(['cancel reply first', 'ordinary reply first', 'terminal before Stop'] as const)(
  'preserves exact archive ownership with %s',
  async (order) => {
    vi.useFakeTimers();
    const objectUrl = 'blob:https://x.com/held-archive';
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
    const release = vi.fn();
    const retryRelease = vi.fn();
    const heldStatus = Promise.withResolvers<unknown>();
    const stopStatus = Promise.withResolvers<unknown>();
    const dispatched = Promise.withResolvers<unknown>();
    sendMessage
      .mockReset()
      .mockImplementationOnce(supported)
      .mockImplementation(
        (message: DownloadBlobStatusRequestMessage | DownloadBlobUrlRequestMessage) => {
          if (message.type === 'DOWNLOAD_ARCHIVE_REQUEST') {
            return dispatched.promise;
          }
          if (message.type !== 'DOWNLOAD_ARCHIVE_STATUS_REQUEST') {
            throw new Error('Unexpected legacy Blob message');
          }
          return message.payload.cancelRequested ? stopStatus.promise : heldStatus.promise;
        }
      );
    try {
      const adapter = new MV3DownloadAdapter();
      const abort = new AbortController();
      const zip = new Blob(['zip'], { type: 'application/zip' });
      const result = adapter.downloadBlob(zip, 'Owner.zip', abort.signal, release);
      const outcome = result.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      const { requestId } = sendMessage.mock.calls[1]![0].payload;
      const statusRequest = {
        type: 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
        payload: { requestId, objectUrl, archive: true },
      };
      const terminal = (status: DownloadArchiveStatusResponse['status']) => ({
        success: true,
        data: { requestId, objectUrl, downloadId: 1402, status },
      });

      await vi.advanceTimersByTimeAsync(250);
      expect(sendMessage).toHaveBeenLastCalledWith(statusRequest);
      if (order === 'terminal before Stop') {
        heldStatus.resolve(terminal('complete'));
        expect(await outcome).toBeUndefined();
        abort.abort();
        expect(sendMessage).toHaveBeenCalledTimes(3);
      } else {
        abort.abort();
        expect(await outcome).toMatchObject({ name: 'AbortError' });
        // The ordinary status promise is still held and no time has elapsed.
        expect(sendMessage).toHaveBeenLastCalledWith({
          ...statusRequest,
          payload: { ...statusRequest.payload, cancelRequested: true },
        });
        await expect(
          adapter.downloadBlob(zip, 'owner.ZIP', undefined, retryRelease)
        ).rejects.toThrow('still being reconciled');
        expect(createUrl).toHaveBeenCalledOnce();
        expect(retryRelease).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();

        if (order === 'cancel reply first') {
          stopStatus.resolve(terminal('cancelled'));
        } else {
          heldStatus.resolve(terminal('complete'));
        }
      }
      await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
      expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
      expect(release).toHaveBeenCalledOnce();

      const messagesAtRelease = sendMessage.mock.calls.length;
      heldStatus.resolve(terminal('complete'));
      stopStatus.resolve(terminal('cancelled'));
      dispatched.resolve(terminal('complete'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sendMessage).toHaveBeenCalledTimes(messagesAtRelease);
      expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
      expect(release).toHaveBeenCalledOnce();
      expect(
        sendMessage.mock.calls.filter(([message]) => message.type === 'DOWNLOAD_ARCHIVE_REQUEST')
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  }
);

it.each([
  'complete',
  'cancelled',
  'interrupted',
  'held',
  'wrong request',
  'wrong URL',
  'invalid ID',
  'lost',
] as const)(
  'reconciles two archive status lookups when the first reply is %s',
  async (scenario) => {
    vi.useFakeTimers();
    const objectUrl = 'blob:https://x.com/late-archive';
    vi.spyOn(URL, 'createObjectURL').mockReturnValue(objectUrl);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const release = vi.fn();
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    sendMessage
      .mockReset()
      .mockImplementationOnce(supported)
      .mockRejectedValueOnce(new Error('Start reply lost'))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue({ success: false });
    try {
      const adapter = new MV3DownloadAdapter();
      const zip = new Blob(['zip'], { type: 'application/zip' });
      const outcome = vi.fn();
      const pending = adapter.downloadBlob(zip, 'Owner.zip', undefined, release).then(
        () => outcome('complete'),
        (error: Error) => outcome(error.name === 'AbortError' ? 'cancelled' : error.message)
      );
      await vi.advanceTimersByTimeAsync(6_000);
      const { requestId } = sendMessage.mock.calls[1]![0].payload;
      const poll = {
        type: 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
        payload: { requestId, objectUrl, archive: true },
      };
      expect(sendMessage.mock.calls.slice(2)).toEqual([[poll], [poll]]);
      await expect(adapter.downloadBlob(zip, 'OWNER.zip')).rejects.toThrow(
        'still being reconciled'
      );
      expect(outcome).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();

      const data = { requestId, objectUrl, downloadId: 1404, status: 'complete' };
      const terminal =
        scenario === 'complete' || scenario === 'interrupted' || scenario === 'cancelled';
      if (terminal) {
        first.resolve({ success: true, data: { ...data, status: scenario } });
      } else {
        if (scenario === 'lost') {
          first.reject(new Error('Worker stopped'));
        } else if (scenario !== 'held') {
          const mismatch = {
            'wrong request': { requestId: 'peer' },
            'wrong URL': { objectUrl: objectUrl + '-peer' },
            'invalid ID': { downloadId: 0 },
          }[scenario];
          first.resolve({ success: true, data: { ...data, ...mismatch } });
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).not.toHaveBeenCalled();
        second.resolve({ success: true, data });
      }
      await vi.advanceTimersByTimeAsync(BLOB_URL_REVOKE_DELAY_MS);
      const expected =
        scenario === 'interrupted'
          ? 'Browser archive download was interrupted'
          : scenario === 'cancelled'
            ? 'cancelled'
            : 'complete';
      expect(outcome).toHaveBeenCalledExactlyOnceWith(expected);
      await pending;
      expect(release).toHaveBeenCalledOnce();
      const remaining = terminal ? second : first;
      remaining.resolve({ success: true, data: { ...data, status: 'cancelled' } });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sendMessage).toHaveBeenCalledTimes(4);
      expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
      expect(release).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  }
);
