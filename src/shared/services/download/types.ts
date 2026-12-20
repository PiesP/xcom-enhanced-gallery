// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Shared download type definitions.
 */

import type { ErrorCode, MediaInfo } from '@shared/types/media.types';
import { computePercentage } from '@shared/utils/math/percentage';
import type { LiveByteBudget, OwnedBlob } from './live-byte-budget';

export interface OrchestratorItem {
  readonly url: string;
  readonly desiredName: string;
  /** Generator-owned post/attachment suffix retained when ZIP names collide. */
  readonly identitySuffix?: string;
  readonly inputKind?: ZipInputKind;
  readonly nativeBlobProvider?: true;
  readonly sourceUnavailable?: boolean;
  readonly expectedSizeBytes?: number | undefined;
  readonly blob?: OwnedBlob | Promise<OwnedBlob> | undefined;
  readonly getBlob?:
    | ((signal?: AbortSignal, maxResponseBytes?: number) => Promise<OwnedBlob | null> | null)
    | undefined;
}

export type ZipInputKind = 'direct-url' | 'blob-provider' | 'owned-blob';

export type MediaBlobProvider = ((
  media: MediaInfo,
  signal?: AbortSignal,
  maxResponseBytes?: number
) => Promise<OwnedBlob | null> | null) & {
  /** Pure capability check; no fetch or Blob creation during planning. */
  readonly supports?: (media: MediaInfo) => boolean;
  /** Non-null responses always use native Blob bytes with no custom read methods. */
  readonly nativeBlob?: boolean;
};

/** Infer actual input fields; callers cannot undercharge a Blob using a label. */
export function getZipInputKind(item: Pick<OrchestratorItem, 'blob' | 'getBlob'>): ZipInputKind {
  return item.blob ? 'owned-blob' : item.getBlob ? 'blob-provider' : 'direct-url';
}

export interface DownloadProgress {
  phase: string;
  current: number;
  total: number;
  percentage: number;
  filename?: string;
}

export type DownloadProgressCallback = (progress: DownloadProgress) => void;

export interface DownloadOptions {
  /** The gallery already probed deferred DOM originals for this operation. */
  domOriginalsResolved?: boolean;
  /** Names already saved in an earlier ZIP; reserve their stems during failed-only recovery. */
  reservedZipFilenames?: readonly string[];
  /** Failed-only retry names that must retain their prior assignment. */
  fixedZipFilenames?: readonly (string | undefined)[];
  /** Shared binary ownership ledger; injectable for bounded acceptance fixtures. */
  liveBudget?: LiveByteBudget;
  concurrency?: number;
  retries?: number;
  signal?: AbortSignal;
  onProgress?: DownloadProgressCallback;
  zipFilename?: string;
  blob?: Blob;
  cachedBlobs?: Map<string, OwnedBlob | Promise<OwnedBlob>>;
  mediaBlobProvider?: MediaBlobProvider;
  /** Whole-file byte budget for workers waiting on ZIP serialization. */
  maxBufferedBytes?: number;
  /** Maximum accepted size for one ZIP entry. */
  maxEntryBytes?: number;
  /** Maximum serialized ZIP bytes, including stored-entry and directory overhead. */
  maxArchiveBytes?: number;
  /** Optional diagnostics hook used to expose retained whole-file bytes. */
  onBufferUsage?: (bufferedBytes: number) => void;
  /** Bounded per-entry diagnostics for controlled admission measurements. */
  onEntryAdmission?: (entry: {
    readonly index: number;
    readonly inputKind: ZipInputKind;
    readonly maxResponseBytes: number;
    readonly knownSize?: number;
  }) => void;
}

export interface SingleDownloadResult {
  success: boolean;
  /** Legacy field: the requested name, never a claim about the saved file. */
  filename?: string;
  /** Native URL download metadata, available only when its adapter reports it. */
  requestedFilename?: string;
  observedFilename?: string;
  filenameConforms?: boolean;
  error?: string;
  code?: ErrorCode;
}

/** The assigned name and original selection position survive a partial ZIP. */
export interface ZipFailedEntry {
  readonly index: number;
  readonly url: string;
  readonly filename: string;
  readonly error: string;
}

export interface ZipResult {
  filesSuccessful: number;
  /** Exact committed names, populated only after each successful ZIP entry commit. */
  successfulFilenames: readonly string[];
  failures: Array<{ url: string; error: string }>;
  failedEntries: readonly ZipFailedEntry[];
  /** Parts ready for `new Blob(parts, {type:'application/zip'})` — no monolithic copy */
  zipData: BlobPart[];
  resourceLimitExceeded: boolean;
  sourceUnavailable?: boolean;
  /** HTTP status codes returned by media source requests that failed. */
  sourceFetchStatuses?: readonly number[];
  /** Uses copy capacity already reserved before entries were read. Transfers ownership. */
  createBlob(): OwnedBlob;
  /** Drop parts and return reservations when no Blob was handed to a download. */
  dispose(): void;
}

export interface BulkDownloadResult {
  success: boolean;
  status: 'success' | 'partial' | 'error' | 'unconfirmed';
  /** Resolves once the native owner supplies a terminal receipt, without retrying. */
  confirmation?: Promise<BulkDownloadResult>;
  filesProcessed: number;
  filesSuccessful: number;
  /** Explicit proof from the producer that no native save was attempted. Absence is unknown. */
  saveAttempted?: false;
  filename?: string;
  error?: string;
  failures?: Array<{ url: string; error: string }>;
  failedEntries?: readonly ZipFailedEntry[];
  /** Names in a ZIP that the download adapter accepted, never just planned names. */
  successfulFilenames?: readonly string[];
  code: ErrorCode;
  /** Retain this cause even when resource rejection takes code precedence. */
  sourceUnavailable?: boolean;
  /** HTTP status codes returned by media source requests that failed. */
  sourceFetchStatuses?: readonly number[];
}

export function reportProgress(
  onProgress: DownloadOptions['onProgress'] | undefined,
  payload: Omit<DownloadProgress, 'percentage'> & { percentage?: number }
): void {
  if (!onProgress) {
    return;
  }
  const percentage = payload.percentage ?? computePercentage(payload.current, payload.total);
  onProgress({ ...payload, percentage });
}
