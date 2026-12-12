import { webcrypto } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void
) => boolean | undefined;

type StartupListener = () => void | Promise<void>;

const documentId = '82a42e38-1eaf-41f5-bd13-4a5617518565';

function firefoxSender(tabId: number) {
  return {
    id: 'extension-id',
    tab: { id: tabId },
    frameId: 0,
    documentId,
    url: 'https://x.com/test',
  };
}

type DownloadChangedListener = (delta: {
  id: number;
  state?: string | { current: string };
}) => void;

const state = vi.hoisted(() => ({
  cancelDownload: vi.fn(),
  listener: null as MessageListener | null,
  createNotification: vi.fn(),
  download: vi.fn(),
  searchDownload: vi.fn(),
  waitForDownloadComplete: vi.fn(),
  downloadChangedListener: null as DownloadChangedListener | null,
  startupListener: null as StartupListener | null,
  storageValues: {} as Record<string, unknown>,
  sessionValues: {} as Record<string, unknown>,
  storageSetError: null as unknown,
  storageSetFailuresRemaining: 1,
}));

vi.mock('@platform/chrome-runtime', () => ({
  browserApi: {
    runtime: {
      id: 'extension-id',
      onMessage: {
        addListener: vi.fn((listener: MessageListener) => {
          state.listener = listener;
        }),
        removeListener: vi.fn(),
      },
      onInstalled: { addListener: vi.fn(), removeListener: vi.fn() },
      onStartup: {
        addListener: vi.fn((listener: StartupListener) => {
          state.startupListener = listener;
        }),
        removeListener: vi.fn(),
      },
      onSuspend: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: state.sessionValues[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(state.sessionValues, items);
        }),
      },
      local: {
        get: vi.fn(async (keys: string | string[] | null) => {
          if (keys === null) {
            return { ...state.storageValues };
          }
          const requested = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(
            requested
              .filter((key) => Object.hasOwn(state.storageValues, key))
              .map((key) => [key, state.storageValues[key]])
          );
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          if (state.storageSetError !== null) {
            const error = state.storageSetError;
            state.storageSetFailuresRemaining -= 1;
            if (state.storageSetFailuresRemaining <= 0) {
              state.storageSetError = null;
            }
            throw error;
          }
          Object.assign(state.storageValues, items);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete state.storageValues[key];
          }
        }),
        getKeys: vi.fn(async () => Object.keys(state.storageValues)),
      },
    },
    downloads: {
      download: state.download,
      cancel: state.cancelDownload,
      search: state.searchDownload,
      onChanged: {
        addListener: vi.fn((listener: DownloadChangedListener) => {
          state.downloadChangedListener = listener;
        }),
        removeListener: vi.fn(),
      },
    },
    notifications: { create: state.createNotification },
  },
}));

vi.mock('@extension/download-completion', () => ({
  waitForDownloadComplete: state.waitForDownloadComplete,
}));

import '@extension/background';

function sendMessage(
  message: unknown,
  sender: {
    id: string;
    tab?: { id: number };
    url?: string;
    frameId?: number;
    documentId?: string;
  } = {
    id: 'extension-id',
  }
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const keepChannelOpen = state.listener?.(message, sender, resolve);
    if (keepChannelOpen !== true) {
      reject(new Error('Message channel was not kept open'));
    }
  });
}

async function prepareFirefoxZip(sender: ReturnType<typeof firefoxSender>): Promise<string> {
  const reply = await sendMessage({ type: 'PREPARE_FIREFOX_ZIP_REQUEST', payload: {} }, sender);
  expect(reply).toMatchObject({ success: true, data: expect.any(String) });
  return (reply as { data: string }).data;
}

function deferred<T>(): {
  promise: Promise<T>;
  reject: (reason: unknown) => void;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  state.cancelDownload.mockReset().mockResolvedValue(undefined);
  state.createNotification.mockReset();
  state.download.mockReset();
  state.searchDownload.mockReset().mockResolvedValue([{ id: 101, state: 'interrupted' }]);
  state.waitForDownloadComplete.mockReset().mockResolvedValue(undefined);
  state.storageSetError = null;
  state.storageSetFailuresRemaining = 1;
});

it('requires a current one-use ticket from the originating Firefox document', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const owner = firefoxSender(99);
  const nextDocument = { ...owner, documentId: 'document-after-navigation' };
  const prepare = { type: 'PREPARE_FIREFOX_ZIP_REQUEST', payload: {} };
  const request = (requestId: string) => ({
    type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
    payload: {
      requestId,
      filename: 'fixture.zip',
      blob: new Blob(['fixture'], { type: 'application/zip' }),
    },
  });
  const originalTime = performance.now();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(originalTime);
  try {
    await expect(
      sendMessage(prepare, { id: owner.id, tab: owner.tab, frameId: owner.frameId, url: owner.url })
    ).resolves.toMatchObject({
      success: false,
    });
    await expect(sendMessage(request('legacy-opaque-operation'), owner)).resolves.toMatchObject({
      success: false,
    });
    const expired = await prepareFirefoxZip(owner);
    clock.mockReturnValue(originalTime + 60_000);
    await expect(sendMessage(request(expired), owner)).resolves.toMatchObject({ success: false });
    const id = await prepareFirefoxZip(owner);
    await expect(sendMessage(request(id), nextDocument)).resolves.toMatchObject({ success: false });
    expect(state.download).not.toHaveBeenCalled();
    state.download.mockResolvedValueOnce(1234);
    await expect(sendMessage(request(id), owner)).resolves.toEqual({ success: true });
    await expect(sendMessage(request(id), owner)).resolves.toMatchObject({ success: false });
    expect(state.download).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each(['native start rejected', 'fulfilled without a native ID'] as const)(
  'separates Firefox ZIP refusal from an unconfirmed acknowledgement for %s',
  async (outcome) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const owner = firefoxSender(98);
    const requestId = await prepareFirefoxZip(owner);
    const status = { type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST', payload: { requestId } };
    const url = 'blob:moz-extension://test/native-ack';
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(url);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    state.searchDownload.mockResolvedValue([]);
    if (outcome === 'native start rejected') {
      state.download.mockRejectedValueOnce(new Error('Download canceled by the user'));
    } else {
      state.download.mockResolvedValueOnce(undefined);
    }
    try {
      await expect(
        sendMessage(
          {
            type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
            payload: {
              requestId,
              filename: 'test.zip',
              blob: new Blob(['z'], { type: 'application/zip' }),
            },
          },
          owner
        )
      ).resolves.toMatchObject({
        success: false,
        data: { requestId, terminal: outcome === 'native start rejected' },
      });
      if (outcome === 'fulfilled without a native ID') {
        expect(revoke).not.toHaveBeenCalled();
        await expect(sendMessage(status, owner)).resolves.toMatchObject({
          success: true,
          data: { status: 'unknown' },
        });
        state.searchDownload.mockResolvedValue([{ id: 943, url, state: 'complete' }]);
        await expect(sendMessage(status, owner)).resolves.toMatchObject({
          success: true,
          data: { status: 'terminal', completed: true },
        });
      }
      expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
      expect(state.download).toHaveBeenCalledOnce();
    } finally {
      create.mockRestore();
      revoke.mockRestore();
      vi.unstubAllGlobals();
    }
  }
);

it.each(['persisted', 'write failed'] as const)(
  'keeps the Firefox ZIP receiver-owned and reports completion when the receipt is %s',
  async (receiptWrite) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const completed = deferred<void>();
    state.waitForDownloadComplete.mockReturnValueOnce(completed.promise);
    state.download.mockResolvedValueOnce(925);
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:moz-extension://test/zip');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const sender = firefoxSender(50);
    const requestId = await prepareFirefoxZip(sender);
    try {
      const download = sendMessage(
        {
          type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
          payload: {
            filename: 'test.zip',
            requestId,
            blob: new Blob(['zip'], { type: 'application/zip' }),
          },
        },
        sender
      );
      await expect.poll(() => state.waitForDownloadComplete.mock.calls.length).toBe(1);
      const refused = await sendMessage(
        {
          type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
          payload: { requestId, cancelRequested: true },
        },
        { ...sender, frameId: 1 }
      );
      expect(refused).toMatchObject({
        success: false,
        error: 'Download request ownership mismatch',
      });
      expect(state.cancelDownload).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledOnce();
      expect(revoke).not.toHaveBeenCalled();
      if (receiptWrite === 'write failed') {
        state.storageSetError = new Error('Terminal receipt storage unavailable');
      }
      completed.resolve();
      await expect(download).resolves.toEqual({ success: true });
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:moz-extension://test/zip');
      await expect(
        sendMessage(
          {
            type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
            payload: { requestId },
          },
          sender
        )
      ).resolves.toEqual({
        success: true,
        data: { requestId, status: 'terminal', completed: true },
      });
    } finally {
      completed.resolve();
      create.mockRestore();
      revoke.mockRestore();
      vi.unstubAllGlobals();
    }
  }
);

it('persists a verified Firefox ZIP terminal event while the response owner is pending', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const previous = state.storageValues[key];
  const pending = deferred<void>();
  const id = 925;
  const url = 'blob:moz-extension://test/zip-pending-owner';
  const owner = firefoxSender(81);
  state.waitForDownloadComplete.mockReturnValueOnce(pending.promise);
  state.download.mockResolvedValueOnce(id);
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce(url);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let original: Promise<unknown> | undefined;
  try {
    const requestId = await prepareFirefoxZip(owner);
    original = sendMessage(
      {
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: {
          requestId,
          filename: 'test.zip',
          blob: new Blob(['zip'], { type: 'application/zip' }),
        },
      },
      owner
    );
    await expect.poll(() => state.waitForDownloadComplete.mock.calls.length).toBe(1);
    state.searchDownload.mockResolvedValueOnce([{ id, url: url + '-other', state: 'complete' }]);
    state.downloadChangedListener?.({ id, state: 'complete' });
    await expect.poll(() => state.searchDownload.mock.calls.length).toBe(1);
    expect(state.storageValues[key]).not.toHaveProperty(requestId + '.terminalState');

    state.searchDownload.mockResolvedValueOnce([{ id, url, state: 'complete' }]);
    state.downloadChangedListener?.({ id, state: 'complete' });
    await expect
      .poll(() => state.storageValues[key])
      .toHaveProperty(requestId + '.terminalState', 'complete');
    expect(revoke).not.toHaveBeenCalled();

    state.searchDownload.mockResolvedValue([]);
    vi.resetModules();
    await import('@extension/background');
    await expect(
      sendMessage({ type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST', payload: { requestId } }, owner)
    ).resolves.toEqual({ success: true, data: { requestId, status: 'terminal', completed: true } });
    pending.reject(new Error('Native history disappeared before the owner lookup'));
    await expect(original).resolves.toEqual({ success: true });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    expect(state.cancelDownload).not.toHaveBeenCalled();
  } finally {
    pending.resolve();
    await original;
    create.mockRestore();
    revoke.mockRestore();
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

it('keeps a Firefox ZIP URL after an unconfirmed native abort until the terminal event', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  vi.useFakeTimers();
  state.waitForDownloadComplete.mockRejectedValueOnce(
    new Error('Native completion could not be observed')
  );
  state.download.mockResolvedValueOnce(926);
  const url = 'blob:moz-extension://test/uncertain-zip';
  state.searchDownload.mockResolvedValue([{ id: 926, url, state: 'in_progress' }]);
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce(url);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const sender = firefoxSender(51);
  const requestId = await prepareFirefoxZip(sender);
  try {
    const download = sendMessage(
      {
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: {
          filename: 'test.zip',
          requestId,
          blob: new Blob(['zip'], { type: 'application/zip' }),
        },
      },
      sender
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(download).resolves.toMatchObject({
      success: false,
      data: { requestId, terminal: false },
    });
    expect(revoke).not.toHaveBeenCalled();
    state.downloadChangedListener?.({ id: 926, state: { current: 'interrupted' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(revoke).not.toHaveBeenCalled();
    state.searchDownload.mockResolvedValue([{ id: 926, url, state: 'interrupted' }]);
    state.downloadChangedListener?.({ id: 926, state: { current: 'interrupted' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    state.downloadChangedListener?.({ id: 926, state: { current: 'interrupted' } });
    expect(revoke).toHaveBeenCalledTimes(1);
  } finally {
    create.mockRestore();
    revoke.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reconciles a restarted Firefox ZIP only for the original tab and frame', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const previous = state.storageValues[key];
  const requestId = 'restarted-firefox-zip';
  const url = 'blob:moz-extension://test/restart';
  const sender = firefoxSender(52);
  let nativeState = 'in_progress';
  state.searchDownload.mockImplementation(async () => [{ id: 927, url, state: nativeState }]);
  state.cancelDownload.mockImplementation(async () => {
    nativeState = 'interrupted';
  });
  state.storageValues[key] = {
    [requestId]: {
      cancellationRequested: false,
      downloadId: 927,
      firefoxZip: {
        tabId: 52,
        documentId,
        frameId: 0,
        origin: 'https://x.com',
        objectUrl: url,
        createdAt: Date.now(),
      },
    },
  };
  try {
    vi.resetModules();
    await import('@extension/background');
    const scoped = (cancelRequested = false) => ({
      type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
      payload: { requestId, cancelRequested },
    });
    await expect(sendMessage(scoped(), sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'active' },
    });
    await expect(
      sendMessage(scoped(true), { ...sender, documentId: 'replacement-document' })
    ).resolves.toMatchObject({
      success: false,
    });
    await expect(sendMessage(scoped(true), { ...sender, frameId: 1 })).resolves.toMatchObject({
      success: false,
    });
    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } }, sender)
    ).resolves.toMatchObject({ success: false });
    expect(state.cancelDownload).not.toHaveBeenCalled();
    await expect(sendMessage(scoped(true), sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'terminal' },
    });
    expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(927);
  } finally {
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

it.each(['empty lookup', 'failed expiry lookup'] as const)(
  'retains a detached Firefox ZIP cancel after an %s until the exact native ID is visible',
  async (lookup) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const key = 'xeg.download-tracking.v1';
    const previous = state.storageValues[key];
    const requestId = 'cancel-unbound-firefox-zip';
    const url = 'blob:moz-extension://test/old-unbound';
    const owner = firefoxSender(52);
    const nativeId = 927;
    const replacementUrl = 'blob:moz-extension://test/replacement';
    let visible = false;
    const recovered = { id: nativeId, url, state: 'in_progress' };
    state.searchDownload.mockImplementation(async (query: { id?: number; url?: string }) => {
      if (query.url === url || query.id === nativeId) {
        return visible ? [recovered] : [];
      }
      return [];
    });
    state.cancelDownload.mockImplementation(async () => {
      recovered.state = 'interrupted';
    });
    state.storageValues[key] = {
      [requestId]: {
        cancellationRequested: false,
        firefoxZip: {
          tabId: 52,
          documentId,
          frameId: 0,
          origin: 'https://x.com',
          objectUrl: url,
          createdAt: Date.now() - (lookup === 'failed expiry lookup' ? 10 * 60_000 : 0),
          bytes: 3,
        },
      },
    };
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(replacementUrl);
    try {
      vi.resetModules();
      await import('@extension/background');
      const cancel = {
        type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
        payload: { requestId, cancelRequested: true },
      };
      await expect(sendMessage(cancel, { ...owner, frameId: 1 })).resolves.toMatchObject({
        success: false,
      });
      expect(state.storageValues[key]).toHaveProperty(requestId + '.cancellationRequested', false);
      if (lookup === 'failed expiry lookup') {
        state.searchDownload.mockRejectedValueOnce(new Error('Native lookup unavailable'));
        await expect(sendMessage(cancel, owner)).resolves.toMatchObject({
          success: true,
          data: { status: 'unknown' },
        });
      } else {
        await expect(sendMessage(cancel, owner)).resolves.toEqual({
          success: true,
          data: { requestId, status: 'unknown' },
        });
      }
      expect(state.cancelDownload).not.toHaveBeenCalled();
      expect
        .soft(state.storageValues[key])
        .toHaveProperty(requestId + '.cancellationRequested', true);

      visible = true;
      state.download.mockResolvedValueOnce(928);
      await expect(
        sendMessage(
          {
            type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
            payload: {
              requestId: await prepareFirefoxZip({ ...owner, tab: { id: 53 } }),
              filename: 'replacement.zip',
              blob: new Blob(['zip'], { type: 'application/zip' }),
            },
          },
          { ...owner, tab: { id: 53 } }
        )
      ).resolves.toEqual({ success: true });
      expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(nativeId);
      expect(state.storageValues[key]).toHaveProperty(requestId + '.terminalState', 'settled');
    } finally {
      create.mockRestore();
      if (previous === undefined) {
        delete state.storageValues[key];
      } else {
        state.storageValues[key] = previous;
      }
      vi.unstubAllGlobals();
      vi.resetModules();
      await import('@extension/background');
    }
  }
);

it.each(['bound', 'unbound', 'restore cancellation'] as const)(
  'retains a Firefox ZIP completion that wins a cancellation race (%s)',
  async (binding) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const key = 'xeg.download-tracking.v1';
    const previous = state.storageValues[key];
    const requestId = 'completed-during-firefox-zip-cancel';
    const url = 'blob:moz-extension://test/completed-during-cancel';
    const sender = firefoxSender(52);
    const nativeId = 928;
    const alreadyCancelling = binding === 'restore cancellation';
    const activeLookups = binding === 'bound' ? 3 : 2;
    let idLookups = 0;
    state.searchDownload.mockImplementation(async (query: { id?: number; url?: string }) => {
      if (query.url === url) {
        return [{ id: nativeId, url, state: 'in_progress' }];
      }
      if (query.id !== nativeId) {
        return [];
      }
      idLookups += 1;
      const active = binding !== 'unbound' && idLookups <= activeLookups;
      return [{ id: nativeId, url, state: active ? 'in_progress' : 'complete' }];
    });
    state.storageValues[key] = {
      [requestId]: {
        ...(binding === 'unbound' ? {} : { downloadId: nativeId }),
        cancellationRequested: alreadyCancelling,
        firefoxZip: {
          tabId: 52,
          documentId,
          frameId: 0,
          origin: 'https://x.com',
          objectUrl: url,
          createdAt: Date.now(),
          bytes: 3,
        },
      },
    };
    try {
      vi.resetModules();
      await import('@extension/background');
      const query = (cancelRequested: boolean) => ({
        type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
        payload: { requestId, cancelRequested },
      });
      const receipt = { success: true, data: { requestId, status: 'terminal', completed: true } };
      await expect(sendMessage(query(!alreadyCancelling), sender)).resolves.toEqual(receipt);
      expect(state.storageValues[key]).toHaveProperty(requestId + '.terminalState', 'complete');
      expect(state.cancelDownload).not.toHaveBeenCalled();
      expect(state.download).not.toHaveBeenCalled();

      // Recover the positive receipt when the original response and native history are gone.
      state.searchDownload.mockResolvedValue([]);
      vi.resetModules();
      await import('@extension/background');
      await expect(sendMessage(query(false), sender)).resolves.toEqual(receipt);
      await expect(sendMessage(query(false), { ...sender, frameId: 1 })).resolves.toMatchObject({
        success: false,
      });
    } finally {
      if (previous === undefined) {
        delete state.storageValues[key];
      } else {
        state.storageValues[key] = previous;
      }
      vi.unstubAllGlobals();
      vi.resetModules();
      await import('@extension/background');
    }
  }
);

it.each(['assigned', 'unassigned', 'different ID', 'ambiguous URL'] as const)(
  'recovers only an exact native completion from a restarted Firefox ZIP with %s',
  async (binding) => {
    vi.stubGlobal('__FIREFOX_EXTENSION__', true);
    const key = 'xeg.download-tracking.v1';
    const previous = state.storageValues[key];
    const requestId = 'restart-completed-firefox-zip';
    const url = 'blob:moz-extension://test/completed';
    const sender = firefoxSender(52);
    const candidate = { id: 928, url, state: 'complete' };
    state.searchDownload.mockImplementation(async (query: { id?: number }) => {
      if (binding === 'different ID' && query.id !== undefined) {
        return [];
      }
      if (binding === 'ambiguous URL') {
        return [candidate, { ...candidate, id: 929 }];
      }
      return [candidate];
    });
    state.storageValues[key] = {
      [requestId]: {
        ...(binding === 'assigned' || binding === 'different ID'
          ? { downloadId: binding === 'assigned' ? 928 : 929 }
          : {}),
        cancellationRequested: false,
        firefoxZip: {
          tabId: 52,
          documentId,
          frameId: 0,
          origin: 'https://x.com',
          objectUrl: url,
          createdAt: Date.now(),
        },
      },
    };
    try {
      vi.resetModules();
      await import('@extension/background');
      const message = { type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST', payload: { requestId } };
      await expect(sendMessage(message, { ...sender, frameId: 1 })).resolves.toMatchObject({
        success: false,
      });
      if (binding === 'different ID' || binding === 'ambiguous URL') {
        await expect(sendMessage(message, sender)).resolves.toEqual({
          success: true,
          data: { requestId, status: 'unknown' },
        });
      } else {
        const receipt = { success: true, data: { requestId, status: 'terminal', completed: true } };
        await expect(sendMessage(message, sender)).resolves.toEqual(receipt);
        state.searchDownload.mockResolvedValue([]);
        vi.resetModules();
        await import('@extension/background');
        await expect(sendMessage(message, sender)).resolves.toEqual(receipt);
      }
      expect(state.download).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete state.storageValues[key];
      } else {
        state.storageValues[key] = previous;
      }
      vi.unstubAllGlobals();
      vi.resetModules();
      await import('@extension/background');
    }
  }
);

it.each([
  'assigned',
  'unassigned',
  'missing after browser stop',
  'active after session reset',
  'late completion after lookup failure',
] as const)('accounts for surviving Firefox ZIP bytes with %s reservations', async (binding) => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const sessionKey = 'xeg.firefox-zip-session.v1';
  const previous = state.storageValues[key];
  const previousSession = state.sessionValues[sessionKey];
  const sessionId = '00000000-0000-0000-0000-000000000001';
  state.sessionValues[sessionKey] = sessionId;
  const archiveBytes = 68_626_925;
  const sender = firefoxSender(61);
  const url = 'blob:moz-extension://test/capacity';
  const recovered = { id: 930, url, state: 'in_progress' };
  state.searchDownload.mockImplementation(async (query: { id?: number; url?: string }) =>
    binding !== 'missing after browser stop' && (query.id === recovered.id || query.url === url)
      ? [recovered]
      : []
  );
  if (binding === 'late completion after lookup failure') {
    state.searchDownload.mockRejectedValueOnce(new Error('Startup lookup failed'));
    recovered.state = 'complete';
  }
  state.storageValues[key] = {
    'old-zip': {
      ...(binding === 'unassigned' ? {} : { downloadId: 930 }),
      cancellationRequested: false,
      firefoxZip: {
        tabId: 60,
        frameId: 0,
        origin: 'https://x.com',
        objectUrl: url,
        createdAt: Date.now(),
        bytes: archiveBytes * 7,
        sessionId:
          binding === 'missing after browser stop' || binding === 'active after session reset'
            ? '00000000-0000-0000-0000-000000000002'
            : sessionId,
      },
    },
  };
  const blob = new Blob(['zip'], { type: 'application/zip' });
  Object.defineProperty(blob, 'size', { value: archiveBytes });
  const request = async () =>
    sendMessage(
      {
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: { filename: 'test.zip', requestId: await prepareFirefoxZip(sender), blob },
      },
      sender
    );
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:moz-extension://test/new');
  state.download.mockResolvedValueOnce(931);
  try {
    vi.resetModules();
    await import('@extension/background');
    if (binding !== 'late completion after lookup failure') {
      await expect(request()).resolves.toMatchObject({
        success: false,
        error: 'Firefox ZIP downloads exceed the active byte limit',
      });
      expect(state.download).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      if (binding === 'missing after browser stop') {
        expect(state.storageValues[key]).toHaveProperty('old-zip');
        return;
      }
      recovered.state = 'interrupted';
      state.downloadChangedListener?.({ id: 930, state: { current: 'interrupted' } });
      await expect
        .poll(() => state.storageValues[key])
        .toHaveProperty('old-zip.terminalState', 'settled');
    }
    await expect(request()).resolves.toEqual({ success: true });
    expect(state.download).toHaveBeenCalledOnce();
    if (binding === 'late completion after lookup failure') {
      expect(state.storageValues[key]).toHaveProperty('old-zip.terminalState', 'complete');
    }
  } finally {
    create.mockRestore();
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    if (previousSession === undefined) {
      delete state.sessionValues[sessionKey];
    } else {
      state.sessionValues[sessionKey] = previousSession;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

it('preserves a legacy reservation without assigning it to the current document', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const previous = state.storageValues[key];
  const requestId = 'legacy-document';
  const owner = {
    tabId: 3,
    frameId: 0,
    origin: 'https://x.com',
    objectUrl: 'blob:moz-extension://test/legacy',
    createdAt: Date.now(),
  };
  state.storageValues[key] = { [requestId]: { firefoxZip: owner, cancellationRequested: false } };
  try {
    vi.resetModules();
    await import('@extension/background');
    const sender = {
      id: 'extension-id',
      tab: { id: owner.tabId },
      frameId: owner.frameId,
      documentId,
      url: owner.origin,
    };
    const message = {
      type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
      payload: { requestId, cancelRequested: true },
    };
    await expect(sendMessage(message, sender)).resolves.toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(state.storageValues[key]).toEqual({
      [requestId]: { firefoxZip: owner, cancellationRequested: false },
    });
    expect(state.cancelDownload).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  } finally {
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

it('cancels the pending Firefox admission before a restored lookup can start a native save', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const previous = state.storageValues[key];
  const url = 'blob:moz-extension://test/held-lookup';
  const held = deferred<[]>();
  state.searchDownload.mockReturnValueOnce(held.promise);
  state.storageValues[key] = {
    orphan: {
      cancellationRequested: false,
      firefoxZip: {
        tabId: 80,
        frameId: 0,
        origin: 'https://x.com',
        objectUrl: url,
        createdAt: Date.now(),
        bytes: 1024,
      },
    },
  };
  const sender = firefoxSender(81);
  try {
    vi.resetModules();
    await import('@extension/background');
    const requestId = await prepareFirefoxZip(sender);
    const pending = sendMessage(
      {
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: {
          requestId,
          filename: 'test.zip',
          blob: new Blob(['zip'], { type: 'application/zip' }),
        },
      },
      sender
    );
    await expect.poll(() => state.searchDownload.mock.calls.length).toBe(1);
    const status = {
      type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
      payload: { requestId, cancelRequested: true },
    };
    await expect(sendMessage(status, { ...sender, frameId: 1 })).resolves.toMatchObject({
      success: false,
      error: 'Download request ownership mismatch',
    });
    await expect(sendMessage(status, sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'active' },
    });
    held.resolve([]);
    await expect(pending).resolves.toMatchObject({
      success: false,
      error: 'Download cancelled',
      data: { requestId, terminal: true },
    });
    expect(state.download).not.toHaveBeenCalled();
    await expect(sendMessage(status, sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'unknown' },
    });
  } finally {
    held.resolve([]);
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

it('retains a restarted unassigned Firefox ZIP after expiry and empty native lookup', async () => {
  vi.stubGlobal('__FIREFOX_EXTENSION__', true);
  const key = 'xeg.download-tracking.v1';
  const previous = state.storageValues[key];
  const requestId = 'orphaned-firefox-zip';
  const url = 'blob:moz-extension://test/orphan';
  const sender = firefoxSender(53);
  state.storageValues[key] = {
    [requestId]: {
      cancellationRequested: false,
      firefoxZip: {
        tabId: 53,
        documentId,
        frameId: 0,
        origin: 'https://x.com',
        objectUrl: url,
        createdAt: Date.now() - 600_001,
      },
    },
  };
  try {
    vi.resetModules();
    await import('@extension/background');
    const status = { type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST', payload: { requestId } };
    state.searchDownload.mockRejectedValueOnce(new Error('Native search unavailable'));
    await expect(sendMessage(status, sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'unknown' },
    });
    expect(state.storageValues[key]).toHaveProperty(requestId);
    state.searchDownload.mockResolvedValueOnce([]);
    await expect(sendMessage(status, sender)).resolves.toMatchObject({
      success: true,
      data: { status: 'unknown' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url });
    expect(state.storageValues[key]).toHaveProperty(requestId);
  } finally {
    if (previous === undefined) {
      delete state.storageValues[key];
    } else {
      state.storageValues[key] = previous;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
    await import('@extension/background');
  }
});

describe('background direct download ownership', () => {
  const url = 'https://pbs.twimg.com/media/direct.jpg?format=jpg&name=orig';
  const owner = { id: 'extension-id', tab: { id: 17 }, url: 'https://x.com/author/status/123' };
  const otherTab = { id: 'extension-id', tab: { id: 18 }, url: 'https://x.com/other/status/456' };
  const request = (requestId: string, requestedUrl = url) => ({
    type: 'DOWNLOAD_REQUEST',
    payload: { url: requestedUrl, filename: 'direct-original.jpg', requestId, mode: 'direct' },
  });
  const status = (requestId: string, requestedUrl = url) => ({
    type: 'DOWNLOAD_DIRECT_STATUS_REQUEST',
    payload: { requestId, url: requestedUrl },
  });

  afterAll(async () => {
    delete state.storageValues['xeg.download-tracking.v1'];
    vi.resetModules();
    await import('@extension/background');
    await state.startupListener?.();
  });

  it('starts once and reports completion only after the native lifecycle settles', async () => {
    const requestId = `direct-complete-${crypto.randomUUID()}`;
    const nativeCompletion = deferred<void>();
    state.download.mockResolvedValueOnce(801);
    state.waitForDownloadComplete.mockReturnValueOnce(nativeCompletion.promise);
    state.searchDownload.mockResolvedValue([{ id: 801, url, state: 'in_progress' }]);

    const pending = sendMessage(request(requestId), owner);
    await vi.waitFor(() =>
      expect(state.download).toHaveBeenCalledExactlyOnceWith({
        url,
        filename: 'direct-original.jpg',
        saveAs: false,
      })
    );
    expect(await sendMessage(status(requestId), owner)).toEqual({
      success: true,
      data: { requestId, status: 'active' },
    });
    expect(await sendMessage(status(requestId), otherTab)).toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(await sendMessage(status(`${requestId}-different-request`), owner)).toEqual({
      success: true,
      data: { requestId: `${requestId}-different-request`, status: 'unknown' },
    });
    expect(
      await sendMessage(status(requestId, 'https://pbs.twimg.com/media/other.jpg'), owner)
    ).toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    state.searchDownload.mockResolvedValue([
      {
        id: 801,
        url,
        state: 'complete',
        filename: 'C:\\Private\\cdn-original.jpg',
        byExtensionId: 'extension-id',
      },
    ]);
    nativeCompletion.resolve();
    const completed = {
      requestId,
      status: 'complete',
      requestedFilename: 'direct-original.jpg',
      observedFilename: 'cdn-original.jpg',
      filenameConforms: false,
    };
    expect(await pending).toEqual({ success: true, data: completed });
    expect(await sendMessage(status(requestId), owner)).toEqual({
      success: true,
      data: completed,
    });
    expect(state.download).toHaveBeenCalledOnce();
    expect(JSON.stringify(state.storageValues)).not.toContain(url);
  });

  it('does not expose a filename from another initiator or invent one when history is absent', async () => {
    const requestId = `direct-unobserved-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(813);
    state.searchDownload.mockResolvedValue([
      {
        id: 813,
        url,
        state: 'complete',
        filename: 'C:\\Private\\unrelated.jpg',
        byExtensionId: 'other-extension',
      },
    ]);

    expect(await sendMessage(request(requestId), owner)).toEqual({
      success: true,
      data: { requestId, status: 'complete', requestedFilename: 'direct-original.jpg' },
    });
    state.searchDownload.mockResolvedValue([]);
    expect(await sendMessage(status(requestId), owner)).toEqual({
      success: true,
      data: { requestId, status: 'complete' },
    });
    expect(state.download).toHaveBeenCalledOnce();
  });

  it('keeps an unassigned restarted request unknown even if another download has the same URL', async () => {
    const requestId = `direct-unassigned-${crypto.randomUUID()}`;
    const allocation = deferred<number>();
    state.download.mockReturnValueOnce(allocation.promise);
    state.searchDownload.mockResolvedValue([{ id: 999, url, state: 'complete' }]);
    const pending = sendMessage(request(requestId), owner);
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());

    expect(await sendMessage(status(requestId), owner)).toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(state.searchDownload).not.toHaveBeenCalledWith({ url });
    allocation.reject(new Error('allocation rejected'));
    expect(await pending).toEqual({
      success: false,
      error: 'Browser rejected the download',
      data: { requestId, status: 'never-started', reason: 'browser-rejected' },
    });
    expect(state.download).toHaveBeenCalledOnce();
  });

  it('rejects a direct request from a sender without a verified content tab', async () => {
    const requestId = `direct-no-tab-${crypto.randomUUID()}`;
    expect(await sendMessage(request(requestId), { id: 'extension-id' })).toEqual({
      success: false,
      error: 'Unauthorized download owner',
    });
    expect(await sendMessage(status(requestId), { id: 'extension-id' })).toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(state.download).not.toHaveBeenCalled();
  });

  it('recovers a completed assigned ID after a worker restart without starting another download', async () => {
    const requestId = `direct-restart-${crypto.randomUUID()}`;
    const nativeCompletion = deferred<void>();
    state.download.mockResolvedValueOnce(802);
    state.waitForDownloadComplete.mockReturnValueOnce(nativeCompletion.promise);
    state.searchDownload.mockResolvedValue([{ id: 802, url, state: 'in_progress' }]);
    const firstWorker = sendMessage(request(requestId), owner);
    await vi.waitFor(() => {
      const records = state.storageValues['xeg.download-tracking.v1'] as Record<
        string,
        { downloadId?: number }
      >;
      expect(records[requestId]?.downloadId).toBe(802);
    });

    state.searchDownload.mockResolvedValue([
      {
        id: 802,
        url,
        state: 'complete',
        filename: 'C:\\Private\\direct-original (1).jpg',
        byExtensionId: 'extension-id',
      },
    ]);
    vi.resetModules();
    await import('@extension/background');
    expect(await sendMessage(status(requestId), owner)).toEqual({
      success: true,
      data: {
        requestId,
        status: 'complete',
        requestedFilename: 'direct-original.jpg',
        observedFilename: 'direct-original (1).jpg',
        filenameConforms: true,
      },
    });
    expect(state.download).toHaveBeenCalledOnce();
    nativeCompletion.resolve();
    await firstWorker;
  });

  it('cancels only the original tab and ID, including an early cancellation', async () => {
    const requestId = `direct-cancel-${crypto.randomUUID()}`;
    const allocation = deferred<number>();
    state.download.mockReturnValueOnce(allocation.promise);
    state.searchDownload.mockResolvedValue([{ id: 803, url, state: 'in_progress' }]);
    const pending = sendMessage(request(requestId), owner);
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
    expect(
      await sendMessage(
        {
          type: 'DOWNLOAD_CANCEL_REQUEST',
          payload: { requestId, url },
        },
        otherTab
      )
    ).toMatchObject({ success: false });
    expect(state.cancelDownload).not.toHaveBeenCalled();
    expect(
      await sendMessage(
        {
          type: 'DOWNLOAD_CANCEL_REQUEST',
          payload: { requestId, url },
        },
        owner
      )
    ).toEqual({ success: true });
    state.waitForDownloadComplete.mockRejectedValueOnce(new Error('interrupted'));
    allocation.resolve(803);
    await vi.waitFor(() => expect(state.cancelDownload).toHaveBeenCalledWith(803));
    const result = await pending;
    expect(result).toMatchObject({ success: false });
    expect(state.download).toHaveBeenCalledOnce();
  });

  it('cancels the exact returned ID when its original ownership cannot be bound', async () => {
    const { DownloadTrackingStore } = await import('@extension/download-tracking');
    const binding = vi
      .spyOn(DownloadTrackingStore.prototype, 'bindDirectDownload')
      .mockResolvedValueOnce(undefined);
    const requestId = `direct-unowned-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(806);
    state.searchDownload.mockResolvedValue([{ id: 806, url, state: 'interrupted' }]);
    try {
      expect(await sendMessage(request(requestId), owner)).toEqual({
        success: false,
        error: 'Browser download ownership is unknown',
        data: { requestId, status: 'unknown' },
      });
      expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(806);
      expect(state.waitForDownloadComplete).not.toHaveBeenCalled();
      expect(state.download).toHaveBeenCalledOnce();
    } finally {
      binding.mockRestore();
    }
  });

  it('keeps a delayed native allocation owned through expiry, then cancels its exact late ID', async () => {
    const requestId = `direct-slow-${crypto.randomUUID()}`;
    const otherRequestId = `direct-other-${crypto.randomUUID()}`;
    const allocation = deferred<number>();
    const nativeCompletion = deferred<void>();
    let now = 1_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    let nativeState = 'in_progress';
    state.download
      .mockReturnValueOnce(allocation.promise)
      .mockRejectedValueOnce(new Error('second request rejected'));
    state.waitForDownloadComplete.mockReturnValueOnce(nativeCompletion.promise);
    state.searchDownload.mockImplementation(async () => [{ id: 805, url, state: nativeState }]);
    state.cancelDownload.mockImplementation(async (id: number) => {
      if (id === 805) {
        nativeState = 'interrupted';
      }
    });
    try {
      const pending = sendMessage(request(requestId), owner);
      await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
      now += 10 * 60_000 + 1;
      // Another direct registration invokes pruning while the first Chrome call is pending.
      expect(
        await sendMessage(request(otherRequestId, 'https://pbs.twimg.com/media/other.jpg'), owner)
      ).toMatchObject({ success: false });
      const stored = state.storageValues['xeg.download-tracking.v1'] as Record<
        string,
        { ownerTabId?: number }
      >;
      expect(stored[requestId]?.ownerTabId).toBe(17);

      allocation.resolve(805);
      await vi.waitFor(() => {
        const records = state.storageValues['xeg.download-tracking.v1'] as Record<
          string,
          { downloadId?: number }
        >;
        expect(records[requestId]?.downloadId).toBe(805);
      });
      expect(await sendMessage(status(requestId), owner)).toEqual({
        success: true,
        data: { requestId, status: 'active' },
      });
      expect(
        await sendMessage(
          {
            type: 'DOWNLOAD_CANCEL_REQUEST',
            payload: { requestId, url },
          },
          owner
        )
      ).toEqual({ success: true });
      expect(state.cancelDownload).toHaveBeenCalledWith(805);
      expect(await sendMessage(status(requestId), owner)).toEqual({
        success: true,
        data: { requestId, status: 'interrupted', reason: 'user-cancelled' },
      });
      nativeCompletion.reject(new Error('interrupted'));
      expect(await pending).toMatchObject({ success: false });
      expect(state.download).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });
});

describe.each([
  { label: 'a missing extension id', sender: {} },
  { label: 'a different extension id', sender: { id: 'attacker-extension' } },
])('background sender authorization with $label', ({ sender }) => {
  it.each([
    {
      label: 'URL download',
      message: {
        type: 'DOWNLOAD_REQUEST',
        payload: { url: 'https://pbs.twimg.com/media/test.jpg', filename: 'test.jpg' },
      },
    },
    {
      label: 'Blob download',
      message: {
        type: 'DOWNLOAD_BLOB_URL_REQUEST',
        payload: { objectUrl: 'blob:https://x.com/test-resource', filename: 'test.jpg' },
      },
    },
    {
      label: 'download cancellation',
      message: { type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId: 'request-1' } },
    },
    {
      label: 'Blob status',
      message: {
        type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
        payload: { requestId: 'request-1', objectUrl: 'blob:https://x.com/resource' },
      },
    },
    {
      label: 'notification',
      message: {
        type: 'SHOW_NOTIFICATION',
        payload: { id: 'notice-1', title: 'Title', message: 'Message' },
      },
    },
  ])('rejects $label before invoking privileged APIs', ({ message }) => {
    const sendResponse = vi.fn();

    const keepChannelOpen = state.listener?.(message, sender, sendResponse);

    expect(keepChannelOpen).toBe(false);
    expect(sendResponse).toHaveBeenCalledWith({ success: false, error: 'Unauthorized sender' });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.cancelDownload).not.toHaveBeenCalled();
    expect(state.createNotification).not.toHaveBeenCalled();
    expect(state.waitForDownloadComplete).not.toHaveBeenCalled();
  });
});

it('restores ownership before cancellation so a terminal event prevents a retry', async () => {
  const requestId = `restore-terminal-during-cancel-${crypto.randomUUID()}`;
  const storageKey = 'xeg.download-tracking.v1';
  const existingRecords = state.storageValues[storageKey];
  state.storageValues[storageKey] = {
    ...(typeof existingRecords === 'object' && existingRecords !== null ? existingRecords : {}),
    [requestId]: {
      downloadId: 707,
      cancellationRequested: true,
      cancellationRequestedAt: Date.now(),
    },
  };
  state.searchDownload
    .mockResolvedValueOnce([{ id: 707, state: 'in_progress' }])
    .mockRejectedValue(new Error('download lookup unavailable'));
  state.cancelDownload.mockImplementation(async (downloadId: number) => {
    state.downloadChangedListener?.({ id: downloadId, state: 'interrupted' });
  });

  vi.resetModules();
  await import('@extension/background');

  await vi.waitFor(() => {
    const records = state.storageValues[storageKey] as Record<string, unknown>;
    expect(records).not.toHaveProperty(requestId);
  });
  expect(state.cancelDownload).toHaveBeenCalledTimes(1);
  expect(state.cancelDownload).toHaveBeenCalledWith(707);
  expect(state.searchDownload).toHaveBeenCalledTimes(2);
});

describe('background notification messages', () => {
  it('returns an error response when notifications.create rejects', async () => {
    const rejection = Promise.reject(new Error('notifications unavailable'));
    void rejection.catch(() => undefined);
    state.createNotification.mockReturnValueOnce(rejection);
    const sendResponse = vi.fn();

    const keepChannelOpen = state.listener?.(
      {
        type: 'SHOW_NOTIFICATION',
        payload: { id: 'notice-1', title: 'Download', message: 'Complete' },
      },
      { id: 'extension-id' },
      sendResponse
    );

    expect(keepChannelOpen).toBe(true);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: 'notifications unavailable',
      });
    });
  });
});

describe('background blob lifetime status', () => {
  const objectUrl = 'blob:https://x.com/lifetime-resource';
  const statusRequest = (requestId: string, cancelRequested = false) => ({
    type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
    payload: { requestId, objectUrl, ...(cancelRequested ? { cancelRequested: true } : {}) },
  });

  it('cancels a proven stored-ID download even when cancellation persistence fails', async () => {
    const requestId = `status-stored-write-failure-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { downloadId: 1101, cancellationRequested: false },
    };
    let cancelled = false;
    state.cancelDownload.mockImplementation(async () => {
      cancelled = true;
    });
    state.searchDownload.mockImplementation(async () => [
      {
        id: 1101,
        url: objectUrl,
        state: cancelled ? 'interrupted' : 'in_progress',
      },
    ]);
    vi.resetModules();
    await import('@extension/background');
    await vi.waitFor(() => expect(state.searchDownload).toHaveBeenCalledWith({ id: 1101 }));
    state.storageSetError = new Error('storage quota exceeded');

    await expect(sendMessage(statusRequest(requestId, true))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.cancelDownload).toHaveBeenCalledWith(1101);
  });

  it('retains the recovered RAM ID after bind persistence fails and later cancels it', async () => {
    const requestId = `status-bind-write-failure-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { cancellationRequested: false },
    };
    let cancelled = false;
    state.cancelDownload.mockImplementation(async () => {
      cancelled = true;
    });
    state.searchDownload.mockImplementation(async () => [
      {
        id: 1102,
        url: objectUrl,
        state: cancelled ? 'interrupted' : 'in_progress',
      },
    ]);
    vi.resetModules();
    await import('@extension/background');
    state.storageSetError = new Error('storage quota exceeded');

    await expect(sendMessage(statusRequest(requestId))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'active' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
    state.searchDownload.mockClear();
    await expect(sendMessage(statusRequest(requestId, true))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ id: 1102 });
    expect(state.searchDownload).not.toHaveBeenCalledWith({ url: objectUrl });
    expect(state.cancelDownload).toHaveBeenCalledWith(1102);
  });

  it('cancels a newly recovered exact-URL ID despite both bind and intent write failures', async () => {
    const requestId = `status-rebind-cancel-write-failure-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { cancellationRequested: false },
    };
    let cancelled = false;
    state.cancelDownload.mockImplementation(async () => {
      cancelled = true;
    });
    state.searchDownload.mockImplementation(async () => [
      {
        id: 1104,
        url: objectUrl,
        state: cancelled ? 'interrupted' : 'in_progress',
      },
    ]);
    vi.resetModules();
    await import('@extension/background');
    state.storageSetError = new Error('storage quota exceeded');
    state.storageSetFailuresRemaining = 2;

    await expect(sendMessage(statusRequest(requestId, true))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
    expect(state.cancelDownload).toHaveBeenCalledWith(1104);
  });

  it('reports proven terminal status when tracking removal cannot persist', async () => {
    const requestId = `status-terminal-write-failure-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { cancellationRequested: false },
    };
    state.searchDownload.mockResolvedValue([{ id: 1103, url: objectUrl, state: 'complete' }]);
    vi.resetModules();
    await import('@extension/background');
    state.storageSetError = new Error('storage quota exceeded');

    await expect(sendMessage(statusRequest(requestId))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  it.each(['complete', 'interrupted'])(
    'removes an unbound request after exact URL %s is observed',
    async (terminalState) => {
      const requestId = `status-unbound-${crypto.randomUUID()}`;
      const storageKey = 'xeg.download-tracking.v1';
      state.storageValues[storageKey] = {
        [requestId]: { cancellationRequested: false },
      };
      state.searchDownload.mockResolvedValue([{ id: 918, url: objectUrl, state: terminalState }]);
      vi.resetModules();
      await import('@extension/background');
      await expect(sendMessage(statusRequest(requestId))).resolves.toEqual({
        success: true,
        data: { requestId, status: 'terminal' },
      });
      expect(state.storageValues[storageKey]).not.toHaveProperty(requestId);
    }
  );

  it('does not treat a mismatched download ID result as terminal', async () => {
    const requestId = `status-mismatch-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { downloadId: 714, cancellationRequested: false },
    };
    state.searchDownload.mockResolvedValue([
      { id: 714, url: 'blob:https://x.com/other', state: 'complete' },
    ]);

    vi.resetModules();
    await import('@extension/background');
    await expect(sendMessage(statusRequest(requestId, true))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  it('rediscovers a native download after a pre-ID worker restart and keeps cancellation linked', async () => {
    const requestId = `status-pre-id-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { cancellationRequested: true, cancellationRequestedAt: Date.now() - 60_000 },
    };
    state.searchDownload.mockImplementation((query: { id?: number; url?: string }) => {
      if (query.url === objectUrl) {
        return Promise.resolve([{ id: 815, url: objectUrl, state: 'in_progress' }]);
      }
      return Promise.resolve([{ id: 815, url: objectUrl, state: 'interrupted' }]);
    });

    vi.resetModules();
    await import('@extension/background');
    await expect(sendMessage(statusRequest(requestId, true))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
    expect(state.cancelDownload).toHaveBeenCalledWith(815);
    expect(state.storageValues[storageKey]).not.toHaveProperty(requestId);
  });

  it('treats empty URL search results as unknown after a terminal record was removed', async () => {
    const requestId = `status-empty-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {
      [requestId]: { downloadId: 916, cancellationRequested: false },
    };
    state.searchDownload.mockResolvedValue([]);

    vi.resetModules();
    await import('@extension/background');
    await expect(sendMessage(statusRequest(requestId))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'unknown' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
  });

  it('confirms a terminal exact URL after the persisted record is gone', async () => {
    const requestId = `status-terminal-${crypto.randomUUID()}`;
    const storageKey = 'xeg.download-tracking.v1';
    state.storageValues[storageKey] = {};
    state.searchDownload.mockResolvedValue([{ id: 917, url: objectUrl, state: 'complete' }]);

    vi.resetModules();
    await import('@extension/background');
    await expect(sendMessage(statusRequest(requestId))).resolves.toEqual({
      success: true,
      data: { requestId, status: 'terminal' },
    });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
  });
});

describe.each([
  {
    label: 'URL',
    request: (requestId: string) => ({
      type: 'DOWNLOAD_REQUEST',
      payload: {
        url: 'https://pbs.twimg.com/media/test.jpg',
        filename: 'test.jpg',
        requestId,
      },
    }),
  },
  {
    label: 'blob URL',
    request: (requestId: string) => ({
      type: 'DOWNLOAD_BLOB_URL_REQUEST',
      payload: {
        objectUrl: 'blob:https://x.com/resource-profile',
        filename: 'test.jpg',
        requestId,
      },
    }),
  },
])('background $label download cancellation', ({ request }) => {
  it('forgets a pre-ID cancellation when download ID allocation rejects', async () => {
    const requestId = `cancel-before-id-${crypto.randomUUID()}`;
    const firstDownload = deferred<number>();
    state.download.mockReturnValueOnce(firstDownload.promise);

    const failedResponse = sendMessage(request(requestId));
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
    firstDownload.reject(new Error('download ID unavailable'));
    await expect(failedResponse).resolves.toEqual({
      success: false,
      error: 'download ID unavailable',
      data: { requestId, terminal: true },
    });

    state.download.mockResolvedValueOnce(101);
    await expect(sendMessage(request(requestId))).resolves.toEqual({ success: true });

    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  it('does not cancel again after a pre-ID cancellation reaches a terminal state', async () => {
    const requestId = `cancel-before-id-terminal-${crypto.randomUUID()}`;
    const allocation = deferred<number>();
    state.download.mockReturnValueOnce(allocation.promise);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      new Error('Download interrupted: USER_CANCELED')
    );

    const downloadResponse = sendMessage(request(requestId));
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });
    allocation.resolve(151);

    await expect(downloadResponse).resolves.toEqual({
      success: false,
      error: 'Download interrupted: USER_CANCELED',
      data: { requestId, terminal: true },
    });
    expect(state.cancelDownload).toHaveBeenCalledTimes(1);
    expect(state.cancelDownload).toHaveBeenCalledWith(151);
    expect(state.storageValues['xeg.download-tracking.v1']).not.toHaveProperty(requestId);
  });

  it('cancels and checks a download that times out after receiving an ID', async () => {
    const requestId = `cancel-on-timeout-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(202);
    const timeoutError = new Error('Download timed out after 5 minutes (id: 202)');
    timeoutError.name = 'DownloadTimeoutError';
    state.waitForDownloadComplete.mockRejectedValueOnce(timeoutError);

    await expect(sendMessage(request(requestId))).resolves.toEqual({
      success: false,
      error: 'Download timed out after 5 minutes (id: 202)',
      data: { requestId, terminal: true },
    });

    expect(state.cancelDownload).toHaveBeenCalledWith(202);
    expect(state.searchDownload).toHaveBeenCalledWith({ id: 202 });
  });

  it('cancels and retains ownership when completion inspection fails after receiving an ID', async () => {
    const requestId = `cancel-on-inspection-failure-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(212);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      new Error('Failed to inspect download 212: downloads unavailable')
    );
    state.cancelDownload.mockRejectedValueOnce(new Error('download is still active'));
    state.searchDownload
      .mockResolvedValueOnce([{ id: 212, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 212, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 212, state: 'interrupted' }]);

    await expect(
      sendMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: {
          url: 'https://pbs.twimg.com/media/test.jpg',
          filename: 'test.jpg',
          requestId,
        },
      })
    ).resolves.toEqual({
      success: false,
      error: 'Failed to inspect download 212: downloads unavailable',
      data: { requestId, terminal: false },
    });

    expect(state.cancelDownload).toHaveBeenCalledTimes(2);
    expect(state.searchDownload).toHaveBeenCalledTimes(2);

    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });
    expect(state.cancelDownload).toHaveBeenCalledTimes(3);
  });

  it('keeps an unconfirmed timeout addressable for a later cancellation retry', async () => {
    const requestId = `cancel-retry-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(303);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      Object.assign(new Error('Download timed out after 5 minutes (id: 303)'), {
        name: 'DownloadTimeoutError',
      })
    );
    state.cancelDownload.mockRejectedValueOnce(new Error('download is still active'));
    state.searchDownload
      .mockResolvedValueOnce([{ id: 303, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 303, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 303, state: 'interrupted' }]);

    await expect(sendMessage(request(requestId))).resolves.toEqual({
      success: false,
      error: 'Download timed out after 5 minutes (id: 303)',
      data: { requestId, terminal: false },
    });

    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });

    expect(state.cancelDownload).toHaveBeenCalledTimes(3);
    expect(state.cancelDownload).toHaveBeenNthCalledWith(1, 303);
    expect(state.cancelDownload).toHaveBeenNthCalledWith(2, 303);
    expect(state.cancelDownload).toHaveBeenNthCalledWith(3, 303);
    expect(state.searchDownload).toHaveBeenCalledTimes(3);
  });

  it('does not retry cancellation after a terminal event precedes owner settlement', async () => {
    const requestId = `terminal-before-owner-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(404);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      Object.assign(new Error('Download timed out after 5 minutes (id: 404)'), {
        name: 'DownloadTimeoutError',
      })
    );
    state.cancelDownload.mockImplementationOnce(() => {
      state.downloadChangedListener?.({ id: 404, state: 'interrupted' });
      return Promise.resolve();
    });
    state.searchDownload
      .mockRejectedValueOnce(new Error('download lookup unavailable'))
      .mockRejectedValueOnce(new Error('download lookup still unavailable'));

    await expect(
      sendMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: {
          url: 'https://pbs.twimg.com/media/test.jpg',
          filename: 'test.jpg',
          requestId,
        },
      })
    ).resolves.toEqual({
      success: false,
      error: 'Download timed out after 5 minutes (id: 404)',
      data: { requestId, terminal: true },
    });

    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });
    expect(state.cancelDownload).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a successful restore before handling a late cancellation', async () => {
    const requestId = `cancel-after-restart-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(505);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      Object.assign(new Error('Download timed out after 5 minutes (id: 505)'), {
        name: 'DownloadTimeoutError',
      })
    );
    state.searchDownload
      .mockResolvedValueOnce([{ id: 505, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 505, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 505, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 505, state: 'interrupted' }]);

    await expect(sendMessage(request(requestId))).resolves.toEqual({
      success: false,
      error: 'Download timed out after 5 minutes (id: 505)',
      data: { requestId, terminal: false },
    });

    state.searchDownload.mockClear();
    await state.startupListener?.();
    expect(state.searchDownload).not.toHaveBeenCalled();
    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({ success: true });

    expect(state.cancelDownload).toHaveBeenCalledTimes(4);
    expect(state.cancelDownload).toHaveBeenLastCalledWith(505);
  });

  it('does not report cancellation success when its persistence fails', async () => {
    const requestId = `cancel-persistence-failure-${crypto.randomUUID()}`;
    state.download.mockResolvedValueOnce(606);
    state.waitForDownloadComplete.mockRejectedValueOnce(
      Object.assign(new Error('Download timed out after 5 minutes (id: 606)'), {
        name: 'DownloadTimeoutError',
      })
    );
    state.cancelDownload.mockRejectedValueOnce(new Error('download is still active'));
    state.searchDownload
      .mockResolvedValueOnce([{ id: 606, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 606, state: 'in_progress' }])
      .mockResolvedValueOnce([{ id: 606, state: 'interrupted' }]);

    await expect(sendMessage(request(requestId))).resolves.toEqual({
      success: false,
      error: 'Download timed out after 5 minutes (id: 606)',
      data: { requestId, terminal: false },
    });

    state.storageSetError = new Error('storage quota exceeded');
    await expect(
      sendMessage({ type: 'DOWNLOAD_CANCEL_REQUEST', payload: { requestId } })
    ).resolves.toEqual({
      success: false,
      error: 'Download tracking storage write failed: storage quota exceeded',
      data: { requestId, terminal: true },
    });

    expect(state.cancelDownload).toHaveBeenCalledTimes(3);
    expect(state.cancelDownload).toHaveBeenLastCalledWith(606);
  });
});
