// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * MV3 extension background
 *
 * Handles operations that require extension permissions unavailable
 * in content scripts:
 * - chrome.downloads.download() for file downloads
 * - chrome.notifications.create() for desktop notifications
 *
 * Architecture notes — FEATURE AWARENESS:
 * The background keeps the recoverable download relationship and owns
 * Firefox ZIP object URLs until the native operation settles.
 * It knows only about downloads, notifications, and that small persisted state.
 * All gallery state, media extraction, settings, theme, language/i18n,
 * and DOM access live exclusively in the content script. If a new feature
 * needs SW privileges (clipboard, printing, native messaging), extend the
 * message protocol in extension-message-types.ts.
 *
 * Content scripts send messages here and receive progress/completion updates.
 */

import {
  DOWNLOAD_CANCEL_MAX_ATTEMPTS,
  DOWNLOAD_CANCEL_RETRY_DELAY_MS,
  ZIP_MAX_ARCHIVE_BYTES,
} from '@constants/performance';
import type {
  ChromeDownloadDelta,
  ChromeDownloadItem,
  ChromeDownloadOptions,
  ChromeInstalledDetails,
} from '@platform/chrome.d.ts';
import { browserApi } from '@platform/chrome-runtime';
import { MV3StorageAdapter } from '@platform/mv3-storage-adapters';
import { createLogger } from '@shared/logging/logger';
import { isAllowedUrl } from '@shared/utils/url/url-safety';
import { waitForDownloadComplete } from './download-completion';
import { observeDownloadFilename } from './download-filename';
import {
  DownloadTrackingStore,
  MAX_RECORDS_PER_OWNED_ROUTE,
  type FirefoxZipTrackingOwner,
  type PersistedDownloadRecord,
} from './download-tracking';
import { ARCHIVE_ADMISSION_WINDOW_MS, ARCHIVE_PROTOCOL_VERSION } from './extension-message-types';
import type {
  DownloadArchiveCapabilityResponse,
  DownloadArchiveStatusResponse,
  DownloadBlobStatusRequestMessage,
  DownloadBlobStatusResponse,
  DownloadBlobUrlRequestMessage,
  DownloadCancelRequestMessage,
  DownloadDirectStatusRequestMessage,
  DownloadDirectStatusResponse,
  DownloadFirefoxZipRequestMessage,
  DownloadFirefoxZipStatusRequestMessage,
  DownloadLifecycleResponse,
  DownloadRequestMessage,
  ExtensionMessageResponse,
  IncomingMessage,
  ShowNotificationMessage,
} from './extension-message-types';
import { ARCHIVE_FRAGMENT, isValidIncomingMessage } from './message-validation';

const log = createLogger('SW');
type MessageSender = {
  id?: string;
  tab?: { id?: number };
  url?: string;
  frameId?: number;
  documentId?: string;
};

function getContentTabId(sender: MessageSender): number | undefined {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number' || !Number.isSafeInteger(tabId) || tabId < 0) {
    return undefined;
  }
  try {
    const origin = new URL(sender.url ?? '').origin;
    return origin === 'https://x.com' || origin === 'https://twitter.com' ? tabId : undefined;
  } catch {
    return undefined;
  }
}

async function hashDownloadUrl(url: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isValidDownloadId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

type TrackedDownload = {
  downloadId: number;
  retainUntilTerminal: boolean;
  ownerSettled: boolean;
  terminalObserved: boolean;
  direct?: boolean;
  readonly firefoxZipUrl?: string;
  firefoxZipCompleted?: true;
};

type DownloadCancellationStatus = 'complete' | 'terminal' | 'pending' | 'unknown';

function isTerminalCancellation(status: DownloadCancellationStatus): boolean {
  return status === 'complete' || status === 'terminal';
}

class DownloadOperationError extends Error {
  readonly lifecycle: DownloadLifecycleResponse;

  constructor(cause: unknown, requestId: string | undefined, terminal: boolean) {
    super(cause instanceof Error ? cause.message : String(cause), {
      cause,
    });
    this.name = cause instanceof Error ? cause.name : 'DownloadError';
    this.lifecycle = { ...(requestId ? { requestId } : {}), terminal };
  }
}

const activeDownloadIds = new Map<string, TrackedDownload>();
const archiveCancellations = new Map<number, Promise<DownloadCancellationStatus>>();
type FirefoxZipOwner = {
  readonly tabId: number;
  readonly frameId: number;
  readonly documentId: string;
  readonly origin: string;
};
type FirefoxZipDownload = FirefoxZipTrackingOwner &
  FirefoxZipOwner & {
    readonly bytes: number;
    cancellationRequested: boolean;
    missingNativeId?: boolean;
  };

const firefoxZipDownloads = new Map<string, FirefoxZipDownload>();
const pendingFirefoxZipAdmissions = new Map<
  string,
  FirefoxZipOwner & { bytes: number; cancellationRequested: boolean }
>();
// An unused ticket is valid only in the issuing background and for one document.
// No Blob or native resource is acquired until the start message consumes it.
const firefoxZipTickets = new Map<string, { owner: FirefoxZipOwner; expiresAt: number }>();
const MAX_FIREFOX_ZIP_OPERATIONS = 200;
const FIREFOX_ZIP_TICKET_TTL_MS = 60_000;

function issueFirefoxZipTicket(sender: MessageSender): string {
  const owner = getFirefoxZipOwner(sender);
  const now = performance.now();
  for (const [id, ticket] of firefoxZipTickets) {
    if (ticket.expiresAt <= now) {
      firefoxZipTickets.delete(id);
    }
  }
  if (firefoxZipTickets.size >= MAX_FIREFOX_ZIP_OPERATIONS) {
    throw new Error('Too many pending Firefox ZIP requests');
  }
  const id = `zip:${crypto.randomUUID()}`;
  firefoxZipTickets.set(id, { owner, expiresAt: now + FIREFOX_ZIP_TICKET_TTL_MS });
  return id;
}

function getFirefoxZipOwner(sender: MessageSender): FirefoxZipOwner {
  const tabId = getContentTabId(sender);
  const frameId = sender.frameId;
  if (
    typeof __FIREFOX_EXTENSION__ === 'undefined' ||
    !__FIREFOX_EXTENSION__ ||
    tabId === undefined ||
    typeof frameId !== 'number' ||
    !Number.isSafeInteger(frameId) ||
    frameId < 0 ||
    typeof sender.documentId !== 'string' ||
    !sender.documentId
  ) {
    throw new Error('Unauthorized Firefox ZIP owner');
  }
  return {
    tabId,
    frameId,
    documentId: sender.documentId,
    origin: new URL(sender.url ?? '').origin,
  };
}

function releaseFirefoxZip(requestId: string, expected?: FirefoxZipDownload): void {
  const owned = firefoxZipDownloads.get(requestId);
  if (!owned || (expected && owned !== expected)) {
    return;
  }
  firefoxZipDownloads.delete(requestId);
  URL.revokeObjectURL(owned.objectUrl);
}

const downloadTracking = new DownloadTrackingStore(new MV3StorageAdapter(), (operation, error) => {
  log.warn(`download-tracking-${operation}-failed`, {
    error: error instanceof Error ? error.message : String(error),
  });
});

function readDownloadState(value: ChromeDownloadDelta['state']): string | undefined {
  return typeof value === 'string' ? value : value?.current;
}

function isTerminalDownloadState(state: string | undefined): boolean {
  return state === 'complete' || state === 'interrupted';
}

async function finishTrackedBlob(requestId: string, completedId?: number): Promise<void> {
  if (completedId !== undefined) {
    await downloadTracking.markFirefoxZipComplete(requestId, completedId);
  } else {
    await downloadTracking.finishBlobWithoutCompletion(requestId);
  }
}

/**
 * A timed-out request remains addressable until Chrome reports its terminal
 * state. This lets a later user cancellation retry an unconfirmed cancel
 * without retaining every completed request forever.
 */
function handleTrackedDownloadChange(delta: ChromeDownloadDelta): void {
  const state = readDownloadState(delta.state);
  if (!isTerminalDownloadState(state)) {
    return;
  }

  for (const [requestId, tracked] of activeDownloadIds) {
    if (tracked.downloadId !== delta.id) {
      continue;
    }
    void observeTrackedTerminal(requestId, tracked, state);
  }
}

async function observeTrackedTerminal(
  requestId: string,
  tracked: TrackedDownload,
  eventState: string | undefined
): Promise<void> {
  let state = eventState;
  const zipUrl = tracked.firefoxZipUrl;
  if (zipUrl !== undefined) {
    try {
      const [item] = await browserApi.downloads.search({ id: tracked.downloadId });
      if (
        activeDownloadIds.get(requestId) !== tracked ||
        item?.id !== tracked.downloadId ||
        item.url !== zipUrl ||
        !isTerminalDownloadState(item.state)
      ) {
        return;
      }
      state = item.state;
    } catch (error: unknown) {
      log.warn('download-tracking-firefox-terminal-check-failed', {
        requestId,
        error: String(error),
      });
      return;
    }
  }
  tracked.terminalObserved = true;
  if (state === 'complete' && zipUrl !== undefined) {
    tracked.firefoxZipCompleted = true;
  }
  if (tracked.direct) {
    void downloadTracking
      .markOwnedTerminal(requestId, state === 'complete' ? 'complete' : 'interrupted')
      .catch((error: unknown) => {
        log.warn('download-tracking-terminal-persist-failed', {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    activeDownloadIds.delete(requestId);
    return;
  }
  const completedId = tracked.firefoxZipCompleted ? tracked.downloadId : undefined;
  if (tracked.retainUntilTerminal && tracked.ownerSettled) {
    activeDownloadIds.delete(requestId);
    releaseFirefoxZip(requestId);
  } else if (completedId === undefined) {
    return;
  }
  // Persist exact Firefox completion even if the original owner still holds the Blob URL.
  void finishTrackedBlob(requestId, completedId).catch((error: unknown) => {
    log.warn('download-tracking-terminal-cleanup-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

browserApi.downloads.onChanged.addListener(handleTrackedDownloadChange);

let downloadStorageHydration: Promise<void> | undefined;

/** Load persisted ownership before inspecting any native download. */
function hydrateDownloadTracking(): Promise<void> {
  if (downloadStorageHydration === undefined) {
    const hydration = downloadTracking.reload().then(() => undefined);
    downloadStorageHydration = hydration;
    void hydration.catch(() => {
      if (downloadStorageHydration === hydration) {
        downloadStorageHydration = undefined;
      }
    });
  }
  return downloadStorageHydration;
}

// Keep the restore in flight until both paths settle, even if one fails.
// Otherwise a retry could repeat an outstanding native cancellation.
async function joinRestores(first: Promise<void>, second: Promise<void>): Promise<void> {
  const results = await Promise.allSettled([first, second]);
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason;
    }
  }
}

async function restoreTrackedDownloadsFromStorage(): Promise<void> {
  await hydrateDownloadTracking();
  const records = downloadTracking.entries();
  activeDownloadIds.clear();
  // Keep each route ordered without blocking a durable archive Stop on
  // unrelated direct or legacy native queries.
  await joinRestores(restoreNonArchiveDownloads(records), restoreArchiveDownloads(records));
}

type TrackingSnapshot = ReadonlyArray<readonly [string, PersistedDownloadRecord]>;

async function restoreArchiveDownloads(records: TrackingSnapshot): Promise<void> {
  const pendingReasons: Promise<void>[] = [];
  for (const [requestId, record] of records) {
    if (record.route !== 'blob' || record.terminalState !== undefined) {
      continue;
    }
    if (record.downloadId !== undefined) {
      await restoreArchiveDownload(requestId, record, record.downloadId, pendingReasons);
    } else if (
      record.cancellationRequested &&
      record.archiveNonce &&
      !downloadTracking.hasLiveAllocation(requestId)
    ) {
      await recoverUnboundArchive(requestId, record, pendingReasons);
    }
  }
  await Promise.all(pendingReasons);
}

async function restoreNonArchiveDownloads(records: TrackingSnapshot): Promise<void> {
  const restored = new Map<string, TrackedDownload>();

  for (const [requestId, record] of records) {
    if (
      record.downloadId === undefined ||
      record.route === 'blob' ||
      (record.firefoxZip && record.terminalState !== undefined)
    ) {
      continue;
    }

    if (record.route === 'direct') {
      const tracked: TrackedDownload = {
        downloadId: record.downloadId,
        retainUntilTerminal: true,
        ownerSettled: true,
        terminalObserved: record.terminalState !== undefined,
        direct: true,
      };
      if (record.terminalState === undefined) {
        activeDownloadIds.set(requestId, tracked);
      }
      try {
        const [item] = await browserApi.downloads.search({ id: record.downloadId });
        if (
          item?.id !== record.downloadId ||
          !item.url ||
          (await hashDownloadUrl(item.url)) !== record.urlHash
        ) {
          continue;
        }
        if (isTerminalDownloadState(item.state)) {
          await downloadTracking.markOwnedTerminal(
            requestId,
            item.state === 'complete' ? 'complete' : 'interrupted'
          );
          activeDownloadIds.delete(requestId);
        } else if (item.state === 'in_progress' && record.cancellationRequested) {
          await cancelDownloadWithRetry(
            record.downloadId,
            'request',
            () => tracked.terminalObserved
          );
        }
      } catch (error: unknown) {
        log.warn('download-tracking-direct-restore-check-failed', {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    if (record.firefoxZip) {
      try {
        const [item] = await browserApi.downloads.search({ id: record.downloadId });
        if (item?.id !== record.downloadId || item.url !== record.firefoxZip.objectUrl) {
          continue;
        }
        if (isTerminalDownloadState(item.state)) {
          await finishTrackedBlob(requestId, item.state === 'complete' ? item.id : undefined);
          continue;
        }
      } catch (error: unknown) {
        log.warn('download-tracking-firefox-restore-check-failed', {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    }

    const tracked: TrackedDownload = {
      downloadId: record.downloadId,
      ...(record.firefoxZip ? { firefoxZipUrl: record.firefoxZip.objectUrl } : {}),
      retainUntilTerminal: true,
      ownerSettled: true,
      terminalObserved: false,
    };
    restored.set(requestId, tracked);
    activeDownloadIds.set(requestId, tracked);
  }

  for (const [requestId, record] of records) {
    if (record.downloadId === undefined || record.route !== undefined) {
      continue;
    }
    const tracked = restored.get(requestId);
    if (tracked === undefined) {
      continue;
    }

    if (tracked.terminalObserved) {
      await finishTrackedBlob(
        requestId,
        tracked.firefoxZipCompleted ? tracked.downloadId : undefined
      );
      continue;
    }

    try {
      const [download] = await browserApi.downloads.search({ id: record.downloadId });
      if (download === undefined) {
        log.warn('download-tracking-missing-download', {
          requestId,
          downloadId: record.downloadId,
        });
        activeDownloadIds.delete(requestId);
        if (!record.firefoxZip) {
          await finishTrackedBlob(requestId);
        }
        continue;
      }
      if (
        record.firefoxZip &&
        (download.id !== record.downloadId || download.url !== record.firefoxZip.objectUrl)
      ) {
        activeDownloadIds.delete(requestId);
        continue;
      }
      if (isTerminalDownloadState(download.state)) {
        activeDownloadIds.delete(requestId);
        await finishTrackedBlob(
          requestId,
          record.firefoxZip && download.state === 'complete' ? download.id : undefined
        );
        continue;
      }
    } catch (error: unknown) {
      log.warn('download-tracking-restore-check-failed', {
        requestId,
        downloadId: record.downloadId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (record.cancellationRequested) {
      const cancellationStatus = await cancelDownloadWithRetry(
        record.downloadId,
        'request',
        () => tracked.terminalObserved,
        record.firefoxZip?.objectUrl
      );
      if (isTerminalCancellation(cancellationStatus) || tracked.terminalObserved) {
        if (activeDownloadIds.get(requestId) === tracked) {
          activeDownloadIds.delete(requestId);
        }
        const completed = cancellationStatus === 'complete' || tracked.firefoxZipCompleted === true;
        await finishTrackedBlob(requestId, completed ? record.downloadId : undefined);
        continue;
      }
    }

    if (tracked.terminalObserved) {
      if (activeDownloadIds.get(requestId) === tracked) {
        activeDownloadIds.delete(requestId);
      }
      await finishTrackedBlob(
        requestId,
        tracked.firefoxZipCompleted ? tracked.downloadId : undefined
      );
    }
  }
}

let downloadStateRestored = false;
let downloadStateRestorePromise: Promise<void> | undefined;

/**
 * Restore once per worker instance. If storage is temporarily unavailable,
 * leave the state unready so the next operation can retry without replacing a
 * known snapshot with an assumed-empty one.
 */
function restoreTrackedDownloads(): Promise<void> {
  if (downloadStateRestored) {
    return Promise.resolve();
  }
  if (downloadStateRestorePromise !== undefined) {
    return downloadStateRestorePromise;
  }

  const restorePromise = restoreTrackedDownloadsFromStorage().then(() => {
    downloadStateRestored = true;
  });
  downloadStateRestorePromise = restorePromise;
  void restorePromise.then(
    () => {
      if (downloadStateRestorePromise === restorePromise) {
        downloadStateRestorePromise = undefined;
      }
    },
    () => {
      if (downloadStateRestorePromise === restorePromise) {
        downloadStateRestorePromise = undefined;
      }
    }
  );
  return restorePromise;
}

void restoreTrackedDownloads().catch((error: unknown) => {
  log.warn('download-tracking-initial-restore-failed', {
    error: error instanceof Error ? error.message : String(error),
  });
});

// ── Message handler ──────────────────────────────────────────────────────────

/**
 * Safely execute an async message handler, ensuring sendResponse is always
 * called — even if the handler throws synchronously before returning a promise.
 * Without this guard, a synchronous throw would prevent .then() from executing,
 * leaving the message channel open indefinitely and causing the content script
 * to hang.
 *
 * Errors are always returned in the standard ExtensionMessageResponse shape
 * so the content script always receives a structured error, never a thrown
 * exception or unexpected type.
 */
function respondAsync(
  handler: () => Promise<unknown>,
  sendResponse: (response?: unknown) => void
): void {
  try {
    handler().then(
      (result) => sendResponse(result),
      (error: unknown) => sendResponse(toErrorResponse(error))
    );
  } catch (error: unknown) {
    sendResponse(toErrorResponse(error));
  }
}

/**
 * Convert an unknown error to a structured ExtensionMessageResponse,
 * preserving the error message regardless of the error's type.
 */
function toErrorResponse(error: unknown): ExtensionMessageResponse {
  if (error instanceof DownloadOperationError) {
    return {
      success: false,
      error: error.message,
      ...(error.lifecycle.requestId ? { data: error.lifecycle } : {}),
    };
  }
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

browserApi.runtime.onMessage.addListener(
  (message: unknown, _sender: unknown, sendResponse: (response?: unknown) => void) => {
    // Reject messages from untrusted senders
    const sender = _sender as MessageSender;
    if (sender.id !== browserApi.runtime.id) {
      sendResponse(toErrorResponse(new Error('Unauthorized sender')));
      return false;
    }

    // Runtime validation: reject malformed messages gracefully
    if (!isValidIncomingMessage(message)) {
      sendResponse(toErrorResponse(new Error('Unknown message type')));
      return false;
    }

    const msg = message as IncomingMessage;
    switch (msg.type) {
      case 'DOWNLOAD_REQUEST':
        respondAsync(
          () => withLegacyRequest(msg.payload.requestId, () => handleDownloadRequest(msg, sender)),
          sendResponse
        );
        return true;

      case 'PREPARE_FIREFOX_ZIP_REQUEST':
        respondAsync(
          async () => ({ success: true, data: issueFirefoxZipTicket(sender) }),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_FIREFOX_ZIP_REQUEST':
        respondAsync(
          () => handleFirefoxZipRequest(msg, sender).then(() => ({ success: true })),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST':
        respondAsync(
          () => handleFirefoxZipStatus(msg, sender).then((data) => ({ success: true, data })),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST':
        respondAsync(async () => {
          if (getContentTabId(sender) === undefined) {
            throw new Error('Invalid archive sender');
          }
          const data: DownloadArchiveCapabilityResponse = {
            requestId: msg.payload.requestId,
            archiveProtocol: ARCHIVE_PROTOCOL_VERSION,
          };
          return { success: true, data };
        }, sendResponse);
        return true;

      case 'DOWNLOAD_ARCHIVE_REQUEST':
      case 'DOWNLOAD_BLOB_URL_REQUEST':
        respondAsync(
          () =>
            withLegacyRequest(msg.payload.requestId, () =>
              handleDownloadBlobUrlRequest(msg, sender)
            ),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_CANCEL_REQUEST':
        respondAsync(
          () =>
            withLegacyRequest(msg.payload.requestId, () =>
              handleDownloadCancelRequest(msg, sender)
            ).then(() => ({ success: true })),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_ARCHIVE_STATUS_REQUEST':
      case 'DOWNLOAD_BLOB_STATUS_REQUEST':
        respondAsync(
          () =>
            (msg.payload.archive
              ? inspectArchiveDownload(msg.payload, sender)
              : withLegacyRequest(msg.payload.requestId, () => handleDownloadBlobStatusRequest(msg))
            ).then((data) => ({ success: true, data })),
          sendResponse
        );
        return true;

      case 'DOWNLOAD_DIRECT_STATUS_REQUEST':
        respondAsync(
          () =>
            withLegacyRequest(msg.payload.requestId, () =>
              handleDownloadDirectStatusRequest(msg, sender)
            ).then((data) => ({
              success: true,
              data,
            })),
          sendResponse
        );
        return true;

      case 'SHOW_NOTIFICATION':
        respondAsync(
          () => handleShowNotification(msg.payload).then(() => ({ success: true })),
          sendResponse
        );
        return true;

      default:
        // This should never be reached given isValidIncomingMessage above,
        // but serves as a defensive fallback.
        sendResponse(toErrorResponse(new Error('Unknown message type')));
        return false;
    }
  }
);

// ── Download handlers ────────────────────────────────────────────────────────

async function withLegacyRequest<T>(
  requestId: string | undefined,
  handler: () => Promise<T>
): Promise<T> {
  if (requestId && typeof __FIREFOX_EXTENSION__ !== 'undefined' && __FIREFOX_EXTENSION__) {
    await restoreTrackedDownloads();
    if (
      pendingFirefoxZipAdmissions.has(requestId) ||
      firefoxZipDownloads.has(requestId) ||
      downloadTracking.get(requestId)?.firefoxZip
    ) {
      throw new Error('Download request ownership mismatch');
    }
  }
  return handler();
}

async function handleDownloadRequest(
  message: DownloadRequestMessage,
  sender: MessageSender
): Promise<ExtensionMessageResponse> {
  const { url, filename, headers, requestId, mode } = message.payload;

  if (!isAllowedUrl(url)) {
    throw new Error(`URL not in allowed whitelist: ${url}`);
  }

  const downloadOptions: ChromeDownloadOptions = {
    url,
    filename,
    saveAs: false,
  };

  if (headers) {
    downloadOptions.headers = Object.entries(headers).map(([name, value]) => ({
      name,
      value,
    }));
  }

  if (mode === 'direct') {
    if (requestId === undefined) {
      throw new Error('Missing direct download request ID');
    }
    const ownerTabId = getContentTabId(sender);
    if (ownerTabId === undefined) {
      throw new Error('Unauthorized download owner');
    }
    return runDirectDownload(downloadOptions, requestId, ownerTabId);
  }
  await runTrackedDownload(downloadOptions, requestId);
  return { success: true };
}

type ArchiveIdentity = { requestId: string; objectUrl: string };

// Only authorized start messages have an entry. Stop can reach the worker while
// that start is still hashing its URL or waiting for the ownership write.
const pendingArchiveAdmissions = new Map<
  string,
  { owner: number; objectUrl: string; cancelRequested: boolean }
>();

function getArchiveOwner(identity: ArchiveIdentity, sender: MessageSender): number | undefined {
  const owner = getContentTabId(sender);
  return owner !== undefined &&
    new URL(sender.url ?? '').origin === new URL(identity.objectUrl).origin
    ? owner
    : undefined;
}

function archiveStatus(
  identity: ArchiveIdentity,
  status: DownloadArchiveStatusResponse['status'],
  downloadId?: number
): DownloadArchiveStatusResponse {
  return {
    requestId: identity.requestId,
    objectUrl: identity.objectUrl,
    status,
    ...(downloadId === undefined ? {} : { downloadId }),
  };
}

// Firefox can expose interruption and its error in separate notifications.
// Share one delayed native read per binding. Time alone never proves cancellation.
const ARCHIVE_REASON_LOOKUP_TIMEOUT_MS = 1_000;
const archiveReasonChecks = new WeakMap<
  PersistedDownloadRecord,
  Promise<ChromeDownloadItem | undefined>
>();

function needsArchiveReason(item: ChromeDownloadItem, record: PersistedDownloadRecord): boolean {
  return record.cancellationRequested && item.state === 'interrupted' && !item.error;
}

function recheckArchiveReason(record: PersistedDownloadRecord, item: ChromeDownloadItem) {
  const pending = archiveReasonChecks.get(record);
  if (pending) {
    return pending;
  }
  const check = new Promise<void>((resolve) => {
    setTimeout(resolve, DOWNLOAD_CANCEL_RETRY_DELAY_MS);
  })
    .then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ARCHIVE_REASON_LOOKUP_TIMEOUT_MS);
      });
      try {
        const matches = await Promise.race([browserApi.downloads.search({ id: item.id }), timeout]);
        if (!matches) {
          return undefined;
        }
        const [fresh] = matches;
        return matches.length === 1 &&
          fresh?.id === item.id &&
          fresh.url === item.url &&
          fresh.byExtensionId === browserApi.runtime.id
          ? fresh
          : undefined;
      } finally {
        clearTimeout(timer);
      }
    })
    .finally(() => archiveReasonChecks.delete(record));
  archiveReasonChecks.set(record, check);
  return check;
}

function archiveTerminal(record: PersistedDownloadRecord) {
  return record.terminalState === 'settled' ? 'unknown' : record.terminalState;
}

async function reconcileArchiveItem(
  requestId: string,
  record: PersistedDownloadRecord,
  observed: ChromeDownloadItem
): Promise<DownloadArchiveStatusResponse['status']> {
  const item = needsArchiveReason(observed, record)
    ? await recheckArchiveReason(record, observed)
    : observed;
  if (!item) {
    return 'unknown';
  }
  if (item.state !== 'complete' && item.state !== 'interrupted') {
    return item.state === 'in_progress' ? 'active' : 'unknown';
  }
  const terminal =
    item.state === 'complete'
      ? 'complete'
      : record.cancellationRequested && item.error === 'USER_CANCELED'
        ? 'cancelled'
        : 'interrupted';
  // A concurrent Stop can replace the record while a lookup or queued write waits.
  const saved = await downloadTracking.markOwnedTerminal(requestId, terminal, 'blob', record);
  if (saved) {
    return terminal;
  }
  const current = downloadTracking.get(requestId);
  return current?.route === 'blob' &&
    current.downloadId === item.id &&
    current.urlHash === record.urlHash &&
    current.ownerTabId === record.ownerTabId &&
    current.archiveNonce === record.archiveNonce
    ? (archiveTerminal(current) ?? 'unknown')
    : 'unknown';
}

function cancelArchiveDownload(downloadId: number): Promise<DownloadCancellationStatus> {
  const existing = archiveCancellations.get(downloadId);
  if (existing !== undefined) {
    return existing;
  }
  const cancellation = cancelDownloadWithRetry(downloadId, 'request').finally(() => {
    archiveCancellations.delete(downloadId);
  });
  archiveCancellations.set(downloadId, cancellation);
  return cancellation;
}

function archiveNativeUrl(objectUrl: string, nonce?: string): string {
  return nonce ? objectUrl + ARCHIVE_FRAGMENT + nonce : objectUrl;
}

async function matchesArchiveUrl(record: PersistedDownloadRecord, url: string): Promise<boolean> {
  if (record.archiveNonce === undefined) {
    return (await hashDownloadUrl(url)) === record.urlHash;
  }
  const suffix = ARCHIVE_FRAGMENT + record.archiveNonce;
  return (
    Boolean(record.archiveNonce) &&
    url.endsWith(suffix) &&
    (await hashDownloadUrl(url.slice(0, -suffix.length))) === record.urlHash
  );
}

// A lost document cannot resend its object URL. Match only the dispatch
// marker minted by this extension and verify the original page URL hash.
async function findUnboundArchive(
  record: PersistedDownloadRecord
): Promise<ChromeDownloadItem | undefined> {
  if (
    !record.archiveNonce ||
    record.ownerTabId === undefined ||
    !record.urlHash ||
    !browserApi.runtime.id
  ) {
    return undefined;
  }
  const items = await browserApi.downloads.search({
    urlRegex: ARCHIVE_FRAGMENT + record.archiveNonce + '$',
    limit: 2,
  });
  const [item] = items;
  return items.length === 1 &&
    item?.url &&
    item.byExtensionId === browserApi.runtime.id &&
    isValidDownloadId(item.id) &&
    (await matchesArchiveUrl(record, item.url))
    ? item
    : undefined;
}

async function recoverUnboundArchive(
  requestId: string,
  record: PersistedDownloadRecord,
  pendingReasons: Promise<void>[]
): Promise<void> {
  try {
    const item = await findUnboundArchive(record);
    if (item) {
      await restoreArchiveDownload(requestId, record, item.id, pendingReasons);
    }
  } catch {
    log.warn('download-archive-unbound-restore-failed', { requestId });
  }
}

// Unpacked extensions can receive onInstalled without onStartup on relaunch.
// Keep ordinary worker wakes out of the closed-owner recovery path.
async function restoreAfterBrowserEvent(): Promise<void> {
  try {
    // Each event gets a fresh tab census even if an earlier lookup stalls.
    // The store rechecks ownership and serializes terminal commits.
    await joinRestores(restoreTrackedDownloads(), recoverClosedArchiveTerminals());
  } catch (error) {
    log.warn('download-tracking-lifecycle-restore-failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// Never grant cancellation authority or bind an active item on this path.
async function recoverClosedArchiveTerminals(): Promise<void> {
  if (globalThis.location?.protocol !== 'chrome-extension:') {
    return;
  }
  await hydrateDownloadTracking();
  // Retry a failed commit before filtering already-terminal in-memory rows.
  await downloadTracking.ready();
  const candidates = downloadTracking
    .entries()
    .filter(
      ([requestId, record]) =>
        record.route === 'blob' &&
        record.archiveNonce &&
        !record.cancellationRequested &&
        record.downloadId === undefined &&
        !record.terminalState &&
        !downloadTracking.hasLiveAllocation(requestId)
    );
  if (candidates.length === 0) {
    return;
  }
  const tabs = await browserApi.tabs.query({}).catch(() => []);
  if (
    !tabs.length ||
    tabs.some(({ id }) => id === undefined || !Number.isSafeInteger(id) || id < 0)
  ) {
    return;
  }
  const live = new Set(tabs.map(({ id }) => id));
  for (const [requestId, record] of candidates) {
    if (live.has(record.ownerTabId) || downloadTracking.get(requestId) !== record) {
      continue;
    }
    try {
      const item = await findUnboundArchive(record);
      if (!item || (item.state !== 'complete' && item.state !== 'interrupted')) {
        continue;
      }
      const matches = await browserApi.downloads.search({ id: item.id });
      const [fresh] = matches;
      if (
        matches.length !== 1 ||
        fresh?.id !== item.id ||
        fresh.url !== item.url ||
        fresh.byExtensionId !== item.byExtensionId ||
        fresh.state !== item.state
      ) {
        continue;
      }
      await downloadTracking.recordClosedArchiveTerminal(requestId, record, item.id, item.state);
    } catch {
      log.warn('download-archive-terminal-restore-failed', { requestId });
    }
  }
}

function hasArchiveConflict(requestId: string, nonce: string, downloadId: number): boolean {
  return (
    downloadTracking.isFirefoxDownload(downloadId) ||
    downloadTracking
      .entries()
      .some(
        ([id, row]) =>
          id !== requestId && (row.archiveNonce === nonce || row.downloadId === downloadId)
      )
  );
}

async function restoreArchiveDownload(
  requestId: string,
  record: PersistedDownloadRecord,
  downloadId: number,
  pendingReasons: Promise<void>[]
): Promise<void> {
  const lookup = async () => {
    const [item] = await browserApi.downloads.search({ id: downloadId });
    return item?.id === downloadId &&
      item.byExtensionId === browserApi.runtime.id &&
      item.url &&
      (await matchesArchiveUrl(record, item.url))
      ? item
      : undefined;
  };
  try {
    let item = await lookup();
    if (record.downloadId === undefined) {
      if (
        !item ||
        !record.archiveNonce ||
        record.ownerTabId === undefined ||
        !record.urlHash ||
        !record.cancellationRequested ||
        downloadTracking.get(requestId) !== record ||
        downloadTracking.hasLiveAllocation(requestId) ||
        hasArchiveConflict(requestId, record.archiveNonce, downloadId)
      ) {
        return;
      }
      try {
        await downloadTracking.bindOwnedDownload(
          requestId,
          downloadId,
          record.ownerTabId,
          record.urlHash,
          undefined,
          'blob'
        );
      } catch {
        // The in-memory binding may have succeeded. Recheck it before acting.
        log.warn('download-archive-binding-write-failed', { requestId });
      }
    }
    const getCurrent = () => {
      const current = downloadTracking.get(requestId);
      return current?.route === 'blob' &&
        current.ownerTabId === record.ownerTabId &&
        current.urlHash === record.urlHash &&
        current.archiveNonce === record.archiveNonce &&
        current.downloadId === downloadId &&
        current.terminalState === undefined
        ? current
        : undefined;
    };
    let current = getCurrent();
    if (current === undefined) {
      return;
    }
    if (item?.state === 'in_progress' && current.cancellationRequested) {
      await cancelArchiveDownload(downloadId);
      item = await lookup();
      current = getCurrent();
    }
    if (!current || !item) {
      return;
    }
    const result = reconcileArchiveItem(requestId, current, item);
    if (needsArchiveReason(item, current)) {
      // Overlap only the grace periods, keeping allocation recovery serialized.
      pendingReasons.push(
        result.then(
          () => {},
          () => {
            log.warn('download-archive-reason-check-failed', { requestId });
          }
        )
      );
    } else {
      await result;
    }
  } catch (error: unknown) {
    log.warn('download-archive-restore-check-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function archiveResponse(data: DownloadArchiveStatusResponse): ExtensionMessageResponse {
  return { success: data.status === 'complete', data };
}

async function inspectArchiveDownload(
  identity: ArchiveIdentity & { cancelRequested?: boolean },
  sender: MessageSender
): Promise<DownloadArchiveStatusResponse> {
  const { requestId, objectUrl } = identity;
  const unknown = archiveStatus(identity, 'unknown');
  const owner = getArchiveOwner(identity, sender);
  if (owner === undefined) {
    return unknown;
  }
  const pending = pendingArchiveAdmissions.get(requestId);
  if (identity.cancelRequested && pending?.owner === owner && pending.objectUrl === objectUrl) {
    pending.cancelRequested = true;
  }

  try {
    // Archive messages validate their exact owner below. A native lookup
    // for a different restored download must not delay this request.
    await hydrateDownloadTracking();
    const urlHash = await hashDownloadUrl(objectUrl);
    let record = downloadTracking.get(requestId);
    if (record?.route !== 'blob' || record.ownerTabId !== owner || record.urlHash !== urlHash) {
      return unknown;
    }
    if (record.terminalState !== undefined) {
      downloadTracking.repairArchiveTerminal(requestId, record);
      return archiveStatus(identity, archiveTerminal(record) ?? 'unknown', record.downloadId);
    }
    if (identity.cancelRequested) {
      try {
        if (!(await downloadTracking.requestOwnedCancellation(requestId, owner, urlHash, 'blob'))) {
          return unknown;
        }
      } catch (error: unknown) {
        // A persistence failure cannot invalidate the exact native ID check.
        log.warn('download-archive-cancellation-persist-failed', {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      record = downloadTracking.get(requestId) ?? record;
    }

    if (record.archiveNonce === '') {
      return unknown;
    }
    const nativeUrl = archiveNativeUrl(objectUrl, record.archiveNonce);
    let downloadId = record.downloadId;
    if (downloadId === undefined && downloadTracking.hasLiveAllocation(requestId)) {
      // The browser may already be writing while downloads.download() is pending.
      // Stop the uniquely marked transfer now. Only the allocator may bind its ID.
      if (identity.cancelRequested && record.cancellationRequested && record.archiveNonce) {
        const active = await findUnboundArchive(record);
        if (
          active?.state === 'in_progress' &&
          active.url === nativeUrl &&
          downloadTracking.get(requestId) === record &&
          downloadTracking.hasLiveAllocation(requestId) &&
          !hasArchiveConflict(requestId, record.archiveNonce, active.id)
        ) {
          await cancelArchiveDownload(active.id);
        }
      }
      return unknown;
    }
    const matches = (
      await browserApi.downloads.search(
        downloadId === undefined ? { url: nativeUrl } : { id: downloadId }
      )
    ).filter(
      (item) =>
        item.url === nativeUrl &&
        item.byExtensionId === browserApi.runtime.id &&
        isValidDownloadId(item.id) &&
        (downloadId === undefined || item.id === downloadId)
    );
    if (matches.length !== 1 || !matches[0]) {
      return unknown;
    }
    let item = matches[0];
    if (downloadId === undefined) {
      // Recover the ID only for an already-owned request. A URL match alone
      // cannot authorize cancellation, or admit another native allocation.
      await downloadTracking.bindOwnedDownload(
        requestId,
        item.id,
        owner,
        urlHash,
        undefined,
        'blob'
      );
      record = downloadTracking.get(requestId) ?? record;
      downloadId = record.downloadId;
      if (downloadId !== item.id) {
        return unknown;
      }
    }
    const bound = downloadTracking.get(requestId);
    if (
      bound?.route !== 'blob' ||
      bound.ownerTabId !== owner ||
      bound.urlHash !== urlHash ||
      bound.archiveNonce !== record.archiveNonce ||
      bound.downloadId !== downloadId
    ) {
      return unknown;
    }
    if (bound.terminalState) {
      downloadTracking.repairArchiveTerminal(requestId, bound);
      return archiveStatus(identity, archiveTerminal(bound) ?? 'unknown', downloadId);
    }
    const cancellationRequested = identity.cancelRequested || bound.cancellationRequested;
    if (item.state === 'in_progress' && cancellationRequested) {
      await cancelArchiveDownload(downloadId);
      const [settled] = await browserApi.downloads.search({ id: downloadId });
      if (
        settled?.id !== downloadId ||
        settled.url !== nativeUrl ||
        settled.byExtensionId !== browserApi.runtime.id
      ) {
        return unknown;
      }
      item = settled;
    }
    // A failed storage retry can leave the Stop intent unrecorded even
    // though the caller still owns this exact native download.
    if (identity.cancelRequested && !bound.cancellationRequested) {
      return unknown;
    }
    const result = await reconcileArchiveItem(requestId, bound, item);
    return archiveStatus(identity, result, downloadId);
  } catch (error: unknown) {
    log.warn('download-archive-status-check-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    return unknown;
  }
}

function isOpenArchiveAdmission(requestId: string, now: number): boolean {
  const issued = /^(\d{1,15}):[a-f0-9-]{36}$/.exec(requestId)?.[1];
  const age = issued === undefined ? Number.NaN : now - Number(issued);
  return age >= 0 && age < ARCHIVE_ADMISSION_WINDOW_MS;
}

async function reclaimOrphanedArchives(activeOwner: number): Promise<void> {
  // The expiration is fixed by the request ID. After eviction of a closed
  // tab's record, delayed replays remain ineligible for native allocation.
  const now = Date.now();
  const candidates = downloadTracking
    .entries()
    .filter(
      ([requestId, record]) =>
        record.route === 'blob' &&
        record.ownerTabId !== undefined &&
        record.createdAt !== undefined &&
        now - record.createdAt >= ARCHIVE_ADMISSION_WINDOW_MS &&
        !isOpenArchiveAdmission(requestId, now) &&
        !downloadTracking.hasLiveAllocation(requestId)
    );
  if (candidates.length === 0) {
    return;
  }
  try {
    const tabs = await browserApi.tabs.query({});
    const liveTabs = new Set(tabs.map(({ id }) => id));
    if (!liveTabs.has(activeOwner) || liveTabs.has(undefined)) {
      return;
    }
    const orphaned = [];
    for (const candidate of candidates) {
      const [, record] = candidate;
      if (liveTabs.has(record.ownerTabId)) {
        continue;
      }
      if (record.cancellationRequested && !record.terminalState) {
        // A native download can still own an outstanding Stop after the tab
        // closes. Keep it unless the browser independently has no such item.
        if (
          record.downloadId === undefined ||
          (await browserApi.downloads.search({ id: record.downloadId })).length > 0
        ) {
          continue;
        }
      }
      orphaned.push(candidate);
    }
    await downloadTracking.retireOrphanedArchives(orphaned);
  } catch (error: unknown) {
    log.warn('download-archive-orphan-check-failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function runArchiveDownload(
  identity: ArchiveIdentity,
  filename: string,
  sender: MessageSender
): Promise<DownloadArchiveStatusResponse> {
  const { requestId, objectUrl } = identity;
  const owner = getArchiveOwner(identity, sender);
  if (owner === undefined) {
    return archiveStatus(identity, 'unknown');
  }
  if (pendingArchiveAdmissions.has(requestId) || !isOpenArchiveAdmission(requestId, Date.now())) {
    return inspectArchiveDownload(identity, sender);
  }
  if (pendingArchiveAdmissions.size >= MAX_RECORDS_PER_OWNED_ROUTE) {
    await hydrateDownloadTracking();
    if (downloadTracking.get(requestId) || pendingArchiveAdmissions.has(requestId)) {
      return inspectArchiveDownload(identity, sender);
    }
    return archiveStatus(identity, 'never-started');
  }
  const admission = { owner, objectUrl, cancelRequested: false };
  const nonce =
    globalThis.location?.protocol === 'chrome-extension:' && !objectUrl.includes('#')
      ? crypto.randomUUID()
      : undefined;
  pendingArchiveAdmissions.set(requestId, admission);
  let urlHash: string;
  let registered: Awaited<ReturnType<DownloadTrackingStore['registerOwnedRequest']>> | undefined;
  try {
    await hydrateDownloadTracking();
    urlHash = await hashDownloadUrl(objectUrl);
    if (isOpenArchiveAdmission(requestId, Date.now())) {
      const register = () =>
        downloadTracking.registerOwnedRequest(
          requestId,
          owner,
          urlHash,
          'blob',
          () => admission.cancelRequested,
          nonce
        );
      registered = await register();
      if (registered === 'capacity') {
        await reclaimOrphanedArchives(owner);
        if (isOpenArchiveAdmission(requestId, Date.now())) {
          registered = await register();
        }
      }
    }
  } finally {
    pendingArchiveAdmissions.delete(requestId);
  }
  if (registered === 'capacity' || registered === 'never-started') {
    return archiveStatus(identity, 'never-started');
  }
  if (registered !== 'new') {
    return inspectArchiveDownload(
      { ...identity, cancelRequested: admission.cancelRequested },
      sender
    );
  }

  try {
    if (admission.cancelRequested) {
      const cancelled = await downloadTracking.cancelOwnedArchiveAdmission(
        requestId,
        owner,
        urlHash
      );
      return archiveStatus(identity, cancelled ? 'never-started' : 'unknown');
    }
    let downloadId: number;
    try {
      downloadId = await browserApi.downloads.download({
        url: archiveNativeUrl(objectUrl, nonce),
        filename,
        saveAs: false,
      });
    } catch {
      await downloadTracking.markOwnedTerminal(requestId, 'never-started', 'blob');
      return archiveStatus(identity, 'never-started');
    }
    if (!isValidDownloadId(downloadId) || downloadTracking.isFirefoxDownload(downloadId)) {
      return archiveStatus(identity, 'unknown');
    }
    const cancellation = await downloadTracking.bindOwnedDownload(
      requestId,
      downloadId,
      owner,
      urlHash,
      undefined,
      'blob'
    );
    if (!cancellation) {
      try {
        await waitForDownloadComplete(browserApi.downloads, downloadId);
      } catch {
        // An observer failure cannot stand in for the exact native state.
      }
    }
    return inspectArchiveDownload(identity, sender);
  } finally {
    downloadTracking.finishOwnedAllocation(requestId);
  }
}

async function handleDownloadBlobUrlRequest(
  message: DownloadBlobUrlRequestMessage,
  sender: MessageSender
): Promise<ExtensionMessageResponse> {
  const { objectUrl, filename, requestId, archive } = message.payload;
  if (archive && requestId !== undefined) {
    return archiveResponse(await runArchiveDownload({ objectUrl, requestId }, filename, sender));
  }
  await restoreTrackedDownloads();
  if (downloadTracking.ownsArchiveUrl(await hashDownloadUrl(objectUrl))) {
    throw new Error('Owned archive requires its registered request');
  }
  await runTrackedDownload({ url: objectUrl, filename, saveAs: false }, requestId);
  return { success: true };
}

async function handleFirefoxZipRequest(
  message: DownloadFirefoxZipRequestMessage,
  sender: MessageSender
): Promise<void> {
  const owner = getFirefoxZipOwner(sender);
  const { blob, filename, requestId } = message.payload;
  const ticket = firefoxZipTickets.get(requestId);
  if (!ticket || ticket.expiresAt <= performance.now()) {
    // The caller may have replayed a consumed ticket after losing its reply.
    // A rejection here says nothing about an earlier native allocation.
    throw new Error(
      requestId.startsWith('zip:')
        ? 'Firefox ZIP request is expired or already consumed'
        : 'Refresh the gallery page before starting a new Firefox ZIP'
    );
  }
  assertFirefoxZipOwner(ticket.owner, owner);
  firefoxZipTickets.delete(requestId);
  // Bound in-flight admissions before the first await, including tiny ZIPs.
  try {
    checkFirefoxZipCapacity(blob.size, 1, false);
  } catch (error: unknown) {
    throw new DownloadOperationError(error, requestId, true);
  }
  const pending = { ...owner, bytes: blob.size, cancellationRequested: false };
  pendingFirefoxZipAdmissions.set(requestId, pending);
  try {
    await restoreTrackedDownloads();
    await reconcileDetachedFirefoxZipReservations();
    if (pending.cancellationRequested) {
      throw new DOMException('Download cancelled', 'AbortError');
    }
    if (downloadTracking.get(requestId)) {
      throw new Error('Download already requested');
    }
    // A second action in the same document cannot distinguish an unresolved
    // first attempt from a retry. A legacy owner can still match this frame.
    const matchesDocument = (prior: FirefoxZipTrackingOwner): boolean =>
      prior.tabId === owner.tabId &&
      prior.frameId === owner.frameId &&
      prior.origin === owner.origin &&
      (prior.documentId === undefined || prior.documentId === owner.documentId);
    if (
      [...firefoxZipDownloads.values()].some(matchesDocument) ||
      downloadTracking
        .entries()
        .some(
          ([, record]) =>
            record.terminalState === undefined &&
            record.firefoxZip &&
            matchesDocument(record.firefoxZip)
        )
    ) {
      throw new Error('Previous Firefox ZIP has not settled in this document');
    }
    // Storage restoration may have discovered more reservations. This request
    // is already included in the pending map.
    checkFirefoxZipCapacity(0, 0, true);
    // Install the live owner before any suspension so concurrent admissions
    // see its charge even while the tracking write is pending.
    const objectUrl = URL.createObjectURL(blob);
    const download: FirefoxZipDownload = {
      ...owner,
      createdAt: Date.now(),
      objectUrl,
      bytes: blob.size,
      cancellationRequested: false,
    };
    firefoxZipDownloads.set(requestId, download);
    pendingFirefoxZipAdmissions.delete(requestId);
    await runTrackedDownload({ url: objectUrl, filename, saveAs: false }, requestId, download);
  } catch (error: unknown) {
    if (error instanceof DownloadOperationError) {
      throw error;
    }
    throw new DownloadOperationError(error, requestId, true);
  } finally {
    if (pendingFirefoxZipAdmissions.get(requestId) === pending) {
      pendingFirefoxZipAdmissions.delete(requestId);
    }
  }
}

function checkFirefoxZipCapacity(
  extraBytes: number,
  extraOperations: number,
  includeStored: boolean
): void {
  let bytes = extraBytes;
  let operations = extraOperations;
  for (const pending of pendingFirefoxZipAdmissions.values()) {
    bytes += pending.bytes;
    operations++;
  }
  if (includeStored) {
    for (const live of firefoxZipDownloads.values()) {
      bytes += live.bytes;
      operations++;
    }
    // A persisted record and this context's live URL describe the same owner.
    for (const [id, record] of downloadTracking.entries()) {
      if (record.firefoxZip && record.terminalState === undefined && !firefoxZipDownloads.has(id)) {
        bytes += record.firefoxZip.bytes ?? ZIP_MAX_ARCHIVE_BYTES;
        operations++;
      }
    }
  }
  if (bytes > ZIP_MAX_ARCHIVE_BYTES) {
    throw new Error('Firefox ZIP downloads exceed the active byte limit');
  }
  if (operations > MAX_FIREFOX_ZIP_OPERATIONS) {
    throw new Error('Too many unresolved Firefox ZIP downloads');
  }
}

async function reconcileDetachedFirefoxZipReservations(): Promise<void> {
  for (const [requestId, record] of downloadTracking.entries()) {
    const owner = record.firefoxZip;
    const live = firefoxZipDownloads.get(requestId);
    if (
      !owner ||
      record.terminalState !== undefined ||
      (live && !live.missingNativeId) ||
      activeDownloadIds.has(requestId)
    ) {
      continue;
    }
    const result = await handleDownloadBlobStatusRequest(
      {
        type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
        payload: { requestId, objectUrl: owner.objectUrl },
      },
      true
    );
    if (live && result.status === 'terminal') {
      releaseFirefoxZip(requestId, live);
    }
  }
}

function assertFirefoxZipOwner(
  retained: Pick<FirefoxZipTrackingOwner, 'tabId' | 'frameId' | 'origin' | 'documentId'>,
  owner: FirefoxZipOwner
): void {
  if (
    retained.tabId !== owner.tabId ||
    retained.frameId !== owner.frameId ||
    retained.origin !== owner.origin ||
    (retained.documentId !== undefined && retained.documentId !== owner.documentId)
  ) {
    throw new Error('Download request ownership mismatch');
  }
}

async function handleFirefoxZipStatus(
  message: DownloadFirefoxZipStatusRequestMessage,
  sender: MessageSender
): Promise<DownloadBlobStatusResponse> {
  const owner = getFirefoxZipOwner(sender);
  const { requestId, cancelRequested } = message.payload;
  const pending = pendingFirefoxZipAdmissions.get(requestId);
  if (pending) {
    assertFirefoxZipOwner(pending, owner);
    pending.cancellationRequested ||= cancelRequested === true;
    return { requestId, status: 'active' };
  }
  await restoreTrackedDownloads();
  const owned = firefoxZipDownloads.get(requestId);
  const record = downloadTracking.get(requestId);
  const retained = owned ?? record?.firefoxZip;
  if (!retained) {
    return { requestId, status: 'unknown' };
  }
  assertFirefoxZipOwner(retained, owner);
  // Earlier versions persisted only tab, frame and origin. A navigation can reuse all three.
  // Passive native reconciliation continues to account for these reservations.
  if (!retained.documentId) {
    return { requestId, status: 'unknown' };
  }
  if (record?.terminalState !== undefined) {
    return {
      requestId,
      status: 'terminal',
      ...(record.terminalState === 'complete' ? { completed: true } : {}),
    };
  }
  if (cancelRequested) {
    if (owned) {
      owned.cancellationRequested = true;
    } else if (record?.firefoxZip && record.downloadId === undefined) {
      // The detached native save may not be visible until a later reconciliation.
      try {
        await downloadTracking.requestCancellation(requestId, record.firefoxZip);
      } catch (error: unknown) {
        log.warn('download-tracking-cancellation-persist-failed', {
          requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const result = await handleDownloadBlobStatusRequest(
    {
      type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
      payload: {
        requestId,
        objectUrl: retained.objectUrl,
        ...(cancelRequested === true ? { cancelRequested } : {}),
      },
    },
    true
  );
  if (result.status === 'terminal' && owned) {
    releaseFirefoxZip(requestId, owned);
  }
  return result;
}

/** A URL-only lookup covers the gap before a download ID is persisted and SW restarts. */
async function settleObservedDownload(requestId: string, completedId?: number): Promise<void> {
  const tracked = activeDownloadIds.get(requestId);
  if (tracked && !tracked.ownerSettled) {
    // The original native allocation/await owner still performs its own cleanup.
    tracked.terminalObserved = true;
    if (completedId === undefined) {
      return;
    }
    if (tracked.downloadId === completedId && tracked.firefoxZipUrl !== undefined) {
      tracked.firefoxZipCompleted = true;
    }
  } else {
    activeDownloadIds.delete(requestId);
  }
  try {
    await finishTrackedBlob(requestId, completedId);
  } catch (error: unknown) {
    log.warn('download-tracking-terminal-cleanup-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function handleDownloadBlobStatusRequest(
  message: DownloadBlobStatusRequestMessage,
  firefoxZip = false
): Promise<DownloadBlobStatusResponse> {
  const { requestId, objectUrl, cancelRequested } = message.payload;
  const result = (
    status: DownloadBlobStatusResponse['status'],
    completed = false
  ): DownloadBlobStatusResponse => ({
    requestId,
    status,
    ...(completed ? { completed: true } : {}),
  });

  try {
    await restoreTrackedDownloads();
    if (
      downloadTracking.get(requestId)?.route !== undefined ||
      (!firefoxZip && downloadTracking.ownsArchiveUrl(await hashDownloadUrl(objectUrl)))
    ) {
      return result('unknown');
    }
    const downloadId =
      activeDownloadIds.get(requestId)?.downloadId ?? downloadTracking.get(requestId)?.downloadId;
    if (downloadId !== undefined) {
      const [item] = await browserApi.downloads.search({ id: downloadId });
      if (item !== undefined) {
        if (item.id !== downloadId || item.url !== objectUrl) {
          return result('unknown');
        }
        if (item.state === 'in_progress' && cancelRequested) {
          try {
            await downloadTracking.requestCancellation(requestId);
          } catch (error: unknown) {
            log.warn('download-tracking-cancellation-persist-failed', {
              requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          const tracked = activeDownloadIds.get(requestId);
          const cancellationStatus = await cancelDownloadWithRetry(
            downloadId,
            'request',
            () => tracked?.terminalObserved === true,
            firefoxZip ? objectUrl : undefined
          );
          if (isTerminalCancellation(cancellationStatus) || tracked?.terminalObserved) {
            const completed =
              cancellationStatus === 'complete' || tracked?.firefoxZipCompleted === true;
            await settleObservedDownload(requestId, completed ? downloadId : undefined);
            return result('terminal', completed);
          }
          if (firefoxZip && cancellationStatus === 'unknown') {
            return result('unknown');
          }
        }
        if (isTerminalDownloadState(item.state)) {
          const completed = firefoxZip && item.state === 'complete';
          await settleObservedDownload(requestId, completed ? item.id : undefined);
          return result('terminal', completed);
        }
        return result(item.state === 'in_progress' ? 'active' : 'unknown');
      }
    }

    const matches = (await browserApi.downloads.search({ url: objectUrl })).filter(
      (item) =>
        item.url === objectUrl &&
        (!firefoxZip || downloadId === undefined || item.id === downloadId)
    );
    if (
      (firefoxZip && matches.length > 1) ||
      matches.some((item) => downloadTracking.isFirefoxDownload(item.id))
    ) {
      return result('unknown');
    }
    const active = matches.find((item) => item.state === 'in_progress');
    if (active) {
      // A worker may restart after Chrome allocates an ID but before bindDownload
      // persists it. Recover the exact URL relationship and any pending cancel.
      if (downloadId === undefined) {
        const priorCancellationRequested =
          cancelRequested === true ||
          downloadTracking.get(requestId)?.cancellationRequested === true;
        const tracked: TrackedDownload = {
          downloadId: active.id,
          ...(firefoxZip ? { firefoxZipUrl: objectUrl } : {}),
          retainUntilTerminal: true,
          ownerSettled: true,
          terminalObserved: false,
        };
        activeDownloadIds.set(requestId, tracked);
        let cancellationRequested = priorCancellationRequested;
        let boundCancellationRequested = false;
        try {
          boundCancellationRequested = await downloadTracking.bindDownload(requestId, active.id);
          cancellationRequested ||= boundCancellationRequested;
        } catch (error: unknown) {
          // The store keeps a newer dirty RAM snapshot after a failed write.
          // Keep the exact-URL mapping alive even when that snapshot cannot persist.
          cancellationRequested ||= downloadTracking.get(requestId)?.cancellationRequested === true;
          log.warn('download-tracking-bind-persist-failed', {
            requestId,
            downloadId: active.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (cancellationRequested && !boundCancellationRequested) {
          try {
            await downloadTracking.requestCancellation(requestId);
          } catch (error: unknown) {
            log.warn('download-tracking-cancellation-persist-failed', {
              requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (cancellationRequested) {
          const cancellationStatus = await cancelDownloadWithRetry(
            active.id,
            'request',
            () => tracked.terminalObserved,
            firefoxZip ? objectUrl : undefined
          );
          if (isTerminalCancellation(cancellationStatus) || tracked.terminalObserved) {
            const completed =
              cancellationStatus === 'complete' || tracked.firefoxZipCompleted === true;
            await settleObservedDownload(requestId, completed ? active.id : undefined);
            return result('terminal', completed);
          }
          if (firefoxZip && cancellationStatus === 'unknown') {
            return result('unknown');
          }
        }
      }
      return result('active');
    }
    const terminal = matches.find((item) => isTerminalDownloadState(item.state));
    if (terminal) {
      const completed = firefoxZip && terminal.state === 'complete';
      if (firefoxZip && downloadId === undefined) {
        await downloadTracking.bindDownload(requestId, terminal.id);
      }
      await settleObservedDownload(requestId, completed ? terminal.id : undefined);
      return result('terminal', completed);
    }
    return result('unknown');
  } catch (error: unknown) {
    log.warn('download-blob-status-check-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    return result('unknown');
  }
}

function directStatus(
  requestId: string,
  status: DownloadDirectStatusResponse['status'],
  reason?: DownloadDirectStatusResponse['reason']
): DownloadDirectStatusResponse {
  return { requestId, status, ...(reason === undefined ? {} : { reason }) };
}

async function inspectDirectDownload(
  requestId: string,
  record: PersistedDownloadRecord,
  url: string
): Promise<DownloadDirectStatusResponse> {
  if (record.terminalState === 'never-started') {
    return directStatus(
      requestId,
      'never-started',
      record.cancellationRequested ? 'user-cancelled' : 'browser-rejected'
    );
  }
  if (record.terminalState === 'interrupted') {
    return directStatus(
      requestId,
      'interrupted',
      record.cancellationRequested ? 'user-cancelled' : 'browser-interrupted'
    );
  }
  if (!isValidDownloadId(record.downloadId)) {
    return directStatus(requestId, 'unknown');
  }
  try {
    const [item] = await browserApi.downloads.search({ id: record.downloadId });
    if (item?.id !== record.downloadId || item.url !== url) {
      return directStatus(requestId, record.terminalState === 'complete' ? 'complete' : 'unknown');
    }
    if (item.state === 'complete' || item.state === 'interrupted') {
      await downloadTracking.markOwnedTerminal(requestId, item.state);
      activeDownloadIds.delete(requestId);
      return {
        ...directStatus(
          requestId,
          item.state,
          item.state === 'interrupted'
            ? record.cancellationRequested
              ? 'user-cancelled'
              : 'browser-interrupted'
            : undefined
        ),
        ...(item.state === 'complete' && record.requestedFilename
          ? observeDownloadFilename(
              record.requestedFilename,
              item.byExtensionId === browserApi.runtime.id ? item.filename : undefined
            )
          : {}),
      };
    }
    return directStatus(
      requestId,
      record.terminalState === 'complete'
        ? 'complete'
        : item.state === 'in_progress'
          ? 'active'
          : 'unknown'
    );
  } catch (error: unknown) {
    log.warn('download-direct-status-check-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    return directStatus(requestId, record.terminalState === 'complete' ? 'complete' : 'unknown');
  }
}

async function handleDownloadDirectStatusRequest(
  message: DownloadDirectStatusRequestMessage,
  sender: MessageSender
): Promise<DownloadDirectStatusResponse> {
  const { requestId, url, cancelRequested } = message.payload;
  const ownerTabId = getContentTabId(sender);
  if (ownerTabId === undefined) {
    return directStatus(requestId, 'unknown');
  }
  try {
    await restoreTrackedDownloads();
    const urlHash = await hashDownloadUrl(url);
    let record = downloadTracking.get(requestId);
    if (
      record?.route !== 'direct' ||
      record.ownerTabId !== ownerTabId ||
      record.urlHash !== urlHash
    ) {
      return directStatus(requestId, 'unknown');
    }
    if (cancelRequested && record.terminalState === undefined) {
      if (!(await downloadTracking.requestOwnedCancellation(requestId, ownerTabId, urlHash))) {
        return directStatus(requestId, 'unknown');
      }
      record = downloadTracking.get(requestId);
      if (isValidDownloadId(record?.downloadId)) {
        const beforeCancel = await inspectDirectDownload(requestId, record, url);
        if (beforeCancel.status === 'active') {
          const tracked = activeDownloadIds.get(requestId);
          await cancelDownloadWithRetry(
            record.downloadId,
            'request',
            () => tracked?.terminalObserved === true
          );
        }
      }
    }
    return record
      ? inspectDirectDownload(requestId, record, url)
      : directStatus(requestId, 'unknown');
  } catch (error: unknown) {
    log.warn('download-direct-status-request-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    return directStatus(requestId, 'unknown');
  }
}

async function runDirectDownload(
  options: ChromeDownloadOptions,
  requestId: string,
  ownerTabId: number
): Promise<ExtensionMessageResponse> {
  await restoreTrackedDownloads();
  const urlHash = await hashDownloadUrl(options.url);
  const registered = await downloadTracking.registerOwnedRequest(requestId, ownerTabId, urlHash);
  if (registered === 'wrong-owner' || registered === 'capacity') {
    return {
      success: false,
      error:
        registered === 'capacity'
          ? 'Too many pending downloads'
          : 'Download request ownership mismatch',
      data: directStatus(requestId, 'unknown'),
    };
  }
  if (registered === 'cancelled') {
    await downloadTracking.markOwnedTerminal(requestId, 'never-started');
    return {
      success: false,
      error: 'Download cancelled',
      data: directStatus(requestId, 'never-started', 'user-cancelled'),
    };
  }
  if (registered === 'existing') {
    const record = downloadTracking.get(requestId);
    const status = record
      ? await inspectDirectDownload(requestId, record, options.url)
      : directStatus(requestId, 'unknown');
    return {
      success: status.status === 'complete',
      ...(status.status === 'complete' ? {} : { error: 'Download already requested' }),
      data: status,
    };
  }

  let downloadId: number | undefined;
  try {
    downloadId = await browserApi.downloads.download(options);
    if (!isValidDownloadId(downloadId) || downloadTracking.isFirefoxDownload(downloadId)) {
      return {
        success: false,
        error: 'Browser download state is unknown',
        data: directStatus(requestId, 'unknown'),
      };
    }
    const tracked: TrackedDownload = {
      downloadId,
      retainUntilTerminal: true,
      ownerSettled: false,
      terminalObserved: false,
      direct: true,
    };
    activeDownloadIds.set(requestId, tracked);
    const cancellationRequested = await downloadTracking.bindOwnedDownload(
      requestId,
      downloadId,
      ownerTabId,
      urlHash,
      options.filename
    );
    if (cancellationRequested === undefined) {
      await cancelDownloadWithRetry(downloadId, 'failure', () => tracked.terminalObserved);
      return {
        success: false,
        error: 'Browser download ownership is unknown',
        data: directStatus(requestId, 'unknown'),
      };
    }
    if (cancellationRequested) {
      await cancelDownloadWithRetry(downloadId, 'request', () => tracked.terminalObserved);
    }
    await waitForDownloadComplete(browserApi.downloads, downloadId);
    await downloadTracking.markOwnedTerminal(requestId, 'complete');
    const record = downloadTracking.get(requestId);
    const status = record
      ? await inspectDirectDownload(requestId, record, options.url)
      : directStatus(requestId, 'complete');
    return { success: true, data: status };
  } catch {
    if (downloadId === undefined) {
      await downloadTracking.markOwnedTerminal(requestId, 'never-started');
      return {
        success: false,
        error: 'Browser rejected the download',
        data: directStatus(requestId, 'never-started', 'browser-rejected'),
      };
    }
    const record = downloadTracking.get(requestId);
    let status = record
      ? await inspectDirectDownload(requestId, record, options.url)
      : directStatus(requestId, 'unknown');
    if (status.status === 'active') {
      const tracked = activeDownloadIds.get(requestId);
      await cancelDownloadWithRetry(
        downloadId,
        'failure',
        () => tracked?.terminalObserved === true
      );
      const updated = downloadTracking.get(requestId);
      status = updated
        ? await inspectDirectDownload(requestId, updated, options.url)
        : directStatus(requestId, 'unknown');
    }
    if (status.status === 'complete') {
      return { success: true, data: status };
    }
    return {
      success: false,
      error:
        status.status === 'interrupted'
          ? 'Browser download was interrupted'
          : 'Browser download state is unknown',
      data: status,
    };
  } finally {
    downloadTracking.finishOwnedAllocation(requestId);
    const tracked = activeDownloadIds.get(requestId);
    if (tracked !== undefined && tracked.downloadId === downloadId) {
      tracked.ownerSettled = true;
      if (
        tracked.terminalObserved ||
        downloadTracking.get(requestId)?.terminalState !== undefined
      ) {
        activeDownloadIds.delete(requestId);
      }
    }
  }
}

async function runTrackedDownload(
  downloadOptions: ChromeDownloadOptions,
  requestId?: string,
  ownedZip?: FirefoxZipDownload
): Promise<void> {
  let downloadId: number | undefined;
  let cancellationAlreadyTerminal = false;
  let retainTrackingAfterFailure = false;
  let operationFailure: DownloadOperationError | undefined;
  let cleanupFailure: unknown;
  let registered = false;
  try {
    if (requestId) {
      await restoreTrackedDownloads();
      if (ownedZip && downloadTracking.get(requestId)) {
        throw new Error('Download already requested');
      }
      registered = true;
      const persistedOwner = ownedZip && {
        tabId: ownedZip.tabId,
        frameId: ownedZip.frameId,
        documentId: ownedZip.documentId,
        origin: ownedZip.origin,
        objectUrl: ownedZip.objectUrl,
        createdAt: ownedZip.createdAt,
        bytes: ownedZip.bytes,
      };
      await downloadTracking.registerRequest(requestId, persistedOwner);
      if (ownedZip?.cancellationRequested) {
        throw new DOMException('Download cancelled', 'AbortError');
      }
    } else {
      await hydrateDownloadTracking();
    }
    // A rejection from this native API means the start failed. Losing the
    // separate runtime message reply does not reject this native call.
    const assignedId = await browserApi.downloads.download(downloadOptions);
    if (ownedZip && !isValidDownloadId(assignedId)) {
      // A fulfilled but malformed acknowledgement gives no settlement proof.
      ownedZip.missingNativeId = true;
      retainTrackingAfterFailure = true;
      throw new Error('Firefox did not return a valid native download ID');
    }
    if (downloadTracking.isFirefoxDownload(assignedId)) {
      retainTrackingAfterFailure = true;
      throw new Error('Conflicting native download ownership');
    }
    downloadId = assignedId;
    if (requestId) {
      const tracked: TrackedDownload = {
        downloadId,
        ...(ownedZip ? { firefoxZipUrl: ownedZip.objectUrl } : {}),
        retainUntilTerminal: false,
        ownerSettled: false,
        terminalObserved: false,
      };
      activeDownloadIds.set(requestId, tracked);
      const cancellationRequested = await downloadTracking.bindDownload(requestId, downloadId);
      if (cancellationRequested || ownedZip?.cancellationRequested) {
        const cancellationStatus = await cancelDownloadWithRetry(
          downloadId,
          'request',
          () => tracked.terminalObserved,
          ownedZip?.objectUrl
        );
        if (cancellationStatus === 'complete' || tracked.firefoxZipCompleted) {
          return;
        }
        cancellationAlreadyTerminal = cancellationStatus === 'terminal' || tracked.terminalObserved;
        tracked.retainUntilTerminal = !cancellationAlreadyTerminal;
      }
    }
    await waitForDownloadComplete(browserApi.downloads, downloadId, ownedZip?.objectUrl);
  } catch (error: unknown) {
    let terminal = !retainTrackingAfterFailure;
    if (downloadId !== undefined) {
      const tracked = requestId ? activeDownloadIds.get(requestId) : undefined;
      if (tracked?.downloadId === downloadId && tracked.firefoxZipCompleted) {
        return;
      }
      const terminalObserved =
        cancellationAlreadyTerminal ||
        (tracked?.downloadId === downloadId && tracked.terminalObserved);
      if (terminalObserved) {
        terminal = true;
      } else {
        if (tracked?.downloadId === downloadId) {
          tracked.retainUntilTerminal = true;
        }
        const reason =
          error instanceof Error && error.name === 'DownloadTimeoutError' ? 'timeout' : 'failure';
        const cancellationStatus = await cancelDownloadWithRetry(
          downloadId,
          reason,
          () => tracked?.downloadId === downloadId && tracked?.terminalObserved === true,
          ownedZip?.objectUrl
        );
        if (
          cancellationStatus === 'complete' ||
          (tracked?.downloadId === downloadId && tracked.firefoxZipCompleted)
        ) {
          return;
        }
        terminal = cancellationStatus === 'terminal';
        retainTrackingAfterFailure = !terminal;
      }
    }
    operationFailure = new DownloadOperationError(error, requestId, terminal);
    throw operationFailure;
  } finally {
    if (
      ownedZip &&
      requestId &&
      (!retainTrackingAfterFailure || activeDownloadIds.get(requestId)?.terminalObserved)
    ) {
      releaseFirefoxZip(requestId, ownedZip);
    }
    if (requestId && (!ownedZip || registered)) {
      if (downloadId !== undefined) {
        const tracked = activeDownloadIds.get(requestId);
        if (tracked?.downloadId === downloadId) {
          tracked.ownerSettled = true;
          if (!retainTrackingAfterFailure || tracked.terminalObserved) {
            activeDownloadIds.delete(requestId);
            try {
              await finishTrackedBlob(
                requestId,
                ownedZip && !operationFailure ? downloadId : undefined
              );
            } catch (cleanupError: unknown) {
              cleanupFailure = cleanupError;
              log.warn('download-tracking-cleanup-failed', {
                requestId,
                error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
              });
            }
          }
        }
      } else if (!retainTrackingAfterFailure) {
        // The operation stopped before dispatch, or the native API rejected startup.
        try {
          await downloadTracking.remove(requestId);
        } catch (cleanupError: unknown) {
          cleanupFailure = cleanupError;
          log.warn('download-tracking-cleanup-failed', {
            requestId,
            error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          });
        }
      }
    }
  }
  // A recovery receipt write cannot undo a confirmed native Firefox save.
  if (cleanupFailure !== undefined && operationFailure === undefined && !ownedZip) {
    throw cleanupFailure;
  }
}

async function cancelAndInspectDownload(
  downloadId: number,
  reason: 'failure' | 'request' | 'timeout',
  expectedUrl?: string
): Promise<DownloadCancellationStatus> {
  let cancelError: unknown;
  try {
    if (expectedUrl !== undefined) {
      const [item] = await browserApi.downloads.search({ id: downloadId });
      if (item?.id !== downloadId || item.url !== expectedUrl) {
        return 'unknown';
      }
      if (isTerminalDownloadState(item.state)) {
        return item.state === 'complete' ? 'complete' : 'terminal';
      }
      if (item.state !== 'in_progress') {
        return 'unknown';
      }
    }
    await browserApi.downloads.cancel(downloadId);
  } catch (error: unknown) {
    cancelError = error;
  }

  if (cancelError !== undefined) {
    log.warn(`download.${reason}-cancellation-failed`, {
      downloadId,
      error: cancelError instanceof Error ? cancelError.message : String(cancelError),
    });
  }

  try {
    const [item] = await browserApi.downloads.search({ id: downloadId });
    if (expectedUrl !== undefined && (item?.id !== downloadId || item.url !== expectedUrl)) {
      return 'unknown';
    }
    if (isTerminalDownloadState(item?.state)) {
      return expectedUrl !== undefined && item?.state === 'complete' ? 'complete' : 'terminal';
    }
    if (item?.state === 'in_progress') {
      log.warn(`download.${reason}-cancellation-unconfirmed`, { downloadId });
      return 'pending';
    }
    log.warn(`download.${reason}-cancellation-state-unknown`, { downloadId });
    return 'unknown';
  } catch (error: unknown) {
    log.warn(`download.${reason}-cancellation-state-check-failed`, {
      downloadId,
      error: error instanceof Error ? error.message : String(error),
    });
    return 'unknown';
  }
}

async function cancelDownloadWithRetry(
  downloadId: number,
  reason: 'failure' | 'request' | 'timeout',
  terminalObserved: () => boolean = () => false,
  expectedUrl?: string
): Promise<DownloadCancellationStatus> {
  if (terminalObserved()) {
    return 'terminal';
  }

  let status: DownloadCancellationStatus = 'unknown';
  for (let attempt = 0; attempt < DOWNLOAD_CANCEL_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, DOWNLOAD_CANCEL_RETRY_DELAY_MS);
      });
      if (terminalObserved()) {
        return 'terminal';
      }
    }
    status = await cancelAndInspectDownload(downloadId, reason, expectedUrl);
    if (isTerminalCancellation(status)) {
      return status;
    }
    if (terminalObserved()) {
      return 'terminal';
    }
  }
  return status;
}

async function handleDownloadCancelRequest(
  message: DownloadCancelRequestMessage,
  sender: MessageSender
): Promise<void> {
  const { requestId, url } = message.payload;

  await restoreTrackedDownloads();
  if (url !== undefined) {
    const ownerTabId = getContentTabId(sender);
    if (ownerTabId === undefined) {
      throw new Error('Unauthorized download owner');
    }
    const urlHash = await hashDownloadUrl(url);
    if (!(await downloadTracking.requestOwnedCancellation(requestId, ownerTabId, urlHash))) {
      throw new Error('Download request ownership mismatch');
    }
    const record = downloadTracking.get(requestId);
    if (isValidDownloadId(record?.downloadId) && record?.terminalState === undefined) {
      const status = await inspectDirectDownload(requestId, record, url);
      if (status.status === 'active') {
        const tracked = activeDownloadIds.get(requestId);
        await cancelDownloadWithRetry(
          record.downloadId,
          'request',
          () => tracked?.terminalObserved === true
        );
      }
    }
    return;
  }
  if (downloadTracking.get(requestId)?.route !== undefined) {
    throw new Error('Owned download cancellation requires its original URL');
  }
  let tracked = activeDownloadIds.get(requestId);
  if (tracked === undefined) {
    const persisted = downloadTracking.get(requestId);
    if (persisted?.downloadId === undefined) {
      // The cancel message can arrive before downloads.download() resolves.
      // Persist the intent so the current owner can bind it when an ID arrives.
      await downloadTracking.requestCancellation(requestId);
      return;
    }

    // A previous worker owned this download. Rebuild the local owner from the
    // persisted relationship before attempting the user-requested cancellation.
    tracked = {
      downloadId: persisted.downloadId,
      retainUntilTerminal: true,
      ownerSettled: true,
      terminalObserved: false,
    };
    activeDownloadIds.set(requestId, tracked);
  }

  tracked.retainUntilTerminal = true;
  let trackingError: unknown;
  try {
    await downloadTracking.requestCancellation(requestId);
  } catch (error: unknown) {
    trackingError = error;
    log.warn('download-tracking-cancellation-persist-failed', {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const cancellationStatus = await cancelDownloadWithRetry(
    tracked.downloadId,
    'request',
    () => tracked.terminalObserved
  );
  if ((cancellationStatus === 'terminal' || tracked.terminalObserved) && tracked.ownerSettled) {
    if (activeDownloadIds.get(requestId) === tracked) {
      activeDownloadIds.delete(requestId);
      await downloadTracking.remove(requestId);
    }
  }
  if (trackingError !== undefined) {
    throw new DownloadOperationError(
      trackingError,
      requestId,
      cancellationStatus === 'terminal' || tracked.terminalObserved
    );
  }
}

// ── Extension lifecycle ───────────────────────────────────────────────────────

/**
 * Handle extension install/update events.
 * Always logs in production (warn level) so operational issues are visible;
 * dev mode uses finer detail via console.log.
 *
 * DownloadTrackingStore migrates legacy archive records during hydration,
 * including worker starts without an install event.
 */
browserApi.runtime.onInstalled.addListener((details: ChromeInstalledDetails) => {
  if (__DEV__) {
    log.info('sw.extension-event', {
      reason: details.reason,
      previousVersion: details.previousVersion ?? null,
    });
  } else {
    log.warn('sw.extension-event', {
      reason: details.reason,
      previousVersion: details.previousVersion ?? null,
    });
  }
  return restoreAfterBrowserEvent();
});

/**
 * Service worker startup handler.
 * Logs the wake-up and refreshes recoverable download ownership from storage.
 */
browserApi.runtime.onStartup?.addListener(() => {
  log.warn('sw.started');
  return restoreAfterBrowserEvent();
});

/**
 * Service worker suspend handler.
 * Logs SW shutdown for debugging extension lifecycle issues.
 *
 * Download tracking is persisted at each relationship/intent transition, so
 * shutdown does not need to perform an asynchronous snapshot here.
 */
browserApi.runtime.onSuspend?.addListener(() => {
  log.warn('sw.suspending');
});

// ── Notification handler ─────────────────────────────────────────────────────

async function handleShowNotification(payload: ShowNotificationMessage['payload']): Promise<void> {
  const { id, title, message, imageUrl } = payload;
  await browserApi.notifications.create(id, {
    type: 'basic',
    title,
    message,
    iconUrl: imageUrl ?? 'icons/icon-128x128.png',
  });
}
