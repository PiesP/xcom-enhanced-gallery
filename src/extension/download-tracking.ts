// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { DOWNLOAD_PRE_ID_CANCELLATION_TTL_MS, ZIP_MAX_ARCHIVE_BYTES } from '@constants/performance';
import type { MV3StorageAdapter } from '@platform/mv3-storage-adapters';
import { isSafeFilename } from './message-validation';

const DOWNLOAD_TRACKING_STORAGE_KEY = 'xeg.download-tracking.v1';
// Older workers replace the shared snapshot without preserving unknown routes.
const ARCHIVE_TRACKING_STORAGE_KEY = 'xeg.archive-tracking.v1';
const OWNED_TERMINAL_TTL_MS = 10 * 60_000;
const DIRECT_UNASSIGNED_TTL_MS = 10 * 60_000;
export const MAX_RECORDS_PER_OWNED_ROUTE = 200;

export type OwnedDownloadRoute = 'direct' | 'blob';
const MAX_FIREFOX_ZIP_RECEIPTS = 200;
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

export type OwnedTerminalState = 'never-started' | 'complete' | 'interrupted' | 'cancelled';

export interface PersistedDownloadRecord {
  readonly downloadId?: number;
  readonly requestedFilename?: string;
  readonly cancellationRequested: boolean;
  readonly cancellationRequestedAt?: number;
  readonly route?: OwnedDownloadRoute | 'firefox-zip';
  readonly firefoxZip?: FirefoxZipTrackingOwner;
  readonly firefoxRecord?: Record<string, unknown>;
  readonly ownerTabId?: number;
  readonly urlHash?: string;
  readonly archiveNonce?: string;
  readonly createdAt?: number;
  readonly terminalState?: OwnedTerminalState | FirefoxZipTerminalState;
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

function snapshot(records: ReadonlyMap<string, PersistedDownloadRecord>, archive: boolean) {
  const rows = [];
  for (const [id, row] of records) {
    if ((row.route === 'blob') === archive) {
      rows.push([id, row.firefoxRecord ?? row] as const);
    }
  }
  return Object.fromEntries(rows);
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
    // Only Firefox can act on an extension-owned ZIP. Preserve opaque rows
    // across writes by other builds, including unrecognized owner formats.
    const firefoxZip =
      typeof __FIREFOX_EXTENSION__ !== 'undefined' && __FIREFOX_EXTENSION__
        ? parseFirefoxZipOwner(rawRecord.firefoxZip)
        : undefined;
    if (Object.hasOwn(rawRecord, 'firefoxZip')) {
      if (rawRecord.route !== undefined) {
        throw new Error('Conflicting Firefox ZIP ownership');
      }
      if (!firefoxZip) {
        records.set(requestId, {
          route: 'firefox-zip',
          firefoxRecord: rawRecord,
          cancellationRequested: false,
        });
        continue;
      }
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
        // Archive expiry is deferred until both copies have been reconciled.
        (route === 'direct' && terminalState !== undefined && age >= OWNED_TERMINAL_TTL_MS) ||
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
    const firefoxTerminalAt =
      firefoxZip &&
      downloadId !== undefined &&
      (rawRecord.terminalState === 'complete' || rawRecord.terminalState === 'settled') &&
      typeof rawRecord.terminalAt === 'number' &&
      Number.isSafeInteger(rawRecord.terminalAt) &&
      rawRecord.terminalAt >= 0
        ? rawRecord.terminalAt
        : undefined;
    if (firefoxTerminalAt !== undefined && nowMs - firefoxTerminalAt >= OWNED_TERMINAL_TTL_MS) {
      needsPersistence = true;
      continue;
    }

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
    if (rawRecord.cancellationRequested && downloadId === undefined && route === undefined) {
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

function reconcileArchiveCopies(
  existing: PersistedDownloadRecord,
  incoming: PersistedDownloadRecord
): PersistedDownloadRecord {
  // The parser constructs both copies in canonical field order.
  if (JSON.stringify(existing) === JSON.stringify(incoming)) {
    return existing;
  }

  // A Stop can arrive between copying an active archive and removing its
  // shared row. Require the same valid marker and every other field.
  const stopped = existing.cancellationRequested ? existing : incoming;
  const active = existing.cancellationRequested ? incoming : existing;
  if (
    !stopped.archiveNonce ||
    !stopped.cancellationRequested ||
    stopped.terminalState !== undefined ||
    JSON.stringify(active) !==
      JSON.stringify({
        ...stopped,
        cancellationRequested: false,
        cancellationRequestedAt: undefined,
      })
  ) {
    throw new Error('Conflicting archive tracking records');
  }
  return stopped;
}

/** Combine a previous writer's snapshot with the archive-only store.
 * A repeated copy after interrupted migration is safe. Divergent owners
 * must never replace a newer Stop, binding or terminal observation.
 */
function restoreTracking(
  shared: unknown,
  dedicated: unknown,
  now: number,
  live: ReadonlySet<string>
) {
  if (
    dedicated !== undefined &&
    (!isRecord(dedicated) ||
      Object.values(dedicated).some((value) => !isRecord(value) || value.route !== 'blob'))
  ) {
    throw new Error('Invalid archive tracking storage');
  }
  const legacy = parseStoredRecords(shared, now, live);
  const archives = parseStoredRecords(dedicated, now, live);
  let migrate = false;
  for (const [id, row] of legacy.records) {
    const existing = archives.records.get(id);
    if (existing) {
      const merged = reconcileArchiveCopies(existing, row);
      if (merged !== existing) {
        archives.records.set(id, merged);
        archives.needsPersistence = true;
      }
    } else if (row.route === 'blob') {
      for (const other of archives.records.values()) {
        if (
          row.urlHash === other.urlHash ||
          (row.archiveNonce && row.archiveNonce === other.archiveNonce) ||
          (row.downloadId !== undefined && row.downloadId === other.downloadId)
        ) {
          throw new Error('Conflicting archive tracking owners');
        }
      }
      archives.records.set(id, row);
      archives.needsPersistence = true;
    }
    if (row.route === 'blob') {
      legacy.records.delete(id);
      migrate = true;
    }
  }
  // A legacy cancellation uses only its native ID. Never let it target a
  // different request whose archive requires owner and URL verification.
  const nativeIds = new Set(Array.from(archives.records.values(), (record) => record.downloadId));
  const firefoxIds = new Set<number>();
  for (const record of legacy.records.values()) {
    const id = record.firefoxRecord?.downloadId;
    if (typeof id === 'number') {
      if (nativeIds.has(id)) {
        throw new Error('Conflicting native download ownership');
      }
      firefoxIds.add(id);
      nativeIds.add(id);
    }
  }
  for (const record of legacy.records.values()) {
    if (record.downloadId !== undefined && nativeIds.has(record.downloadId)) {
      throw new Error('Conflicting native download ownership');
    }
  }
  // Existing obligations can span generations. Enforce capacity on new
  // admission while allowing Stop and orphan recovery for every prior row.
  return { legacy, archives, migrate, firefoxIds };
}

function isExpiredPreIdCancellation(record: PersistedDownloadRecord, nowMs: number): boolean {
  return (
    record.route === undefined &&
    !record.firefoxZip &&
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
 * Persists owner identity, native bindings, cancellation and terminal receipts.
 * Live allocations and completion observers remain local to the current worker.
 */
export class DownloadTrackingStore {
  private readonly records = new Map<string, PersistedDownloadRecord>();
  /** A live downloads.download() call may return an ID after the persisted pre-ID TTL. */
  private readonly liveOwnedAllocations = new Set<string>();
  private operationQueue: Promise<void> = Promise.resolve();
  private loaded = false;
  private firefoxIds = new Set<number>();
  private readonly dirty = new Set<string>();
  private pendingArchiveTerminal:
    | { record: PersistedDownloadRecord; scheduled: boolean }
    | undefined;

  constructor(
    private readonly storage: Pick<MV3StorageAdapter, 'get' | 'getMany' | 'set'>,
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
      if (this.dirty.size > 0) {
        await this.persist();
        return this.entries();
      }

      await this.loadFromStorage();
      if (this.dirty.size > 0) {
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
      this.now() - record.terminalAt >= OWNED_TERMINAL_TTL_MS
    ) {
      return undefined;
    }
    return record;
  }

  isFirefoxDownload(downloadId: number): boolean {
    return this.firefoxIds.has(downloadId);
  }

  ownsArchiveUrl(urlHash: string): boolean {
    return this.entries().some(
      ([, record]) => record.route === 'blob' && record.urlHash === urlHash
    );
  }

  entries(): ReadonlyArray<readonly [string, PersistedDownloadRecord]> {
    return [...this.records.entries()];
  }

  async registerRequest(requestId: string, firefoxZip?: FirefoxZipTrackingOwner): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      const existing = this.get(requestId);
      if (existing?.route !== undefined) {
        throw new Error('Download request ownership mismatch');
      }
      if (!existing) {
        this.setRecord(requestId, {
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
      this.pruneOwnedRecords(route);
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
      this.setRecord(requestId, stopped ? stopUnallocatedArchive(record, now) : record);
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
        this.setRecord(requestId, terminal);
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
      this.setRecord(requestId, stopUnallocatedArchive(current, this.now()));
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
        this.isFirefoxDownload(downloadId) ||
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
      this.setRecord(requestId, updated);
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
      this.pruneOwnedRecords(route);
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
      this.setRecord(requestId, {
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
        this.isFirefoxDownload(downloadId) ||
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
      this.setRecord(requestId, {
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
      const terminal = { ...current, terminalState, terminalAt: this.now() };
      this.setRecord(requestId, terminal);
      // A verified status read can race even the first in-flight write.
      if (route === 'blob' && current.downloadId !== undefined) {
        this.pendingArchiveTerminal = { record: terminal, scheduled: false };
      }
      try {
        await this.persist();
      } catch (error) {
        if (route !== 'blob' || current.downloadId === undefined) {
          throw error;
        }
        // The next status read can release the Blob from memory without another write.
        // Retry the same terminal snapshot once while this mutation still owns the queue.
        await this.persist();
      }
      return true;
    });
  }

  /** The owner stops polling on a terminal reply. Never delay that reply on storage. */
  repairArchiveTerminal(requestId: string, observed: PersistedDownloadRecord): void {
    const pending = this.pendingArchiveTerminal;
    if (
      !pending ||
      pending.scheduled ||
      pending.record !== observed ||
      this.records.get(requestId) !== observed
    ) {
      return;
    }
    pending.scheduled = true;
    void this.enqueue(async () => {
      // Another archive may have dirtied the partition after this one succeeded.
      if (this.pendingArchiveTerminal === pending && this.records.get(requestId) === observed) {
        this.pendingArchiveTerminal = undefined;
        await this.persist();
      }
    }).catch(() => {
      // persist already reported the failure. Keep the dirty snapshot for the next mutation.
    });
  }

  async bindDownload(requestId: string, downloadId: number): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded();
      const current = this.records.get(requestId);
      if (current?.route !== undefined || this.isFirefoxDownload(downloadId)) {
        throw new Error('Download request ownership mismatch');
      }
      const cancellationRequested =
        current?.cancellationRequested === true && !isExpiredPreIdCancellation(current, this.now());
      const { cancellationRequestedAt: priorCancellationAt, ...retained } = current ?? {};
      this.setRecord(requestId, {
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
      if (current?.route !== undefined) {
        throw new Error('Download request ownership mismatch');
      }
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
      this.setRecord(requestId, {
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
      if (!current || current.route !== undefined || current.terminalState !== undefined) {
        return;
      }
      if (current.firefoxZip && current.downloadId !== undefined) {
        this.setFirefoxZipTerminal(requestId, current, 'settled');
      } else {
        this.deleteRecord(requestId);
      }
      await this.persist();
    });
  }

  async remove(requestId: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureLoaded();
      if (this.records.get(requestId)?.route !== undefined || !this.deleteRecord(requestId)) {
        return;
      }
      await this.persist();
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
        now - (record.terminalAt ?? now) >= OWNED_TERMINAL_TTL_MS
      ) {
        this.deleteRecord(id);
      }
    }
    this.setRecord(requestId, { ...current, terminalState, terminalAt: now });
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
          changed = this.deleteRecord(requestId) || changed;
        }
      }
      if (changed) {
        await this.persist();
      }
    });
  }

  private pruneOwnedRecords(route: OwnedDownloadRoute): void {
    const now = this.now();
    for (const [requestId, record] of this.records) {
      if (record.route !== route) {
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
        this.deleteRecord(requestId);
      }
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.loadFromStorage();
    }
    if (this.dirty.size > 0) {
      await this.persist();
    }
  }

  private setRecord(id: string, record: PersistedDownloadRecord): void {
    this.records.set(id, record);
    this.dirty.add(
      record.route === 'blob' ? ARCHIVE_TRACKING_STORAGE_KEY : DOWNLOAD_TRACKING_STORAGE_KEY
    );
  }

  private deleteRecord(id: string): boolean {
    const record = this.records.get(id);
    if (!record) {
      return false;
    }
    this.dirty.add(
      record.route === 'blob' ? ARCHIVE_TRACKING_STORAGE_KEY : DOWNLOAD_TRACKING_STORAGE_KEY
    );
    return this.records.delete(id);
  }

  private async loadFromStorage(): Promise<void> {
    // Retry an interrupted migration from storage. Unlike a live allocation,
    // no new native action has been admitted against the merged view yet.
    this.loaded = false;
    let operation: 'read' | 'write' = 'read';
    try {
      const partitions = await this.storage.getMany([
        DOWNLOAD_TRACKING_STORAGE_KEY,
        ARCHIVE_TRACKING_STORAGE_KEY,
      ]);
      const shared = partitions[DOWNLOAD_TRACKING_STORAGE_KEY] ?? undefined;
      const dedicated = partitions[ARCHIVE_TRACKING_STORAGE_KEY] ?? undefined;
      const { legacy, archives, migrate, firefoxIds } = restoreTracking(
        shared,
        dedicated,
        this.now(),
        this.liveOwnedAllocations
      );
      if (migrate) {
        if (archives.needsPersistence) {
          operation = 'write';
          await this.storage.set(
            ARCHIVE_TRACKING_STORAGE_KEY,
            Object.fromEntries(archives.records)
          );
        }
        operation = 'read';
        const latest = await this.storage.get<unknown>(DOWNLOAD_TRACKING_STORAGE_KEY);
        if (JSON.stringify(latest) !== JSON.stringify(shared)) {
          throw new Error('Download tracking changed during migration');
        }
        operation = 'write';
        await this.storage.set(DOWNLOAD_TRACKING_STORAGE_KEY, snapshot(legacy.records, false));
      } else {
        if (archives.needsPersistence) {
          this.dirty.add(ARCHIVE_TRACKING_STORAGE_KEY);
        }
        if (legacy.needsPersistence) {
          this.dirty.add(DOWNLOAD_TRACKING_STORAGE_KEY);
        }
      }
      this.firefoxIds = firefoxIds;
      this.records.clear();
      for (const partition of [legacy, archives]) {
        for (const [requestId, record] of partition.records) {
          this.records.set(requestId, record);
        }
      }
      // Until shared cleanup succeeds, a retry still needs terminal rows
      // to reject any stale active copies introduced by another writer.
      this.pruneOwnedRecords('blob');
      this.loaded = true;
    } catch (error: unknown) {
      this.reportStorageError(operation, error);
      throw new DownloadTrackingStorageError(operation, error);
    }
  }

  private async persist(): Promise<void> {
    try {
      // A mutation must not overwrite an unrelated writer's newer partition.
      // Remove only acknowledged writes so retries skip successful partitions.
      for (const key of this.dirty) {
        const archive = key === ARCHIVE_TRACKING_STORAGE_KEY;
        await this.storage.set(key, snapshot(this.records, archive));
        this.dirty.delete(key);
        if (archive) {
          this.pendingArchiveTerminal = undefined;
        }
      }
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
