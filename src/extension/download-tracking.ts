// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS } from '@constants/performance';
import type { StorageAdapter } from '@platform/types';
import { isSafeFilename } from './message-validation';

const DOWNLOAD_TRACKING_STORAGE_KEY = 'xeg.download-tracking.v1';
const OWNED_TERMINAL_TTL_MS = 10 * 60_000;
const DIRECT_UNASSIGNED_TTL_MS = 10 * 60_000;
export const MAX_RECORDS_PER_OWNED_ROUTE = 200;

export type OwnedDownloadRoute = 'direct' | 'blob';

export type OwnedTerminalState = 'never-started' | 'complete' | 'interrupted' | 'cancelled';

export interface PersistedDownloadRecord {
  readonly downloadId?: number;
  readonly requestedFilename?: string;
  readonly cancellationRequested: boolean;
  readonly cancellationRequestedAt?: number;
  readonly route?: OwnedDownloadRoute;
  readonly ownerTabId?: number;
  readonly urlHash?: string;
  readonly archiveNonce?: string;
  readonly createdAt?: number;
  readonly terminalState?: OwnedTerminalState;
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

function parseStoredRecords(
  value: unknown,
  nowMs: number,
  liveOwnedAllocations: ReadonlySet<string>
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
    if (route !== undefined && route !== 'direct' && route !== 'blob') {
      continue;
    }
    if (route !== undefined) {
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
          terminalState !== 'interrupted' &&
          !(route === 'blob' && terminalState === 'cancelled')) ||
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
        (terminalState !== undefined && age >= OWNED_TERMINAL_TTL_MS) ||
        (terminalState === undefined &&
          route === 'direct' &&
          downloadId === undefined &&
          age >= DIRECT_UNASSIGNED_TTL_MS &&
          !liveOwnedAllocations.has(requestId))
      ) {
        needsPersistence = true;
        continue;
      }
    }

    const rawCancellationRequestedAt = rawRecord.cancellationRequestedAt;
    const hasValidCancellationRequestedAt =
      rawCancellationRequestedAt === undefined ||
      (typeof rawCancellationRequestedAt === 'number' &&
        Number.isInteger(rawCancellationRequestedAt) &&
        rawCancellationRequestedAt >= 0);
    if (!hasValidCancellationRequestedAt) {
      needsPersistence = true;
      if (downloadId === undefined && rawRecord.cancellationRequested) {
        continue;
      }
    }

    let cancellationRequestedAt = hasValidCancellationRequestedAt
      ? rawCancellationRequestedAt
      : undefined;
    if (rawRecord.cancellationRequested && downloadId === undefined && route === undefined) {
      if (cancellationRequestedAt === undefined) {
        // Records written before the timestamp field existed get one bounded
        // grace period, then are normalized on the next successful write.
        cancellationRequestedAt = nowMs;
        needsPersistence = true;
      } else if (nowMs - cancellationRequestedAt >= DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS) {
        needsPersistence = true;
        continue;
      }
    } else if (!rawRecord.cancellationRequested && rawCancellationRequestedAt !== undefined) {
      needsPersistence = true;
      cancellationRequestedAt = undefined;
    }

    records.set(requestId, {
      ...(typeof downloadId === 'number' ? { downloadId } : {}),
      ...(route === 'direct' &&
      typeof downloadId === 'number' &&
      isSafeFilename(rawRecord.requestedFilename)
        ? { requestedFilename: rawRecord.requestedFilename }
        : {}),
      cancellationRequested: rawRecord.cancellationRequested,
      ...(cancellationRequestedAt === undefined ? {} : { cancellationRequestedAt }),
      ...(route !== undefined
        ? {
            route,
            ownerTabId: rawRecord.ownerTabId as number,
            urlHash: rawRecord.urlHash as string,
            // Malformed markers stay quarantined. Never downgrade to a legacy lookup.
            ...(route === 'blob' && rawRecord.archiveNonce !== undefined
              ? {
                  archiveNonce:
                    typeof rawRecord.archiveNonce === 'string' &&
                    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
                      rawRecord.archiveNonce
                    )
                      ? rawRecord.archiveNonce
                      : '',
                }
              : {}),
            createdAt: rawRecord.createdAt as number,
            ...(rawRecord.terminalState === undefined
              ? {}
              : {
                  terminalState: rawRecord.terminalState as OwnedTerminalState,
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
    record.route === undefined &&
    record.downloadId === undefined &&
    record.cancellationRequested &&
    record.cancellationRequestedAt !== undefined &&
    nowMs - record.cancellationRequestedAt >= DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS
  );
}

function stopUnallocatedArchive(
  record: PersistedDownloadRecord,
  now: number
): PersistedDownloadRecord {
  return {
    ...record,
    cancellationRequested: true,
    cancellationRequestedAt: record.cancellationRequestedAt ?? now,
    terminalState: 'never-started',
    terminalAt: now,
  };
}

/**
 * Persists only the request-to-download relationship and cancellation intent.
 * Runtime ownership and completion observers remain process-local; a new MV3
 * worker can rebuild those from this small recoverable record.
 */
export class DownloadTrackingStore {
  private readonly records = new Map<string, PersistedDownloadRecord>();
  /** A live downloads.download() call may return an ID after the persisted pre-ID TTL. */
  private readonly liveOwnedAllocations = new Set<string>();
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
    return this.records.get(requestId);
  }

  ownsArchiveUrl(urlHash: string): boolean {
    return this.entries().some(
      ([, record]) => record.route === 'blob' && record.urlHash === urlHash
    );
  }

  entries(): ReadonlyArray<readonly [string, PersistedDownloadRecord]> {
    return [...this.records.entries()];
  }

  async registerRequest(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.records.get(requestId)?.route !== undefined) {
        throw new Error('Download request ownership mismatch');
      }
      if (!this.records.has(requestId)) {
        this.records.set(requestId, { cancellationRequested: false });
        await this.persist();
      }
    });
  }

  async registerOwnedRequest(
    requestId: string,
    ownerTabId: number,
    urlHash: string,
    route: OwnedDownloadRoute = 'direct',
    isArchiveStopped?: () => boolean,
    archiveNonce?: string
  ): Promise<'new' | 'never-started' | 'cancelled' | 'existing' | 'wrong-owner' | 'capacity'> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      this.pruneOwnedRecords();
      const current = this.records.get(requestId);
      if (current !== undefined) {
        if (
          current.route !== route ||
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
      if (route === 'blob' && this.ownsArchiveUrl(urlHash)) {
        return 'wrong-owner';
      }
      const ownedCount = [...this.records.values()].filter(
        (record) => record.route === route
      ).length;
      if (ownedCount >= MAX_RECORDS_PER_OWNED_ROUTE) {
        return 'capacity';
      }
      const now = this.now();
      const record = {
        route,
        ownerTabId,
        urlHash,
        ...(route === 'blob' && archiveNonce ? { archiveNonce } : {}),
        createdAt: now,
        cancellationRequested: false,
      };
      // Check Stop at the serialized write boundary, including time spent waiting for the store.
      const stopped = route === 'blob' && isArchiveStopped?.() === true;
      this.records.set(requestId, stopped ? stopUnallocatedArchive(record, now) : record);
      if (!stopped) {
        this.liveOwnedAllocations.add(requestId);
      }
      try {
        await this.persist();
      } catch (error: unknown) {
        this.liveOwnedAllocations.delete(requestId);
        if (route !== 'blob') {
          throw error;
        }

        // The caller cannot dispatch while registration is awaiting storage.
        // Retire this exact reservation before the queued status lookup resumes.
        const terminalAt = this.now();
        const terminal =
          stopped || isArchiveStopped?.() === true
            ? stopUnallocatedArchive(record, terminalAt)
            : { ...record, terminalState: 'never-started' as const, terminalAt };
        this.records.set(requestId, terminal);
        await this.persist();
        return 'never-started';
      }
      return stopped ? 'never-started' : 'new';
    });
  }

  hasLiveAllocation(requestId: string): boolean {
    return this.liveOwnedAllocations.has(requestId);
  }

  finishOwnedAllocation(requestId: string): void {
    this.liveOwnedAllocations.delete(requestId);
  }

  /** The caller must still hold the reservation and have made no native call. */
  async cancelOwnedArchiveAdmission(
    requestId: string,
    ownerTabId: number,
    urlHash: string
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        current?.route !== 'blob' ||
        current.ownerTabId !== ownerTabId ||
        current.urlHash !== urlHash ||
        current.downloadId !== undefined ||
        current.terminalState !== undefined ||
        !this.liveOwnedAllocations.has(requestId)
      ) {
        return false;
      }
      this.records.set(requestId, stopUnallocatedArchive(current, this.now()));
      await this.persist();
      return true;
    });
  }

  /** An owned ID must never recreate a missing or differently owned record. */
  async bindOwnedDownload(
    requestId: string,
    downloadId: number,
    ownerTabId: number,
    urlHash: string,
    requestedFilename?: string,
    route: OwnedDownloadRoute = 'direct'
  ): Promise<boolean | undefined> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        current?.route !== route ||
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

  async requestOwnedCancellation(
    requestId: string,
    ownerTabId: number,
    urlHash: string,
    route: OwnedDownloadRoute = 'direct'
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      this.pruneOwnedRecords();
      const current = this.records.get(requestId);
      if (
        current !== undefined &&
        (current.route !== route ||
          current.ownerTabId !== ownerTabId ||
          current.urlHash !== urlHash)
      ) {
        return false;
      }
      if (current?.terminalState !== undefined || current?.cancellationRequested) {
        return true;
      }
      if (current === undefined) {
        const ownedCount = [...this.records.values()].filter(
          (record) => record.route === route
        ).length;
        if (ownedCount >= MAX_RECORDS_PER_OWNED_ROUTE) {
          return false;
        }
      }
      this.records.set(requestId, {
        ...current,
        route,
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

  /** Publish the recovered ID and terminal together, never an actionable intermediate binding. */
  async recordClosedArchiveTerminal(
    requestId: string,
    observed: PersistedDownloadRecord,
    downloadId: number,
    terminalState: 'complete' | 'interrupted'
  ): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (
        this.records.get(requestId) !== observed ||
        observed.route !== 'blob' ||
        !observed.archiveNonce ||
        observed.cancellationRequested ||
        observed.downloadId !== undefined ||
        observed.terminalState !== undefined ||
        this.liveOwnedAllocations.has(requestId)
      ) {
        return;
      }
      for (const [otherId, row] of this.records) {
        if (
          otherId !== requestId &&
          (row.archiveNonce === observed.archiveNonce || row.downloadId === downloadId)
        ) {
          return;
        }
      }
      this.records.set(requestId, {
        ...observed,
        downloadId,
        terminalState,
        terminalAt: this.now(),
      });
      await this.persist();
    });
  }

  async markOwnedTerminal(
    requestId: string,
    terminalState: OwnedTerminalState,
    route: OwnedDownloadRoute = 'direct',
    expected?: PersistedDownloadRecord
  ): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (
        current?.route !== route ||
        current.terminalState !== undefined ||
        (expected !== undefined && current !== expected)
      ) {
        return false;
      }
      this.records.set(requestId, { ...current, terminalState, terminalAt: this.now() });
      await this.persist();
      return true;
    });
  }

  async bindDownload(requestId: string, downloadId: number): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (current?.route !== undefined) {
        throw new Error('Download request ownership mismatch');
      }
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

  async requestCancellation(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (current?.route !== undefined) {
        throw new Error('Download request ownership mismatch');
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

  async remove(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.records.get(requestId)?.route !== undefined || !this.records.delete(requestId)) {
        return;
      }
      await this.persist();
    });
  }

  async retireOrphanedArchives(
    candidates: ReadonlyArray<readonly [string, PersistedDownloadRecord]>
  ): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      let changed = false;
      for (const [requestId, observed] of candidates) {
        if (
          observed.route === 'blob' &&
          this.records.get(requestId) === observed &&
          !this.liveOwnedAllocations.has(requestId)
        ) {
          changed = this.records.delete(requestId) || changed;
        }
      }
      if (changed) {
        await this.persist();
      }
    });
  }

  private pruneOwnedRecords(): void {
    const now = this.now();
    for (const [requestId, record] of this.records) {
      if (record.route === undefined) {
        continue;
      }
      const expiredTerminal =
        record.terminalAt !== undefined && now - record.terminalAt >= OWNED_TERMINAL_TTL_MS;
      const expiredUnassigned =
        record.route === 'direct' &&
        record.terminalAt === undefined &&
        record.downloadId === undefined &&
        record.createdAt !== undefined &&
        now - record.createdAt >= DIRECT_UNASSIGNED_TTL_MS;
      if ((expiredTerminal || expiredUnassigned) && !this.liveOwnedAllocations.has(requestId)) {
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
      const parsed = parseStoredRecords(stored, this.now(), this.liveOwnedAllocations);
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
