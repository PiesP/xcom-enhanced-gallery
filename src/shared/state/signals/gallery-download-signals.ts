// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Gallery download state management signals.
 *
 * Tracks whether a download operation is in progress to disable
 * UI controls and prevent concurrent downloads. Separated from
 * core gallery signals to keep the main signal file focused on
 * gallery lifecycle.
 */

import { createSignal } from 'solid-js';

export type DownloadStatus = 'idle' | 'working' | 'handedOff' | 'error';
export interface SingleDownloadOutcome {
  readonly observedFilename: string;
  readonly filenameConforms?: boolean;
}
export interface BulkDownloadOutcome {
  /** Media in this attempt. A supplementary ZIP counts only the entries being retried. */
  readonly total: number;
  /** DOM observation cannot establish the post's attachment total. */
  readonly unknownPostTotal?: boolean;
  /** API identified additional entries that are unsupported for saving. */
  readonly knownSubset?: boolean;
  /** Files included in the ZIP accepted by the browser, never merely prepared. */
  readonly included: number;
  readonly omitted: number;
  readonly handedOff: boolean;
  readonly reason:
    | 'none'
    | 'resourceLimit'
    | 'sourceUnavailable'
    | 'sourceFetchFailed'
    | 'zipSaveFailed'
    | 'zipSaveUnconfirmed'
    | 'other';
  readonly sourceUnavailable: boolean;
  readonly sourceFetchStatuses?: readonly number[];
  /** Eligible failures from this attempt; each retry is an explicit action. */
  readonly recoverableCount?: number;
  /** The ZIP contains only missing entries from a preceding attempt. */
  readonly supplementary?: boolean;
}

// Internal signal — exported for use by disposeGallerySignals.
export const [_downloadStatus, _setDownloadStatus] = createSignal<DownloadStatus>('idle');
const [bulkOutcome, setBulkOutcomeSignal] = createSignal<BulkDownloadOutcome | null>(null);
const [singleOutcome, setSingleOutcomeSignal] = createSignal<SingleDownloadOutcome | null>(null);

export const downloadState = {
  get status(): DownloadStatus {
    return _downloadStatus();
  },
  get isProcessing(): boolean {
    return _downloadStatus() === 'working';
  },
  get bulkOutcome(): BulkDownloadOutcome | null {
    return bulkOutcome();
  },
  get singleOutcome(): SingleDownloadOutcome | null {
    return singleOutcome();
  },
};

export function setSingleDownloadOutcome(outcome: SingleDownloadOutcome | null): void {
  setSingleOutcomeSignal(outcome);
}

export function setBulkDownloadOutcome(outcome: BulkDownloadOutcome | null): void {
  setBulkOutcomeSignal(outcome);
}

/**
 * Records only lifecycle states observable at the gallery boundary. "handedOff"
 * means that the download adapter accepted the request; it does not assert
 * that the browser saved the file to disk.
 *
 * @param status - Current observable download lifecycle state
 */
export function setDownloadStatus(status: DownloadStatus): void {
  _setDownloadStatus(status);
}
