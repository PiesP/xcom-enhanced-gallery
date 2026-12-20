// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS, ZIP_MAX_ARCHIVE_BYTES } from '@constants/performance';
import type { StorageAdapter } from '@platform/types';
import { isSafeFilename } from './message-validation';

const DOWNLOAD_TRACKING_STORAGE_KEY = 'xeg.download-tracking.v1';
const TERMINAL_RECEIPT_TTL_MS = 10 * 60_000;
export const DOWNLOAD_UNASSIGNED_TTL_MS = 10 * 60_000;
const MAX_DIRECT_RECORDS = 200;
const MAX_FIREFOX_ZIP_RECEIPTS = 200;

export type DirectTerminalState = 'never-started' | 'complete' | 'interrupted';

type FirefoxZipTerminalState = 'complete' | 'settled';

export interface FirefoxZipTrackingOwner {
  readonly tabId: number;
  readonly frameId: number;
  readonly documentId?: string;
  readonly origin: string;
  readonly objectUrl: string;
  readonly createdAt: number;
  readonly bytes?: number;
}

export interface PersistedDownloadRecord {
  readonly downloadId?: number;
  readonly firefoxZip?: FirefoxZipTrackingOwner;
  readonly requestedFilename?: string;
  readonly cancellationRequested: boolean;
  readonly cancellationRequestedAt?: number;
  readonly route?: 'direct';
  readonly ownerTabId?: number;
  readonly urlHash?: string;
  readonly createdAt?: number;
  readonly terminalState?: DirectTerminalState | FirefoxZipTerminalState;
  readonly terminalAt?: number;
}

type StorageErrorHandler = (operation: 'read' | 'write', error: unknown) => void;

class DownloadTrackingStorageError extends Error {
  readonly operation: 'read' | 'write';

  constructor(operation: 'read' | 'write', cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`Download tracking storage ${operation} failed: ${message}`, { cause });
    this.name = 'DownloadTrackingStorageError';
    this.operation = operation;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseFirefoxZipOwner(value: unknown): FirefoxZipTrackingOwner | undefined {
  if (
    !isRecord(value) ||
    typeof value.tabId !== 'number' ||
    !Number.isSafeInteger(value.tabId) ||
    value.tabId < 0 ||
    typeof value.frameId !== 'number' ||
    !Number.isSafeInteger(value.frameId) ||
    value.frameId < 0 ||
    (value.origin !== 'https://x.com' && value.origin !== 'https://twitter.com') ||
    typeof value.objectUrl !== 'string' ||
    !value.objectUrl.startsWith('blob:moz-extension://') ||
    value.objectUrl.length > 256 ||
    typeof value.createdAt !== 'number' ||
    !Number.isSafeInteger(value.createdAt) ||
    value.createdAt < 0
  ) {
    return undefined;
  }
  const { tabId, frameId, origin, objectUrl, createdAt, bytes } = value;
  return {
    tabId,
    frameId,
    ...(typeof value.documentId === 'string' && value.documentId
      ? { documentId: value.documentId }
      : {}),
    origin,
    objectUrl,
    createdAt,
    ...(typeof bytes === 'number' &&
    Number.isSafeInteger(bytes) &&
    bytes > 0 &&
    bytes <= ZIP_MAX_ARCHIVE_BYTES
      ? { bytes }
      : {}),
  };
}

function parseStoredRecords(
  value: unknown,
  nowMs: number,
  liveDirectAllocations: ReadonlySet<string>
): { records: Map<string, PersistedDownloadRecord>; needsPersistence: boolean } {
  const records = new Map<string, PersistedDownloadRecord>();
  let needsPersistence = false;
  if (!isRecord(value)) {
    return { records, needsPersistence };
  }

  for (const [requestId, rawRecord] of Object.entries(value)) {
    if (!requestId || !isRecord(rawRecord)) {
      continue;
    }
    if (typeof rawRecord.cancellationRequested !== 'boolean') {
      continue;
    }

    const downloadId = rawRecord.downloadId;
    if (
      downloadId !== undefined &&
      (typeof downloadId !== 'number' || !Number.isInteger(downloadId) || downloadId < 0)
    ) {
      continue;
    }

    const route = rawRecord.route;
    if (route !== undefined && route !== 'direct') {
      continue;
    }
    if (route === 'direct') {
      if (
        typeof rawRecord.ownerTabId !== 'number' ||
        !Number.isSafeInteger(rawRecord.ownerTabId) ||
        rawRecord.ownerTabId < 0 ||
        typeof rawRecord.urlHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(rawRecord.urlHash) ||
        typeof rawRecord.createdAt !== 'number' ||
        !Number.isSafeInteger(rawRecord.createdAt) ||
        rawRecord.createdAt < 0
      ) {
        needsPersistence = true;
        continue;
      }
      const terminalState = rawRecord.terminalState;
      const terminalAt = rawRecord.terminalAt;
      if (
        (terminalState !== undefined &&
          terminalState !== 'never-started' &&
          terminalState !== 'complete' &&
          terminalState !== 'interrupted') ||
        (terminalState !== undefined &&
          (typeof terminalAt !== 'number' ||
            !Number.isSafeInteger(terminalAt) ||
            terminalAt < 0)) ||
        (terminalState === undefined && terminalAt !== undefined)
      ) {
        needsPersistence = true;
        continue;
      }
      const referenceTime =
        terminalState === undefined ? (rawRecord.createdAt as number) : (terminalAt as number);
      const age = Math.max(0, nowMs - referenceTime);
      if (
        (terminalState !== undefined && age >= TERMINAL_RECEIPT_TTL_MS) ||
        (terminalState === undefined &&
          downloadId === undefined &&
          age >= DOWNLOAD_UNASSIGNED_TTL_MS &&
          !liveDirectAllocations.has(requestId))
      ) {
        needsPersistence = true;
        continue;
      }
    }

    const firefoxZip = parseFirefoxZipOwner(rawRecord.firefoxZip);
    if (rawRecord.firefoxZip !== undefined && (!firefoxZip || route !== undefined)) {
      needsPersistence = true;
      continue;
    }
    const firefoxTerminalAt =
      firefoxZip &&
      downloadId !== undefined &&
      (rawRecord.terminalState === 'complete' || rawRecord.terminalState === 'settled') &&
      typeof rawRecord.terminalAt === 'number' &&
      Number.isSafeInteger(rawRecord.terminalAt) &&
      rawRecord.terminalAt >= 0
        ? rawRecord.terminalAt
        : undefined;
    if (firefoxTerminalAt !== undefined && nowMs - firefoxTerminalAt >= TERMINAL_RECEIPT_TTL_MS) {
      needsPersistence = true;
      continue;
    }

    const rawCancellationRequestedAt = rawRecord.cancellationRequestedAt;
    const hasValidCancellationRequestedAt =
      rawCancellationRequestedAt === undefined ||
      (typeof rawCancellationRequestedAt === 'number' &&
        Number.isInteger(rawCancellationRequestedAt) &&
        rawCancellationRequestedAt >= 0);
    if (!hasValidCancellationRequestedAt) {
      needsPersistence = true;
      if (downloadId === undefined && rawRecord.cancellationRequested && !firefoxZip) {
        continue;
      }
    }

    let cancellationRequestedAt = hasValidCancellationRequestedAt
      ? rawCancellationRequestedAt
      : undefined;
    if (rawRecord.cancellationRequested && downloadId === undefined && route !== 'direct') {
      if (cancellationRequestedAt === undefined) {
        // Records written before the timestamp field existed get one bounded
        // grace period, then are normalized on the next successful write.
        cancellationRequestedAt = nowMs;
        needsPersistence = true;
      } else if (
        !firefoxZip &&
        nowMs - cancellationRequestedAt >= DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS
      ) {
        needsPersistence = true;
        continue;
      }
    } else if (!rawRecord.cancellationRequested && rawCancellationRequestedAt !== undefined) {
      needsPersistence = true;
      cancellationRequestedAt = undefined;
    }

    records.set(requestId, {
      ...(typeof downloadId === 'number' ? { downloadId } : {}),
      ...(firefoxZip ? { firefoxZip } : {}),
      ...(firefoxTerminalAt === undefined
        ? {}
        : {
            terminalState: rawRecord.terminalState as FirefoxZipTerminalState,
            terminalAt: firefoxTerminalAt,
          }),
      ...(route === 'direct' &&
      typeof downloadId === 'number' &&
      isSafeFilename(rawRecord.requestedFilename)
        ? { requestedFilename: rawRecord.requestedFilename }
        : {}),
      cancellationRequested: rawRecord.cancellationRequested,
      ...(cancellationRequestedAt === undefined ? {} : { cancellationRequestedAt }),
      ...(route === 'direct'
        ? {
            route,
            ownerTabId: rawRecord.ownerTabId as number,
            urlHash: rawRecord.urlHash as string,
            createdAt: rawRecord.createdAt as number,
            ...(rawRecord.terminalState === undefined
              ? {}
              : {
                  terminalState: rawRecord.terminalState as DirectTerminalState,
                  terminalAt: rawRecord.terminalAt as number,
                }),
          }
        : {}),
    });
  }

  return { records, needsPersistence };
}

function isExpiredPreIdCancellation(record: PersistedDownloadRecord, nowMs: number): boolean {
  return (
    record.route !== 'direct' &&
    !record.firefoxZip &&
    record.downloadId === undefined &&
    record.cancellationRequested &&
    record.cancellationRequestedAt !== undefined &&
    nowMs - record.cancellationRequestedAt >= DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS
  );
}

/**
 * Persists download bindings, optional sender ownership, and terminal receipts.
 * Native observers are recreated from these records when the background starts.
 */
export class DownloadTrackingStore {
  private readonly records = new Map<string, PersistedDownloadRecord>();
  /** A live downloads.download() call may return an ID after the persisted pre-ID TTL. */
  private readonly liveDirectAllocations = new Set<string>();
  private operationQueue: Promise<void> = Promise.resolve();
  private loaded = false;
  private dirty = false;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly onStorageError: StorageErrorHandler = () => undefined,
    private readonly now: () => number = () => Date.now()
  ) {}

  async ready(): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
    });
  }

  async reload(): Promise<ReadonlyArray<readonly [string, PersistedDownloadRecord]>> {
    return this.enqueue(async () => {
      // A failed write leaves the in-memory snapshot newer than storage. Do
      // not replace it with an older read while the state is still dirty.
      if (this.dirty) {
        await this.persist();
        return this.entries();
      }

      await this.loadFromStorage();
      if (this.dirty) {
        await this.persist();
      }
      return this.entries();
    });
  }

  get(requestId: string): PersistedDownloadRecord | undefined {
    const record = this.records.get(requestId);
    if (
      record?.firefoxZip &&
      record.terminalAt !== undefined &&
      this.now() - record.terminalAt >= TERMINAL_RECEIPT_TTL_MS
    ) {
      return undefined;
    }
    return record;
  }

  entries(): ReadonlyArray<readonly [string, PersistedDownloadRecord]> {
    return [...this.records.entries()];
  }

  async registerRequest(requestId: string, firefoxZip?: FirefoxZipTrackingOwner): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (!this.get(requestId)) {
        this.records.set(requestId, {
          cancellationRequested: false,
          ...(firefoxZip ? { firefoxZip } : {}),
        });
        await this.persist();
      }
    });
  }

  async markFirefoxZipComplete(requestId: string, downloadId: number): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        !current?.firefoxZip ||
        current.downloadId !== downloadId ||
        current.terminalState !== undefined
      ) {
        return;
      }
      this.setFirefoxZipTerminal(requestId, current, 'complete');
      await this.persist();
    });
  }

  async registerDirectRequest(
    requestId: string,
    ownerTabId: number,
    urlHash: string
  ): Promise<'new' | 'cancelled' | 'existing' | 'wrong-owner' | 'capacity'> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      this.pruneDirectRecords();
      const current = this.records.get(requestId);
      if (current !== undefined) {
        if (
          current.route !== 'direct' ||
          current.ownerTabId !== ownerTabId ||
          current.urlHash !== urlHash
        ) {
          return 'wrong-owner';
        }
        if (current.terminalState !== undefined || current.downloadId !== undefined) {
          return 'existing';
        }
        return current.cancellationRequested ? 'cancelled' : 'existing';
      }
      const directCount = [...this.records.values()].filter(
        (record) => record.route === 'direct'
      ).length;
      if (directCount >= MAX_DIRECT_RECORDS) {
        return 'capacity';
      }
      this.records.set(requestId, {
        route: 'direct',
        ownerTabId,
        urlHash,
        createdAt: this.now(),
        cancellationRequested: false,
      });
      this.liveDirectAllocations.add(requestId);
      try {
        await this.persist();
      } catch (error: unknown) {
        this.liveDirectAllocations.delete(requestId);
        throw error;
      }
      return 'new';
    });
  }

  finishDirectAllocation(requestId: string): void {
    this.liveDirectAllocations.delete(requestId);
  }

  /** A direct ID must never recreate a missing or differently owned record. */
  async bindDirectDownload(
    requestId: string,
    downloadId: number,
    ownerTabId: number,
    urlHash: string,
    requestedFilename?: string
  ): Promise<boolean | undefined> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        current?.route !== 'direct' ||
        current.ownerTabId !== ownerTabId ||
        current.urlHash !== urlHash ||
        current.terminalState !== undefined ||
        current.downloadId !== undefined
      ) {
        return undefined;
      }
      const updated = {
        ...current,
        downloadId,
        ...(isSafeFilename(requestedFilename) ? { requestedFilename } : {}),
      };
      this.records.set(requestId, updated);
      await this.persist();
      return current.cancellationRequested;
    });
  }

  async requestDirectCancellation(
    requestId: string,
    ownerTabId: number,
    urlHash: string
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      this.pruneDirectRecords();
      const current = this.records.get(requestId);
      if (
        current !== undefined &&
        (current.route !== 'direct' ||
          current.ownerTabId !== ownerTabId ||
          current.urlHash !== urlHash)
      ) {
        return false;
      }
      if (current?.terminalState !== undefined) {
        return true;
      }
      if (current === undefined) {
        const directCount = [...this.records.values()].filter(
          (record) => record.route === 'direct'
        ).length;
        if (directCount >= MAX_DIRECT_RECORDS) {
          return false;
        }
      }
      this.records.set(requestId, {
        ...current,
        route: 'direct',
        ownerTabId,
        urlHash,
        createdAt: current?.createdAt ?? this.now(),
        cancellationRequested: true,
        cancellationRequestedAt: current?.cancellationRequestedAt ?? this.now(),
      });
      await this.persist();
      return true;
    });
  }

  async markDirectTerminal(requestId: string, terminalState: DirectTerminalState): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (current?.route !== 'direct' || current.terminalState !== undefined) {
        return;
      }
      this.records.set(requestId, { ...current, terminalState, terminalAt: this.now() });
      await this.persist();
    });
  }

  async bindDownload(requestId: string, downloadId: number): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      const cancellationRequested =
        current?.cancellationRequested === true && !isExpiredPreIdCancellation(current, this.now());
      const { cancellationRequestedAt: priorCancellationAt, ...retained } = current ?? {};
      this.records.set(requestId, {
        ...retained,
        downloadId,
        cancellationRequested,
        ...(cancellationRequested && priorCancellationAt !== undefined
          ? { cancellationRequestedAt: priorCancellationAt }
          : {}),
      });
      await this.persist();
      return cancellationRequested;
    });
  }

  async requestCancellation(
    requestId: string,
    expectedFirefoxOwner?: FirefoxZipTrackingOwner
  ): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        expectedFirefoxOwner &&
        (current?.firefoxZip !== expectedFirefoxOwner ||
          current.terminalState !== undefined ||
          (current.cancellationRequested && current.cancellationRequestedAt !== undefined))
      ) {
        return;
      }
      const cancellationRequestedAt =
        current?.cancellationRequested === true &&
        current.cancellationRequestedAt !== undefined &&
        !isExpiredPreIdCancellation(current, this.now())
          ? current.cancellationRequestedAt
          : this.now();
      this.records.set(requestId, {
        ...current,
        ...(current?.downloadId === undefined ? {} : { downloadId: current.downloadId }),
        cancellationRequested: true,
        cancellationRequestedAt,
      });
      await this.persist();
    });
  }

  async finishBlobWithoutCompletion(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (!current || current.terminalState !== undefined) {
        return;
      }
      if (current.firefoxZip && current.downloadId !== undefined) {
        this.setFirefoxZipTerminal(requestId, current, 'settled');
      } else {
        this.records.delete(requestId);
      }
      await this.persist();
    });
  }

  async remove(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.records.delete(requestId)) {
        await this.persist();
      }
    });
  }

  private setFirefoxZipTerminal(
    requestId: string,
    current: PersistedDownloadRecord,
    terminalState: FirefoxZipTerminalState
  ): void {
    const now = this.now();
    const receipts = [...this.records].filter(
      ([, record]) => record.firefoxZip && record.terminalAt !== undefined
    );
    receipts.sort(([, left], [, right]) => (left.terminalAt ?? 0) - (right.terminalAt ?? 0));
    for (const [index, [id, record]] of receipts.entries()) {
      if (
        index <= receipts.length - MAX_FIREFOX_ZIP_RECEIPTS ||
        now - (record.terminalAt ?? now) >= TERMINAL_RECEIPT_TTL_MS
      ) {
        this.records.delete(id);
      }
    }
    this.records.set(requestId, { ...current, terminalState, terminalAt: now });
  }

  private pruneDirectRecords(): void {
    const now = this.now();
    for (const [requestId, record] of this.records) {
      if (record.route !== 'direct') {
        continue;
      }
      const expiredTerminal =
        record.terminalAt !== undefined && now - record.terminalAt >= TERMINAL_RECEIPT_TTL_MS;
      const expiredUnassigned =
        record.terminalAt === undefined &&
        record.downloadId === undefined &&
        record.createdAt !== undefined &&
        now - record.createdAt >= DOWNLOAD_UNASSIGNED_TTL_MS;
      if ((expiredTerminal || expiredUnassigned) && !this.liveDirectAllocations.has(requestId)) {
        this.records.delete(requestId);
      }
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.loadFromStorage();
    }
    if (this.dirty) {
      await this.persist();
    }
  }

  private async loadFromStorage(): Promise<void> {
    try {
      const stored = await this.storage.get<unknown>(DOWNLOAD_TRACKING_STORAGE_KEY);
      const parsed = parseStoredRecords(stored, this.now(), this.liveDirectAllocations);
      this.records.clear();
      for (const [requestId, record] of parsed.records) {
        this.records.set(requestId, record);
      }
      this.loaded = true;
      this.dirty = parsed.needsPersistence;
    } catch (error: unknown) {
      this.reportStorageError('read', error);
      throw new DownloadTrackingStorageError('read', error);
    }
  }

  private async persist(): Promise<void> {
    const snapshot = Object.fromEntries(this.records.entries());
    this.dirty = true;
    try {
      await this.storage.set(DOWNLOAD_TRACKING_STORAGE_KEY, snapshot);
      this.dirty = false;
    } catch (error: unknown) {
      this.reportStorageError('write', error);
      throw new DownloadTrackingStorageError('write', error);
    }
  }

  private reportStorageError(operation: 'read' | 'write', error: unknown): void {
    try {
      this.onStorageError(operation, error);
    } catch {
      // Storage diagnostics must not replace the original persistence error.
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}
