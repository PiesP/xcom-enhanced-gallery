// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/** @fileoverview Unified download service: single + bulk (ZIP) via GM_download. */

import { mergeAbortSignalsWithCleanup } from '@piesp/browser-core/error';
import { schedulerYield } from '@piesp/browser-core/util';
import { getDownloadAdapter } from '@platform/index';
import { planBulkDownload } from '@shared/core/download/download-plan';
import {
  appendFilenameSuffix,
  finalizeFilename,
  getFilenameStemKey,
} from '@shared/core/filename/filename-utils';
import { normalizeErrorMessage } from '@shared/error/app-error-reporter';
import {
  ARCHIVE_RECONCILING,
  ArchiveConfirmationPending,
  type ArchiveTerminal,
} from '@shared/error/archive-confirmation';
import { getUserCancelledAbortErrorFromSignal, isAbortError } from '@shared/error/cancellation';
import { DownloadSourceUnavailableError } from '@shared/error/download-source-unavailable-error';
import { downloadSingleFile, raceWithAbort } from '@shared/services/download/single-download';
import {
  getDomImageOriginalProbeUrl,
  resolveDomImagesForDownload,
} from '@shared/services/media-extraction/extractors/dom-image-original';
import type {
  BulkDownloadResult,
  DownloadOptions,
  OrchestratorItem,
  SingleDownloadResult,
} from '@shared/services/download/types';
import { downloadAsZip } from '@shared/services/download/zip-download';
import { createSingleton } from '@shared/services/singleton-base';
import type { MediaInfo } from '@shared/types/media.types';
import { ErrorCode } from '@shared/types/media.types';
import { DownloadResourceLimitError, type OwnedBlob } from './live-byte-budget';
import { getMediaDownloadUrl } from '@shared/utils/media/media-source';

export type FailedEntryRecovery =
  | {
      readonly index: number;
      readonly media: MediaInfo;
      readonly url: string;
      readonly filename: string;
      readonly unresolvedOriginal?: false;
    }
  | {
      readonly index: number;
      readonly media: MediaInfo;
      /** A source decision is still pending; no filename is frozen yet. */
      readonly unresolvedOriginal: true;
      readonly url?: never;
      readonly filename?: never;
    };

/** Preserve the first archive and label a second, failed-only ZIP clearly. */
function supplementaryFilename(original: string, attempt: number): string {
  const archive = original.toLowerCase().endsWith('.zip')
    ? finalizeFilename(original)
    : finalizeFilename(original, { extension: 'zip' });
  return appendFilenameSuffix(archive, `-missing${attempt > 1 ? `-${attempt}` : ''}`);
}

/**
 * Create a standardized error response for bulk download operations.
 * Provides a consistent error shape across all failure paths.
 */
function createErrorResponse(
  error: string,
  code: ErrorCode,
  filesProcessed: number,
  options?: {
    filesSuccessful?: number;
    failures?: BulkDownloadResult['failures'];
    failedEntries?: BulkDownloadResult['failedEntries'];
    sourceUnavailable?: boolean;
    sourceFetchStatuses?: BulkDownloadResult['sourceFetchStatuses'];
    saveAttempted?: false;
  }
): BulkDownloadResult {
  return {
    success: false,
    status: 'error',
    filesProcessed,
    filesSuccessful: options?.filesSuccessful ?? 0,
    ...(options?.saveAttempted === false ? { saveAttempted: false } : {}),
    error,
    ...(options?.failures ? { failures: options.failures } : {}),
    ...(options?.failedEntries ? { failedEntries: options.failedEntries } : {}),
    ...(options?.sourceUnavailable ? { sourceUnavailable: true } : {}),
    ...(options?.sourceFetchStatuses?.length
      ? { sourceFetchStatuses: options.sourceFetchStatuses }
      : {}),
    code,
  };
}

// The observer may outlive the gallery. Keep only result metadata here,
// never the ZIP builder, Blob, media providers or caller options.
function confirmArchive(
  terminal: Promise<ArchiveTerminal>,
  accepted: BulkDownloadResult,
  failure: BulkDownloadResult
): Promise<BulkDownloadResult> {
  return terminal.then((status) => {
    if (status === 'complete') {
      return accepted;
    }
    if (status === 'cancelled') {
      return { ...failure, code: ErrorCode.CANCELLED, error: 'Download cancelled' };
    }
    return {
      ...failure,
      error:
        status === 'never-started'
          ? 'Browser rejected the archive download'
          : 'Browser archive download was interrupted',
    };
  });
}

export class DownloadOrchestrator {
  private _initialized = false;
  private abortController = new AbortController();

  /** Initialize service (idempotent) */
  public initialize(): void {
    // Always recreate AbortController on initialize() so that a stale
    // reference that was previously destroyed (which aborts the controller)
    // gets a fresh, non-aborted signal. This also handles the case where
    // getInstance() creates a new instance after destroy() while old
    // references still hold the aborted version.
    this.abortController = new AbortController();
    this._initialized = true;
  }

  /** Destroy service (idempotent) — aborts all in-progress downloads */
  public destroy(): void {
    this.abortController.abort();
    this._initialized = false;
  }

  public isInitialized(): boolean {
    return this._initialized;
  }

  /**
   * The AbortSignal for all downloads managed by this orchestrator.
   * Destroyed via abort() when destroy() is called.
   */
  public get signal(): AbortSignal {
    return this.abortController.signal;
  }

  /**
   * Download a single media file
   *
   * @param media - Media info containing URL and metadata
   * @param options - Download options (signal, progress callback)
   * @returns Download result with success status
   */
  public async downloadSingle(
    media: MediaInfo,
    options: DownloadOptions = {}
  ): Promise<SingleDownloadResult> {
    const { signal: mergedSignal, cleanup } = this.mergeSignal(options.signal);
    try {
      return await downloadSingleFile(media, { ...options, signal: mergedSignal });
    } finally {
      cleanup();
    }
  }

  /**
   * Download multiple media files as a ZIP archive
   *
   * @param mediaItems - Array of media items to download
   * @param options - Download options including optional zipFilename
   * @returns Bulk download result with per-file status
   */
  public downloadBulk(
    mediaItems: MediaInfo[],
    options: DownloadOptions = {}
  ): Promise<BulkDownloadResult> {
    return this.downloadArchive(mediaItems, options, 'selection');
  }

  private async downloadArchive(
    mediaItems: MediaInfo[],
    options: DownloadOptions,
    operation: 'selection' | 'supplementary'
  ): Promise<BulkDownloadResult> {
    // Native reconciliation can keep observing Stop after the UI wait returns.
    const mergedSignal = options.signal
      ? AbortSignal.any([this.signal, options.signal])
      : this.signal;

    if (mergedSignal.aborted) {
      const abortError = getUserCancelledAbortErrorFromSignal(mergedSignal);
      return createErrorResponse(normalizeErrorMessage(abortError), ErrorCode.CANCELLED, 0);
    }

    if (mediaItems.length === 0) {
      return createErrorResponse('No media to download', ErrorCode.EMPTY_INPUT, 0);
    }

    // Yield before CPU-intensive plan computation
    await schedulerYield();

    // Use the ordered source selection across retries, even when its fallback
    // display name changes. Keep failed-only jobs separate from full selection jobs.
    const archiveOperationKey = JSON.stringify([
      operation,
      mediaItems.map((media) => [
        media.tweetId,
        media.quotedTweetId,
        media.attachmentOrdinal,
        media.attachmentSourceKey,
        media.id,
        media.type,
        media.url,
      ]),
    ]);

    const adapter = getDownloadAdapter();
    if (!adapter) {
      return createErrorResponse('No download method', ErrorCode.ALL_FAILED, mediaItems.length);
    }

    // Starting a retry while its previous Blob is still charged can truncate entry admission.
    const retirement = adapter.archiveAdmission?.(archiveOperationKey);
    if (retirement === 'pending') {
      return {
        ...createErrorResponse(ARCHIVE_RECONCILING, ErrorCode.ARCHIVE_UNCONFIRMED, 0, {
          saveAttempted: false,
        }),
        status: 'unconfirmed',
      };
    }
    if (retirement) {
      await raceWithAbort(retirement, mergedSignal, () => undefined);
      if (mergedSignal.aborted) {
        const abortError = getUserCancelledAbortErrorFromSignal(mergedSignal);
        return createErrorResponse(normalizeErrorMessage(abortError), ErrorCode.CANCELLED, 0);
      }
    }

    const resolvedMediaItems = options.domOriginalsResolved
      ? mediaItems
      : await resolveDomImagesForDownload(mediaItems, mergedSignal);
    if (mergedSignal.aborted) {
      const abortError = getUserCancelledAbortErrorFromSignal(mergedSignal);
      return createErrorResponse(normalizeErrorMessage(abortError), ErrorCode.CANCELLED, 0);
    }
    const plan = planBulkDownload({
      mediaItems: resolvedMediaItems,
      cachedBlobs: options.cachedBlobs,
      mediaBlobProvider: options.mediaBlobProvider,
      zipFilename: options.zipFilename,
      nowMs: Date.now(),
    });

    const items: readonly OrchestratorItem[] = plan.items;

    try {
      const result = await downloadAsZip(items, { ...options, signal: mergedSignal });

      try {
        if (result.filesSuccessful === 0) {
          return createErrorResponse(
            result.resourceLimitExceeded
              ? new DownloadResourceLimitError().message
              : result.sourceUnavailable
                ? new DownloadSourceUnavailableError().message
                : 'No files downloaded',
            result.resourceLimitExceeded
              ? ErrorCode.RESOURCE_LIMIT
              : result.sourceUnavailable
                ? ErrorCode.SOURCE_UNAVAILABLE
                : ErrorCode.ALL_FAILED,
            items.length,
            {
              saveAttempted: false,
              failures: result.failures,
              failedEntries: result.failedEntries,
              ...(result.sourceUnavailable ? { sourceUnavailable: true } : {}),
              sourceFetchStatuses: result.sourceFetchStatuses,
            }
          );
        }

        const zipBlob = result.createBlob();
        const filename = plan.zipFilename;

        // Save ZIP using the download adapter
        const saveResult = await this.saveWithDownloadAdapter(
          zipBlob,
          filename,
          mergedSignal,
          archiveOperationKey
        );

        const accepted: BulkDownloadResult = {
          success: true,
          status: result.filesSuccessful === items.length ? 'success' : 'partial',
          filesProcessed: items.length,
          filesSuccessful: result.filesSuccessful,
          successfulFilenames: result.successfulFilenames,
          filename,
          failures: result.failures,
          failedEntries: result.failedEntries,
          ...(result.sourceUnavailable ? { sourceUnavailable: true } : {}),
          ...(result.sourceFetchStatuses?.length
            ? { sourceFetchStatuses: result.sourceFetchStatuses }
            : {}),
          code: result.resourceLimitExceeded
            ? ErrorCode.RESOURCE_LIMIT
            : result.sourceUnavailable
              ? ErrorCode.SOURCE_UNAVAILABLE
              : ErrorCode.NONE,
        };
        if (saveResult.success) {
          return accepted;
        }

        const cancelled = mergedSignal.aborted;
        const failure = createErrorResponse(
          cancelled
            ? normalizeErrorMessage(getUserCancelledAbortErrorFromSignal(mergedSignal))
            : saveResult.error || 'Failed to save ZIP file',
          cancelled ? ErrorCode.CANCELLED : ErrorCode.ALL_FAILED,
          items.length,
          {
            filesSuccessful: result.filesSuccessful,
            failures: result.failures,
            failedEntries: result.failedEntries,
            sourceFetchStatuses: result.sourceFetchStatuses,
          }
        );
        if (!saveResult.terminal || cancelled) {
          return failure;
        }
        return {
          ...failure,
          status: 'unconfirmed',
          code: ErrorCode.ARCHIVE_UNCONFIRMED,
          confirmation: confirmArchive(saveResult.terminal, accepted, failure),
        };
      } finally {
        result.dispose();
      }
    } catch (error) {
      if (isAbortError(error)) {
        return createErrorResponse(normalizeErrorMessage(error), ErrorCode.CANCELLED, items.length);
      }

      return createErrorResponse(
        normalizeErrorMessage(error),
        error instanceof DownloadResourceLimitError
          ? ErrorCode.RESOURCE_LIMIT
          : ErrorCode.ALL_FAILED,
        items.length
      );
    }
  }

  /** A user-initiated second archive containing only the prior failed entries. */
  public async downloadFailedEntries(
    entries: readonly FailedEntryRecovery[],
    originalFilename: string,
    attempt: number,
    options: DownloadOptions = {}
  ): Promise<BulkDownloadResult> {
    if (
      entries.length === 0 ||
      !Number.isSafeInteger(attempt) ||
      attempt < 1 ||
      entries.some(
        (entry) =>
          !entry.media.id ||
          (entry.unresolvedOriginal
            ? entry.media.downloadSource?.provenance !== 'dom' ||
              !!entry.media.filename ||
              (entry.media.downloadSource.quality === 'unverified-original'
                ? !getDomImageOriginalProbeUrl(entry.media)
                : entry.media.downloadSource.quality !== 'cdn-original')
            : !entry.filename ||
              entry.media.downloadSource?.quality === 'unverified-original' ||
              getMediaDownloadUrl(entry.media) !== entry.url)
      )
    ) {
      return createErrorResponse('No eligible failed entries to recover', ErrorCode.EMPTY_INPUT, 0);
    }
    const assigned = entries.filter((entry) => !entry.unresolvedOriginal);
    const stems = assigned.map((entry) => getFilenameStemKey(entry.filename));
    const reservedStems = new Set(options.reservedZipFilenames?.map(getFilenameStemKey));
    if (
      assigned.some(
        (entry) => entry.filename !== finalizeFilename(entry.filename, { preserveTailUnits: 32 })
      ) ||
      new Set(stems).size !== assigned.length ||
      stems.some((stem) => reservedStems.has(stem))
    ) {
      return createErrorResponse(
        'Failed entries have conflicting assigned filenames',
        ErrorCode.EMPTY_INPUT,
        0
      );
    }
    return this.downloadArchive(
      entries.map((entry) =>
        entry.unresolvedOriginal ? entry.media : { ...entry.media, filename: entry.filename }
      ),
      {
        ...options,
        fixedZipFilenames: entries.map((entry) =>
          entry.unresolvedOriginal ? undefined : entry.filename
        ),
        zipFilename: supplementaryFilename(originalFilename, attempt),
      },
      'supplementary'
    );
  }

  /**
   * Returns the effective AbortSignal for downloads.
   * Combines the orchestrator's signal with the caller's signal (if any)
   * so that either aborting the orchestrator or the caller's signal cancels
   * the download. Falls back to just the orchestrator's signal when no
   * caller signal is provided.
   *
   * @returns An object with the merged signal and a cleanup function to
   * remove abort listeners from the input signals. Call cleanup() after
   * the download settles to prevent listener accumulation.
   */
  private mergeSignal(callerSignal?: AbortSignal | null): {
    signal: AbortSignal;
    cleanup: () => void;
  } {
    if (!callerSignal) {
      return { signal: this.abortController.signal, cleanup: () => {} };
    }
    return mergeAbortSignalsWithCleanup([this.abortController.signal, callerSignal]);
  }

  /**
   * Save blob using DownloadAdapter (relies to background SW or GM_download)
   * @internal
   */
  private async saveWithDownloadAdapter(
    blob: OwnedBlob,
    filename: string,
    signal: AbortSignal,
    archiveOperationKey: string
  ): Promise<{ success: boolean; error?: string; terminal?: Promise<ArchiveTerminal> }> {
    const adapter = getDownloadAdapter();
    try {
      // A timed-out browser message can outlive a later terminal receipt.
      // Its release callback must not keep the archive payload reachable.
      const { lease } = blob;
      await adapter.downloadBlob(
        blob.value,
        filename,
        signal,
        () => lease.release(),
        archiveOperationKey
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: normalizeErrorMessage(error),
        ...(error instanceof ArchiveConfirmationPending ? { terminal: error.terminal } : {}),
      };
    }
  }
}

const { getInstance: getDownloadOrchestrator, resetForTests: resetDownloadOrchestratorForTests } =
  createSingleton(() => new DownloadOrchestrator());

export { getDownloadOrchestrator, resetDownloadOrchestratorForTests };
