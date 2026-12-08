// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { DOWNLOAD_TIMEOUT_MS } from '@constants/performance';
import type { ChromeDownloadDelta, ChromeDownloadsModule } from '@platform/chrome.d.ts';

type DownloadCompletionSource = Pick<ChromeDownloadsModule, 'onChanged' | 'search'>;

function readState(value: ChromeDownloadDelta['state'] | string | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.current;
}

function readError(value: ChromeDownloadDelta['error'] | string | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.current;
}

/**
 * Wait for a download to complete, including downloads that finished before
 * the onChanged listener was attached.
 */
export function waitForDownloadComplete(
  downloads: DownloadCompletionSource,
  downloadId: number,
  expectedUrl?: string
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      downloads.onChanged.removeListener(listener);
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };

    const complete = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };

    const interrupt = (error?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(`Download interrupted: ${error ?? 'unknown'}`));
    };

    const inspectState = (state: string | undefined, error?: string): void => {
      if (state === 'complete') {
        complete();
      } else if (state === 'interrupted') {
        interrupt(error);
      }
    };

    const inspectCurrent = (): void => {
      void downloads.search({ id: downloadId }).then(
        ([item]) => {
          if (
            !settled &&
            item?.id === downloadId &&
            (expectedUrl === undefined || item.url === expectedUrl)
          ) {
            inspectState(item.state, item.error);
          }
        },
        (error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          const message = error instanceof Error ? error.message : String(error);
          reject(new Error(`Failed to inspect download ${downloadId}: ${message}`));
        }
      );
    };

    const listener = (delta: ChromeDownloadDelta): void => {
      if (delta.id !== downloadId) {
        return;
      }
      const state = readState(delta.state);
      if (expectedUrl !== undefined && (state === 'complete' || state === 'interrupted')) {
        // A terminal delta identifies only a numeric ID. Read the current native item.
        inspectCurrent();
      } else if (expectedUrl === undefined) {
        inspectState(state, readError(delta.error));
      }
    };

    downloads.onChanged.addListener(listener);
    inspectCurrent(); // The native item may already have settled before listener registration.

    timerId = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const timeoutError = new Error(`Download timed out after 5 minutes (id: ${downloadId})`);
      timeoutError.name = 'DownloadTimeoutError';
      reject(timeoutError);
    }, DOWNLOAD_TIMEOUT_MS);
  });
}
