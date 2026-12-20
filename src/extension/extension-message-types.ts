// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Shared message protocol types for the MV3 extension.
 *
 * Both the extension background and the content script's
 * download adapter import these types. This single source of truth
 * ensures message shape changes are caught at compile time on both
 * sides of the message boundary.
 *
 * Architecture notes:
 * - The background keeps the recoverable download relationship across restarts.
 *   It handles downloads (URL + blob URL), notifications, and that state.
 *   All gallery state, media extraction, settings, theme, language/i18n,
 *   and DOM access live in the content script. If a new feature needs SW
 *   privileges (clipboard, printing, native messaging, cross-origin fetch
 *   proxying), the message protocol must be extended here.
 * - Validated single-media URLs use browser-managed downloads. The browser
 *   owns their network transfer and persists a download ID for reconciliation.
 * - Chrome Blob URLs are created in the content script (not the SW)
 *   because content-script blob URLs persist with the page lifetime.
 *   Chrome does not expose object-URL creation in its service worker.
 *   Firefox moves ZIP Blobs through its structured-clone message
 *   channel and creates the object URL in its background document.
 */

export const ARCHIVE_ADMISSION_WINDOW_MS = 60_000;

// ── Message types ────────────────────────────────────────────────────────────

export interface DownloadRequestMessage {
  readonly type: 'DOWNLOAD_REQUEST';
  readonly payload: {
    readonly url: string;
    readonly filename: string;
    readonly headers?: Record<string, string>;
    readonly requestId?: string;
    /** New direct owner contract; absent for existing extension utility callers. */
    readonly mode?: 'direct';
  };
}

export const ARCHIVE_PROTOCOL_VERSION = 1;

export interface DownloadArchiveCapabilityRequestMessage {
  readonly type: 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST';
  readonly payload: { readonly requestId: string };
}

export interface DownloadArchiveCapabilityResponse {
  readonly requestId: string;
  readonly archiveProtocol: typeof ARCHIVE_PROTOCOL_VERSION;
}

export interface DownloadBlobUrlRequestMessage {
  readonly type: 'DOWNLOAD_BLOB_URL_REQUEST' | 'DOWNLOAD_ARCHIVE_REQUEST';
  readonly payload: {
    /** Blob URL created in the CONTENT SCRIPT context via URL.createObjectURL() */
    readonly objectUrl: string;
    readonly filename: string;
    /** MIME type of the blob (e.g., 'image/jpeg', 'image/png'). */
    readonly mimeType?: string;
    readonly requestId?: string;
    readonly archive?: true;
  };
}

export interface DownloadFirefoxZipRequestMessage {
  readonly type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST';
  readonly payload: {
    readonly blob: Blob;
    readonly filename: string;
    readonly requestId: string;
  };
}

export interface DownloadFirefoxZipStatusRequestMessage {
  readonly type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST';
  readonly payload: {
    readonly requestId: string;
    readonly cancelRequested?: boolean;
  };
}

export interface DownloadCancelRequestMessage {
  readonly type: 'DOWNLOAD_CANCEL_REQUEST';
  readonly payload: {
    readonly requestId: string;
    /** Initial URL for a direct request; Blob cancellation leaves this absent. */
    readonly url?: string;
  };
}

export interface DownloadBlobStatusRequestMessage {
  readonly type: 'DOWNLOAD_BLOB_STATUS_REQUEST' | 'DOWNLOAD_ARCHIVE_STATUS_REQUEST';
  readonly payload: {
    readonly requestId: string;
    readonly objectUrl: string;
    readonly archive?: true;
    /** Reasserts a user abort if a worker restart lost a pre-ID cancellation marker. */
    readonly cancelRequested?: boolean;
  };
}

export interface DownloadDirectStatusRequestMessage {
  readonly type: 'DOWNLOAD_DIRECT_STATUS_REQUEST';
  readonly payload: {
    readonly requestId: string;
    readonly url: string;
    readonly cancelRequested?: boolean;
  };
}

export interface ShowNotificationMessage {
  readonly type: 'SHOW_NOTIFICATION';
  readonly payload: {
    readonly id: string;
    readonly title: string;
    readonly message: string;
    readonly imageUrl?: string;
  };
}

// ── Message union ─────────────────────────────────────────────────────────────

export type IncomingMessage =
  | DownloadRequestMessage
  | DownloadArchiveCapabilityRequestMessage
  | DownloadBlobUrlRequestMessage
  | DownloadBlobStatusRequestMessage
  | { readonly type: 'PREPARE_FIREFOX_ZIP_REQUEST'; readonly payload: Record<string, never> }
  | DownloadFirefoxZipRequestMessage
  | DownloadFirefoxZipStatusRequestMessage
  | DownloadDirectStatusRequestMessage
  | DownloadCancelRequestMessage
  | ShowNotificationMessage;

// ── Response ──────────────────────────────────────────────────────────────────

/**
 * Standard response shape for all extension messages.
 * Both sides agree on this shape — changes here must be reflected
 * in both the SW's respondAsync handler and the adapter's response check.
 */
export interface ExtensionMessageResponse {
  readonly success: boolean;
  readonly error?: string;
  readonly data?: unknown;
}

/** Lifecycle metadata returned when the background cannot confirm completion. */
export interface DownloadLifecycleResponse {
  readonly requestId?: string;
  readonly terminal: boolean;
}

export interface DownloadBlobStatusResponse {
  readonly requestId: string;
  readonly status: 'terminal' | 'active' | 'unknown';
  /** A Firefox ZIP reached native completion for its bound ID and URL. */
  readonly completed?: true;
}

export interface DownloadArchiveStatusResponse {
  readonly requestId: string;
  readonly objectUrl: string;
  readonly status:
    | 'never-started'
    | 'active'
    | 'complete'
    | 'cancelled'
    | 'interrupted'
    | 'unknown';
  readonly downloadId?: number;
}

export interface DownloadDirectStatusResponse {
  readonly requestId: string;
  readonly status: 'never-started' | 'active' | 'complete' | 'interrupted' | 'unknown';
  readonly reason?: 'browser-rejected' | 'browser-interrupted' | 'user-cancelled' | 'timeout';
  /** Name submitted to downloads.download; present with native completion metadata. */
  readonly requestedFilename?: string;
  /** Basename of the completed native DownloadItem, if observable. */
  readonly observedFilename?: string;
  /** Background-owned comparison, allowing legitimate conflict suffixes. */
  readonly filenameConforms?: boolean;
}
