// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * MV3 extension download adapter.
 *
 * Relays download requests to the background service worker via
 * chrome.runtime.sendMessage (Promise-based).
 * The SW handles chrome.downloads.download() which requires permissions
 * unavailable in content scripts directly.
 *
 * Architecture notes:
 * - Chromium MV3 service workers cannot create Blob URLs. The content
 *   document owns the URL across worker restarts. Firefox sends ZIP Blobs by
 *   structured clone so its background owns the native download URL.
 * - Promise-based sendMessage is required; the callback pattern (3rd arg)
 *   does not work when the receiver responds asynchronously.
 * - Blob URLs remain owned by the content script until Chrome reports a
 *   terminal download state; ambiguous Blob responses are reconciled by URL.
 * - Direct URL downloads use the browser's native transfer and a persisted
 *   request-to-ID relationship. A lost response is reconciled without starting
 *   another download.
 */

import { BLOB_URL_REVOKE_DELAY_MS, DOWNLOAD_TIMEOUT_MS } from '@constants/performance';
import { ARCHIVE_PROTOCOL_VERSION } from '@extension/extension-message-types';
import type {
  DownloadArchiveCapabilityRequestMessage,
  DownloadArchiveCapabilityResponse,
  DownloadArchiveStatusResponse,
  DownloadBlobStatusResponse,
  DownloadBlobUrlRequestMessage,
  DownloadDirectStatusResponse,
  DownloadFirefoxZipRequestMessage,
  DownloadFirefoxZipStatusRequestMessage,
  DownloadRequestMessage,
  ExtensionMessageResponse,
} from '@extension/extension-message-types';
import {
  ARCHIVE_RECONCILING,
  ArchiveConfirmationPending,
  type ArchiveTerminal,
} from '@shared/error/archive-confirmation';
import { getUserCancelledAbortErrorFromSignal } from '@shared/error/cancellation';
import { browserApi } from './chrome-runtime';
import type { DownloadAdapter, DownloadReceipt } from './types';

/** Only forward a bounded native basename; message data crosses a runtime boundary. */
function isPlainBasename(name: unknown): name is string {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > 255 ||
    name === '.' ||
    name === '..'
  ) {
    return false;
  }
  for (const character of name) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      character === '/' ||
      character === '\\' ||
      character === ':' ||
      codePoint <= 31 ||
      (codePoint >= 127 && codePoint <= 159)
    ) {
      return false;
    }
  }
  return true;
}

function getDownloadReceipt(data: unknown, requestedFilename: string): DownloadReceipt | undefined {
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const metadata = data as Partial<DownloadDirectStatusResponse>;
  if (metadata.requestedFilename !== requestedFilename) {
    return undefined;
  }
  if (!isPlainBasename(metadata.observedFilename)) {
    return { requestedFilename };
  }
  return {
    requestedFilename,
    observedFilename: metadata.observedFilename,
    ...(typeof metadata.filenameConforms === 'boolean'
      ? { filenameConforms: metadata.filenameConforms }
      : {}),
  };
}

/**
 * Check if a sendMessage response indicates success.
 * Returns the structured error string on failure, or undefined on success.
 */
function unwrapResponse(response: unknown): string | undefined {
  if (!response || typeof response !== 'object') {
    return 'Empty or invalid response from background SW';
  }
  const r = response as Record<string, unknown>;
  if (r.success === true) {
    return undefined;
  }
  // Always return a string error, never undefined/null — the caller can
  // provide a fallback message.
  return typeof r.error === 'string' && r.error.length > 0 ? r.error : 'Download failed';
}

function sendCancelRequest(requestId: string, url?: string): void {
  try {
    void browserApi.runtime
      .sendMessage({
        type: 'DOWNLOAD_CANCEL_REQUEST',
        payload: { requestId, ...(url === undefined ? {} : { url }) },
      })
      .catch(() => undefined);
  } catch {
    // An unavailable runtime must not prevent local cancellation or status reconciliation.
  }
}

// An old receiver may reject a dedicated command without ever storing a row.
// Probe before creating the URL. Once dispatched, a lost reply remains ambiguous.
const ARCHIVE_CAPABILITY_TIMEOUT_MS = 5_000;

async function requireArchiveSupport(requestId: string, signal?: AbortSignal): Promise<void> {
  const probe: DownloadArchiveCapabilityRequestMessage = {
    type: 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST',
    payload: { requestId },
  };
  const unavailable = new Error('Browser archive protocol unavailable');
  let rejectProbe!: (error: unknown) => void;
  const gate = new Promise<never>((_, reject) => {
    rejectProbe = reject;
  });
  const timer = setTimeout(() => rejectProbe(unavailable), ARCHIVE_CAPABILITY_TIMEOUT_MS);
  const stop = (): void => rejectProbe(getUserCancelledAbortErrorFromSignal(signal));
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const reply = (await Promise.race([browserApi.runtime.sendMessage(probe), gate])) as
      | ExtensionMessageResponse
      | undefined;
    const data = reply?.data as Partial<DownloadArchiveCapabilityResponse> | undefined;
    if (
      reply?.success !== true ||
      data?.requestId !== requestId ||
      data.archiveProtocol !== ARCHIVE_PROTOCOL_VERSION
    ) {
      throw unavailable;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function readArchiveTerminal(
  response: unknown,
  requestId: string,
  objectUrl: string
): ArchiveTerminal | undefined {
  const data = (response as ExtensionMessageResponse | undefined)?.data as
    | Partial<DownloadArchiveStatusResponse>
    | undefined;
  if (data?.requestId !== requestId || data.objectUrl !== objectUrl) {
    return undefined;
  }
  if (data.status === 'never-started') {
    return data.status;
  }
  return typeof data.downloadId === 'number' &&
    Number.isSafeInteger(data.downloadId) &&
    data.downloadId > 0 &&
    (data.status === 'complete' || data.status === 'cancelled' || data.status === 'interrupted')
    ? data.status
    : undefined;
}

export class MV3DownloadAdapter implements DownloadAdapter {
  private readonly pendingArchives = new Set<string>();
  private readonly retiringArchives = new Map<string, Promise<void>>();

  archiveAdmission(operationKey: string): 'pending' | Promise<void> | undefined {
    if (this.pendingArchives.has(`operation:${operationKey}`)) {
      return 'pending';
    }
    return this.retiringArchives.get(operationKey);
  }

  /** Browser-managed URL downloads do not materialize a full response in the page. */
  needsBlobFallback(): boolean {
    return false;
  }

  async download(
    url: string,
    filename: string,
    headers?: Record<string, string>,
    signal?: AbortSignal
  ): Promise<void | DownloadReceipt> {
    return this.sendDirectDownloadRequest(url, filename, headers, signal);
  }

  private async downloadFirefoxZip(
    blob: Blob,
    filename: string,
    signal?: AbortSignal,
    onObjectUrlReleased?: () => void
  ): Promise<void> {
    let rejectAbort: ((reason: unknown) => void) | undefined;
    const abortPromise = signal
      ? new Promise<never>((_, reject) => {
          rejectAbort = reject;
        })
      : null;
    const rejectCancellation = (): void =>
      rejectAbort?.(getUserCancelledAbortErrorFromSignal(signal));
    let requestId: string;
    try {
      const admission = browserApi.runtime.sendMessage({
        type: 'PREPARE_FIREFOX_ZIP_REQUEST',
        payload: {},
      });
      // Only a ticket is pending. No Blob has reached the background yet.
      signal?.addEventListener('abort', rejectCancellation, { once: true });
      if (signal?.aborted) {
        rejectCancellation();
      }
      const reply = await (abortPromise ? Promise.race([admission, abortPromise]) : admission);
      if (signal?.aborted) {
        throw getUserCancelledAbortErrorFromSignal(signal);
      }
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('success' in reply) ||
        reply.success !== true ||
        !('data' in reply) ||
        typeof reply.data !== 'string' ||
        !reply.data
      ) {
        throw new Error(unwrapResponse(reply) ?? 'Firefox ZIP admission unavailable');
      }
      requestId = reply.data;
    } catch (error: unknown) {
      onObjectUrlReleased?.();
      throw error;
    } finally {
      signal?.removeEventListener('abort', rejectCancellation);
    }
    let terminalObserved = false;
    let polling = false;
    let pollDelayMs = 250;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveRecovery: ((completed: boolean) => void) | undefined;
    const recovery = new Promise<boolean>((resolve) => {
      resolveRecovery = resolve;
    });
    const scheduleRelease = (): void => {
      if (terminalObserved) {
        return;
      }
      terminalObserved = true;
      signal?.removeEventListener('abort', onAbort);
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
      }
      onObjectUrlReleased?.();
    };
    const sendStatusRequest = async (cancelRequested: boolean): Promise<unknown> => {
      const payload = { requestId, ...(cancelRequested ? { cancelRequested: true } : {}) };
      const request: DownloadFirefoxZipStatusRequestMessage = {
        type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
        payload,
      };
      return browserApi.runtime.sendMessage(request);
    };
    const observeStatus = (response: unknown): void => {
      if (
        response &&
        typeof response === 'object' &&
        'success' in response &&
        response.success === true &&
        'data' in response &&
        response.data &&
        typeof response.data === 'object'
      ) {
        const data = response.data as Partial<DownloadBlobStatusResponse>;
        if (data.requestId === requestId && data.status === 'terminal') {
          resolveRecovery?.(data.completed === true);
          scheduleRelease();
        }
      }
    };
    const inspectStatus = async (): Promise<void> => {
      if (terminalObserved || polling) {
        return;
      }
      polling = true;
      try {
        observeStatus(await sendStatusRequest(signal?.aborted === true));
      } catch {
        // An unavailable background or failed lookup cannot prove native completion.
      } finally {
        polling = false;
        if (!terminalObserved) {
          pollTimer = setTimeout(() => void inspectStatus(), pollDelayMs);
          pollDelayMs = Math.min(pollDelayMs * 2, 5_000);
        }
      }
    };
    const startInspection = (): void => {
      if (!terminalObserved && pollTimer === undefined && !polling) {
        void inspectStatus();
      }
    };
    const onAbort = (): void => {
      if (polling || pollTimer !== undefined) {
        // An earlier status request must not delay forwarding the abort.
        void sendStatusRequest(true)
          .then(observeStatus)
          .catch(() => undefined);
      }
      startInspection();
      rejectCancellation();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const recoverFirefoxZip = async (error: unknown): Promise<ExtensionMessageResponse> => {
      startInspection();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), DOWNLOAD_TIMEOUT_MS);
      });
      try {
        const completed = await Promise.race([
          recovery,
          deadline,
          ...(abortPromise ? [abortPromise] : []),
        ]);
        if (!completed) {
          throw error;
        }
        return { success: true };
      } finally {
        clearTimeout(timer);
      }
    };
    const request: DownloadFirefoxZipRequestMessage = {
      type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
      payload: { blob, filename, requestId },
    };
    let dispatched: Promise<unknown>;
    try {
      dispatched = browserApi.runtime.sendMessage(request);
    } catch (error: unknown) {
      // A synchronous throw happens before the request is handed to the background.
      scheduleRelease();
      throw error;
    }
    const responsePromise = dispatched.then((response: unknown) => {
      if (
        !response ||
        typeof response !== 'object' ||
        !('success' in response) ||
        typeof response.success !== 'boolean'
      ) {
        return recoverFirefoxZip(new Error('Firefox ZIP save response was unavailable'));
      }
      if (
        response &&
        typeof response === 'object' &&
        'success' in response &&
        response.success === true
      ) {
        scheduleRelease();
      } else if (
        response &&
        typeof response === 'object' &&
        'data' in response &&
        response.data &&
        typeof response.data === 'object' &&
        'requestId' in response.data &&
        response.data.requestId === requestId &&
        'terminal' in response.data &&
        response.data.terminal === true
      ) {
        scheduleRelease();
      } else {
        startInspection();
      }
      return response as ExtensionMessageResponse;
    }, recoverFirefoxZip);
    const response = await (abortPromise
      ? Promise.race([responsePromise, abortPromise])
      : responsePromise);
    const error = unwrapResponse(response);
    if (error) {
      throw new Error(error);
    }
  }

  async downloadBlob(
    blob: Blob,
    filename: string,
    signal?: AbortSignal,
    onObjectUrlReleased?: () => void,
    archiveOperationKey?: string
  ): Promise<void> {
    if (signal?.aborted) {
      onObjectUrlReleased?.();
      throw getUserCancelledAbortErrorFromSignal(signal);
    }
    if (
      typeof __FIREFOX_EXTENSION__ !== 'undefined' &&
      __FIREFOX_EXTENSION__ &&
      blob.type === 'application/zip'
    ) {
      return this.downloadFirefoxZip(blob, filename, signal, onObjectUrlReleased);
    }
    const archiveKey =
      blob.type === 'application/zip'
        ? archiveOperationKey === undefined
          ? `filename:${filename.toLowerCase()}`
          : `operation:${archiveOperationKey}`
        : undefined;
    if (archiveKey !== undefined && this.pendingArchives.has(archiveKey)) {
      onObjectUrlReleased?.();
      throw new Error(ARCHIVE_RECONCILING);
    }
    let objectUrl: string;
    let requestId: string;
    try {
      const nonce = crypto.randomUUID();
      if (archiveKey !== undefined) {
        this.pendingArchives.add(archiveKey);
        await requireArchiveSupport(nonce, signal);
        if (signal?.aborted) {
          throw getUserCancelledAbortErrorFromSignal(signal);
        }
      }
      // A suspended tab may resume after the admission window would have expired.
      requestId = archiveKey === undefined ? nonce : `${Date.now()}:${nonce}`;
      objectUrl = URL.createObjectURL(blob);
    } catch (error: unknown) {
      if (archiveKey !== undefined) {
        this.pendingArchives.delete(archiveKey);
      }
      onObjectUrlReleased?.();
      throw error;
    }
    let resolveArchiveTerminal: (status: ArchiveTerminal) => void;
    const archiveTerminal =
      archiveKey === undefined
        ? undefined
        : new Promise<ArchiveTerminal>((resolve) => {
            resolveArchiveTerminal = resolve;
          });
    let released = false;
    let terminalObserved = false;
    let polling = false;
    let pollDelayMs = 250;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let requestSettled = false;
    let rejectAbort: ((reason: unknown) => void) | undefined;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      try {
        URL.revokeObjectURL(objectUrl);
      } finally {
        onObjectUrlReleased?.();
      }
    };
    const scheduleRelease = (): void => {
      if (terminalObserved || released) {
        return;
      }
      terminalObserved = true;
      if (archiveKey !== undefined) {
        this.pendingArchives.delete(archiveKey);
      }
      signal?.removeEventListener('abort', onAbort);
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
      }
      if (archiveKey === undefined || archiveOperationKey === undefined) {
        setTimeout(release, BLOB_URL_REVOKE_DELAY_MS);
        return;
      }
      // The terminal reply ends reconciliation, but the ZIP is still charged until release.
      const retirement = new Promise<void>((resolve) => {
        setTimeout(() => {
          try {
            release();
          } finally {
            if (this.retiringArchives.get(archiveOperationKey) === retirement) {
              this.retiringArchives.delete(archiveOperationKey);
            }
            resolve();
          }
        }, BLOB_URL_REVOKE_DELAY_MS);
      });
      this.retiringArchives.set(archiveOperationKey, retirement);
    };
    const observeArchiveTerminal = (response: unknown): void => {
      if (terminalObserved) {
        return;
      }
      const status = readArchiveTerminal(response, requestId, objectUrl);
      if (status !== undefined) {
        scheduleRelease();
        resolveArchiveTerminal(status);
      }
    };
    const lookupStatus = async (cancelRequested: boolean): Promise<void> => {
      let statusTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const statusReply = browserApi.runtime.sendMessage({
          type:
            archiveKey === undefined
              ? 'DOWNLOAD_BLOB_STATUS_REQUEST'
              : 'DOWNLOAD_ARCHIVE_STATUS_REQUEST',
          payload: {
            requestId,
            objectUrl,
            ...(archiveKey === undefined ? {} : { archive: true }),
            ...(cancelRequested ? { cancelRequested: true } : {}),
          },
        });
        if (archiveKey !== undefined) {
          // The deadline allows another poll. A late reply can still be the
          // only terminal receipt for this request and its original Blob URL.
          const lookupDeadline = new Promise<void>((resolve) => {
            statusTimer = setTimeout(resolve, 5_000);
          });
          await Promise.race([statusReply.then(observeArchiveTerminal), lookupDeadline]);
          return;
        }
        const response: unknown = await statusReply;
        if (
          response &&
          typeof response === 'object' &&
          'success' in response &&
          response.success === true &&
          'data' in response &&
          response.data &&
          typeof response.data === 'object'
        ) {
          const data = response.data as Partial<DownloadBlobStatusResponse>;
          if (data.requestId === requestId && data.status === 'terminal') {
            scheduleRelease();
          }
        }
      } catch {
        // An unavailable worker or failed lookup cannot prove native completion.
      } finally {
        clearTimeout(statusTimer);
      }
    };
    const inspectStatus = async (): Promise<void> => {
      if (terminalObserved || polling) {
        return;
      }
      polling = true;
      pollTimer = undefined;
      const cancelRequested = signal?.aborted === true;
      await lookupStatus(cancelRequested);
      polling = false;
      if (!terminalObserved) {
        const delay = !cancelRequested && signal?.aborted ? 0 : pollDelayMs;
        pollTimer = setTimeout(() => void inspectStatus(), delay);
        pollDelayMs = Math.min(pollDelayMs * 2, 5_000);
      }
    };
    const startInspection = (): void => {
      if (!terminalObserved && pollTimer === undefined && !polling) {
        void inspectStatus();
      }
    };
    const onAbort = (): void => {
      if (archiveKey === undefined) {
        sendCancelRequest(requestId);
      } else {
        clearTimeout(pollTimer);
        pollTimer = undefined;
        if (polling) {
          // The outstanding status request sampled the signal before Stop.
          // Send cancellation on the owned archive route while that lookup is pending.
          void lookupStatus(true);
        }
      }
      startInspection();
      if (!requestSettled) {
        rejectAbort?.(getUserCancelledAbortErrorFromSignal(signal));
      }
    };
    const abortPromise = signal
      ? new Promise<never>((_, reject) => {
          rejectAbort = reject;
        })
      : null;
    signal?.addEventListener('abort', onAbort, { once: true });
    const request: DownloadBlobUrlRequestMessage = {
      // Older backgrounds ignore new payload fields and would dispatch a
      // generic Blob save. A distinct type makes them reject the request.
      type: archiveKey === undefined ? 'DOWNLOAD_BLOB_URL_REQUEST' : 'DOWNLOAD_ARCHIVE_REQUEST',
      payload: {
        objectUrl,
        filename,
        mimeType: blob.type,
        requestId,
        ...(archiveKey === undefined ? {} : { archive: true }),
      },
    };

    let dispatched: Promise<unknown>;
    try {
      dispatched = browserApi.runtime.sendMessage(request);
    } catch (error: unknown) {
      // A synchronous throw happens before the request is handed to Chrome.
      scheduleRelease();
      throw error;
    }
    if (archiveTerminal !== undefined) {
      // Give the native completion reply a chance before starting inspection.
      pollTimer = setTimeout(() => void inspectStatus(), pollDelayMs);
      void dispatched.then(observeArchiveTerminal, startInspection);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new ArchiveConfirmationPending(archiveTerminal)),
          DOWNLOAD_TIMEOUT_MS
        );
      });
      try {
        const status = await Promise.race([
          archiveTerminal,
          timeoutPromise,
          ...(abortPromise ? [abortPromise] : []),
        ]);
        if (status === 'cancelled') {
          throw getUserCancelledAbortErrorFromSignal(signal);
        }
        if (status !== 'complete') {
          throw new Error(
            status === 'never-started'
              ? 'Browser rejected the archive download'
              : 'Browser archive download was interrupted'
          );
        }
        return;
      } finally {
        clearTimeout(timeout);
      }
    }
    const responsePromise = dispatched.then(
      (response: unknown) => {
        requestSettled = true;
        if (
          response &&
          typeof response === 'object' &&
          'success' in response &&
          response.success === true
        ) {
          scheduleRelease();
        } else if (
          response &&
          typeof response === 'object' &&
          'data' in response &&
          response.data &&
          typeof response.data === 'object' &&
          'requestId' in response.data &&
          response.data.requestId === requestId &&
          'terminal' in response.data &&
          response.data.terminal === true
        ) {
          scheduleRelease();
        } else {
          startInspection();
        }
        return response as ExtensionMessageResponse;
      },
      (error: unknown) => {
        requestSettled = true;
        startInspection();
        throw error;
      }
    );
    const response = await (abortPromise
      ? Promise.race([responsePromise, abortPromise])
      : responsePromise);
    const error = unwrapResponse(response);
    if (error) {
      throw new Error(error);
    }
  }

  private async sendDirectDownloadRequest(
    url: string,
    filename: string,
    headers?: Record<string, string>,
    signal?: AbortSignal
  ): Promise<void | DownloadReceipt> {
    if (signal?.aborted) {
      throw getUserCancelledAbortErrorFromSignal(signal);
    }

    const requestId = crypto.randomUUID();
    const request: DownloadRequestMessage = {
      type: 'DOWNLOAD_REQUEST',
      payload: { url, filename, requestId, mode: 'direct', ...(headers ? { headers } : {}) },
    };

    let rejectAbort: ((reason: unknown) => void) | undefined;
    let retainAbortListener = false;
    let handoffTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanupAbortListener = (): void => {
      signal?.removeEventListener('abort', onAbort);
      if (handoffTimer !== null) {
        clearTimeout(handoffTimer);
        handoffTimer = null;
      }
    };
    const abortPromise = signal
      ? new Promise<never>((_, reject) => {
          rejectAbort = reject;
        })
      : null;
    const onAbort = (): void => {
      sendCancelRequest(requestId, url);
      cleanupAbortListener();
      rejectAbort?.(getUserCancelledAbortErrorFromSignal(signal));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const deadline = performance.now() + DOWNLOAD_TIMEOUT_MS;
      const responsePromise = browserApi.runtime.sendMessage(request).then(
        (response: unknown) => ({ responded: true as const, response }),
        () => ({ responded: true as const, response: undefined })
      );
      const inspect = async (): Promise<DownloadDirectStatusResponse | undefined> => {
        try {
          const response: unknown = await browserApi.runtime.sendMessage({
            type: 'DOWNLOAD_DIRECT_STATUS_REQUEST',
            payload: { requestId, url, ...(signal?.aborted ? { cancelRequested: true } : {}) },
          });
          if (
            !response ||
            typeof response !== 'object' ||
            !('success' in response) ||
            response.success !== true ||
            !('data' in response) ||
            !response.data ||
            typeof response.data !== 'object'
          ) {
            return undefined;
          }
          const data = response.data as Partial<DownloadDirectStatusResponse>;
          if (
            data.requestId !== requestId ||
            !['never-started', 'active', 'complete', 'interrupted', 'unknown'].includes(
              data.status ?? ''
            )
          ) {
            return undefined;
          }
          return data as DownloadDirectStatusResponse;
        } catch {
          return undefined;
        }
      };
      let lastError = 'Browser download state is unknown';
      let responsePending = true;
      let activeObserved = false;
      for (let attempt = 0; attempt < 3 || activeObserved; attempt += 1) {
        const remainingMs = deadline - performance.now();
        if (remainingMs <= 0) {
          break;
        }
        const delayMs = Math.min(attempt === 0 ? 1_500 : attempt < 3 ? 500 : 5_000, remainingMs);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tick = new Promise<{ responded: false; response: undefined }>((resolve) => {
          timer = setTimeout(() => resolve({ responded: false, response: undefined }), delayMs);
        });
        let reply: { responded: boolean; response: unknown };
        try {
          reply = await (abortPromise
            ? Promise.race([...(responsePending ? [responsePromise] : []), tick, abortPromise])
            : Promise.race([...(responsePending ? [responsePromise] : []), tick]));
        } finally {
          if (timer !== undefined) {
            clearTimeout(timer);
          }
        }
        if (reply.responded) {
          responsePending = false;
          const message = reply.response as ExtensionMessageResponse | undefined;
          const data = message?.data as Partial<DownloadDirectStatusResponse> | undefined;
          if (
            data?.requestId === requestId &&
            data.status === 'complete' &&
            message?.success === true
          ) {
            return getDownloadReceipt(data, filename);
          }
          if (data?.requestId === requestId && data.status === 'active') {
            activeObserved = true;
          }
          if (message?.success === false && typeof message.error === 'string') {
            lastError = message.error;
          }
          if (
            data?.requestId === requestId &&
            (data.status === 'never-started' || data.status === 'interrupted')
          ) {
            throw new Error(lastError);
          }
        }
        const statusRemainingMs = deadline - performance.now();
        if (statusRemainingMs <= 0) {
          break;
        }
        let statusTimer: ReturnType<typeof setTimeout> | undefined;
        const statusTimeout = new Promise<undefined>((resolve) => {
          statusTimer = setTimeout(() => resolve(undefined), Math.min(1_000, statusRemainingMs));
        });
        let status: DownloadDirectStatusResponse | undefined;
        try {
          status = await (abortPromise
            ? Promise.race([inspect(), statusTimeout, abortPromise])
            : Promise.race([inspect(), statusTimeout]));
        } finally {
          if (statusTimer !== undefined) {
            clearTimeout(statusTimer);
          }
        }
        if (status?.status === 'complete') {
          return getDownloadReceipt(status, filename);
        }
        if (status?.status === 'never-started') {
          throw new Error(lastError);
        }
        if (status?.status === 'interrupted') {
          throw new Error('Browser download was interrupted');
        }
        if (status?.status === 'active') {
          activeObserved = true;
        }
      }
      // The worker may have lost its reply while the browser still owns the
      // transfer. Ask it to cancel the original ID before reporting uncertainty.
      if (activeObserved) {
        sendCancelRequest(requestId, url);
      }
      retainAbortListener = !signal?.aborted;
      if (retainAbortListener) {
        handoffTimer = setTimeout(cleanupAbortListener, DOWNLOAD_TIMEOUT_MS);
      }
      throw new Error(lastError);
    } finally {
      if (!retainAbortListener) {
        cleanupAbortListener();
      }
    }
  }
}
