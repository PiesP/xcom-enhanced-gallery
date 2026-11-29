// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview Download planning utilities (functional core)
 * @description Pure functions that convert inputs (media, options, capabilities)
 *              into executable download plans.
 */

import {
  finalizeFilename,
  generateZipFilename,
  planMediaFilename,
} from '@shared/core/filename/filename-utils';
import type { OwnedBlob } from '@shared/services/download/live-byte-budget';
import {
  getZipInputKind,
  type MediaBlobProvider,
  type ZipInputKind,
} from '@shared/services/download/types';
import type { MediaInfo } from '@shared/types/media.types';
import { getMediaDownloadUrl } from '@shared/utils/media/media-source';

export interface PlannedZipItem {
  readonly url: string;
  readonly desiredName: string;
  readonly identitySuffix: string;
  readonly inputKind: ZipInputKind;
  readonly nativeBlobProvider?: true;
  readonly sourceUnavailable?: boolean;
  readonly expectedSizeBytes?: number | undefined;
  readonly blob?: OwnedBlob | Promise<OwnedBlob> | undefined;
  readonly getBlob?:
    | ((signal?: AbortSignal, maxResponseBytes?: number) => Promise<OwnedBlob | null> | null)
    | undefined;
}

interface BulkDownloadPlanningInput {
  readonly mediaItems: readonly MediaInfo[];
  readonly cachedBlobs?: Map<string, OwnedBlob | Promise<OwnedBlob>> | undefined;
  readonly mediaBlobProvider?: MediaBlobProvider | undefined;
  readonly zipFilename?: string | undefined;
  readonly nowMs?: number | undefined;
}

interface BulkDownloadPlan {
  readonly items: readonly PlannedZipItem[];
  readonly zipFilename: string;
}

/** Helper to generate filename with optional time source */
function generateDesiredName(
  media: MediaInfo,
  nowMs?: number
): ReturnType<typeof planMediaFilename> {
  return nowMs === undefined ? planMediaFilename(media) : planMediaFilename(media, { nowMs });
}

/** Helper to generate ZIP filename with optional time source */
function generateZipName(items: readonly MediaInfo[], nowMs?: number): string {
  return nowMs === undefined ? generateZipFilename(items) : generateZipFilename(items, { nowMs });
}

/**
 * Plan the ZIP download: resolve desired names and associate optional cached blobs.
 * @param input - Configuration for bulk download planning
 * @returns Plan containing items with URLs, filenames, and optional blobs, plus ZIP filename
 */
export function planBulkDownload(input: BulkDownloadPlanningInput): BulkDownloadPlan {
  const items: PlannedZipItem[] = input.mediaItems.map((media) => {
    const name = generateDesiredName(media, input.nowMs);
    const url = getMediaDownloadUrl(media);
    const blob = input.cachedBlobs?.get(url);
    const provider = input.mediaBlobProvider;
    const getBlob =
      !blob && provider && (provider.supports?.(media) ?? true)
        ? (signal?: AbortSignal, maxResponseBytes?: number) =>
            maxResponseBytes === undefined
              ? provider(media, signal)
              : provider(media, signal, maxResponseBytes)
        : undefined;
    return {
      url,
      desiredName: name.filename,
      identitySuffix: name.identitySuffix,
      inputKind: getZipInputKind({ blob, getBlob }),
      ...(getBlob && provider?.nativeBlob === true ? { nativeBlobProvider: true } : {}),
      ...(media.downloadSource?.quality === 'unverified-original'
        ? { sourceUnavailable: true }
        : {}),
      expectedSizeBytes: media.fileSize,
      blob,
      getBlob,
    };
  });

  const zipFilename =
    input.zipFilename === undefined
      ? generateZipName(input.mediaItems, input.nowMs)
      : finalizeFilename(input.zipFilename, { preserveTailUnits: 32 });

  return { items, zipFilename };
}
