// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { ZIP_MAX_ARCHIVE_BYTES } from '@constants/performance';
import { isAllowedUrl } from '@shared/utils/url/url-safety';
import { isValidMediaUrl } from '@shared/utils/url/validator';
import type { IncomingMessage } from './extension-message-types';

const MAX_FILENAME_LENGTH = 255;
const MAX_TEXT_LENGTH = 4096;
const PAGE_ORIGINS = new Set(['https://x.com', 'https://twitter.com']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafeText(
  value: unknown,
  maxLength = MAX_TEXT_LENGTH,
  allowNewlines = false
): value is string {
  /* oxlint-disable no-control-regex -- Deliberate message-boundary sanitization ranges. */
  const controlCharacters = allowNewlines
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  /* oxlint-enable no-control-regex */
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !controlCharacters.test(value)
  );
}

export function isSafeFilename(value: unknown): value is string {
  if (!isSafeText(value, MAX_FILENAME_LENGTH)) {
    return false;
  }
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) {
    return false;
  }
  return !value.split(/[\\/]/).some((segment) => segment === '..');
}

function isSafeHeaders(value: unknown): value is Record<string, string> {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([name, headerValue]) =>
      isSafeText(name, 128) && isSafeText(headerValue, 2048) && !/[\r\n]/.test(name + headerValue)
  );
}

// Reserved for the background's independent native archive dispatch identity.
export const ARCHIVE_FRAGMENT = '#xeg-archive-';

function isPageBlobUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'blob:' &&
      PAGE_ORIGINS.has(url.origin) &&
      url.pathname.length > 1 &&
      !url.hash.startsWith(ARCHIVE_FRAGMENT)
    );
  } catch {
    return false;
  }
}

function isSafeNotificationImage(value: unknown): value is string {
  if (!isSafeText(value, MAX_TEXT_LENGTH)) {
    return false;
  }
  if (value.startsWith('icons/')) {
    return !value.split('/').some((segment) => segment === '..');
  }
  return isAllowedUrl(value);
}

export function isValidIncomingMessage(message: unknown): message is IncomingMessage {
  if (!isRecord(message) || typeof message.type !== 'string' || !isRecord(message.payload)) {
    return false;
  }

  switch (message.type) {
    case 'DOWNLOAD_REQUEST': {
      const payload = message.payload;
      return (
        typeof payload.url === 'string' &&
        isAllowedUrl(payload.url) &&
        (payload.mode !== 'direct' || isValidMediaUrl(payload.url)) &&
        isSafeFilename(payload.filename) &&
        isSafeHeaders(payload.headers) &&
        (payload.mode === undefined || payload.mode === 'direct') &&
        (payload.mode !== 'direct' || isSafeText(payload.requestId, 128)) &&
        (payload.requestId === undefined || isSafeText(payload.requestId, 128))
      );
    }
    case 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST':
      return isSafeText(message.payload.requestId, 128);

    // Keep accepting marked Blob messages from already-open draft tabs.
    // New senders use dedicated types that pre-archive workers reject.
    case 'DOWNLOAD_ARCHIVE_REQUEST':
    case 'DOWNLOAD_BLOB_URL_REQUEST': {
      const payload = message.payload;
      return (
        isPageBlobUrl(payload.objectUrl) &&
        ((message.type === 'DOWNLOAD_BLOB_URL_REQUEST' && payload.archive === undefined) ||
          (payload.archive === true && isSafeText(payload.requestId, 128))) &&
        isSafeFilename(payload.filename) &&
        (payload.mimeType === undefined ||
          (typeof payload.mimeType === 'string' &&
            /^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(payload.mimeType) &&
            payload.mimeType.length <= 128)) &&
        (payload.requestId === undefined || isSafeText(payload.requestId, 128))
      );
    }
    case 'PREPARE_FIREFOX_ZIP_REQUEST':
      return Object.keys(message.payload).length === 0;
    case 'DOWNLOAD_FIREFOX_ZIP_REQUEST': {
      const payload = message.payload;
      return (
        payload.blob instanceof Blob &&
        payload.blob.type === 'application/zip' &&
        payload.blob.size > 0 &&
        payload.blob.size <= ZIP_MAX_ARCHIVE_BYTES &&
        isSafeFilename(payload.filename) &&
        payload.filename.toLowerCase().endsWith('.zip') &&
        isSafeText(payload.requestId, 128)
      );
    }
    case 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST':
      return (
        isSafeText(message.payload.requestId, 128) &&
        (message.payload.cancelRequested === undefined ||
          typeof message.payload.cancelRequested === 'boolean')
      );
    case 'DOWNLOAD_CANCEL_REQUEST':
      return (
        isSafeText(message.payload.requestId, 128) &&
        (message.payload.url === undefined ||
          (typeof message.payload.url === 'string' && isValidMediaUrl(message.payload.url)))
      );
    case 'DOWNLOAD_ARCHIVE_STATUS_REQUEST':
    case 'DOWNLOAD_BLOB_STATUS_REQUEST':
      return (
        isSafeText(message.payload.requestId, 128) &&
        isPageBlobUrl(message.payload.objectUrl) &&
        ((message.type === 'DOWNLOAD_BLOB_STATUS_REQUEST' &&
          message.payload.archive === undefined) ||
          message.payload.archive === true) &&
        (message.payload.cancelRequested === undefined ||
          typeof message.payload.cancelRequested === 'boolean')
      );
    case 'DOWNLOAD_DIRECT_STATUS_REQUEST':
      return (
        isSafeText(message.payload.requestId, 128) &&
        typeof message.payload.url === 'string' &&
        isValidMediaUrl(message.payload.url) &&
        (message.payload.cancelRequested === undefined ||
          typeof message.payload.cancelRequested === 'boolean')
      );
    case 'SHOW_NOTIFICATION': {
      const payload = message.payload;
      return (
        isSafeText(payload.id, 128) &&
        isSafeText(payload.title) &&
        isSafeText(payload.message, MAX_TEXT_LENGTH, true) &&
        (payload.imageUrl === undefined || isSafeNotificationImage(payload.imageUrl))
      );
    }
    default:
      return false;
  }
}
