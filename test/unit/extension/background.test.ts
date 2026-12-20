import { webcrypto } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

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
  queryTabs: vi.fn(),
  downloadChangedListener: null as DownloadChangedListener | null,
  installedListener: null as
    | ((details: { reason: 'install' | 'update' }) => void | Promise<void>)
    | null,
  startupListener: null as StartupListener | null,
  storageValues: {} as Record<string, unknown>,
  sessionValues: {} as Record<string, unknown>,
  storageSetError: null as unknown,
  storageSetFailuresRemaining: 1,
  storageWritesRemaining: undefined as number | undefined,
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
      onInstalled: {
        addListener: vi.fn((listener: NonNullable<typeof state.installedListener>) => {
          state.installedListener = listener;
        }),
        removeListener: vi.fn(),
      },
      onStartup: {
        addListener: vi.fn((listener: StartupListener) => {
          state.startupListener = listener;
        }),
        removeListener: vi.fn(),
      },
      onSuspend: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: { query: state.queryTabs },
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
          if (state.storageWritesRemaining !== undefined && state.storageWritesRemaining-- <= 0) {
            throw new Error('Only the first ownership write is available');
          }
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
  state.queryTabs.mockReset().mockResolvedValue([]);
  state.searchDownload.mockReset().mockResolvedValue([{ id: 101, state: 'interrupted' }]);
  state.waitForDownloadComplete.mockReset().mockResolvedValue(undefined);
  state.storageSetError = null;
  state.storageSetFailuresRemaining = 1;
  state.storageWritesRemaining = undefined;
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
    // Both receipts persist in this browser profile. Native IDs are unique within one parent.
    state.download.mockResolvedValueOnce(receiptWrite === 'persisted' ? 925 : 924);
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
      .spyOn(DownloadTrackingStore.prototype, 'bindOwnedDownload')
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

  describe('Firefox ZIP ownership', () => {
    const key = 'xeg.download-tracking.v1';

    afterEach(() => {
      delete state.storageValues[key];
      delete state.storageValues['xeg.archive-tracking.v1'];
    });

    it('waits for native ID reservations on URL requests without a request ID', async () => {
      vi.resetModules();
      const { browserApi } = await import('@platform/chrome-runtime');
      const firstRead = deferred<Record<string, unknown>>();
      vi.mocked(browserApi.storage.local.get).mockReturnValueOnce(firstRead.promise);
      state.download.mockResolvedValueOnce(1109);
      await import('@extension/background');
      const pending = sendMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: { url: 'https://pbs.twimg.com/media/direct.jpg', filename: 'photo.jpg' },
      });
      await Promise.resolve();
      const earlyStarts = state.download.mock.calls.length;
      firstRead.resolve({
        [key]: {
          held: { firefoxZip: { bytes: 8192 }, downloadId: 1109, cancellationRequested: false },
        },
      });
      const response = await pending;
      expect(earlyStarts).toBe(0);
      expect(state.download).toHaveBeenCalledOnce();
      expect(response).toMatchObject({ success: false });
      expect(state.waitForDownloadComplete).not.toHaveBeenCalled();
      expect(state.cancelDownload).not.toHaveBeenCalled();
    });

    it('never restores or cancels a Firefox ZIP as a legacy Blob download', async () => {
      const held = { firefoxZip: { bytes: 8192 }, downloadId: 1109, cancellationRequested: true };
      state.storageValues[key] = { held };
      state.searchDownload.mockResolvedValue([{ id: 1109, url: objectUrl, state: 'in_progress' }]);
      vi.resetModules();
      await import('@extension/background');
      for (const id of ['held', 'other']) {
        await expect(sendMessage(statusRequest(id, true))).resolves.toEqual({
          success: true,
          data: { requestId: id, status: 'unknown' },
        });
      }
      expect(state.searchDownload).not.toHaveBeenCalledWith({ id: 1109 });
      expect(state.cancelDownload).not.toHaveBeenCalled();
      expect(state.storageValues[key]).toEqual({ held });
    });

    it.each(['legacy', 'direct', 'archive'])(
      'does not claim completion or cancel a Firefox ID returned for a %s allocation',
      async (route) => {
        const held = {
          firefoxZip: { bytes: 8192 },
          downloadId: 1109,
          cancellationRequested: false,
        };
        state.storageValues[key] = { held };
        state.download.mockResolvedValueOnce(1109);
        vi.resetModules();
        await import('@extension/background');
        const requestId = `${Date.now()}:${crypto.randomUUID()}`;
        const sender = {
          id: 'extension-id',
          tab: { id: 17 },
          url: 'https://x.com/author/status/123',
        };
        const message =
          route === 'direct'
            ? {
                type: 'DOWNLOAD_REQUEST',
                payload: {
                  requestId,
                  mode: 'direct',
                  filename: 'photo.jpg',
                  url: 'https://pbs.twimg.com/media/direct.jpg?format=jpg&name=orig',
                },
              }
            : {
                type:
                  route === 'archive' ? 'DOWNLOAD_ARCHIVE_REQUEST' : 'DOWNLOAD_BLOB_URL_REQUEST',
                payload: {
                  requestId,
                  objectUrl,
                  filename: 'archive.zip',
                  ...(route === 'archive' ? { archive: true } : {}),
                },
              };
        const response = await sendMessage(message, sender);
        expect(state.download).toHaveBeenCalledOnce();
        expect(response).toMatchObject({
          data: {
            requestId,
            ...(route === 'legacy' ? { terminal: false } : { status: 'unknown' }),
          },
        });
        expect(state.waitForDownloadComplete).not.toHaveBeenCalled();
        expect(state.cancelDownload).not.toHaveBeenCalled();
        expect(state.storageValues[key]).toMatchObject({ held });
      }
    );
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

describe('background native archive handoff', () => {
  const archiveStorageKey = 'xeg.archive-tracking.v1';
  const sharedStorageKey = 'xeg.download-tracking.v1';
  const owner = { id: 'extension-id', tab: { id: 3 }, url: 'https://x.com/home' };
  const peer = { ...owner, tab: { id: 4 } };
  const objectUrl = 'blob:https://x.com/owned-archive';
  const freshRequestId = () => `${Date.now()}:${crypto.randomUUID()}`;
  const request = (requestId: string, url = objectUrl) => ({
    type: 'DOWNLOAD_ARCHIVE_REQUEST',
    payload: { requestId, objectUrl: url, filename: 'archive.zip', archive: true },
  });
  const status = (requestId: string, cancelRequested = false, url = objectUrl) => ({
    type: 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
    payload: { requestId, objectUrl: url, archive: true, cancelRequested },
  });

  beforeEach(async () => {
    delete state.storageValues[sharedStorageKey];
    delete state.storageValues[archiveStorageKey];
    vi.resetModules();
    await import('@extension/background');
    await state.startupListener?.();
  });

  it.each(['recover', 'reject', 'stall'])(
    'offers one nonblocking repair on the verified archive terminal read (%s)',
    async (mode) => {
      const requestId = freshRequestId();
      const completion = deferred<void>();
      const held = deferred<void>();
      const native = { id: 1902, url: objectUrl, byExtensionId: owner.id, state: 'complete' };
      state.download.mockResolvedValueOnce(native.id);
      state.waitForDownloadComplete.mockReturnValueOnce(completion.promise);
      state.searchDownload.mockResolvedValue([native]);
      const { browserApi } = await import('@platform/chrome-runtime');
      const write = vi.mocked(browserApi.storage.local.set);
      const pending = sendMessage(request(requestId), owner);
      try {
        await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledOnce());
        write.mockClear();
        state.storageSetError = new Error('storage refused');
        state.storageSetFailuresRemaining = 2;
        completion.resolve();
        await expect(pending).resolves.toMatchObject({ data: { status: 'unknown' } });
        expect(write).toHaveBeenCalledTimes(2);
        expect(state.storageValues[archiveStorageKey]).not.toHaveProperty([
          requestId,
          'terminalState',
        ]);
        state.searchDownload.mockClear();
        for (const reply of [
          await sendMessage(status(requestId), peer),
          await sendMessage(status(requestId, false, objectUrl + '-wrong'), owner),
        ]) {
          expect(reply).toMatchObject({ data: { status: 'unknown' } });
        }
        expect(write).toHaveBeenCalledTimes(2);
        if (mode === 'reject') {
          state.storageSetError = new Error('third refusal');
        }
        if (mode === 'stall') {
          write.mockReturnValueOnce(held.promise);
        }
        const replies = await Promise.all([
          sendMessage(status(requestId), owner),
          sendMessage(status(requestId, true), owner),
        ]);
        for (const reply of replies) {
          expect(reply).toMatchObject({ data: { status: 'complete', downloadId: native.id } });
        }
        await sendMessage(status(requestId), owner);
        expect(write).toHaveBeenCalledTimes(3);
        expect(write.mock.calls[2]).toEqual(write.mock.calls[0]);
        expect(state.storageValues[sharedStorageKey]).toBeUndefined();
        if (mode === 'recover') {
          expect(state.storageValues[archiveStorageKey]).toHaveProperty(
            [requestId, 'terminalState'],
            'complete'
          );
        } else {
          expect(state.storageValues[archiveStorageKey]).not.toHaveProperty([
            requestId,
            'terminalState',
          ]);
        }
        expect(state.download).toHaveBeenCalledOnce();
        expect(state.cancelDownload).not.toHaveBeenCalled();
        expect(state.searchDownload).not.toHaveBeenCalled();
      } finally {
        completion.resolve();
        held.resolve();
        await pending;
      }
    }
  );

  it('advertises archive support only to verified content tabs without reserving a download', async () => {
    const requestId = freshRequestId();
    const message = { type: 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST', payload: { requestId } };
    await expect(sendMessage(message, owner)).resolves.toEqual({
      success: true,
      data: { requestId, archiveProtocol: 1 },
    });
    await expect(sendMessage(message, { id: owner.id })).resolves.toMatchObject({ success: false });
    await expect(
      sendMessage(message, { ...owner, url: 'https://example.org/' })
    ).resolves.toMatchObject({ success: false });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.searchDownload).not.toHaveBeenCalled();
    expect(state.cancelDownload).not.toHaveBeenCalled();
    expect(state.storageValues[sharedStorageKey]).toBeUndefined();
    expect(state.storageValues[archiveStorageKey]).toBeUndefined();
  });

  it.each([
    ['late cancellation', { error: 'USER_CANCELED' }, 'cancelled'],
    ['late failure', { error: 'NETWORK_FAILED' }, 'interrupted'],
    ['still no reason', {}, 'interrupted'],
    ['completion wins', { state: 'complete' }, 'complete'],
    ['resumed', { state: 'in_progress' }, 'active'],
    ['different URL', { url: objectUrl + '-other' }, 'unknown'],
    ['different owner', { byExtensionId: 'foreign' }, 'unknown'],
    ['different ID', { id: 1901 }, 'unknown'],
  ] as const)(
    'rechecks an interruption before classifying Stop (%s)',
    async (_, delta, expected) => {
      const requestId = freshRequestId();
      const completion = deferred<void>();
      const native = { id: 1900, url: objectUrl, byExtensionId: owner.id };
      const interrupted = { ...native, state: 'interrupted' };
      state.download.mockResolvedValueOnce(native.id);
      state.waitForDownloadComplete.mockReturnValueOnce(completion.promise);
      state.searchDownload
        .mockResolvedValueOnce([{ ...native, state: 'in_progress' }])
        .mockResolvedValueOnce([interrupted])
        .mockResolvedValueOnce([interrupted])
        .mockResolvedValue([{ ...interrupted, ...delta }]);
      const pending = sendMessage(request(requestId), owner);
      try {
        await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledOnce());
        await expect(sendMessage(status(requestId, true), owner)).resolves.toMatchObject({
          data: { status: expected },
        });
        expect(state.searchDownload).toHaveBeenCalledTimes(4);
        expect(state.searchDownload).toHaveBeenLastCalledWith({ id: native.id });
        expect(state.cancelDownload).toHaveBeenCalledOnce();
        const records = state.storageValues[archiveStorageKey] as Record<string, unknown>;
        expect(records[requestId]).toMatchObject({
          cancellationRequested: true,
          downloadId: native.id,
        });
        if (expected === 'unknown' || expected === 'active') {
          expect(records[requestId]).not.toHaveProperty('terminalState');
          state.searchDownload.mockResolvedValue([{ ...native, state: 'complete' }]);
        } else {
          expect(records[requestId]).toMatchObject({ terminalState: expected });
        }
      } finally {
        completion.resolve();
        await pending;
      }
    }
  );

  it('shares the reason check when a Stop overtakes an earlier status lookup', async () => {
    const requestId = freshRequestId();
    const completion = deferred<void>();
    const lookupStarted = deferred<void>();
    const item = { id: 1900, url: objectUrl, byExtensionId: owner.id, state: 'interrupted' };
    const earlier = deferred<(typeof item)[]>();
    const reason = deferred<(typeof item & { error: string })[]>();
    state.download.mockResolvedValueOnce(item.id);
    state.waitForDownloadComplete.mockReturnValueOnce(completion.promise);
    state.searchDownload
      .mockImplementationOnce(() => {
        lookupStarted.resolve();
        return earlier.promise;
      })
      .mockResolvedValueOnce([item])
      .mockReturnValue(reason.promise);
    const pending = sendMessage(request(requestId), owner);
    try {
      await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledOnce());
      const first = sendMessage(status(requestId), owner);
      await lookupStarted.promise;
      const stop = sendMessage(status(requestId, true), owner);
      await vi.waitFor(() => expect(state.searchDownload).toHaveBeenCalledTimes(3));
      earlier.resolve([item]);
      await vi.waitFor(() =>
        expect(state.storageValues[archiveStorageKey]).toMatchObject({
          [requestId]: { cancellationRequested: true },
        })
      );
      reason.resolve([{ ...item, error: 'USER_CANCELED' }]);
      for (const reply of await Promise.all([first, stop])) {
        expect(reply).toMatchObject({ data: { status: 'cancelled' } });
      }
      expect(state.searchDownload).toHaveBeenCalledTimes(3);
      expect(state.cancelDownload).not.toHaveBeenCalled();
    } finally {
      earlier.resolve([item]);
      reason.resolve([{ ...item, error: 'USER_CANCELED' }]);
      completion.resolve();
      await pending;
    }
  });

  it('still attempts an owned Stop when storage stays unavailable after registration', async () => {
    const requestId = freshRequestId();
    const native = { id: 1900, url: objectUrl, byExtensionId: owner.id };
    state.storageWritesRemaining = 1;
    state.download.mockResolvedValueOnce(native.id);
    state.searchDownload
      .mockResolvedValueOnce([{ ...native, state: 'in_progress' }])
      .mockResolvedValue([{ ...native, state: 'interrupted', error: 'USER_CANCELED' }]);
    await sendMessage(request(requestId), owner);
    await expect(sendMessage(status(requestId, true), owner)).resolves.toMatchObject({
      data: { status: 'unknown' },
    });
    expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(native.id);
    expect(state.storageValues[archiveStorageKey]).toMatchObject({
      [requestId]: { cancellationRequested: false },
    });
  });

  async function restoreStoppedArchive(
    requestId: string,
    downloadId: number,
    storageKey = archiveStorageKey
  ) {
    state.storageValues[storageKey] = {
      [requestId]: {
        route: 'blob',
        ownerTabId: owner.tab.id,
        downloadId,
        urlHash: Buffer.from(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(objectUrl))
        ).toString('hex'),
        cancellationRequested: true,
        cancellationRequestedAt: Date.now(),
        createdAt: Date.now(),
      },
    };
    vi.resetModules();
    await import('@extension/background');
    await state.startupListener?.();
  }

  it('drops a late native reason after a bounded startup check and allows a new check', async () => {
    const requestId = freshRequestId();
    const item = { id: 1900, url: objectUrl, byExtensionId: owner.id, state: 'interrupted' };
    const started = deferred<void>();
    const late = deferred<(typeof item & { error: string })[]>();
    state.searchDownload
      .mockResolvedValueOnce([item])
      .mockImplementationOnce(() => {
        started.resolve();
        return late.promise;
      })
      .mockResolvedValueOnce([item])
      .mockResolvedValue([{ ...item, error: 'USER_CANCELED' }]);
    const restoring = restoreStoppedArchive(requestId, item.id);
    await started.promise;
    await restoring;
    late.resolve([{ ...item, error: 'NETWORK_FAILED' }]);
    await expect(sendMessage(status(requestId), owner)).resolves.toMatchObject({
      data: { status: 'cancelled' },
    });
    expect(state.searchDownload).toHaveBeenCalledTimes(4);
  });

  it('migrates a stopped archive and reconciles its cancellation on restart', async () => {
    const requestId = freshRequestId();
    const item = { id: 1900, url: objectUrl, byExtensionId: owner.id, state: 'interrupted' };
    state.searchDownload
      .mockResolvedValueOnce([item])
      .mockResolvedValue([{ ...item, error: 'USER_CANCELED' }]);
    await restoreStoppedArchive(requestId, item.id, sharedStorageKey);
    expect(state.storageValues[sharedStorageKey]).toEqual({});
    expect(state.storageValues[archiveStorageKey]).toMatchObject({
      [requestId]: {
        cancellationRequested: true,
        downloadId: item.id,
        terminalState: 'cancelled',
      },
    });
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  it.each(['in_progress', 'complete', 'binding write failure'])(
    'recovers a dispatch-specific Stop without its document (%s)',
    async (scenario) => {
      const nativeState = scenario === 'binding write failure' ? 'in_progress' : scenario;
      if (scenario === 'binding write failure') {
        state.storageSetError = new Error('quota');
      }
      const requestId = freshRequestId();
      const nonce = crypto.randomUUID();
      const url = objectUrl + '#xeg-archive-' + nonce;
      const item = { id: 817, url, byExtensionId: owner.id, state: nativeState, error: '' };
      state.storageValues[archiveStorageKey] = {
        [requestId]: {
          route: 'blob',
          ownerTabId: owner.tab.id,
          archiveNonce: nonce,
          urlHash: Buffer.from(
            await crypto.subtle.digest('SHA-256', new TextEncoder().encode(objectUrl))
          ).toString('hex'),
          createdAt: Date.now(),
          cancellationRequested: true,
        },
      };
      state.searchDownload.mockResolvedValue([item]);
      state.cancelDownload.mockImplementation(async () => {
        item.state = 'interrupted';
        item.error = 'USER_CANCELED';
      });
      vi.resetModules();
      await import('@extension/background');
      await state.startupListener?.();
      expect(state.searchDownload).toHaveBeenCalledWith({
        urlRegex: '#xeg-archive-' + nonce + '$',
        limit: 2,
      });
      expect(state.storageValues[archiveStorageKey]).toMatchObject({
        [requestId]: {
          downloadId: item.id,
          terminalState: nativeState === 'complete' ? 'complete' : 'cancelled',
        },
      });
      expect(state.cancelDownload).toHaveBeenCalledTimes(nativeState === 'complete' ? 0 : 1);
      expect(state.download).not.toHaveBeenCalled();
    }
  );

  it('retries both tracking partitions together after an install read failure', async () => {
    vi.resetModules();
    const { browserApi } = await import('@platform/chrome-runtime');
    const read = vi.mocked(browserApi.storage.local.get);
    const pending = deferred<Record<string, unknown>>();
    const keys = [sharedStorageKey, archiveStorageKey];
    read.mockClear();
    read.mockReturnValueOnce(pending.promise);
    await import('@extension/background');
    const installed = state.installedListener?.({ reason: 'install' });
    await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(keys));
    pending.reject(new Error('storage unavailable'));
    await expect(installed).resolves.toBeUndefined();
    expect(read.mock.calls).toEqual([[keys]]);
    await state.startupListener?.();
    expect(read.mock.calls).toEqual([[keys], [keys]]);
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  async function seedUnboundArchive() {
    const requestId = freshRequestId();
    const archiveNonce = crypto.randomUUID();
    const record = {
      route: 'blob',
      ownerTabId: owner.tab.id,
      archiveNonce,
      createdAt: Date.now(),
      cancellationRequested: false,
      urlHash: Buffer.from(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(objectUrl))
      ).toString('hex'),
    };
    state.storageValues[archiveStorageKey] = { [requestId]: record };
    return {
      requestId,
      record,
      archiveNonce,
      item: {
        id: 827,
        byExtensionId: owner.id,
        url: objectUrl + '#xeg-archive-' + archiveNonce,
        state: 'interrupted',
        error: 'USER_CANCELED',
      },
    };
  }

  it.each(['closed', 'pending Stop', 'bound Stop', 'active Stop'])(
    'recovers an archive (%s) while a direct lookup still blocks startup',
    async (scenario) => {
      const { requestId, record: initial, item } = await seedUnboundArchive();
      const record = {
        ...initial,
        cancellationRequested: scenario !== 'closed',
        ...(scenario === 'bound Stop' ? { downloadId: item.id } : {}),
      };
      state.storageValues[archiveStorageKey] = { [requestId]: record };
      const direct = {
        route: 'direct',
        downloadId: 826,
        ownerTabId: peer.tab.id,
        urlHash: 'a'.repeat(64),
        cancellationRequested: false,
        createdAt: Date.now(),
      };
      state.storageValues[sharedStorageKey] = { direct };
      const held = deferred<unknown[]>();
      const started = deferred<void>();
      state.queryTabs.mockResolvedValue([peer.tab]);
      state.searchDownload.mockImplementation(async ({ id }: { id?: number }) => {
        if (id === direct.downloadId) {
          started.resolve();
          return held.promise;
        }
        if (scenario === 'active Stop' && !state.cancelDownload.mock.calls.length) {
          return [{ ...item, state: 'in_progress', error: undefined }];
        }
        return [item];
      });
      vi.stubGlobal('location', { protocol: 'chrome-extension:' });
      vi.resetModules();
      await import('@extension/background');
      await started.promise;
      expect(state.queryTabs).not.toHaveBeenCalled();
      const settled = vi.fn();
      const lifecycle = Promise.resolve(state.startupListener?.()).then(settled);
      try {
        await vi.waitFor(() =>
          expect(state.storageValues[archiveStorageKey]).toEqual({
            [requestId]: {
              ...record,
              downloadId: item.id,
              terminalState: scenario === 'closed' ? item.state : 'cancelled',
              terminalAt: expect.any(Number),
            },
          })
        );
        expect(settled).not.toHaveBeenCalled();
      } finally {
        held.resolve([]);
        await lifecycle;
        vi.unstubAllGlobals();
      }
      expect(state.queryTabs).toHaveBeenCalledTimes(scenario === 'closed' ? 1 : 0);
      expect(state.searchDownload.mock.calls).toEqual([
        [{ id: direct.downloadId }],
        ...(scenario === 'bound Stop'
          ? []
          : [[{ urlRegex: '#xeg-archive-' + record.archiveNonce + '$', limit: 2 }]]),
        [{ id: item.id }],
        // Inspect the cancel result, then revalidate the archive identity.
        ...(scenario === 'active Stop' ? [[{ id: item.id }], [{ id: item.id }]] : []),
      ]);
      expect(state.storageValues[sharedStorageKey]).toEqual({ direct });
      expect(state.download).not.toHaveBeenCalled();
      if (scenario === 'active Stop') {
        expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(item.id);
      } else {
        expect(state.cancelDownload).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['empty', 'terminal'])(
    'keeps a later lifecycle event independent of a held %s tab census',
    async (result) => {
      const { requestId, record, item } = await seedUnboundArchive();
      const held = deferred<unknown[]>();
      const started = deferred<void>();
      state.queryTabs
        .mockImplementationOnce(() => {
          started.resolve();
          return held.promise;
        })
        .mockResolvedValue([peer.tab]);
      state.searchDownload.mockResolvedValue([item]);
      vi.stubGlobal('location', { protocol: 'chrome-extension:' });
      vi.resetModules();
      const { browserApi } = await import('@platform/chrome-runtime');
      const write = vi.mocked(browserApi.storage.local.set);
      write.mockClear();
      await import('@extension/background');
      const first = state.startupListener?.();
      await started.promise;
      const second = state.installedListener?.({ reason: 'update' });
      try {
        await vi.waitFor(() =>
          expect(state.storageValues[archiveStorageKey]).toEqual({
            [requestId]: {
              ...record,
              downloadId: item.id,
              terminalState: item.state,
              terminalAt: expect.any(Number),
            },
          })
        );
      } finally {
        held.resolve(result === 'empty' ? [] : [peer.tab]);
        await Promise.all([first, second]);
        vi.unstubAllGlobals();
      }
      expect(state.queryTabs).toHaveBeenCalledTimes(2);
      expect(state.searchDownload).toHaveBeenCalledTimes(2);
      expect(write).toHaveBeenCalledTimes(1);
      expect(state.download).not.toHaveBeenCalled();
      expect(state.cancelDownload).not.toHaveBeenCalled();
    }
  );

  it('discards a closed-owner observation when an owner Stop arrives during the ID recheck', async () => {
    const { requestId, record, item } = await seedUnboundArchive();
    const held = deferred<unknown[]>();
    const started = deferred<void>();
    state.queryTabs.mockResolvedValue([peer.tab]);
    state.searchDownload.mockImplementation(async ({ id, url }: { id?: number; url?: string }) => {
      if (id === item.id) {
        started.resolve();
        return held.promise;
      }
      return url ? [] : [item];
    });
    vi.stubGlobal('location', { protocol: 'chrome-extension:' });
    vi.resetModules();
    await import('@extension/background');
    const recovery = state.startupListener?.();
    try {
      await started.promise;
      await sendMessage(status(requestId, true), owner);
      expect(state.storageValues[archiveStorageKey]).toMatchObject({
        [requestId]: { ...record, cancellationRequested: true },
      });
    } finally {
      held.resolve([item]);
      await recovery;
      vi.unstubAllGlobals();
    }
    expect(state.storageValues[archiveStorageKey]).toEqual({
      [requestId]: {
        ...record,
        cancellationRequested: true,
        cancellationRequestedAt: expect.any(Number),
      },
    });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });

  it.each(['empty tab census', 'failed write'])(
    'retries closed archive recovery on a later lifecycle event after a %s',
    async (failure) => {
      const { requestId, record, item } = await seedUnboundArchive();
      state.queryTabs.mockResolvedValue([peer.tab]);
      state.searchDownload.mockResolvedValue([item]);
      if (failure === 'failed write') {
        state.storageSetError = new Error('temporary failure');
      } else {
        state.queryTabs.mockResolvedValueOnce([]);
      }
      vi.stubGlobal('location', { protocol: 'chrome-extension:' });
      try {
        vi.resetModules();
        await import('@extension/background');
        await state.startupListener?.();
        expect(state.storageValues[archiveStorageKey]).toEqual({ [requestId]: record });
        expect(state.storageSetError).toBeNull();
        expect(state.searchDownload).toHaveBeenCalledTimes(failure === 'failed write' ? 2 : 0);
        await state.installedListener?.({ reason: 'update' });
        expect(state.storageValues[archiveStorageKey]).toEqual({
          [requestId]: {
            ...record,
            downloadId: item.id,
            terminalState: item.state,
            terminalAt: expect.any(Number),
          },
        });
        expect(state.searchDownload).toHaveBeenCalledTimes(2);
        expect(state.download).not.toHaveBeenCalled();
        expect(state.cancelDownload).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it.each([
    'complete',
    'interrupted',
    'in progress',
    'reinstalled',
    'updated',
    'changed state',
    'changed ID',
    'changed URL',
    'changed extension',
    'ambiguous',
    'ambiguous ID',
    'wrong hash',
    'missing',
    'query failed',
    'live owner',
    'no tabs',
    'unknown tab',
    'invalid tab',
    'tabs failed',
    'other browser',
  ])(
    'reconciles only a closed owner’s exact terminal item after a browser lifecycle event (%s)',
    async (scenario) => {
      const { requestId, record, archiveNonce, item: native } = await seedUnboundArchive();
      const item = {
        ...native,
        url:
          scenario === 'wrong hash' ? objectUrl + '-peer#xeg-archive-' + archiveNonce : native.url,
        state:
          scenario === 'in progress'
            ? 'in_progress'
            : scenario === 'complete'
              ? 'complete'
              : native.state,
      };
      const tabs: Record<string, unknown[]> = {
        'live owner': [owner.tab],
        'no tabs': [],
        'unknown tab': [peer.tab, {}],
        'invalid tab': [{ id: -1 }],
      };
      state.queryTabs.mockResolvedValue(tabs[scenario] ?? [peer.tab]);
      if (scenario === 'tabs failed') {
        state.queryTabs.mockRejectedValue(new Error('unavailable'));
      }
      const changes: Record<string, unknown> = {
        'changed state': { state: 'complete' },
        'changed ID': { id: 828 },
        'changed URL': { url: objectUrl },
        'changed extension': { byExtensionId: 'another' },
      };
      state.searchDownload.mockImplementation(async ({ id }: { id?: number }) => {
        if (scenario === 'query failed') {
          throw new Error('unavailable');
        }
        if (scenario === 'missing') {
          return [];
        }
        if (scenario === (id === undefined ? 'ambiguous' : 'ambiguous ID')) {
          return [item, item];
        }
        return id === undefined ? [item] : [Object.assign({}, item, changes[scenario])];
      });
      vi.stubGlobal('location', {
        protocol: scenario === 'other browser' ? 'moz-extension:' : 'chrome-extension:',
      });
      try {
        vi.resetModules();
        await import('@extension/background');
        expect(state.searchDownload).not.toHaveBeenCalled();
        const installed = scenario === 'reinstalled' || scenario === 'updated';
        if (installed) {
          await state.installedListener?.({
            reason: scenario === 'updated' ? 'update' : 'install',
          });
        } else {
          await state.startupListener?.();
        }
        expect(state.download).not.toHaveBeenCalled();
        expect(state.cancelDownload).not.toHaveBeenCalled();
        if (scenario === 'complete' || scenario === 'interrupted' || installed) {
          expect(state.searchDownload.mock.calls).toEqual([
            [{ urlRegex: '#xeg-archive-' + archiveNonce + '$', limit: 2 }],
            [{ id: item.id }],
          ]);
          expect(state.storageValues[archiveStorageKey]).toEqual({
            [requestId]: {
              ...record,
              downloadId: item.id,
              terminalState: item.state,
              terminalAt: expect.any(Number),
            },
          });
        } else {
          expect(state.storageValues[archiveStorageKey]).toEqual({ [requestId]: record });
          if (scenario in tabs || scenario === 'tabs failed' || scenario === 'other browser') {
            expect(state.searchDownload).not.toHaveBeenCalled();
          }
        }
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it.each([
    'missing',
    'other extension',
    'other Blob',
    'other nonce',
    'ambiguous',
    'invalid marker',
    'legacy',
    'bound elsewhere',
    'id failure',
    'duplicate nonce',
    'no Stop',
    'search failure',
  ] as const)('keeps an unverified archive quarantined on startup (%s)', async (condition) => {
    const requestId = freshRequestId();
    const nonce = crypto.randomUUID();
    const item = {
      id: 818,
      url:
        (condition === 'other Blob' ? objectUrl + '-peer' : objectUrl) +
        '#xeg-archive-' +
        (condition === 'other nonce' ? crypto.randomUUID() : nonce),
      byExtensionId: condition === 'other extension' ? 'not-owner' : owner.id,
      state: 'in_progress',
    };
    state.storageValues[archiveStorageKey] = {
      [requestId]: {
        route: 'blob',
        ownerTabId: owner.tab.id,
        ...(condition === 'legacy'
          ? {}
          : { archiveNonce: condition === 'invalid marker' ? '(.*)' : nonce }),
        urlHash: Buffer.from(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(objectUrl))
        ).toString('hex'),
        createdAt: Date.now(),
        cancellationRequested: condition !== 'no Stop',
      },
    };
    if (condition === 'duplicate nonce') {
      const rows = state.storageValues[archiveStorageKey] as Record<string, unknown>;
      rows[freshRequestId()] = rows[requestId];
    }
    state.searchDownload.mockImplementation(async ({ id }: { id?: number }) => {
      if (condition === 'id failure' && id !== undefined) {
        throw new Error('unavailable');
      }
      if (condition === 'search failure') {
        throw new Error('unavailable');
      }
      if (condition === 'missing') {
        return [];
      }
      if (condition === 'bound elsewhere' && id !== undefined) {
        return [{ ...item, id: 819 }];
      }
      if (condition === 'ambiguous') {
        return [item, { ...item, id: 819 }];
      }
      return [item];
    });
    vi.resetModules();
    await import('@extension/background');
    await state.startupListener?.();
    expect(state.cancelDownload).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    if (condition === 'legacy' || condition === 'invalid marker' || condition === 'no Stop') {
      expect(state.searchDownload).not.toHaveBeenCalled();
    }
    expect(state.storageValues[archiveStorageKey]).toMatchObject({
      [requestId]: { cancellationRequested: condition !== 'no Stop' },
    });
    expect(state.storageValues[archiveStorageKey]).not.toHaveProperty([requestId, 'terminalState']);
    expect(state.storageValues[archiveStorageKey]).not.toHaveProperty([requestId, 'downloadId']);
  });

  it.each(['chrome-extension:', 'moz-extension:'])(
    'keeps native dispatch identity separate from the page URL on %s',
    async (protocol) => {
      const requestId = freshRequestId();
      const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol } });
      try {
        let nativeUrl = '';
        let saved: unknown;
        state.download.mockImplementation(async ({ url }: { url: string }) => {
          nativeUrl = url;
          saved = structuredClone(state.storageValues[archiveStorageKey]);
          return 820;
        });
        state.searchDownload.mockImplementation(async () => [
          { id: 820, byExtensionId: owner.id, url: nativeUrl, state: 'complete' },
        ]);
        const result = await sendMessage(request(requestId), owner);
        expect(result).toMatchObject({
          data: { requestId, objectUrl, status: 'complete', downloadId: 820 },
        });
        if (protocol === 'chrome-extension:') {
          expect(nativeUrl).toMatch(/#xeg-archive-[a-f0-9-]{36}$/);
          expect(saved).toMatchObject({ [requestId]: { archiveNonce: nativeUrl.slice(-36) } });
        } else {
          expect(nativeUrl).toBe(objectUrl);
          expect(saved).not.toHaveProperty([requestId, 'archiveNonce']);
        }
        expect(JSON.stringify(saved)).not.toContain(objectUrl);
        expect(state.storageValues[sharedStorageKey]).toBeUndefined();
        expect(JSON.stringify(result)).not.toContain('#xeg-archive-');
        expect(await sendMessage(status(requestId, false), owner)).toMatchObject({
          data: { status: 'complete', downloadId: 820 },
        });
        expect(state.download).toHaveBeenCalledOnce();
      } finally {
        if (original) {
          Object.defineProperty(globalThis, 'location', original);
        } else {
          Reflect.deleteProperty(globalThis, 'location');
        }
      }
    }
  );

  function holdNextArchiveDigest() {
    const digestStarted = deferred<void>();
    const resumeDigest = deferred<void>();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const heldDigest = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
      digestStarted.resolve();
      await resumeDigest.promise;
      return digest(...args);
    });
    return { digest, digestStarted, heldDigest, resumeDigest };
  }

  it.each(['exact', 'other tab', 'other URL', 'other request'] as const)(
    'honors only exact Stop before archive registration (%s)',
    async (target) => {
      const requestId = freshRequestId();
      const { digest, digestStarted, heldDigest, resumeDigest } = holdNextArchiveDigest();
      state.download.mockResolvedValue(1300);
      state.searchDownload.mockResolvedValue([
        { id: 1300, byExtensionId: 'extension-id', url: objectUrl, state: 'complete' },
      ]);

      const start = sendMessage(request(requestId), owner);
      try {
        await digestStarted.promise;
        const stopId = target === 'other request' ? freshRequestId() : requestId;
        const stopUrl = target === 'other URL' ? objectUrl + '-other' : objectUrl;
        expect(
          await sendMessage(status(stopId, true, stopUrl), target === 'other tab' ? peer : owner)
        ).toMatchObject({ data: { status: 'unknown' } });
        expect(state.storageValues[archiveStorageKey]).toBeUndefined();
        expect(state.searchDownload).not.toHaveBeenCalled();
        expect(state.cancelDownload).not.toHaveBeenCalled();
        if (target === 'exact') {
          state.storageWritesRemaining = 1;
          state.searchDownload.mockResolvedValue([]);
        }
        resumeDigest.resolve();

        if (target === 'exact') {
          const terminal = { requestId, objectUrl, status: 'never-started' };
          const started = await start;
          vi.resetModules();
          await import('@extension/background');
          const polled = await sendMessage(status(requestId), owner);
          const replayed = await sendMessage(request(requestId), owner);
          expect({ started, polled, replayed }).toEqual({
            started: { success: false, data: terminal },
            polled: { success: true, data: terminal },
            replayed: { success: false, data: terminal },
          });
          expect(state.storageWritesRemaining).toBe(0);
          expect(state.storageValues[archiveStorageKey]).toMatchObject({
            [requestId]: {
              route: 'blob',
              ownerTabId: owner.tab.id,
              urlHash: Buffer.from(
                await digest('SHA-256', new TextEncoder().encode(objectUrl))
              ).toString('hex'),
              cancellationRequested: true,
              terminalState: 'never-started',
            },
          });
          expect(state.download).not.toHaveBeenCalled();
          expect(state.searchDownload).not.toHaveBeenCalled();
        } else {
          expect(await start).toMatchObject({ data: { status: 'complete', downloadId: 1300 } });
          expect(state.download).toHaveBeenCalledOnce();
          expect(state.storageValues[archiveStorageKey]).toMatchObject({
            [requestId]: { cancellationRequested: false },
          });
        }
        expect(state.cancelDownload).not.toHaveBeenCalled();
      } finally {
        resumeDigest.resolve();
        await start;
        heldDigest.mockRestore();
      }
    }
  );

  it('settles an archive stopped after its ownership write and before native entry', async () => {
    const { DownloadTrackingStore } = await import('@extension/download-tracking');
    const requestId = freshRequestId();
    const registered = deferred<void>();
    const resume = deferred<void>();
    const register = DownloadTrackingStore.prototype.registerOwnedRequest;
    const heldRegistration = vi
      .spyOn(DownloadTrackingStore.prototype, 'registerOwnedRequest')
      .mockImplementationOnce(async function (
        this: InstanceType<typeof DownloadTrackingStore>,
        ...args
      ) {
        const result = await register.apply(this, args);
        registered.resolve();
        await resume.promise;
        return result;
      });

    const start = sendMessage(request(requestId), owner);
    try {
      await registered.promise;
      expect(await sendMessage(status(requestId, true), owner)).toMatchObject({
        data: { status: 'unknown' },
      });
      expect(state.download).not.toHaveBeenCalled();
      resume.resolve();
      expect(await start).toMatchObject({ data: { status: 'never-started' } });
      expect(state.download).not.toHaveBeenCalled();
      expect(state.searchDownload).not.toHaveBeenCalled();
      expect(state.cancelDownload).not.toHaveBeenCalled();
    } finally {
      resume.resolve();
      await start;
      heldRegistration.mockRestore();
    }
  });

  it('cancels an already bound archive while a duplicate start is hashing', async () => {
    const requestId = freshRequestId();
    const completion = deferred<void>();
    const downloadId = 1306;
    let item = {
      id: downloadId,
      url: objectUrl,
      byExtensionId: 'extension-id',
      state: 'in_progress',
      error: '',
    };
    state.download.mockResolvedValue(downloadId);
    state.waitForDownloadComplete.mockReturnValueOnce(completion.promise);
    state.searchDownload.mockImplementation(async ({ id }: { id: number }) =>
      id === downloadId ? [item] : []
    );
    state.cancelDownload.mockImplementation(async () => {
      item = { ...item, state: 'interrupted', error: 'USER_CANCELED' };
    });
    const start = sendMessage(request(requestId), owner);
    await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledOnce());

    const { digestStarted, heldDigest, resumeDigest } = holdNextArchiveDigest();
    const duplicate = sendMessage(request(requestId), owner);
    try {
      await digestStarted.promise;
      const terminal = { requestId, objectUrl, status: 'cancelled', downloadId };
      expect(await sendMessage(status(requestId, true), owner)).toEqual({
        success: true,
        data: terminal,
      });
      expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(downloadId);
      resumeDigest.resolve();
      completion.resolve();
      expect(await duplicate).toEqual({ success: false, data: terminal });
      expect(await start).toEqual({ success: false, data: terminal });
      expect(state.download).toHaveBeenCalledOnce();
    } finally {
      resumeDigest.resolve();
      completion.resolve();
      await Promise.all([start, duplicate]);
      heldDigest.mockRestore();
    }
  });

  it.each([
    'unique',
    'ambiguous',
    'wrong URL',
    'wrong extension',
    'lookup error',
    'unmarked',
  ] as const)('handles Stop before the archive allocation returns its ID (%s)', async (match) => {
    vi.stubGlobal('location', {
      protocol: match === 'unmarked' ? 'moz-extension:' : 'chrome-extension:',
    });
    const requestId = freshRequestId();
    const allocation = deferred<number>();
    state.download.mockReturnValueOnce(allocation.promise);
    const start = sendMessage(request(requestId), owner);
    try {
      await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());
      const url = state.download.mock.calls[0]![0].url as string;
      if (match === 'unmarked') {
        expect(url).toBe(objectUrl);
      } else {
        expect(url).toMatch(/#xeg-archive-[a-f0-9-]{36}$/);
      }
      const native = { id: 1318, url, byExtensionId: owner.id, state: 'in_progress', error: '' };
      state.searchDownload.mockImplementation(async () => {
        if (match === 'lookup error') {
          throw new Error('unavailable');
        }
        if (match === 'wrong extension') {
          return [{ ...native, byExtensionId: 'other' }];
        }
        if (match === 'wrong URL') {
          return [{ ...native, url: url.replace('blob:', 'blob:other-') }];
        }
        if (match === 'ambiguous') {
          return [native, { ...native, id: 1319 }];
        }
        return [native];
      });
      state.cancelDownload.mockImplementation(async () => {
        native.state = 'interrupted';
        native.error = 'USER_CANCELED';
      });
      await sendMessage(status(requestId, true), peer);
      await sendMessage(status(requestId, false), owner);
      expect(state.searchDownload).not.toHaveBeenCalled();
      expect(await sendMessage(status(requestId, true), owner)).toMatchObject({
        data: { status: 'unknown' },
      });
      if (match === 'unmarked') {
        expect(state.searchDownload).not.toHaveBeenCalled();
      }
      if (match === 'unique') {
        expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(native.id);
      } else {
        expect(state.cancelDownload).not.toHaveBeenCalled();
      }
      state.searchDownload.mockResolvedValue([native]);
      allocation.resolve(native.id);
      expect(await start).toMatchObject({ data: { status: 'cancelled', downloadId: native.id } });
      expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(native.id);
      expect(state.download).toHaveBeenCalledOnce();
    } finally {
      allocation.resolve(1318);
      await start;
      vi.unstubAllGlobals();
    }
  });

  it('recovers the exact native ID after restart before binding without allocating again', async () => {
    const requestId = freshRequestId();
    const allocation = deferred<number>();
    state.download.mockReturnValueOnce(allocation.promise);
    const oldWorker = sendMessage(request(requestId), owner);
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());

    const candidate = {
      id: 1301,
      byExtensionId: 'extension-id',
      url: objectUrl,
      state: 'complete',
    };
    state.searchDownload.mockResolvedValue([candidate]);
    vi.resetModules();
    await import('@extension/background');
    const completed = { requestId, objectUrl, downloadId: 1301, status: 'complete' };
    expect(await sendMessage(request(requestId), owner)).toEqual({
      success: true,
      data: completed,
    });
    expect(await sendMessage(status(requestId), owner)).toEqual({ success: true, data: completed });
    expect(state.searchDownload).toHaveBeenCalledWith({ url: objectUrl });
    expect(state.download).toHaveBeenCalledOnce();

    allocation.resolve(1301);
    await oldWorker;
  });

  it('can cancel a hydrated owned archive while a peer restoration lookup is held', async () => {
    const requestId = freshRequestId();
    const peerRequestId = freshRequestId();
    const peerUrl = objectUrl + '-peer';
    const ownerId = 1311;
    const peerId = 1312;
    const archivedRecord = async (ownerTabId: number, downloadId: number, url: string) => ({
      route: 'blob',
      ownerTabId,
      downloadId,
      urlHash: Buffer.from(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
      ).toString('hex'),
      cancellationRequested: false,
      createdAt: Date.now(),
    });
    state.storageValues[archiveStorageKey] = {
      [peerRequestId]: await archivedRecord(peer.tab.id, peerId, peerUrl),
      [requestId]: await archivedRecord(owner.tab.id, ownerId, objectUrl),
    };
    const peerLookup = deferred<unknown[]>();
    const peerLookupStarted = deferred<void>();
    const peerItem = {
      id: peerId,
      url: peerUrl,
      byExtensionId: 'extension-id',
      state: 'in_progress',
    };
    let ownerItem = { ...peerItem, id: ownerId, url: objectUrl, error: '' };
    state.searchDownload.mockImplementation(async ({ id }: { id: number }) => {
      if (id === peerId) {
        peerLookupStarted.resolve();
        return peerLookup.promise;
      }
      return id === ownerId ? [ownerItem] : [];
    });
    state.cancelDownload.mockImplementation(async () => {
      ownerItem = { ...ownerItem, state: 'interrupted', error: 'USER_CANCELED' };
    });
    vi.resetModules();
    await import('@extension/background');
    await peerLookupStarted.promise;
    const stop = sendMessage(status(requestId, true), owner);
    try {
      await vi.waitFor(
        () => expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(ownerId),
        { timeout: 1_000 }
      );
      expect(await stop).toEqual({
        success: true,
        data: { requestId, objectUrl, downloadId: ownerId, status: 'cancelled' },
      });
      expect(state.storageValues[archiveStorageKey]).toMatchObject({
        [peerRequestId]: { downloadId: peerId, cancellationRequested: false },
      });
      expect(state.download).not.toHaveBeenCalled();
    } finally {
      peerLookup.resolve([peerItem]);
      await stop;
      await state.startupListener?.();
    }
  });

  it('preserves indeterminate custody and cancels only the original allocation', async () => {
    const requestId = freshRequestId();
    const allocation = deferred<number>();
    const completion = deferred<void>();
    state.download.mockReturnValueOnce(allocation.promise);
    state.waitForDownloadComplete.mockReturnValueOnce(completion.promise);
    const original = sendMessage(request(requestId), owner);
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledOnce());

    const candidate = {
      id: 1302,
      byExtensionId: 'extension-id',
      url: objectUrl,
      state: 'in_progress',
    };
    state.searchDownload.mockResolvedValue([candidate]);
    const unknown = { status: 'unknown' };
    expect(await sendMessage(status(requestId, true), peer)).toMatchObject({ data: unknown });
    expect(await sendMessage(status(requestId, true, objectUrl + '-other'), owner)).toMatchObject({
      data: unknown,
    });
    expect(await sendMessage(status(crypto.randomUUID(), true), peer)).toMatchObject({
      data: unknown,
    });
    expect(
      await sendMessage({
        type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
        payload: { requestId: crypto.randomUUID(), objectUrl, cancelRequested: true },
      })
    ).toMatchObject({ data: unknown });
    expect(await sendMessage(request(freshRequestId()), peer)).toMatchObject({
      success: false,
      data: unknown,
    });
    expect(state.searchDownload).not.toHaveBeenCalled();
    expect(state.cancelDownload).not.toHaveBeenCalled();

    allocation.resolve(candidate.id);
    await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledOnce());
    const peerId = freshRequestId();
    const peerItem = { ...candidate, id: 1305, url: objectUrl + '-peer' };
    const peerCompletion = deferred<void>();
    state.download.mockResolvedValueOnce(peerItem.id);
    state.waitForDownloadComplete.mockReturnValueOnce(peerCompletion.promise);
    const peerDownload = sendMessage(request(peerId, peerItem.url), peer);
    await vi.waitFor(() => expect(state.waitForDownloadComplete).toHaveBeenCalledTimes(2));

    const lookupStarted = deferred<void>();
    const heldLookup = deferred<(typeof candidate)[]>();
    let ownerItem = { ...candidate, error: '' };
    state.searchDownload
      .mockImplementationOnce(() => {
        lookupStarted.resolve();
        return heldLookup.promise;
      })
      .mockImplementation(async ({ id }: { id: number }) =>
        id === ownerItem.id ? [ownerItem] : id === peerItem.id ? [peerItem] : []
      );
    const ordinaryStatus = sendMessage(status(requestId), owner);
    await lookupStarted.promise;
    state.cancelDownload.mockImplementation(async () => {
      ownerItem = { ...ownerItem, state: 'interrupted', error: 'USER_CANCELED' };
    });
    const cancelled = { requestId, objectUrl, downloadId: candidate.id, status: 'cancelled' };
    expect(await sendMessage(status(requestId, true), owner)).toEqual({
      success: true,
      data: cancelled,
    });
    heldLookup.resolve([candidate]);
    await ordinaryStatus;

    expect(await sendMessage(status(peerId, false, peerItem.url), peer)).toMatchObject({
      data: { downloadId: peerItem.id, status: 'active' },
    });
    peerItem.state = 'complete';
    peerCompletion.resolve();
    await expect(peerDownload).resolves.toMatchObject({
      success: true,
      data: { downloadId: peerItem.id, status: 'complete' },
    });

    completion.reject(new Error('interrupted'));
    await expect(original).resolves.toEqual({ success: false, data: cancelled });
    expect(state.cancelDownload).toHaveBeenCalledExactlyOnceWith(candidate.id);
    expect(state.download).toHaveBeenCalledTimes(2);
  });

  it('reclaims only proven closed-tab records at capacity and refuses their expired allocation IDs', async () => {
    const issuedAt = Date.now() - 120_000;
    const staleId = `${issuedAt}:${crypto.randomUUID()}`;
    const pendingStopId = `${issuedAt}:${crypto.randomUUID()}`;
    const oldUrl = objectUrl + '-old';
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(oldUrl));
    const oldHash = Buffer.from(bytes).toString('hex');
    const rows = Object.fromEntries(
      Array.from({ length: 198 }, (_, index) => [
        `${issuedAt}:${crypto.randomUUID()}`,
        {
          route: 'blob',
          ownerTabId: owner.tab.id,
          urlHash: index.toString(16).padStart(64, '0'),
          createdAt: issuedAt,
          cancellationRequested: false,
        },
      ])
    );
    state.storageValues[archiveStorageKey] = {
      ...rows,
      [staleId]: {
        route: 'blob',
        ownerTabId: peer.tab.id,
        urlHash: oldHash,
        createdAt: issuedAt,
        cancellationRequested: true,
        downloadId: 1303,
      },
      [pendingStopId]: {
        route: 'blob',
        ownerTabId: peer.tab.id,
        urlHash: 'a'.repeat(64),
        createdAt: issuedAt,
        cancellationRequested: true,
      },
    };
    state.searchDownload.mockResolvedValue([]);
    state.queryTabs.mockResolvedValueOnce([{ id: owner.tab.id }, { id: peer.tab.id }]);
    vi.resetModules();
    await import('@extension/background');

    expect(await sendMessage(request(freshRequestId()), owner)).toMatchObject({
      data: { status: 'never-started' },
    });
    expect(state.download).not.toHaveBeenCalled();
    expect(state.storageValues[archiveStorageKey]).toHaveProperty(staleId);

    state.queryTabs.mockResolvedValueOnce([{ id: owner.tab.id }]);
    state.download.mockResolvedValue(1304);
    state.searchDownload.mockImplementation(async (query: { id: number }) =>
      query.id === 1304
        ? [{ ...query, url: objectUrl, byExtensionId: 'extension-id', state: 'complete' }]
        : []
    );
    expect(await sendMessage(request(freshRequestId()), owner)).toMatchObject({
      success: true,
      data: { status: 'complete', downloadId: 1304 },
    });
    expect(state.storageValues[archiveStorageKey]).not.toHaveProperty(staleId);
    expect(state.storageValues[archiveStorageKey]).toHaveProperty(
      pendingStopId,
      expect.objectContaining({ cancellationRequested: true })
    );
    expect(state.storageValues[archiveStorageKey]).toMatchObject(rows);
    expect(await sendMessage(request(staleId, oldUrl), owner)).toMatchObject({
      data: { status: 'unknown' },
    });
    expect(state.download).toHaveBeenCalledOnce();
    expect(state.cancelDownload).not.toHaveBeenCalled();
  });
});
