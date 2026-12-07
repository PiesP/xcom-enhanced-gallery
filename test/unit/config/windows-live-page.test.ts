// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import type { Page } from '@playwright/test';
import { describe, expect, it, vi } from 'vite-plus/test';

type LivePageModule = Pick<
  typeof import('../../../validation/windows/live-page.ts'),
  | 'createControlledVideoSettings'
  | 'quotedVideoSurface'
  | 'restoreStoredVideoSettings'
  | 'validateLiveUrls'
  | 'validateBorrowedHostProof'
  | 'fingerprintKnownInlineHandlerCsp'
  | 'fullVideoUrlIdentity'
  | 'captureApiVideoIdentities'
  | 'summarizeTweetResultResponse'
  | 'readSelectedCurrentVideoUrlDocument'
  | 'inspectHitTestedAction'
  | 'inspectHitTestedNativePreviewAction'
  | 'inspectNativePreviewOwnerDocument'
  | 'refreshNativePreviewObservation'
  | 'summarizeCompactImageEvidence'
  | 'summarizeNativePreviewEvidence'
  | 'canonicalOwnedPhotoPath'
  | 'ownedMixedPhotoVideo'
  | 'sanitizeLiveImageClickEvent'
> & {
  inspectLiveTargetDocument(identity: { handle: string; statusId: string }):
    | false
    | {
        state: string;
        reason?: string;
        target?: {
          kind: string;
          imageSource?: { path: string };
          ownerStatusId?: string;
          ownerHandle?: string;
          directQuoteId?: string;
          quoteBoundary?: string;
          quoteStatusIds?: string[];
          ownershipPath?: unknown[];
        };
      };
  inspectLiveCandidateDocument(identity: { handle: string; statusId: string }): {
    exactArticleFound: boolean;
    statusIds?: string[];
    outerArticleOwnStatusAnchors?: Array<{
      path: string;
      containsTime: boolean;
      nearestArticleIndex: number;
      structure: unknown[];
    }>;
    quoteCardCount?: number;
    videoPlayerCount?: number;
    previewInterstitialCount?: number;
    playButtonCount?: number;
  };
  inspectSelectedGalleryVideoDocument():
    | false
    | {
        index: number;
        source: { host: string; path: string } | null;
        readyState: number;
        width: number;
        height: number;
        mediaErrorCode: number | null;
      };
  inspectHitTestedVideoActionDocument(
    element: HTMLElement,
    expected: {
      posterPath: string | null;
    }
  ): null | {
    inQuote: boolean;
    x: number | null;
    y: number | null;
    rejectedControls: number;
    mediaScopeDepth: number | null;
    nativePlay?: {
      x: number;
      y: number;
      mediaScopeDepth: number;
      scopeCounts?: {
        scopeDepth: number;
        videoCount: number;
        totalImageCount: number;
        trustedVideoThumbnailCount: number;
        ordinaryImageCount: number;
      } | null;
    } | null;
  };
  findHitTestedVideoControlDocument(
    element: HTMLElement,
    expected: {
      x: number;
      y: number;
      posterPath: string;
    }
  ): HTMLElement | null;
  quotedVideoHitTestPassed(evidence: {
    controlledVideoClickMode: string | null;
    galleryActionKind: string;
    initialHit: ReturnType<LivePageModule['inspectHitTestedVideoActionDocument']>;
    finalHit: ReturnType<LivePageModule['inspectHitTestedVideoActionDocument']>;
    identityBeforeClick: boolean;
    focusPrepared: boolean;
    meaningfulFocusTarget: boolean;
    focusedControlStillOwnsClick: boolean | undefined;
  }): boolean;
  inspectHostVideoDocument(
    video: HTMLVideoElement,
    expected: {
      posterPath: string;
    }
  ): null | {
    sourceKind: string;
    poster: { host: string; path: string } | null;
    posterEvidence: string;
    matchingSiblingCount: number;
    currentTime: number;
  };
  summarizeQuoteProviderRejection(api: unknown): null | {
    operation: string;
    kind: string;
    httpStatus: number | null;
    requestedTweetId: string | null;
  };
  classifyLiveFailure(
    classification: string | undefined,
    galleryStatus: string,
    providerRejection: unknown
  ): string;
  classifyLiveHostDiagnostics(
    observation: unknown,
    proof?: unknown
  ): {
    expectedLifecycleCancellationCount: number;
    ownedPageCloseAbortCount: number;
    evidenceStatus: string;
    qualifiedCspCount?: number;
  };
  refreshQuotedVideoErrorAssertions(observation: {
    requiredAssertions: Record<string, boolean>;
    missingAssertions: string[];
    productErrors: unknown[];
    productErrorOverflow: number;
    pageErrors: unknown[];
    pageErrorOverflow: number;
  }): string[];
  captureActivationFocusDocument(
    surface: Element,
    expected: {
      articleIndex: number;
      point: { x: number; y: number };
    }
  ): { readonly focus: HTMLElement | null; readonly captured: boolean; dispose(): void };
  findActivationHitDocument(
    surface: HTMLElement,
    expected: {
      articleIndex: number;
      point: { x: number; y: number };
    }
  ): Element | null;
  inspectSelectedGalleryDocument(expected: {
    expectedIndex: number | null;
    expectedPath: string;
    allowPhotoFormatVariant?: boolean;
  }):
    | false
    | {
        imageSource: { host: string; path: string };
        itemIndex: number;
        itemVisible: boolean;
        positionValue: number;
      };
  observeLiveUrls(options: {
    context: unknown;
    extensionId: string;
    liveUrls: unknown;
    output: string;
  }): Promise<unknown>;
  validateLiveObservation(value: unknown): void;
};

type InstallProfileModule = {
  collectFilenameFaultConsoleErrors(
    consoleErrors: Array<{ location: string; text: string }>,
    start: number,
    url: string,
    contextFaultCount: number
  ): Array<{ location: string; text: string }>;
  notificationCallsSince(cursor: unknown, observed: unknown): unknown[];
  assertNoRetiredExtractionNotifications(cursor: unknown, observed: unknown): unknown[];
  assertDownloadIncomplete(download: unknown, stage: string): void;
  run(options: {
    browserName: string;
    chromium: { launchPersistentContext(): Promise<never> };
    headless: boolean;
    installation: string;
    liveUrls: string[];
    output: string;
    root: string;
  }): Promise<unknown>;
};

type InstallPreparationModule = {
  installFixtureRoutes(
    context: unknown,
    root: string,
    images: [Buffer, Buffer, Buffer],
    displayImages: [Buffer, Buffer, Buffer],
    compactImages?: unknown,
    experienceImages?: Buffer[],
    options?: { classicTweetApi?: boolean; classicApiObservationLimit?: 4 }
  ): Promise<{
    apiResponses: Array<{ status: number }>;
    classicApiResponses: Array<{ status: number; tweetId?: string }>;
    qualityRequests: unknown[];
    getQualityRequestOverflow(): {
      path: string;
      name: string | null;
      resourceType: string;
      currentCount: number;
      limit: number;
    } | null;
    assertNoQualityRequestOverflow(): void;
    handoffQualityRequests(): unknown[];
    unhandledRequests: unknown[];
    remove(): Promise<void>;
  }>;
  enableDeveloperMode(context: unknown, browserName: string): Promise<void>;
};

const livePage = (await import(
  pathToFileURL(resolve(import.meta.dirname, '../../../validation/windows/live-page.ts')).href
)) as LivePageModule;
const installProfile = (await import(
  pathToFileURL(resolve(import.meta.dirname, '../../../validation/windows/install-profile.ts')).href
)) as InstallProfileModule;
const installPreparation = (await import(
  pathToFileURL(resolve(import.meta.dirname, '../../../validation/windows/install-preparation.ts'))
    .href
)) as InstallPreparationModule;
const userscriptInstall = (await import(
  pathToFileURL(resolve(import.meta.dirname, '../../../validation/windows/userscript-install.ts'))
    .href
)) as Pick<
  typeof import('../../../validation/windows/userscript-install.ts'),
  'managerDetailsUrl' | 'openUserscriptLivePhoto' | 'assertHeldSingleCancellationState'
> & {
  MEDIA_COHORTS: Record<'normal' | 'failure' | 'partial' | 'held', string[]>;
  PUBLIC_AVATAR_PATH: string;
  isPublicAvatarFixtureUrl(value: string): boolean;
  isUnavailablePreviewFixtureUrl(value: string): boolean;
  FIXTURE_ZIP_NAME: string;
  fixtureZipEntries(images: Uint8Array[]): Array<{ filename: string; bytes: Uint8Array }>;
  probeManagerUserScripts(page: {
    evaluate(callback: () => Promise<unknown>): Promise<unknown>;
  }): Promise<{ available: boolean; registeredScriptCount?: number; errorType?: string }>;
  hasKnownChromeUserScriptsLabel(text: string): boolean;
  summarizeManagerFrameUrl(value: string, managerId: string): string | null;
  isOwnedManagerDetailsUrl(value: string, detailsUrl: string): boolean;
  isOwnedManagerInspectionUrl(value: string, detailsUrl: string, managerId: string): boolean;
  isOwnedManagerOptionsUrl(value: string, managerId: string): boolean;
  isOwnedManagerPermissionAskUrl(value: string, managerId: string): boolean;
  browserProcessId(value: unknown): number | null;
  isObservedChromeNativeDownloadPrompt(value: unknown): boolean;
  isObservedNativeDownloadPrompt(value: unknown, browserName: string): boolean;
  isObservedInitialEdgeWarning(value: unknown): boolean;
  observedOwnedEdgeForegroundDrift(value: unknown): {
    browserPid: number;
    creationUtcTicks: string;
    browserSessionId: number;
    foregroundHandle: string;
  } | null;
  isObservedEdgeWarning(
    value: unknown,
    original: unknown,
    mode?: 'after-permission' | 'warning-first'
  ): boolean;
  dismissObservedEdgeWarningOnce(
    cdp: unknown,
    root: string,
    output: string,
    profile: string,
    ask: unknown,
    managerId: string,
    context: unknown,
    original: unknown,
    originalAction: unknown,
    run: (file: string, args: string[]) => Promise<unknown>
  ): Promise<{ status: string; reason: string | null }>;
  captureNativeManagerPermission(
    cdp: { send(method: string): Promise<unknown> },
    root: string,
    output: string,
    profile: string,
    browserName: string,
    run: (file: string, args: string[], options: unknown) => Promise<unknown>
  ): Promise<{ status: string; reason: string | null }>;
  inspectAndAllowNativeManagerPermission(
    cdp: { send(method: string): Promise<unknown> },
    root: string,
    output: string,
    profile: string,
    browserName: string,
    ask: { isClosed(): boolean; context(): unknown; url(): string },
    managerId: string,
    context: unknown,
    run: (file: string, args: string[], options: unknown) => Promise<unknown>
  ): Promise<{
    status: string;
    action: { status: string; reason: string | null };
    warningEntryKind?: 'initial-warning' | 'owned-foreground-drift';
    inspectionCandidate?: {
      browserPid: number;
      creationUtcTicks: string;
      browserSessionId: number;
      foregroundHandle: string;
    };
    warning?: { status: string; reason: string | null };
    retry?: { status: string; reason: string | null };
  }>;
  requireManagerDownloadsHeading(actual: string, localizedDownloads: string): void;
  managerSettingRowLabel(localizedName: string): string;
  managerSettingRow(scope: unknown, localizedName: string): unknown;
  captureAndConfirmManagerPermissionAsk(
    ask: unknown,
    managerId: string,
    output: string,
    okLabel: string
  ): Promise<void>;
  requireManagerUiLabels(labels: Record<string, unknown>): Record<string, string>;
  readManagerUiLabels(
    page: {
      url(): string;
      evaluate(callback: (id: string) => unknown, id: string): Promise<unknown>;
    },
    managerId: string
  ): Promise<Record<string, string>>;
  probeManagerDownloadsPermission(
    page: {
      url(): string;
      evaluate(callback: (id: string) => Promise<boolean>, id: string): Promise<boolean>;
    },
    managerId: string
  ): Promise<boolean>;
  configureManagerInfoLogging(
    page: unknown,
    managerId: string
  ): Promise<{
    original: string;
    requested: string;
    observed: string;
    scope: string;
  }>;
  inspectFirstCurrentDownload(page: {
    url(): string;
    evaluate(callback: (url: string) => unknown, url: string): Promise<unknown>;
  }): Promise<unknown>;
  inspectManagerDownloadHistoryDocument(args: {
    managerId: string;
    fixtureUrl: string;
    expectedName: string;
    expectedPath: string;
    expectedBytes: number;
    captureFilenameEmpty?: boolean;
  }): Promise<{
    status: string;
    items: Array<{
      id: number;
      state: string;
      interruptReason: string | null;
      requestedNameMatch: boolean;
      ownedPathMatch: boolean;
      expectedSizeMatch: boolean;
      fixtureUrlMatch: boolean;
    }>;
  }>;
  firstCurrentManagerDownloadHistory(
    before: { status: string; items: Array<{ id: number }> },
    after: { status: string; items: Array<{ id: number }> }
  ): { status: string; items: Array<{ id: number }> };
  selectCompletedManagerDownload(
    before: unknown,
    after: unknown
  ): { nativeId: number; nativeState: string; completionSource: string } | undefined;
  assertManagerDownloadPreflightReady(permission: boolean | undefined, before: unknown): void;
  selectCompletedManagerPreflightDownload(
    before: unknown,
    after: unknown
  ): { nativeId: number; nativeState: string; completionSource: string } | undefined;
  createManagerDownloadPreflightProbe(id: string): {
    url: string;
    filename: string;
    source: string;
    sourceSha256: string;
  };
  runUserscriptInstallation(options: {
    browserName: string;
    chromium: unknown;
    root: string;
    output: string;
    headless: boolean;
  }): Promise<unknown>;
  classifyManagerDownloadConsole(value: unknown): string | null;
  watchManagerDownloadConsole(
    context: EventEmitter & { serviceWorkers(): EventEmitter[] },
    managerId: string
  ): { mark(): unknown; snapshotSince(before: unknown): unknown; dispose(): void };
  findEdgeUserScriptsControl(page: unknown, managerId: string): Promise<unknown>;
  watchFixtureMediaNetwork(context: EventEmitter): {
    events: Array<{
      kind: string;
      cohort: string;
      index: number;
      method: string;
      resourceType: string;
      status: number | null;
    }>;
    overflow(): number;
    dispose(): void;
  };
  createBrowserDownloadObserver(cdp: EventEmitter & { send(method: string): Promise<unknown> }): {
    snapshot(): number;
    waitForCompletion(since: number, name: string): Promise<{ guid: string; state: string }>;
    assertNoneSince(since: number, label: string): Promise<void>;
    events(): Array<{ guid: string; source: { scheme: string; origin: string } }>;
    dispose(): void;
  };
  requirePageBlobZipSource(value: string): { scheme: string; origin: string };
  observeNoNativeDownload(
    observer: { assertNoneSince(since: number, label: string): Promise<void> },
    since: number,
    files: Set<string>,
    directory: string,
    label: string,
    durationMs: number
  ): Promise<{ samples: number }>;
};

describe('installed filename fault console attribution', () => {
  const url = 'https://pbs.twimg.com/media/GkE5678GHIJKL.jpg?format=jpg&name=orig';
  const text = 'Failed to load resource: the server responded with a status of 404 (Not Found)';

  it('retains only the exact observed context fault record from its armed window', () => {
    const prior = { location: url, text };
    const owned = { location: url, text };
    const wrongUrl = { location: 'https://pbs.twimg.com/media/other.jpg', text };
    const wrongText = { location: url, text: 'Failed to load resource: net::ERR_FAILED' };
    const records = [prior, owned, wrongUrl, wrongText];
    const expected = installProfile.collectFilenameFaultConsoleErrors(records, 1, url, 1);
    expect(expected).toHaveLength(1);
    expect(expected[0]).toBe(owned);

    const later = { location: url, text };
    records.push(later);
    const allowed = new Set([prior, ...expected]);
    expect(records.filter((record) => !allowed.has(record))).toEqual([wrongUrl, wrongText, later]);
  });

  it('rejects an extra identical error beyond the observed context fault count', () => {
    const records = [
      { location: url, text },
      { location: url, text },
    ];
    expect(() => installProfile.collectFilenameFaultConsoleErrors(records, 0, url, 1)).toThrow(
      'more resource errors than its observed context faults'
    );
    expect(() => installProfile.collectFilenameFaultConsoleErrors(records, 0, url, 0)).toThrow();
  });
});

describe('installed navigation notification creation history', () => {
  const prior = { id: 'xeg-prior', message: 'Before the scenario' };
  const cursor = {
    observerId: 'owned-worker-observer',
    apiIntact: true,
    overflow: false,
    calls: [prior],
    activeIds: [],
  };

  it('excludes intact pre-existing history and accepts zero new creations', () => {
    expect(installProfile.assertNoRetiredExtractionNotifications(cursor, { ...cursor })).toEqual(
      []
    );
  });

  it('rejects a transient creation even after the active list is empty', () => {
    const observed = { ...cursor, calls: [prior, { id: 'xeg-transient' }], activeIds: [] };
    expect(installProfile.notificationCallsSince(cursor, observed)).toHaveLength(1);
    expect(() => installProfile.assertNoRetiredExtractionNotifications(cursor, observed)).toThrow(
      'zero notification-creation calls'
    );
  });

  it('rejects reuse of a prior notification ID even after it is cleared', () => {
    const observed = { ...cursor, calls: [prior, { ...prior }], activeIds: [] };
    expect(() => installProfile.assertNoRetiredExtractionNotifications(cursor, observed)).toThrow(
      'zero notification-creation calls'
    );
  });

  it.each([
    { ...cursor, observerId: 'restarted-worker' },
    { ...cursor, apiIntact: false },
    { ...cursor, overflow: true },
    { ...cursor, calls: [] },
    null,
  ])('rejects lost or incomplete observation instead of reporting zero calls: %j', (observed) => {
    expect(() => installProfile.assertNoRetiredExtractionNotifications(cursor, observed)).toThrow();
  });
});

describe('Windows X live page validation', () => {
  it('retains only bounded click labels from a page binding payload', () => {
    const event = livePage.sanitizeLiveImageClickEvent({
      phase: 'bubble',
      timeOrigin: 1_800_000_000_000,
      timeStamp: 23,
      detail: 1,
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      pointInsideImage: true,
      targetTag: 'IMG',
      targetClosestTweetPhoto: true,
      actionContainsImage: true,
      targetContainsImage: false,
      linkHasText: false,
      path: [
        { tag: 'IMG', testId: 'tweetPhoto', href: 'private URL' },
        { tag: 'DIV', testId: 'private-id' },
        { tag: 'SCRIPT', testId: null },
      ],
      arbitraryPageContent: 'private text',
    });
    expect(event).toMatchObject({
      phase: 'bubble',
      pointInsideImage: true,
      targetTag: 'IMG',
      path: [
        { tag: 'IMG', testId: 'tweetPhoto' },
        { tag: 'DIV', testId: null },
        { tag: 'OTHER', testId: null },
      ],
    });
    expect(JSON.stringify(event)).not.toContain('private');
    expect(livePage.sanitizeLiveImageClickEvent({ ...event, phase: 'unknown' })).toBeNull();
    expect(livePage.sanitizeLiveImageClickEvent({ ...event, path: Array(9).fill({}) })).toBeNull();
  });
  it('serves exact classic photo metadata only for the failed-entry fixture', async () => {
    const root = resolve(import.meta.dirname, '../../..');
    const images: [Buffer, Buffer, Buffer] = [
      Buffer.from('first'),
      Buffer.from('second'),
      Buffer.from('third'),
    ];
    const url =
      'https://x.com/i/api/graphql/owned/TweetResultByRestId?variables=' +
      encodeURIComponent(JSON.stringify({ tweetId: '1234567890123456789' }));
    const exercise = async (classicTweetApi: boolean) => {
      let handler:
        | ((route: {
            request(): { url(): string; method(): string };
            fulfill(response: { status: number; body: string }): Promise<void>;
          }) => Promise<void>)
        | undefined;
      const context = Object.assign(new EventEmitter(), {
        route: vi.fn(async (_pattern: string, routeHandler: typeof handler) => {
          handler = routeHandler;
        }),
        unroute: vi.fn(async () => {}),
      });
      const routes = await installPreparation.installFixtureRoutes(
        context,
        root,
        images,
        images,
        undefined,
        undefined,
        { classicTweetApi }
      );
      const fulfill = vi.fn(async (_response: { status: number; body: string }) => {});
      try {
        expect(handler).toBeDefined();
        await handler!({
          request: () => ({ url: () => url, method: () => 'GET' }),
          fulfill,
        });
        return { response: fulfill.mock.calls[0]![0], routes };
      } finally {
        await routes.remove();
      }
    };
    const focused = await exercise(true);
    expect(focused.response.status).toBe(200);
    const result = JSON.parse(focused.response.body).data.tweetResult.result;
    expect(result).toMatchObject({
      rest_id: '1234567890123456789',
      core: { user_results: { result: { legacy: { screen_name: 'testuser' } } } },
    });
    expect(
      result.legacy.extended_entities.media.map(
        (media: { media_url_https: string }) => media.media_url_https
      )
    ).toEqual([
      'https://pbs.twimg.com/media/GkE1234ABCDEF?format=jpg&name=small',
      'https://pbs.twimg.com/media/GkE5678GHIJKL.jpg?format=jpg&name=small',
      'https://pbs.twimg.com/media/GkE9012MNOPQR.jpg?format=jpg&name=small',
    ]);
    expect(focused.routes.classicApiResponses).toMatchObject([
      { status: 200, tweetId: '1234567890123456789' },
    ]);
    expect(focused.routes.apiResponses).toEqual([]);
    expect(focused.routes.unhandledRequests).toEqual([]);

    const defaultRoute = await exercise(false);
    expect(defaultRoute.response.status).toBe(403);
    expect(defaultRoute.routes.classicApiResponses).toEqual([]);
    expect(defaultRoute.routes.apiResponses).toEqual([
      { method: 'GET', status: 403, url: '/i/api/graphql/owned/TweetResultByRestId' },
    ]);
  });
  it('keeps three classic API observations by default and admits exactly four for failed-entry recovery', async () => {
    const root = resolve(import.meta.dirname, '../../..');
    const images: [Buffer, Buffer, Buffer] = [
      Buffer.from('first'),
      Buffer.from('second'),
      Buffer.from('third'),
    ];
    const url =
      'https://x.com/i/api/graphql/owned/TweetResultByRestId?variables=' +
      encodeURIComponent(JSON.stringify({ tweetId: '1234567890123456789' }));
    const exercise = async (classicApiObservationLimit?: 4) => {
      let handler:
        | ((route: {
            request(): { url(): string; method(): string };
            fulfill(response: { status: number; body: string }): Promise<void>;
          }) => Promise<void>)
        | undefined;
      const context = Object.assign(new EventEmitter(), {
        route: vi.fn(async (_pattern: string, routeHandler: typeof handler) => {
          handler = routeHandler;
        }),
        unroute: vi.fn(async () => {}),
      });
      const routes = await installPreparation.installFixtureRoutes(
        context,
        root,
        images,
        images,
        undefined,
        undefined,
        {
          classicTweetApi: true,
          ...(classicApiObservationLimit ? { classicApiObservationLimit } : {}),
        }
      );
      const fulfill = vi.fn(async (_response: { status: number; body: string }) => {});
      const request = {
        request: () => ({ url: () => url, method: () => 'GET' }),
        fulfill,
      };
      const allowed = classicApiObservationLimit ?? 3;
      try {
        expect(handler).toBeDefined();
        for (let index = 0; index < allowed; index += 1) {
          await handler!(request);
        }
        expect(routes.classicApiResponses).toHaveLength(allowed);
        expect(fulfill).toHaveBeenCalledTimes(allowed);
        await expect(handler!(request)).rejects.toThrow('Classic fixture API observation overflow');
        expect(routes.classicApiResponses).toHaveLength(allowed);
        expect(fulfill).toHaveBeenCalledTimes(allowed);
      } finally {
        await routes.remove();
      }
    };
    await exercise();
    await exercise(4);
  });
  it('bounds quality image observations and reports route overflow through the owner', async () => {
    const root = resolve(import.meta.dirname, '../../..');
    const images: [Buffer, Buffer, Buffer] = [
      Buffer.from('first'),
      Buffer.from('second'),
      Buffer.from('third'),
    ];
    const url = 'https://pbs.twimg.com/media/GkE1234ABCDEF?format=jpg&name=small';
    type FixtureRoute = {
      request(): { url(): string; resourceType(): string };
      fulfill(response: unknown): Promise<void>;
      abort(reason: string): Promise<void>;
    };
    let handler: ((route: FixtureRoute) => Promise<void>) | undefined;
    const context = Object.assign(new EventEmitter(), {
      route: vi.fn(async (_pattern: string, routeHandler: typeof handler) => {
        handler = routeHandler;
      }),
      unroute: vi.fn(async () => {}),
    });
    const routes = await installPreparation.installFixtureRoutes(context, root, images, images);
    const fulfill = vi.fn(async (_response: unknown) => {});
    const abort = vi.fn(async (_reason: string) => {});
    const request = {
      request: () => ({ url: () => url, resourceType: () => 'image' }),
      fulfill,
      abort,
    };
    try {
      expect(handler).toBeDefined();
      for (let index = 0; index < 248; index += 1) {
        await handler!(request);
      }
      expect(routes.qualityRequests).toHaveLength(248);
      expect(fulfill).toHaveBeenCalledTimes(248);
      await expect(handler!(request)).resolves.toBeUndefined();
      expect(abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
      expect(routes.qualityRequests).toHaveLength(248);
      expect(routes.getQualityRequestOverflow()).toEqual({
        path: '/media/GkE1234ABCDEF',
        name: 'small',
        resourceType: 'image',
        currentCount: 248,
        limit: 248,
      });
      await expect(handler!(request)).resolves.toBeUndefined();
      expect(abort).toHaveBeenCalledTimes(2);
      expect(routes.qualityRequests).toHaveLength(248);
      expect(() => routes.assertNoQualityRequestOverflow()).toThrow(
        'Source-quality request observation overflow'
      );
      expect(() => routes.handoffQualityRequests()).toThrow(
        'Source-quality request observation overflow'
      );
    } finally {
      await routes.remove();
    }
    expect(context.unroute).toHaveBeenCalledOnce();
  });
  it('preserves completed quality observations and bounds the fresh API reuse buffer', async () => {
    const root = resolve(import.meta.dirname, '../../..');
    const images: [Buffer, Buffer, Buffer] = [
      Buffer.from('first'),
      Buffer.from('second'),
      Buffer.from('third'),
    ];
    const url = 'https://pbs.twimg.com/media/GkE1234ABCDEF?format=jpg&name=small';
    type FixtureRoute = {
      request(): { url(): string; resourceType(): string };
      fulfill(response: unknown): Promise<void>;
      abort(reason: string): Promise<void>;
    };
    let handler: ((route: FixtureRoute) => Promise<void>) | undefined;
    const context = Object.assign(new EventEmitter(), {
      route: vi.fn(async (_pattern: string, routeHandler: typeof handler) => {
        handler = routeHandler;
      }),
      unroute: vi.fn(async () => {}),
    });
    const routes = await installPreparation.installFixtureRoutes(context, root, images, images);
    const fulfill = vi.fn(async (_response: unknown) => {});
    const abort = vi.fn(async (_reason: string) => {});
    const request = {
      request: () => ({ url: () => url, resourceType: () => 'image' }),
      fulfill,
      abort,
    };
    try {
      expect(handler).toBeDefined();
      await handler!(request);
      await handler!(request);
      const retired = routes.handoffQualityRequests();
      expect(retired).toHaveLength(2);
      expect(routes.qualityRequests).toEqual([]);
      expect(routes.qualityRequests).not.toBe(retired);
      expect(() => routes.handoffQualityRequests()).toThrow(
        'Quality observations already handed off'
      );
      for (let index = 0; index < 248; index += 1) {
        await handler!(request);
      }
      expect(retired).toHaveLength(2);
      expect(routes.qualityRequests).toHaveLength(248);
      await expect(handler!(request)).resolves.toBeUndefined();
      expect(abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
      expect(routes.qualityRequests).toHaveLength(248);
      expect(() => routes.handoffQualityRequests()).toThrow(
        'Source-quality request observation overflow'
      );
    } finally {
      await routes.remove();
    }
    expect(context.unroute).toHaveBeenCalledOnce();
  });
  it('rejects an unsupported installed userscript browser before filesystem access', async () => {
    const chromium = { launchPersistentContext: vi.fn() };
    await expect(
      userscriptInstall.runUserscriptInstallation({
        browserName: 'firefox',
        chromium,
        root: '/unused',
        output: '/unused',
        headless: false,
      })
    ).rejects.toThrow('HTTPS userscript fixture supports installed Chrome and Edge only');
    expect(chromium.launchPersistentContext).not.toHaveBeenCalled();
  });

  it('admits only the standalone Chrome manager selector and reads no Gallery package', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-manager-preflight-selector-'));
    const inputs = join(root, 'validation', 'windows', 'inputs');
    mkdirSync(inputs, { recursive: true });
    const selector = join(inputs, 'manager-download-preflight.json');
    writeFileSync(selector, JSON.stringify({ scenario: 'manager-download-preflight' }));
    const chromium = {
      launchPersistentContext: vi.fn(async (): Promise<never> => {
        throw new Error('unexpected browser launch');
      }),
    };
    const options = {
      browserName: 'chrome',
      headless: false,
      installation: 'userscript',
      liveUrls: [] as string[],
      output: join(root, 'output'),
      root,
      chromium,
    };
    try {
      for (const changed of [
        { browserName: 'firefox' },
        { installation: 'extension' },
        { headless: true },
        { liveUrls: ['https://x.com/testuser/status/123'] },
      ]) {
        await expect(installProfile.run({ ...options, ...changed })).rejects.toThrow(
          /Manager preflight requires/u
        );
      }
      const otherSelector = join(inputs, 'attachment-filenames.json');
      writeFileSync(otherSelector, '{}');
      await expect(installProfile.run(options)).rejects.toThrow('requires an exclusive selector');
      rmSync(otherSelector);
      writeFileSync(
        selector,
        JSON.stringify({ scenario: 'manager-download-preflight', weaken: true })
      );
      await expect(installProfile.run(options)).rejects.toThrow();
      writeFileSync(selector, JSON.stringify({ scenario: 'manager-download-preflight' }));
      await expect(installProfile.run(options)).rejects.toThrow('fixture-certificate-unavailable');
      const receipt = JSON.parse(
        readFileSync(join(options.output, 'installation-result.json'), 'utf8')
      );
      expect(receipt).toMatchObject({
        status: 'failed',
        scope:
          'Tampermonkey Browser API download admission for one source-known HTTPS loopback JPEG',
        sourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        cleanup: { profileRemoved: true, errorCount: 0 },
      });
      expect(existsSync(join(root, 'dist', 'xcom-enhanced-gallery.user.js'))).toBe(false);
      expect(chromium.launchPersistentContext).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('binds the independent probe to one document, one trusted click and one known JPEG', () => {
    const id = '52e679d6-94e8-4da8-a69d-54f0d25a6590';
    const probe = userscriptInstall.createManagerDownloadPreflightProbe(id);
    expect(probe.sourceSha256).toBe(createHash('sha256').update(probe.source).digest('hex'));
    expect(probe.source).toContain(`// @match ${probe.url}\n`);
    expect(probe.source).toContain('// @grant GM_download\n');
    expect(probe.source).not.toMatch(/@match.*\*|@updateURL|@downloadURL/u);
    expect(() => userscriptInstall.createManagerDownloadPreflightProbe('bad\nid')).toThrow(
      'Invalid probe identity'
    );
    class Button {
      dataset: { download?: string } = {};
      click?: (event: { isTrusted: boolean }) => void;
      addEventListener(_type: string, callback: (event: { isTrusted: boolean }) => void) {
        this.click = callback;
      }
    }
    const button = new Button();
    const request = vi.fn((_options: { onload(): void }) => {});
    const scope = {
      document: { querySelector: () => button },
      HTMLButtonElement: Button,
      GM_download: request,
    };
    runInNewContext(probe.source, { ...scope, location: { href: 'https://x.com/another-page' } });
    expect(button.click).toBeUndefined();
    runInNewContext(probe.source, { ...scope, location: { href: probe.url } });
    expect(button.dataset.download).toBe('ready');
    button.click?.({ isTrusted: false });
    expect(request).not.toHaveBeenCalled();
    button.click?.({ isTrusted: true });
    button.click?.({ isTrusted: true });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: expect.stringMatching(
          /^https:\/\/pbs\.twimg\.com\/media\/[^/?]+\.jpg\?format=jpg&name=orig$/u
        ),
        name: `xeg-manager-preflight-${id}.jpg`,
      })
    );
    request.mock.calls[0]?.[0].onload();
    expect(button.dataset.download).toBe('complete');
  });

  it('requires admitted permission, empty history, and exact manager-owned native completion', () => {
    const before = { status: 'observed', items: [] };
    const native = {
      id: 71,
      state: 'complete',
      interruptReason: null,
      fixtureUrlMatch: true,
      requestedNameMatch: true,
      ownedPathMatch: true,
      expectedSizeMatch: true,
      managerOwnerMatch: true,
    };
    expect(() => userscriptInstall.assertManagerDownloadPreflightReady(true, before)).not.toThrow();
    for (const permission of [false, undefined]) {
      expect(() =>
        userscriptInstall.assertManagerDownloadPreflightReady(permission, before)
      ).toThrow('permission could not be confirmed');
    }
    for (const status of ['api-unavailable', 'query-rejected']) {
      expect(() =>
        userscriptInstall.assertManagerDownloadPreflightReady(true, { status, items: [] })
      ).toThrow('history baseline is unavailable');
    }
    expect(() =>
      userscriptInstall.assertManagerDownloadPreflightReady(true, { ...before, items: [native] })
    ).toThrow('existing fixture history');
    expect(
      userscriptInstall.selectCompletedManagerPreflightDownload(before, {
        ...before,
        items: [native],
      })
    ).toMatchObject({ nativeId: 71, completionSource: 'chrome.downloads.search' });
    for (const mismatch of [
      { managerOwnerMatch: false },
      { requestedNameMatch: false },
      { ownedPathMatch: false },
      { expectedSizeMatch: false },
      { fixtureUrlMatch: false },
      { state: 'interrupted' },
    ]) {
      expect(() =>
        userscriptInstall.selectCompletedManagerPreflightDownload(before, {
          ...before,
          items: [{ ...native, ...mismatch }],
        })
      ).toThrow();
    }
  });

  function nativeObservationPath(args: string[]) {
    return join(args[args.indexOf('-Output') + 1]!, 'userscript-manager-native-permission.json');
  }

  function writeNativeObservation(args: string[], receipt: object) {
    const observationId = args[args.indexOf('-ObservationId') + 1];
    writeFileSync(nativeObservationPath(args), JSON.stringify({ ...receipt, observationId }));
  }

  const nativePrompt = () => ({
    status: 'captured',
    capture: 'uia-only',
    screenshot: 'not-captured',
    permissionGrantAttempted: false,
    truncated: true,
    browserPid: 42,
    creationUtcTicks: '639271195545735820',
    browserSessionId: 2,
    observerSessionId: 2,
    foregroundHandle: '8259362',
    foregroundOwnedAndVisible: true,
    uiaRootProcessId: 42,
    controls: [
      {
        name: "'Tampermonkey'이(가) 추가 승인을 요청했습니다.",
        controlType: 'ControlType.Window',
        depth: 3,
      },
      { name: '허용', controlType: 'ControlType.Button', depth: 8 },
      { name: '거부', controlType: 'ControlType.Button', depth: 8 },
    ],
    promptScope: {
      complete: true,
      reason: null as string | null,
      windowCount: 1,
      nameTruncated: false,
      rootProcessId: 42,
      visitedControls: 6,
      attemptedNodes: 6,
      controls: [
        {
          name: "'Tampermonkey'이(가) 추가 승인을 요청했습니다.",
          controlType: 'ControlType.Window',
          depth: 0,
          isEnabled: true,
          isOffscreen: false,
        },
        {
          name: "'Tampermonkey'이(가) 추가 승인을 요청했습니다.",
          controlType: 'ControlType.Text',
          depth: 1,
          isEnabled: true,
          isOffscreen: false,
        },
        {
          name: '이전에 가능했던 대상:',
          controlType: 'ControlType.Text',
          depth: 2,
          isEnabled: true,
          isOffscreen: false,
        },
        {
          name: '다운로드 관리',
          controlType: 'ControlType.Text',
          depth: 2,
          isEnabled: true,
          isOffscreen: false,
        },
        {
          name: '허용',
          controlType: 'ControlType.Button',
          depth: 1,
          isEnabled: true,
          isOffscreen: false,
        },
        {
          name: '거부',
          controlType: 'ControlType.Button',
          depth: 1,
          isEnabled: true,
          isOffscreen: false,
        },
      ],
    },
  });

  const edgeNativePrompt = () => {
    const prompt = nativePrompt();
    const edgeTitle = '"Tampermonkey" 이(가) 사용 권한을 요청했습니다.';
    prompt.controls[0]!.name = edgeTitle;
    const pane = (depth: number) => ({
      name: '',
      controlType: 'ControlType.Pane',
      depth,
      isEnabled: true,
      isOffscreen: false,
    });
    const named = (name: string, controlType: string, depth: number) => ({
      name,
      controlType,
      depth,
      isEnabled: true,
      isOffscreen: false,
    });
    prompt.promptScope.controls = [
      named(edgeTitle, 'ControlType.Window', 0),
      pane(1),
      pane(2),
      pane(3),
      pane(3),
      pane(4),
      pane(4),
      pane(4),
      named('허용', 'ControlType.Button', 4),
      named('거부', 'ControlType.Button', 4),
      pane(5),
      pane(5),
      named(edgeTitle, 'ControlType.Text', 6),
      pane(6),
      pane(6),
      pane(7),
      pane(8),
      pane(9),
      named('확장은 다음을 할 수 있습니다.', 'ControlType.Text', 10),
      pane(10),
      named('• 다운로드 관리', 'ControlType.Text', 11),
    ];
    prompt.promptScope.visitedControls = prompt.promptScope.controls.length;
    prompt.promptScope.attemptedNodes = prompt.promptScope.controls.length;
    return prompt;
  };

  it('admits only a complete known Edge downloads prompt in the Edge browser', () => {
    expect(userscriptInstall.isObservedNativeDownloadPrompt(edgeNativePrompt(), 'msedge')).toBe(
      true
    );
    expect(userscriptInstall.isObservedNativeDownloadPrompt(edgeNativePrompt(), 'chrome')).toBe(
      false
    );
    const chromeBody = edgeNativePrompt();
    chromeBody.promptScope.controls[18]!.name = '이전에 가능했던 대상:';
    chromeBody.promptScope.controls[20]!.name = '다운로드 관리';
    expect(userscriptInstall.isObservedNativeDownloadPrompt(chromeBody, 'msedge')).toBe(false);
    const edgeBody = nativePrompt();
    edgeBody.promptScope.controls[2]!.name = '확장은 다음을 할 수 있습니다.';
    edgeBody.promptScope.controls[3]!.name = '• 다운로드 관리';
    expect(userscriptInstall.isObservedNativeDownloadPrompt(edgeBody, 'chrome')).toBe(false);
    const extraPermission = edgeNativePrompt();
    extraPermission.promptScope.controls.push({
      name: '방문 기록 읽기',
      controlType: 'ControlType.Text',
      depth: 2,
      isEnabled: true,
      isOffscreen: false,
    });
    extraPermission.promptScope.visitedControls++;
    extraPermission.promptScope.attemptedNodes++;
    expect(userscriptInstall.isObservedNativeDownloadPrompt(extraPermission, 'msedge')).toBe(false);
    const truncated = edgeNativePrompt();
    truncated.promptScope.complete = false;
    truncated.promptScope.reason = 'node-cap';
    expect(userscriptInstall.isObservedNativeDownloadPrompt(truncated, 'msedge')).toBe(false);
  });

  const edgeWarning = () => ({
    status: 'captured',
    mode: 'after-permission' as 'after-permission' | 'warning-first',
    capture: 'uia-only',
    screenshot: 'not-captured',
    laterAttempted: false,
    browserPid: 42,
    creationUtcTicks: '639271195545735820',
    browserSessionId: 2,
    originalPermissionHandle: '8259362',
    warningHandle: '8259364',
    warningScope: {
      complete: true,
      reason: null as string | null,
      visitedControls: 14,
      attemptedNodes: 14,
      controls: [
        ['ControlType.Pane', '개발자 모드에서 확장 사용 해제', 0],
        ['ControlType.Text', '개발자 모드에서 확장 사용 해제', 1],
        ['ControlType.Pane', '', 2],
        ['ControlType.Pane', '', 3],
        ['ControlType.Pane', '', 4],
        ['ControlType.Button', '닫기', 4],
        ['ControlType.Pane', '', 4],
        ['ControlType.Text', '개발자 모드에서 확장 사용 해제', 5],
        ['ControlType.Pane', '', 5],
        ['ControlType.Pane', '', 5],
        ['ControlType.Button', '확장 사용 해제', 5],
        ['ControlType.Button', '나중에', 5],
        [
          'ControlType.Text',
          '개발자 모드에서 확장을 실행하면 장치를 손상시킬 수 있습니다. 개발자가 아닌 경우 개발자 모드에서 확장 사용을 해제하여 장치를 보호하세요.',
          6,
        ],
        ['ControlType.Hyperlink', '자세히 알아보기', 6],
      ].map(([controlType, name, depth]) => ({
        controlType,
        name,
        depth,
        isEnabled: true,
        isOffscreen: false,
      })),
    },
  });

  const initialEdgeWarning = () => {
    const warning = edgeWarning();
    const foregroundHandle = warning.warningHandle;
    const creationUtcTicks = warning.creationUtcTicks;
    return {
      status: 'captured',
      capture: 'uia-only',
      screenshot: 'not-captured',
      permissionGrantAttempted: false,
      truncated: false,
      visitedControls: 15,
      browserPid: 42,
      uiaRootProcessId: 42,
      browserSessionId: 2,
      observerSessionId: 2,
      creationUtcTicks,
      foregroundHandle,
      foregroundOwnedAndVisible: true,
      controls: warning.warningScope.controls,
      promptScope: {
        complete: false,
        reason: 'prompt-window-not-unique',
        visitedControls: 0,
        attemptedNodes: 0,
      },
      windowOwnership: {
        browserPid: 42,
        foregroundIsOwned: true,
        foregroundPid: 42,
        foregroundHandle,
        creationUtcTicks,
        browserSessionId: 2,
        observerSessionId: 2,
        ownedVisibleWindowCount: 1,
        ownedVisibleHandles: [foregroundHandle],
      },
      identityRecheck: {
        sameCreation: true,
        sameForeground: true,
        afterForegroundOwned: true,
        originalForegroundOwnedAndVisible: true,
        ownedVisibleWindowEnumeration: 'complete',
        beforeForegroundHandle: foregroundHandle,
        afterForegroundHandle: foregroundHandle,
        beforeCreationUtcTicks: creationUtcTicks,
        afterCreationUtcTicks: creationUtcTicks,
        afterForegroundPid: 42,
      },
    };
  };

  const ownedForegroundDrift = () => ({
    status: 'skipped',
    stage: 'identity-recheck',
    reason: 'window-identity-changed',
    capture: 'uia-only',
    screenshot: 'not-captured',
    permissionGrantAttempted: false,
    windowOwnership: {
      browserPid: 18556,
      foregroundPid: 18556,
      foregroundHandle: '4391416',
      foregroundIsOwned: true,
      creationUtcTicks: '639295513666172340',
      browserSessionId: 2,
      observerSessionId: 2,
      ownedVisibleWindowCount: 2,
      ownedVisibleHandles: ['4391416', '9240878'],
    },
    identityRecheck: {
      ownedVisibleWindowCount: 3,
      ownedVisibleHandles: ['2426246', '4391416', '9240878'],
      afterForegroundHandle: '2426246',
      sameForeground: false,
      afterForegroundOwned: true,
      ownedVisibleWindowEnumeration: 'complete',
      sameCreation: true,
      beforeCreationUtcTicks: '639295513666172340',
      afterCreationUtcTicks: '639295513666172340',
      beforeForegroundHandle: '4391416',
      originalForegroundOwnedAndVisible: true,
      afterForegroundPid: 18556,
    },
    promptScope: { ...edgeNativePrompt().promptScope, rootProcessId: 18556 },
  });

  it('admits only fixture11 owned foreground drift for fresh warning inspection', () => {
    const candidate = {
      browserPid: 18556,
      creationUtcTicks: '639295513666172340',
      browserSessionId: 2,
      foregroundHandle: '2426246',
    };
    expect(userscriptInstall.observedOwnedEdgeForegroundDrift(ownedForegroundDrift())).toEqual(
      candidate
    );
    const alterations: Array<(receipt: ReturnType<typeof ownedForegroundDrift>) => void> = [
      (r) => {
        r.reason = 'browser-profile-unverified';
      },
      (r) => {
        r.permissionGrantAttempted = true;
      },
      (r) => {
        r.windowOwnership.foregroundPid = 77;
      },
      (r) => {
        r.windowOwnership.creationUtcTicks = '639295513666172341';
      },
      (r) => {
        r.windowOwnership.browserSessionId = 3;
      },
      (r) => {
        r.windowOwnership.foregroundIsOwned = false;
      },
      (r) => {
        r.identityRecheck.afterForegroundPid = 77;
      },
      (r) => {
        r.identityRecheck.afterCreationUtcTicks = '639295513666172341';
      },
      (r) => {
        r.identityRecheck.afterForegroundHandle = '4391416';
      },
      (r) => {
        r.identityRecheck.afterForegroundHandle = '7777777';
      },
      (r) => {
        r.identityRecheck.originalForegroundOwnedAndVisible = false;
      },
      (r) => {
        r.identityRecheck.ownedVisibleWindowEnumeration = 'unavailable';
      },
      (r) => {
        r.identityRecheck.ownedVisibleHandles = ['2426246', '9240878'];
      },
      (r) => {
        r.identityRecheck.ownedVisibleWindowCount = 9;
      },
      (r) => {
        r.promptScope.complete = false;
      },
      (r) => {
        r.promptScope.controls[20]!.name = 'Other permission';
      },
    ];
    for (const alter of alterations) {
      const receipt = ownedForegroundDrift();
      alter(receipt);
      expect(userscriptInstall.observedOwnedEdgeForegroundDrift(receipt)).toBeNull();
    }
  });

  it('admits only a stable owned initial Edge warning before any permission action', () => {
    const initial = initialEdgeWarning();
    expect(userscriptInstall.isObservedInitialEdgeWarning(initial)).toBe(true);
    const warning = edgeWarning();
    warning.mode = 'warning-first';
    Object.assign(warning, {
      originalPermissionHandle: null,
      warningHandle: initial.foregroundHandle,
    });
    expect(userscriptInstall.isObservedEdgeWarning(warning, initial, 'warning-first')).toBe(true);
    warning.originalPermissionHandle = '8259362';
    expect(userscriptInstall.isObservedEdgeWarning(warning, initial, 'warning-first')).toBe(false);

    const changedOwnership = initialEdgeWarning();
    changedOwnership.windowOwnership.foregroundIsOwned = false;
    expect(userscriptInstall.isObservedInitialEdgeWarning(changedOwnership)).toBe(false);
    const changedRecheck = initialEdgeWarning();
    changedRecheck.identityRecheck.sameForeground = false;
    expect(userscriptInstall.isObservedInitialEdgeWarning(changedRecheck)).toBe(false);
    const attempted = initialEdgeWarning();
    attempted.permissionGrantAttempted = true;
    expect(userscriptInstall.isObservedInitialEdgeWarning(attempted)).toBe(false);
    const unknownControl = initialEdgeWarning();
    unknownControl.controls[11]!.name = 'Unknown';
    expect(userscriptInstall.isObservedInitialEdgeWarning(unknownControl)).toBe(false);
  });

  it('admits only a complete owned Edge warning with one visible Later control', () => {
    const original = edgeNativePrompt();
    expect(userscriptInstall.isObservedEdgeWarning(edgeWarning(), original)).toBe(true);
    const extraPane = edgeWarning();
    extraPane.warningScope.controls.push({
      controlType: 'ControlType.Pane',
      name: '',
      depth: 4,
      isEnabled: true,
      isOffscreen: false,
    });
    extraPane.warningScope.visitedControls++;
    extraPane.warningScope.attemptedNodes++;
    expect(userscriptInstall.isObservedEdgeWarning(extraPane, original)).toBe(true);
    const changedPid = edgeWarning();
    changedPid.browserPid = 43;
    expect(userscriptInstall.isObservedEdgeWarning(changedPid, original)).toBe(false);
    const extraName = edgeWarning();
    extraName.warningScope.controls.push({
      controlType: 'ControlType.Text',
      name: 'Unknown',
      depth: 4,
      isEnabled: true,
      isOffscreen: false,
    });
    extraName.warningScope.visitedControls++;
    extraName.warningScope.attemptedNodes++;
    expect(userscriptInstall.isObservedEdgeWarning(extraName, original)).toBe(false);
    const duplicateLater = edgeWarning();
    duplicateLater.warningScope.controls.push({
      controlType: 'ControlType.Button',
      name: '나중에',
      depth: 5,
      isEnabled: true,
      isOffscreen: false,
    });
    duplicateLater.warningScope.visitedControls++;
    duplicateLater.warningScope.attemptedNodes++;
    expect(userscriptInstall.isObservedEdgeWarning(duplicateLater, original)).toBe(false);
    const disabled = edgeWarning();
    disabled.warningScope.controls[11]!.isEnabled = false;
    expect(userscriptInstall.isObservedEdgeWarning(disabled, original)).toBe(false);
    const incomplete = edgeWarning();
    incomplete.warningScope.complete = false;
    expect(userscriptInstall.isObservedEdgeWarning(incomplete, original)).toBe(false);
    const crossProcess = edgeWarning();
    crossProcess.warningScope.complete = false;
    crossProcess.warningScope.reason = 'cross-process';
    Object.assign(crossProcess.warningScope, {
      rejectedControl: {
        processId: 0,
        controlType: 'ControlType.Pane',
        name: 'provider',
        depth: 1,
        processIdSupported: false,
        nativeWindowHandleSupported: false,
        providerDescriptionSupported: true,
      },
    });
    expect(userscriptInstall.isObservedEdgeWarning(crossProcess, original)).toBe(false);
  });

  it('keeps the separate warning helper ASCII, bounded, and free of focus or input injection', () => {
    const path = resolve(
      import.meta.dirname,
      '../../../validation/windows/manager-edge-warning-window.ps1'
    );
    const source = readFileSync(path);
    expect(source.every((byte) => byte < 128)).toBe(true);
    const script = source.toString('ascii');
    expect(script).toContain('function Test-ExactWarning {');
    expect(script).toContain('function Test-SameWarningScope {');
    expect(script).toContain('function Get-CompleteTree {');
    expect(script).toContain('[IntPtr]::new([int64]::Parse($OriginalPermissionHandle))');
    expect(script.match(/IsOwned\(\$oldHandle, \[uint32\]\$BrowserPid\)/gu)).toHaveLength(3);
    expect(script).not.toContain('GetFirstChild($oldRoot)');
    expect(script).not.toContain('prior-permission-cross-process');
    expect(script).toContain("[ValidateSet('after-permission','warning-first')]");
    expect(script).toContain("$Mode -ceq 'warning-first' -and $OriginalPermissionHandle");
    expect(script).toContain('$ExpectedWarningHandle -cne $warningHandle');
    expect(script).toContain('$capture.mode -cne $Mode');
    expect(script).toContain("} else { '[redacted]' }");
    expect(script).toContain('$rejectedControl.nameLength = $name.Length');
    expect(script).toContain(
      '$rejectedControl.controlType = $type.Substring(0, [Math]::Min(80, $type.Length))'
    );
    expect(script).toContain('rejectedControl = $inspection.rejectedControl');
    expect(script).toContain('GetCurrentPropertyValue(');
    expect(script).toContain('::ProcessIdProperty, $true)');
    expect(script).toContain('::NativeWindowHandleProperty, $true)');
    expect(script).toContain('::ProviderDescriptionProperty, $true)');
    expect(script).toContain('::NotSupported');
    expect(script).toContain('$rejectedControl.providerDescriptionSupported = -not');
    expect(script).not.toContain('$rejectedControl.providerDescription =');
    expect(script).toContain('$attempted -ge 128');
    expect(script).toContain('$pattern.Invoke()');
    expect(script).not.toMatch(/SetForegroundWindow|SendInput|CopyFromScreen|BitBlt/u);
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const escapedPath = path.replaceAll("'", "''");
    const parsed = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$tokens=$null; $errors=$null; [System.Management.Automation.Language.Parser]::ParseFile('${escapedPath}',[ref]$tokens,[ref]$errors) > $null; if ($errors.Count) { $errors | ForEach-Object { Write-Error $_ }; exit 1 }`,
      ],
      { encoding: 'utf8', timeout: 20_000 }
    );
    expect(parsed.error).toBeUndefined();
    expect(parsed.status, parsed.stderr).toBe(0);
  }, 30_000);

  it('runs the warning action once only after a safely skipped permission action', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-edge-warning-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const original = edgeNativePrompt();
    const originalAction = {
      status: 'skipped',
      reason: 'action-identity-or-prompt-mismatch',
      permissionGrantAttempted: false,
      browserPid: 42,
      creationUtcTicks: original.creationUtcTicks,
      browserSessionId: 2,
      foregroundHandle: '8259364',
    };
    writeFileSync(
      join(output, 'userscript-manager-native-permission.json'),
      JSON.stringify(original)
    );
    writeFileSync(
      join(output, 'userscript-manager-native-permission-action.json'),
      JSON.stringify(originalAction)
    );
    let permissionGranted = false;
    let askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
    const context = { pages: () => [options] };
    const options = {
      isClosed: () => false,
      url: () => 'chrome-extension://owned/options.html',
      evaluate: vi.fn(async () => permissionGranted),
    };
    const ask = {
      isClosed: () => false,
      context: () => context,
      url: () => askUrl,
    };
    const cdp = { send: vi.fn(async () => ({ processInfo: [{ type: 'browser', id: 42 }] })) };
    let warning = edgeWarning();
    const run = vi.fn(async (_file: string, args: string[]) => {
      writeFileSync(
        join(
          output,
          args.includes('-InvokeLater')
            ? 'userscript-manager-edge-warning-action.json'
            : 'userscript-manager-edge-warning.json'
        ),
        JSON.stringify(
          args.includes('-InvokeLater')
            ? { ...warning, status: 'invoked', laterAttempted: true }
            : warning
        )
      );
    });
    try {
      const result = await userscriptInstall.dismissObservedEdgeWarningOnce(
        cdp,
        root,
        output,
        profile,
        ask,
        'owned',
        context,
        original,
        originalAction,
        run
      );
      expect(result.status).toBe('invoked');
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]?.[1]).toContain('-InvokeLater');
      expect(run.mock.calls[0]?.[1]).toContain('after-permission');
      expect(run.mock.calls[0]?.[1]).toContain('-OriginalPermissionHandle');
      expect(run.mock.calls[0]?.[1]).toContain(original.foregroundHandle);
      expect(run.mock.calls[0]?.[1]).toContain(originalAction.foregroundHandle);
      expect(
        readFileSync(join(output, 'userscript-manager-native-permission-initial.json'), 'utf8')
      ).toBe(JSON.stringify(original));
      run.mockClear();
      const invokedAction = { ...originalAction, permissionGrantAttempted: true };
      const rejected = await userscriptInstall.dismissObservedEdgeWarningOnce(
        cdp,
        root,
        output,
        profile,
        ask,
        'owned',
        context,
        original,
        invokedAction,
        run
      );
      expect(rejected.status).toBe('skipped');
      expect(run).not.toHaveBeenCalled();
      warning = edgeWarning();
      warning.warningScope.controls[11]!.isEnabled = false;
      const rejectedWarning = await userscriptInstall.dismissObservedEdgeWarningOnce(
        cdp,
        root,
        output,
        profile,
        ask,
        'owned',
        context,
        original,
        originalAction,
        run
      );
      expect(rejectedWarning.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      run.mockClear();
      askUrl = 'chrome-extension://other/ask.html?aid=opaque';
      expect(
        (
          await userscriptInstall.dismissObservedEdgeWarningOnce(
            cdp,
            root,
            output,
            profile,
            ask,
            'owned',
            context,
            original,
            originalAction,
            run
          )
        ).status
      ).toBe('skipped');
      expect(run).not.toHaveBeenCalled();
      askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
      permissionGranted = true;
      expect(
        (
          await userscriptInstall.dismissObservedEdgeWarningOnce(
            cdp,
            root,
            output,
            profile,
            ask,
            'owned',
            context,
            original,
            originalAction,
            run
          )
        ).status
      ).toBe('skipped');
      expect(run).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('makes one bounded Edge warning recovery and one permission retry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-edge-warning-sequence-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const context = { pages: () => [options] };
    const options = {
      isClosed: () => false,
      url: () => 'chrome-extension://owned/options.html',
      evaluate: vi.fn(async () => false),
    };
    const ask = {
      isClosed: () => false,
      context: () => context,
      url: () => 'chrome-extension://owned/ask.html?aid=opaque',
    };
    const cdp = { send: vi.fn(async () => ({ processInfo: [{ type: 'browser', id: 42 }] })) };
    let firstActionUnverified = false;
    let firstActionReason = 'action-identity-or-prompt-mismatch';
    let nativeActions = 0;
    const run = vi.fn(async (_file: string, args: string[]) => {
      const warningHelper = args.some((arg) => arg.endsWith('manager-edge-warning-window.ps1'));
      const invoke = args.includes('-InvokeLater') || args.includes('-InvokeAllow');
      const target = warningHelper
        ? invoke
          ? 'userscript-manager-edge-warning-action.json'
          : 'userscript-manager-edge-warning.json'
        : invoke
          ? 'userscript-manager-native-permission-action.json'
          : 'userscript-manager-native-permission.json';
      let receipt: object;
      if (warningHelper) {
        receipt = invoke
          ? { ...edgeWarning(), status: 'invoked', laterAttempted: true }
          : edgeWarning();
      } else if (!invoke) {
        writeNativeObservation(args, edgeNativePrompt());
        return;
      } else {
        nativeActions++;
        receipt =
          nativeActions === 1
            ? {
                status: firstActionUnverified ? 'unverified-after-invoke' : 'skipped',
                reason: firstActionUnverified ? 'native-capture-unavailable' : firstActionReason,
                capture: 'uia-only',
                screenshot: 'not-captured',
                permissionGrantAttempted: firstActionUnverified,
                browserPid: 42,
                creationUtcTicks: '639271195545735820',
                browserSessionId: 2,
                foregroundHandle: '8259364',
              }
            : {
                status: 'invoked',
                capture: 'uia-only',
                screenshot: 'not-captured',
                permissionGrantAttempted: true,
                postProcessStable: true,
                postForegroundOwned: true,
              };
      }
      writeFileSync(join(output, target), JSON.stringify(receipt));
    });
    try {
      const result = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
      expect(result.action.status).toBe('skipped');
      expect(result.warning?.status).toBe('invoked');
      expect(result.retry?.status).toBe('invoked');
      expect(run).toHaveBeenCalledTimes(6);
      expect(nativeActions).toBe(2);
      run.mockClear();
      nativeActions = 0;
      firstActionUnverified = true;
      const unverified = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
      expect(unverified.action.status).toBe('unverified-after-invoke');
      expect(unverified.warning).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(2);
      run.mockClear();
      nativeActions = 0;
      firstActionUnverified = false;
      firstActionReason = 'prior-permission-cross-process';
      const unsafe = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
      expect(unsafe.action.status).toBe('skipped');
      expect(unsafe.warning).toEqual({ status: 'skipped', reason: 'predecessor-not-safe' });
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles an owned Edge warning before any permission action, then captures permission anew', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-edge-warning-first-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    let askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
    let permissionGranted = false;
    let optionsCount = 1;
    let currentPid = 42;
    let nativeCaptures = 0;
    let nativeActions = 0;
    let initial = initialEdgeWarning();
    let retryPrompt = edgeNativePrompt();
    let warningCapture = {
      ...edgeWarning(),
      mode: 'warning-first' as const,
      originalPermissionHandle: null,
      warningHandle: initial.foregroundHandle,
    };
    let warningAction = { ...warningCapture, status: 'invoked', laterAttempted: true };
    const options = {
      isClosed: () => false,
      url: () => 'chrome-extension://owned/options.html',
      evaluate: vi.fn(async () => permissionGranted),
    };
    const context = { pages: () => Array.from({ length: optionsCount }, () => options) };
    const ask = { isClosed: () => false, context: () => context, url: () => askUrl };
    const cdp = {
      send: vi.fn(async () => ({ processInfo: [{ type: 'browser', id: currentPid }] })),
    };
    const run = vi.fn(async (_file: string, args: string[]) => {
      const isWarning = args.some((arg) => arg.endsWith('manager-edge-warning-window.ps1'));
      const isAction = args.includes('-InvokeLater') || args.includes('-InvokeAllow');
      if (isWarning) {
        expect(args).toContain('warning-first');
        expect(args).not.toContain('-OriginalPermissionHandle');
        expect(args[args.indexOf('-ExpectedWarningHandle') + 1]).toBe(initial.foregroundHandle);
        writeFileSync(
          join(
            output,
            isAction
              ? 'userscript-manager-edge-warning-action.json'
              : 'userscript-manager-edge-warning.json'
          ),
          JSON.stringify(isAction ? warningAction : warningCapture)
        );
      } else if (isAction) {
        nativeActions++;
        writeFileSync(
          join(output, 'userscript-manager-native-permission-action.json'),
          JSON.stringify({
            status: 'invoked',
            capture: 'uia-only',
            screenshot: 'not-captured',
            permissionGrantAttempted: true,
            postProcessStable: true,
            postForegroundOwned: true,
          })
        );
      } else {
        nativeCaptures++;
        writeNativeObservation(args, nativeCaptures === 1 ? initial : retryPrompt);
      }
    });
    const execute = async () => {
      nativeCaptures = 0;
      nativeActions = 0;
      run.mockClear();
      return userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
    };
    try {
      const result = await execute();
      expect(result.action).toEqual({
        status: 'skipped',
        reason: 'warning-before-permission-action',
        permissionGrantAttempted: false,
      });
      expect(result.warning?.status).toBe('invoked');
      expect(result.retry?.status).toBe('invoked');
      expect(run).toHaveBeenCalledTimes(5);
      expect(nativeActions).toBe(1);
      expect(
        JSON.parse(
          readFileSync(join(output, 'userscript-manager-native-permission-initial.json'), 'utf8')
        )
      ).toMatchObject(initial);

      askUrl = 'chrome-extension://other/ask.html?aid=opaque';
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
      optionsCount = 2;
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      optionsCount = 1;
      permissionGranted = true;
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      permissionGranted = false;
      currentPid = 43;
      expect(await execute()).toMatchObject({
        status: 'unavailable',
        reason: 'receipt-browser-mismatch',
      });
      expect(run).toHaveBeenCalledOnce();
      currentPid = 42;

      warningCapture = { ...warningCapture, warningHandle: '8259365' };
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledTimes(2);
      warningCapture = { ...warningCapture, warningHandle: initial.foregroundHandle };
      warningCapture.warningScope.complete = false;
      warningCapture.warningScope.reason = 'cross-process';
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledTimes(2);
      warningCapture.warningScope.complete = true;
      warningCapture.warningScope.reason = null;
      warningAction = { ...warningAction, warningHandle: '8259365' };
      expect((await execute()).warning?.status).toBe('unavailable');
      expect(run).toHaveBeenCalledTimes(3);
      warningAction = { ...warningAction, warningHandle: initial.foregroundHandle };

      retryPrompt = edgeNativePrompt();
      retryPrompt.promptScope.complete = false;
      expect((await execute()).retry?.status).toBe('skipped');
      expect(run).toHaveBeenCalledTimes(4);
      expect(nativeActions).toBe(0);
      initial = initialEdgeWarning();
      initial.identityRecheck.sameCreation = false;
      expect((await execute()).warning).toBeUndefined();
      expect(run).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('inspects a fixture11 owned foreground drift without granting permission first', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-edge-owned-drift-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const initial = ownedForegroundDrift();
    const identity = userscriptInstall.observedOwnedEdgeForegroundDrift(initial)!;
    const warning = {
      ...edgeWarning(),
      mode: 'warning-first' as const,
      originalPermissionHandle: null,
      browserPid: identity.browserPid,
      creationUtcTicks: identity.creationUtcTicks,
      browserSessionId: identity.browserSessionId,
      warningHandle: identity.foregroundHandle,
    };
    let warningCapture = warning;
    let askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
    let permissionGranted = false;
    let optionsCount = 1;
    let currentPid = identity.browserPid;
    let nativeCaptures = 0;
    let nativeActions = 0;
    const retryPrompt = edgeNativePrompt();
    retryPrompt.browserPid = identity.browserPid;
    retryPrompt.uiaRootProcessId = identity.browserPid;
    retryPrompt.creationUtcTicks = identity.creationUtcTicks;
    retryPrompt.promptScope.rootProcessId = identity.browserPid;
    retryPrompt.foregroundHandle = '4391416';
    const options = {
      isClosed: () => false,
      url: () => 'chrome-extension://owned/options.html',
      evaluate: vi.fn(async () => permissionGranted),
    };
    const context = { pages: () => Array.from({ length: optionsCount }, () => options) };
    const ask = { isClosed: () => false, context: () => context, url: () => askUrl };
    const cdp = {
      send: vi.fn(async () => ({ processInfo: [{ type: 'browser', id: currentPid }] })),
    };
    const run = vi.fn(async (_file: string, args: string[]) => {
      const warningHelper = args.some((arg) => arg.endsWith('manager-edge-warning-window.ps1'));
      const invoke = args.includes('-InvokeLater') || args.includes('-InvokeAllow');
      if (warningHelper) {
        expect(args).toContain('warning-first');
        expect(args).not.toContain('-OriginalPermissionHandle');
        expect(args[args.indexOf('-ExpectedWarningHandle') + 1]).toBe('2426246');
        writeFileSync(
          join(
            output,
            invoke
              ? 'userscript-manager-edge-warning-action.json'
              : 'userscript-manager-edge-warning.json'
          ),
          JSON.stringify(
            invoke ? { ...warningCapture, status: 'invoked', laterAttempted: true } : warningCapture
          )
        );
      } else if (invoke) {
        nativeActions++;
        writeFileSync(
          join(output, 'userscript-manager-native-permission-action.json'),
          JSON.stringify({
            status: 'invoked',
            capture: 'uia-only',
            screenshot: 'not-captured',
            permissionGrantAttempted: true,
            postProcessStable: true,
            postForegroundOwned: true,
          })
        );
      } else {
        nativeCaptures++;
        writeNativeObservation(args, nativeCaptures === 1 ? initial : retryPrompt);
      }
    });
    const execute = async () => {
      nativeCaptures = 0;
      nativeActions = 0;
      run.mockClear();
      return userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
    };
    try {
      const result = await execute();
      expect(result.warningEntryKind).toBe('owned-foreground-drift');
      expect(result.inspectionCandidate).toEqual(identity);
      expect(result.action).toEqual({
        status: 'skipped',
        reason: 'warning-before-permission-action',
        permissionGrantAttempted: false,
      });
      expect(result.warning?.status).toBe('invoked');
      expect(result.retry?.status).toBe('invoked');
      expect(nativeActions).toBe(1);
      expect(run).toHaveBeenCalledTimes(5);
      expect(
        JSON.parse(
          readFileSync(join(output, 'userscript-manager-native-permission-initial.json'), 'utf8')
        )
      ).toMatchObject(initial);

      askUrl = 'chrome-extension://other/ask.html?aid=opaque';
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      askUrl = 'chrome-extension://owned/ask.html?aid=opaque';
      optionsCount = 2;
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      optionsCount = 1;
      permissionGranted = true;
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledOnce();
      permissionGranted = false;
      currentPid = 77;
      expect(await execute()).toMatchObject({
        status: 'unavailable',
        reason: 'receipt-browser-mismatch',
      });
      expect(run).toHaveBeenCalledOnce();
      currentPid = identity.browserPid;
      warningCapture = { ...warning, warningHandle: '7777777' };
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledTimes(2);
      warningCapture = { ...warning, warningScope: { ...warning.warningScope, complete: false } };
      expect((await execute()).warning?.status).toBe('skipped');
      expect(run).toHaveBeenCalledTimes(2);
      initial.reason = 'browser-profile-unverified';
      expect((await execute()).warning).toBeUndefined();
      expect(run).toHaveBeenCalledOnce();
      initial.reason = 'window-identity-changed';
      initial.permissionGrantAttempted = true;
      expect((await execute()).warning).toBeUndefined();
      expect(run).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a changed native title, extra permission, ambiguous Allow, and mismatched process', () => {
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(nativePrompt())).toBe(true);
    const wrongTitle = nativePrompt();
    wrongTitle.promptScope.controls[0]!.name = 'Another extension requested approval';
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(wrongTitle)).toBe(false);
    const otherPermission = nativePrompt();
    otherPermission.promptScope.controls.push({
      name: '방문 기록 읽기',
      controlType: 'ControlType.Text',
      depth: 2,
      isEnabled: true,
      isOffscreen: false,
    });
    otherPermission.promptScope.visitedControls++;
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(otherPermission)).toBe(false);
    const ambiguousAllow = nativePrompt();
    ambiguousAllow.promptScope.controls.push({
      name: '허용',
      controlType: 'ControlType.Button',
      depth: 1,
      isEnabled: true,
      isOffscreen: false,
    });
    ambiguousAllow.promptScope.visitedControls++;
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(ambiguousAllow)).toBe(false);
    const differentProcess = nativePrompt();
    differentProcess.uiaRootProcessId = 77;
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(differentProcess)).toBe(false);
    const incompleteScope = nativePrompt();
    incompleteScope.promptScope.complete = false;
    incompleteScope.promptScope.reason = 'depth-cap';
    incompleteScope.promptScope.controls.pop();
    incompleteScope.promptScope.visitedControls--;
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(incompleteScope)).toBe(false);
    const disabledAllow = nativePrompt();
    disabledAllow.promptScope.controls[4]!.isEnabled = false;
    expect(userscriptInstall.isObservedChromeNativeDownloadPrompt(disabledAllow)).toBe(false);
  });

  it('requires a current owned manager ask before guarded native Invoke', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-native-invoke-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const context = {};
    let closed = false;
    let url = 'chrome-extension://owned/ask.html?aid=opaque';
    let promptReceipt = nativePrompt();
    const ask = { isClosed: () => closed, context: () => context, url: () => url };
    const cdp = { send: vi.fn(async () => ({ processInfo: [{ type: 'browser', id: 42 }] })) };
    const run = vi.fn(async (_file: string, args: string[], _options: unknown) => {
      if (!args.includes('-InvokeAllow')) {
        writeNativeObservation(args, promptReceipt);
        return;
      }
      writeFileSync(
        join(output, 'userscript-manager-native-permission-action.json'),
        JSON.stringify({
          status: 'invoked',
          capture: 'uia-only',
          screenshot: 'not-captured',
          permissionGrantAttempted: true,
          postProcessStable: true,
          postForegroundOwned: true,
        })
      );
    });
    try {
      closed = true;
      const skipped = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'chrome',
        ask,
        'owned',
        context,
        run
      );
      expect(skipped.action).toEqual({ status: 'skipped', reason: 'manager-ask-not-current' });
      expect(run).toHaveBeenCalledOnce();
      run.mockClear();
      closed = false;
      url = 'chrome-extension://other/ask.html?aid=opaque';
      const otherManager = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'chrome',
        ask,
        'owned',
        context,
        run
      );
      expect(otherManager.action).toEqual({ status: 'skipped', reason: 'manager-ask-not-current' });
      expect(run).toHaveBeenCalledOnce();
      run.mockClear();
      url = 'chrome-extension://owned/ask.html?aid=opaque';
      promptReceipt = nativePrompt();
      promptReceipt.promptScope.complete = false;
      promptReceipt.promptScope.reason = 'depth-cap';
      promptReceipt.promptScope.controls.pop();
      promptReceipt.promptScope.visitedControls--;
      const incomplete = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'chrome',
        ask,
        'owned',
        context,
        run
      );
      expect(incomplete.action).toEqual({ status: 'skipped', reason: 'prompt-scope-depth-cap' });
      expect(run).toHaveBeenCalledOnce();
      run.mockClear();
      promptReceipt = nativePrompt();
      const invoked = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'chrome',
        ask,
        'owned',
        context,
        run
      );
      expect(invoked.action.status).toBe('invoked');
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]?.[1]).toEqual(
        expect.arrayContaining([
          '-InvokeAllow',
          '-ExpectedCreationUtcTicks',
          '639271195545735820',
          '-ExpectedSessionId',
          '2',
          '-ExpectedForegroundHandle',
          '8259362',
        ])
      );
      expect(cdp.send).toHaveBeenCalledWith('SystemInfo.getProcessInfo');
      run.mockClear();
      promptReceipt = edgeNativePrompt();
      const edgeInvoked = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        context,
        run
      );
      expect(edgeInvoked.action.status).toBe('invoked');
      expect(run.mock.calls[1]?.[1]).toEqual(
        expect.arrayContaining(['-BrowserName', 'msedge', '-InvokeAllow'])
      );
      run.mockClear();
      const otherContext = await userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'msedge',
        ask,
        'owned',
        {},
        run
      );
      expect(otherContext.action).toEqual({ status: 'skipped', reason: 'manager-ask-not-current' });
      expect(run).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps native permission evidence UIA-only and bound to the browser process', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../../validation/windows/manager-permission-window.ps1'),
      'utf8'
    );
    expect(source).not.toMatch(
      /CopyFromScreen|PrintWindow|BitBlt|System\.Drawing|GetWindowRect|SendInput/u
    );
    expect(source.match(/\[XegPermissionWindow\]::SetForegroundWindow\([^)]*\)/gu)).toEqual([
      '[XegPermissionWindow]::SetForegroundWindow($OriginalForeground)',
    ]);
    expect(source).toContain("screenshot = 'not-captured'");
    expect(source).toContain('@($child, ($depth + 1))');
    for (const proof of [
      'browserPid =',
      'creationUtcTicks =',
      'browserSessionId =',
      'foregroundHandle =',
      'foregroundOwnedAndVisible =',
      'uiaRootProcessId =',
    ]) {
      expect(source).toContain(proof);
    }
  });

  it('limits native Edge refocus to one owned, complete prompt in the expected process', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../../validation/windows/manager-permission-window.ps1'),
      'ascii'
    );
    const start = source.indexOf('function Test-EdgeRefocusEligibility {');
    const end = source.indexOf('\n\nfunction Invoke-OneTimeEdgePromptRefocus {', start);
    const finalStart = source.indexOf('function Test-FinalInvokeIdentity {');
    const finalEnd = source.indexOf('\n\ntry {', finalStart);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(finalStart).toBeGreaterThan(end);
    expect(finalEnd).toBeGreaterThan(finalStart);
    const helper = `${source.slice(start, end)}\n${source.slice(finalStart, finalEnd)}`;
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const result = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${helper}
$base = @{
    CandidateBrowserName = 'msedge'; CandidateInvokeAllow = $true;
    CandidateBrowserPid = 16616; ExpectedCreation = '639295430255644860';
    ActualCreation = '639295430255644860'; ExpectedSession = 2; ActualSession = 2;
    ExpectedHandle = '2033082'; OriginalHandle = '2033082'; CurrentHandle = '329022';
    CurrentPid = 16616; SameCreation = $true; OriginalOwned = $true; CurrentOwned = $true;
    WindowEnumeration = 'complete'; OwnedVisibleHandles = @('329022','2033082','1442762');
    PromptComplete = $true; PromptNameTruncated = $false; PromptWindowCount = 1
}
function Test-Case([string]$Key, $Value) {
    $candidate = $base.Clone()
    if ($Key) { $candidate[$Key] = $Value }
    return [bool](Test-EdgeRefocusEligibility @candidate)
}
$finalState = @{
    sameCreation = $true; sameForeground = $false;
    originalOwned = $true; currentOwned = $true; enumeration = 'complete';
    allowProcessId = 16616; allowEnabled = $true; allowOffscreen = $false
}
function Test-FinalCase([string]$Key, $Value, [string]$Browser = 'msedge',
    [bool]$Attempted = $false) {
    $state = $finalState.Clone()
    if ($Key) { $state[$Key] = $Value }
    return [bool](Test-FinalEdgeRefocusCandidate -State $state -CandidateBrowserName $Browser -ExpectedPid 16616 -AlreadyAttempted $Attempted)
}
$stable = $finalState.Clone()
$stable.sameForeground = $true
[ordered]@{
    observed = (Test-Case '' $null);
    chrome = (Test-Case 'CandidateBrowserName' 'chrome');
    diagnostic = (Test-Case 'CandidateInvokeAllow' $false);
    otherPid = (Test-Case 'CurrentPid' 77);
    foreignForeground = (Test-Case 'CurrentOwned' $false);
    originalGone = (Test-Case 'OriginalOwned' $false);
    missingOriginal = (Test-Case 'OwnedVisibleHandles' @('329022','1442762'));
    changedCreation = (Test-Case 'SameCreation' $false);
    wrongExpectedHandle = (Test-Case 'ExpectedHandle' '1442762');
    incompletePrompt = (Test-Case 'PromptComplete' $false);
    truncatedPrompt = (Test-Case 'PromptNameTruncated' $true);
    multiplePrompts = (Test-Case 'PromptWindowCount' 2);
    finalStable = (Test-FinalInvokeIdentity -State $stable -ExpectedPid 16616);
    finalChanged = (Test-FinalInvokeIdentity -State $finalState -ExpectedPid 16616);
    finalOwnedDrift = (Test-FinalCase '' $null);
    finalChrome = (Test-FinalCase '' $null 'chrome');
    finalAlreadyAttempted = (Test-FinalCase '' $null 'msedge' $true);
    finalForeign = (Test-FinalCase 'currentOwned' $false);
    finalOriginalGone = (Test-FinalCase 'originalOwned' $false);
    finalBadBirth = (Test-FinalCase 'sameCreation' $false);
    finalDisabled = (Test-FinalCase 'allowEnabled' $false);
    finalOtherPid = (Test-FinalCase 'allowProcessId' 77);
    finalEnumerationIncomplete = (Test-FinalCase 'enumeration' 'unavailable');
    finalNoDrift = (Test-FinalCase 'sameForeground' $true)
} | ConvertTo-Json -Compress`,
      ],
      { encoding: 'utf8', timeout: 20_000 }
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      observed: true,
      chrome: false,
      diagnostic: false,
      otherPid: false,
      foreignForeground: false,
      originalGone: false,
      missingOriginal: false,
      changedCreation: false,
      wrongExpectedHandle: false,
      incompletePrompt: false,
      truncatedPrompt: false,
      multiplePrompts: false,
      finalStable: true,
      finalChanged: false,
      finalOwnedDrift: true,
      finalChrome: false,
      finalAlreadyAttempted: false,
      finalForeign: false,
      finalOriginalGone: false,
      finalBadBirth: false,
      finalDisabled: false,
      finalOtherPid: false,
      finalEnumerationIncomplete: false,
      finalNoDrift: false,
    });
  }, 30_000);

  it('keeps PowerShell 5.1 prompt labels ASCII-source and exact to observed ko-KR UIA', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../../validation/windows/manager-permission-window.ps1')
    );
    expect(source.every((byte) => byte < 128)).toBe(true);
    const codePoints = (name: string) => {
      const script = source.toString('ascii');
      const start = script.indexOf(`$script:${name} =`);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = script.indexOf('))', start);
      expect(end).toBeGreaterThan(start);
      return String.fromCharCode(
        ...[...script.slice(start, end).matchAll(/0x[0-9A-F]{4}/gu)].map(([hex]) => Number(hex))
      );
    };
    expect(`'Tampermonkey'${codePoints('ChromePermissionTitle')}`).toBe(
      "'Tampermonkey'이(가) 추가 승인을 요청했습니다."
    );
    expect(codePoints('EdgePermissionTitle')).toBe(
      '"Tampermonkey" 이(가) 사용 권한을 요청했습니다.'
    );
    expect(codePoints('ChromePriorPermissionsLabel')).toBe('이전에 가능했던 대상:');
    expect(codePoints('ChromeDownloadsPermissionLabel')).toBe('다운로드 관리');
    expect(codePoints('EdgePriorPermissionsLabel')).toBe('확장은 다음을 할 수 있습니다.');
    expect(codePoints('EdgeDownloadsPermissionLabel')).toBe('• 다운로드 관리');
    expect(codePoints('AllowButtonLabel')).toBe('허용');
    expect(codePoints('DenyButtonLabel')).toBe('거부');
  });

  it('collects read-only UIA diagnostics only with one CDP browser PID and an owned profile', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-native-permission-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const run = vi.fn(async (_file: string, args: string[], _options: unknown) => {
      writeNativeObservation(args, {
        status: 'skipped',
        stage: 'window-ownership',
        reason: 'owned-window-not-foreground',
        capture: 'uia-only',
        screenshot: 'not-captured',
        permissionGrantAttempted: false,
      });
    });
    try {
      expect(
        userscriptInstall.browserProcessId({
          processInfo: [
            { type: 'browser', id: 42 },
            { type: 'renderer', id: 43 },
          ],
        })
      ).toBe(42);
      for (const processInfo of [
        { processInfo: [] },
        {
          processInfo: [
            { type: 'browser', id: 42 },
            { type: 'browser', id: 43 },
          ],
        },
        { processInfo: [{ type: 'browser', id: '42' }] },
      ]) {
        expect(userscriptInstall.browserProcessId(processInfo)).toBeNull();
      }
      const cdp = {
        send: vi.fn(async () => ({
          processInfo: [
            { type: 'browser', id: 42 },
            { type: 'renderer', id: 43 },
          ],
        })),
      };
      await expect(
        userscriptInstall.captureNativeManagerPermission(cdp, root, output, profile, 'chrome', run)
      ).resolves.toEqual({
        status: 'skipped',
        stage: 'window-ownership',
        reason: 'owned-window-not-foreground',
      });
      expect(cdp.send).toHaveBeenCalledWith('SystemInfo.getProcessInfo');
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0]?.[0]).toBe('powershell.exe');
      expect(run.mock.calls[0]?.[1]).toEqual(
        expect.arrayContaining(['-BrowserPid', '42', '-BrowserName', 'chrome', '-Profile', profile])
      );
      run.mockClear();
      await expect(
        userscriptInstall.captureNativeManagerPermission(
          { send: async () => ({ processInfo: [] }) },
          root,
          output,
          profile,
          'chrome',
          run
        )
      ).resolves.toEqual({
        status: 'unavailable',
        stage: 'browser-identification',
        reason: 'browser-pid-not-unique',
      });
      expect(run).not.toHaveBeenCalled();
      await expect(
        userscriptInstall.captureNativeManagerPermission(
          cdp,
          root,
          output,
          join(root, 'unowned'),
          'chrome',
          run
        )
      ).resolves.toEqual({
        status: 'unavailable',
        stage: 'profile-admission',
        reason: 'profile-not-owned',
      });
      expect(run).not.toHaveBeenCalled();
      await expect(
        userscriptInstall.captureNativeManagerPermission(
          {
            send: async () => {
              throw new Error('private browser error');
            },
          },
          root,
          output,
          profile,
          'chrome',
          run
        )
      ).resolves.toEqual({
        status: 'unavailable',
        stage: 'browser-identification',
        reason: 'cdp-query-failed',
      });
      expect(run).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps subprocess failure evidence bounded and distinguishes a proven deadline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-native-observer-process-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const receiptPath = join(output, 'userscript-manager-native-permission.json');
    const cdp = { send: async () => ({ processInfo: [{ type: 'browser', id: 42 }] }) };
    const execute = (run: (file: string, args: string[], options: unknown) => Promise<unknown>) =>
      userscriptInstall.captureNativeManagerPermission(cdp, root, output, profile, 'chrome', run);
    try {
      for (const [details, reason] of [
        [{ code: 7 }, 'observer-exited'],
        [{ code: 'ENOENT' }, 'observer-executable-unavailable'],
        [{ code: 'EPERM' }, 'observer-launch-rejected'],
        [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, 'observer-output-limit'],
        [{ killed: true, signal: 'SIGTERM' }, 'observer-terminated'],
        [{ code: 'ABORT_ERR', cause: new Error('unrelated abort') }, 'observer-failed'],
      ] as const) {
        const outcome = await execute(async () => {
          throw Object.assign(new Error('private command text'), details, {
            stdout: 'private output',
            stderr: 'private error',
          });
        });
        expect(outcome).toEqual({
          status: 'unavailable',
          stage: 'subprocess',
          reason,
          ...('code' in details && details.code === 7 ? { exitCode: 7 } : {}),
        });
        expect(readFileSync(receiptPath, 'utf8')).not.toMatch(/private|SIGTERM|unrelated/u);
        expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toMatchObject({
          permissionGrantAttempted: false,
        });
      }
      const abortReason = new DOMException('synthetic deadline', 'TimeoutError');
      const deadline = vi
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValueOnce(AbortSignal.abort(abortReason));
      try {
        await expect(
          execute(async (_file, _args, options) => {
            expect(options).toMatchObject({ signal: expect.any(AbortSignal) });
            throw Object.assign(new Error('private timeout'), {
              code: 'ABORT_ERR',
              cause: abortReason,
            });
          })
        ).resolves.toEqual({
          status: 'unavailable',
          stage: 'subprocess',
          reason: 'observer-timed-out',
        });
        expect(deadline).toHaveBeenCalledExactlyOnceWith(12_000);
      } finally {
        deadline.mockRestore();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects missing, invalid, stale, and wrongly attributed native receipts before any action', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-native-observer-receipt-'));
    const profile = join(root, 'xeg-userscript-install-owned');
    const output = join(root, 'output');
    mkdirSync(profile);
    mkdirSync(output);
    const receiptPath = join(output, 'userscript-manager-native-permission.json');
    const cdp = { send: async () => ({ processInfo: [{ type: 'browser', id: 42 }] }) };
    const context = {};
    const ask = {
      isClosed: () => false,
      context: () => context,
      url: () => 'chrome-extension://owned/ask.html?aid=opaque',
    };
    const execute = (prepare: (args: string[]) => void) => {
      const run = vi.fn(async (_file: string, args: string[]) => {
        expect(args).not.toContain('-InvokeAllow');
        prepare(args);
      });
      return userscriptInstall.inspectAndAllowNativeManagerPermission(
        cdp,
        root,
        output,
        profile,
        'chrome',
        ask,
        'owned',
        context,
        run
      );
    };
    try {
      writeFileSync(receiptPath, JSON.stringify(nativePrompt()));
      const cases = [
        { stage: 'receipt-read', reason: 'receipt-missing', prepare: () => {} },
        {
          stage: 'receipt-read',
          reason: 'receipt-unreadable',
          prepare: (args: string[]) =>
            writeFileSync(nativeObservationPath(args), 'x'.repeat(256 * 1024 + 1)),
        },
        {
          stage: 'receipt-parse',
          reason: 'receipt-malformed',
          prepare: (args: string[]) =>
            writeFileSync(nativeObservationPath(args), '{private malformed text'),
        },
        {
          stage: 'receipt-schema',
          reason: 'receipt-invalid',
          prepare: (args: string[]) =>
            writeNativeObservation(args, {
              ...nativePrompt(),
              permissionGrantAttempted: true,
            }),
        },
        {
          stage: 'receipt-schema',
          reason: 'receipt-invalid',
          prepare: (args: string[]) =>
            writeNativeObservation(args, {
              ...nativePrompt(),
              status: 'skipped',
              stage: 'uia-initialize',
              reason: 'private title',
            }),
        },
        {
          stage: 'receipt-identity',
          reason: 'receipt-stale',
          prepare: (args: string[]) =>
            writeFileSync(
              nativeObservationPath(args),
              JSON.stringify({
                ...nativePrompt(),
                observationId: 'previous-observation',
              })
            ),
        },
        {
          stage: 'receipt-identity',
          reason: 'receipt-browser-mismatch',
          prepare: (args: string[]) =>
            writeNativeObservation(args, {
              ...nativePrompt(),
              browserPid: 77,
            }),
        },
      ];
      for (const { prepare, stage, reason } of cases) {
        const result = await execute(prepare);
        expect(result).toMatchObject({
          status: 'unavailable',
          stage,
          reason,
          action: { status: 'skipped', reason: 'prompt-not-captured' },
        });
        expect(readFileSync(receiptPath, 'utf8')).not.toMatch(/private|previous-observation/u);
      }
      await expect(
        execute((args) =>
          writeNativeObservation(args, {
            ...nativePrompt(),
            status: 'skipped',
            stage: 'uia-initialize',
            reason: 'native-capture-unavailable',
          })
        )
      ).resolves.toMatchObject({
        status: 'skipped',
        stage: 'uia-initialize',
        reason: 'native-capture-unavailable',
        action: { status: 'skipped', reason: 'prompt-not-captured' },
      });
      await expect(
        execute((args) => {
          const prompt = nativePrompt();
          prompt.promptScope.complete = false;
          prompt.promptScope.reason = 'provider-error';
          writeNativeObservation(args, prompt);
        })
      ).resolves.toMatchObject({
        status: 'captured',
        promptScopeReason: 'provider-error',
        action: { status: 'skipped', reason: 'prompt-scope-provider-error' },
      });
      await expect(
        execute((args) => {
          const prompt = nativePrompt();
          prompt.promptScope.controls[0]!.name = 'Unrecognized localized prompt';
          writeNativeObservation(args, prompt);
        })
      ).resolves.toMatchObject({
        status: 'captured',
        action: { status: 'skipped', reason: 'prompt-not-exact' },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'publishes a failure without following either a native or a canonical receipt symlink',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'xeg-native-observer-link-'));
      const profile = join(root, 'xeg-userscript-install-owned');
      const output = join(root, 'output');
      mkdirSync(profile);
      mkdirSync(output);
      const outside = join(root, 'outside.json');
      const sentinel = 'outside receipt';
      writeFileSync(outside, sentinel);
      const receiptPath = join(output, 'userscript-manager-native-permission.json');
      symlinkSync(outside, receiptPath);
      try {
        await expect(
          userscriptInstall.captureNativeManagerPermission(
            { send: async () => ({ processInfo: [{ type: 'browser', id: 42 }] }) },
            root,
            output,
            profile,
            'chrome',
            async (_file, args) => {
              symlinkSync(outside, nativeObservationPath(args));
            }
          )
        ).resolves.toMatchObject({
          status: 'unavailable',
          stage: 'receipt-read',
          reason: 'receipt-unreadable',
        });
        expect(readFileSync(outside, 'utf8')).toBe(sentinel);
        expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toMatchObject({
          permissionGrantAttempted: false,
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('checks the actual manager userScripts API and uses the browser-specific details URL', async () => {
    expect(userscriptInstall.managerDetailsUrl('msedge', 'manager-id')).toBe(
      'edge://extensions/?id=manager-id'
    );
    expect(userscriptInstall.managerDetailsUrl('chrome', 'manager-id')).toBe(
      'chrome://extensions/?id=manager-id'
    );
    const page = { evaluate: async (callback: () => Promise<unknown>) => callback() };
    try {
      vi.stubGlobal('chrome', { userScripts: { getScripts: async () => ['private-script'] } });
      expect(await userscriptInstall.probeManagerUserScripts(page)).toEqual({
        available: true,
        registeredScriptCount: 1,
      });
      vi.stubGlobal('chrome', {
        userScripts: {
          getScripts: async () => {
            throw new DOMException('denied', 'NotAllowedError');
          },
        },
      });
      expect(await userscriptInstall.probeManagerUserScripts(page)).toEqual({
        available: false,
        errorType: 'NotAllowedError',
      });
      vi.stubGlobal('chrome', {});
      expect(await userscriptInstall.probeManagerUserScripts(page)).toEqual({
        available: false,
        errorType: 'TypeError',
      });
      expect(
        await userscriptInstall.probeManagerUserScripts({
          evaluate: async () => {
            throw new Error('extension page unavailable');
          },
        })
      ).toEqual({ available: false, errorType: 'PageEvaluationError' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('targets the observed Edge switch inside the exact owned labeled row', async () => {
    const id = 'a'.repeat(32);
    const control = {
      count: async () => 1,
      isVisible: async () => true,
      waitFor: vi.fn(async () => {}),
    };
    const row = {
      count: async () => 1,
      locator: vi.fn((selector: string) => {
        expect(selector).toBe('fluent-switch#checkbox-1');
        return control;
      }),
    };
    const section = {
      count: async () => 1,
      waitFor: vi.fn(async () => {}),
      evaluate: async (callback: (element: { id: string }, id: string) => boolean, id: string) =>
        callback({ id }, id),
      locator: vi.fn((selector: string) => {
        expect(selector).toBe('standard-row');
        return {
          filter: ({ has }: { has: unknown }) => {
            expect(has).toBe('known-label');
            return row;
          },
        };
      }),
    };
    const page = {
      url: () => userscriptInstall.managerDetailsUrl('msedge', id),
      locator: vi.fn((selector: string) => {
        expect(selector).toBe('access-section');
        return {
          filter: ({ has }: { has: unknown }) => {
            expect(has).toBe('known-label');
            return section;
          },
        };
      }),
      getByText: vi.fn((name: RegExp) => {
        expect(name.test('사용자 스크립트 허용')).toBe(true);
        expect(name.test('Allow user scripts')).toBe(true);
        expect(name.test('InPrivate에서 허용')).toBe(false);
        return 'known-label';
      }),
    };
    await expect(userscriptInstall.findEdgeUserScriptsControl(page, id)).resolves.toBe(control);
    expect(section.waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 10_000 });
    expect(control.waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 10_000 });
    expect(page.locator).toHaveBeenCalledTimes(1);
    await expect(
      userscriptInstall.findEdgeUserScriptsControl(
        { ...page, url: () => userscriptInstall.managerDetailsUrl('msedge', 'b'.repeat(32)) },
        id
      )
    ).rejects.toThrow('owned extension details');
    await expect(
      userscriptInstall.findEdgeUserScriptsControl(
        { ...page, locator: () => ({ filter: () => ({ ...section, count: async () => 2 }) }) },
        id
      )
    ).rejects.toThrow('one owned Edge access section');
    const missingRowSection = {
      ...section,
      locator: () => ({ filter: () => ({ ...row, count: async () => 0 }) }),
    };
    await expect(
      userscriptInstall.findEdgeUserScriptsControl(
        { ...page, locator: () => ({ filter: () => missingRowSection }) },
        id
      )
    ).rejects.toThrow('one labeled Edge user-scripts row');
  });

  it('accepts only the observed Chrome user-scripts label in English or Korean', () => {
    expect(
      userscriptInstall.hasKnownChromeUserScriptsLabel(
        '사용자 스크립트 허용\n이 확장 프로그램은 검토되지 않은 코드를 실행할 수 있습니다.'
      )
    ).toBe(true);
    expect(userscriptInstall.hasKnownChromeUserScriptsLabel('Allow user scripts')).toBe(true);
    expect(userscriptInstall.hasKnownChromeUserScriptsLabel('InPrivate에서 허용')).toBe(false);
    expect(userscriptInstall.hasKnownChromeUserScriptsLabel('Not Allow user scripts')).toBe(false);
  });

  it('records only bounded fixture-media network metadata', () => {
    const context = new EventEmitter();
    const watcher = userscriptInstall.watchFixtureMediaNetwork(context);
    const request = (url: string) => ({
      url: () => url,
      method: () => 'GET',
      resourceType: () => 'fetch',
    });
    const owned = request('https://pbs.twimg.com/media/GkE1234ABCDEF.jpg?name=orig&private=secret');
    context.emit(
      'request',
      request('https://pbs.twimg.com/profile_images/123456789/public-avatar.jpg')
    );
    context.emit('request', request('https://other.example/media/GkE1234ABCDEF.jpg'));
    context.emit('request', owned);
    context.emit('response', { request: () => owned, status: () => 200 });
    context.emit('requestfailed', owned);
    expect(watcher.events).toEqual([
      {
        kind: 'request',
        cohort: 'normal',
        index: 0,
        method: 'GET',
        resourceType: 'fetch',
        status: null,
      },
      {
        kind: 'response',
        cohort: 'normal',
        index: 0,
        method: 'GET',
        resourceType: 'fetch',
        status: 200,
      },
      {
        kind: 'requestfailed',
        cohort: 'normal',
        index: 0,
        method: 'GET',
        resourceType: 'fetch',
        status: null,
      },
    ]);
    expect(JSON.stringify(watcher.events)).not.toContain('secret');
    watcher.dispose();
    context.emit('request', owned);
    expect(watcher.events).toHaveLength(3);
  });

  it('keeps permission-diagnostic frame URLs on owned origins without query tokens', () => {
    expect(
      userscriptInstall.summarizeManagerFrameUrl(
        'edge://extensions/?id=owned&secret=ignored',
        'owned'
      )
    ).toBe('edge://extensions/');
    expect(
      userscriptInstall.summarizeManagerFrameUrl(
        'chrome-extension://owned/options.html?token=ignored#part',
        'owned'
      )
    ).toBe('chrome-extension://owned/options.html');
    expect(
      userscriptInstall.summarizeManagerFrameUrl(
        'chrome-extension://other/options.html?token=ignored',
        'owned'
      )
    ).toBeNull();
    expect(
      userscriptInstall.summarizeManagerFrameUrl(
        'https://private.example/path?token=ignored',
        'owned'
      )
    ).toBeNull();
    expect(userscriptInstall.summarizeManagerFrameUrl('about:blank', 'owned')).toBeNull();
  });

  it('admits diagnostic DOM reads only on the exact owned details route or manager origin', () => {
    const details = 'edge://extensions/?id=owned';
    expect(userscriptInstall.isOwnedManagerDetailsUrl(details, details)).toBe(true);
    expect(userscriptInstall.isOwnedManagerInspectionUrl(details, details, 'owned')).toBe(true);
    expect(
      userscriptInstall.isOwnedManagerInspectionUrl(
        'chrome-extension://owned/options.html',
        details,
        'owned'
      )
    ).toBe(true);
    expect(
      userscriptInstall.isOwnedManagerInspectionUrl(
        'chrome-extension://other/options.html',
        details,
        'other'
      )
    ).toBe(false);
    for (const value of [
      'edge://extensions/?id=other',
      'edge://extensions/?id=owned&token=secret',
      'edge://extensions/',
      'chrome://extensions/?id=owned',
      'chrome-extension://other/options.html',
      'chrome-extension://owned/options.html?token=secret',
      'about:blank',
      'https://private.example/path',
    ]) {
      expect(userscriptInstall.isOwnedManagerDetailsUrl(value, details)).toBe(false);
      expect(userscriptInstall.isOwnedManagerInspectionUrl(value, details, 'owned')).toBe(false);
    }
  });

  it('reads bounded bundled manager labels only from its own options page', async () => {
    const optionsUrl = 'chrome-extension://owned/options.html';
    expect(userscriptInstall.isOwnedManagerOptionsUrl(optionsUrl, 'owned')).toBe(true);
    for (const value of [
      'about:blank',
      'https://x.com/',
      'chrome-extension://other/options.html',
      'chrome-extension://owned/ask.html',
      'chrome-extension://owned/options.html?token=private',
    ]) {
      expect(userscriptInstall.isOwnedManagerOptionsUrl(value, 'owned')).toBe(false);
    }
    const messages: Record<string, string> = {
      Utilities: '도구',
      Install: '설치',
      Installed_userscripts: '설치된 유저 스크립트',
    };
    const page = {
      url: () => optionsUrl,
      evaluate: async (callback: (id: string) => unknown, id: string) => callback(id),
    };
    try {
      vi.stubGlobal('location', { href: optionsUrl });
      vi.stubGlobal('chrome', { i18n: { getMessage: (key: string) => messages[key] ?? '' } });
      expect(await userscriptInstall.readManagerUiLabels(page, 'owned')).toEqual({
        utilities: '도구',
        install: '설치',
        installedUserscripts: '설치된 유저 스크립트',
      });
      expect(
        userscriptInstall.requireManagerUiLabels({
          utilities: 'Utilities',
          install: 'Install',
          installedUserscripts: 'Installed Userscripts',
        })
      ).toMatchObject({ utilities: 'Utilities' });
      expect(() =>
        userscriptInstall.requireManagerUiLabels({
          utilities: 'x'.repeat(81),
          install: 'Install',
          installedUserscripts: 'Installed Userscripts',
        })
      ).toThrow('invalid UI label');
      expect(() =>
        userscriptInstall.requireManagerUiLabels({
          utilities: 'Utilities\nother',
          install: 'Install',
          installedUserscripts: 'Installed Userscripts',
        })
      ).toThrow('invalid UI label');
      await expect(
        userscriptInstall.readManagerUiLabels(
          { ...page, url: () => 'chrome-extension://other/options.html' },
          'owned'
        )
      ).rejects.toThrow('owned options page');
      vi.stubGlobal('location', { href: 'https://private.example/' });
      await expect(userscriptInstall.readManagerUiLabels(page, 'owned')).rejects.toThrow(
        'navigated away'
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts only an owned Tampermonkey permission ask page with its aid', () => {
    expect(
      userscriptInstall.isOwnedManagerPermissionAskUrl(
        'chrome-extension://owned/ask.html?aid=opaque',
        'owned'
      )
    ).toBe(true);
    for (const url of [
      'chrome-extension://other/ask.html?aid=opaque',
      'chrome-extension://owned/ask.html',
      'chrome-extension://owned/ask.html?aid=opaque&next=x',
      'chrome-extension://owned/options.html?aid=opaque',
      'chrome-extension://owned/ask.html?aid=opaque#fragment',
    ]) {
      expect(userscriptInstall.isOwnedManagerPermissionAskUrl(url, 'owned')).toBe(false);
    }
  });

  it('does not persist or confirm an ask screenshot after navigation escapes the manager', async () => {
    const output = mkdtempSync(join(tmpdir(), 'xeg-manager-ask-'));
    let url = 'chrome-extension://owned/ask.html?aid=opaque';
    const click = vi.fn(async () => {});
    const ask = {
      url: () => url,
      screenshot: async () => {
        url = 'https://other.example/private';
        return Buffer.from('external-page');
      },
      getByRole: () => ({ click }),
    };
    try {
      await expect(
        userscriptInstall.captureAndConfirmManagerPermissionAsk(ask, 'owned', output, 'Ok')
      ).rejects.toThrow('navigated away during capture');
      expect(existsSync(join(output, 'userscript-manager-download-permission.png'))).toBe(false);
      expect(click).not.toHaveBeenCalled();
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('reads the optional manager downloads permission only on its owned options page', async () => {
    const optionsUrl = 'chrome-extension://owned/options.html';
    const page = {
      url: () => optionsUrl,
      evaluate: async (callback: (id: string) => Promise<boolean>, id: string) => callback(id),
    };
    try {
      vi.stubGlobal('location', { href: optionsUrl });
      const contains = vi.fn(async () => false);
      vi.stubGlobal('chrome', { permissions: { contains } });
      await expect(userscriptInstall.probeManagerDownloadsPermission(page, 'owned')).resolves.toBe(
        false
      );
      expect(contains).toHaveBeenCalledWith({ permissions: ['downloads'] });
      await expect(
        userscriptInstall.probeManagerDownloadsPermission(
          { ...page, url: () => 'chrome-extension://other/options.html' },
          'owned'
        )
      ).rejects.toThrow('owned options page');
      vi.stubGlobal('location', { href: 'https://private.example/' });
      await expect(
        userscriptInstall.probeManagerDownloadsPermission(page, 'owned')
      ).rejects.toThrow('navigated away');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sets only the owned manager General LogLevel row to Info and verifies persistence', async () => {
    const managerId = 'a'.repeat(32);
    const optionsUrl = `chrome-extension://${managerId}/options.html`;
    const labels: Record<string, string> = {
      Settings: 'Settings',
      General: 'General',
      LogLevel: 'Log level',
      Info: 'Info',
    };
    let currentUrl = optionsUrl;
    let selected = '0';
    let saved = '0';
    let persist = true;
    let sectionCount = 1;
    const infoOption = { count: async () => 1, innerText: async () => labels.Info };
    const selectOption = vi.fn(async (option: { label: string }) => {
      expect(option).toEqual({ label: labels.Info });
      selected = '60';
      if (persist) {
        saved = '60';
      }
    });
    const select = {
      count: async () => 1,
      inputValue: async () => selected,
      locator: (query: string) => {
        expect(query).toBe('option[value="60"]');
        return infoOption;
      },
      selectOption,
    };
    const row = {
      waitFor: async () => undefined,
      count: async () => 1,
      locator: (query: string) => {
        expect(query).toBe('select');
        return select;
      },
    };
    const general = {
      waitFor: async () => undefined,
      count: async () => sectionCount,
      locator: (query: string) => {
        expect(query).toBe('.section_head');
        return { innerText: async () => labels.General };
      },
      getByText: (label: string, options: { exact: boolean }) => {
        expect([label, options]).toEqual(['Log level:', { exact: true }]);
        return {
          locator: (query: string) => {
            expect(query).toMatch(/^xpath=ancestor::tr\[/u);
            return row;
          },
        };
      },
    };
    const page = {
      url: () => currentUrl,
      evaluate: async (callback: (id: string) => unknown, id: string) => callback(id),
      getByText: (label: string, options: { exact: boolean }) => {
        expect([label, options]).toEqual([labels.Settings, { exact: true }]);
        return { first: () => ({ click: async () => undefined }) };
      },
      locator: (query: string) => {
        expect(query).toBe('div.section.type_general');
        return general;
      },
      reload: async () => {
        selected = saved;
      },
    };
    try {
      vi.stubGlobal('location', { href: optionsUrl });
      vi.stubGlobal('chrome', { i18n: { getMessage: (key: string) => labels[key] } });
      await expect(userscriptInstall.configureManagerInfoLogging(page, managerId)).resolves.toEqual(
        { original: '0', requested: '60', observed: '60', scope: 'fresh-owned-profile' }
      );
      expect(selectOption).toHaveBeenCalledOnce();
      currentUrl = 'chrome-extension://other/options.html';
      await expect(userscriptInstall.configureManagerInfoLogging(page, managerId)).rejects.toThrow(
        'owned options page'
      );
      expect(selectOption).toHaveBeenCalledOnce();
      currentUrl = optionsUrl;
      sectionCount = 2;
      await expect(userscriptInstall.configureManagerInfoLogging(page, managerId)).rejects.toThrow(
        'exactly one manager General section'
      );
      expect(selectOption).toHaveBeenCalledOnce();
      sectionCount = 1;
      selected = saved = '0';
      persist = false;
      await expect(userscriptInstall.configureManagerInfoLogging(page, managerId)).rejects.toThrow(
        'Info logging did not persist'
      );
      expect(selectOption).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('classifies only known manager download branches without retaining console data', () => {
    const id = 'a'.repeat(32);
    const managerUrl = `chrome-extension://${id}/background.js`;
    const context = new EventEmitter() as EventEmitter & { serviceWorkers(): EventEmitter[] };
    const worker = new EventEmitter() as EventEmitter & { url(): string };
    worker.url = () => managerUrl;
    context.serviceWorkers = () => [worker];
    const watcher = userscriptInstall.watchManagerDownloadConsole(context, id);
    try {
      const before = watcher.mark();
      worker.emit('console', { text: () => 'downs: start https://secret.example/?token=abc' });
      worker.emit('console', {
        text: () =>
          'downs: download of secret.jpg (https://secret.example/?token=abc) failed NETWORK_FAILED',
      });
      worker.emit('console', { text: () => 'downs: download permission is missing' });
      worker.emit('console', { text: () => 'downs: feature is not enabled' });
      worker.emit('console', { text: () => 'downs: permission to use downloads -> true' });
      worker.emit('console', { text: () => 'downs: permission to use downloads -> false' });
      const receipt = watcher.snapshotSince(before);
      expect(receipt).toMatchObject({
        status: 'known-branch-observed',
        matchedEvents: 6,
        availability: 'attached-before-click',
        branchCounts: {
          native_interrupted_branch: 1,
          not_permitted_branch: 1,
          permission_true: 1,
          permission_false: 1,
          manager_request_branch: 1,
          not_enabled_branch: 1,
        },
        workersAttachedBeforeClick: 1,
        workersAttachedAfterClick: 1,
        attachmentOverflow: false,
        messageOverflow: false,
        eventOverflow: false,
      });
      expect(JSON.stringify(receipt)).not.toMatch(/secret|token|NETWORK_FAILED|https?:/u);
      expect(
        userscriptInstall.classifyManagerDownloadConsole(
          'downs: permission to use downloads -> true'
        )
      ).toBe('permission_true');
      expect(
        userscriptInstall.classifyManagerDownloadConsole(
          'downs: permission to use downloads -> false'
        )
      ).toBe('permission_false');
      expect(
        userscriptInstall.classifyManagerDownloadConsole(
          'downs: permission to use downloads -> private'
        )
      ).toBeNull();
      expect(userscriptInstall.classifyManagerDownloadConsole('downs: download failed')).toBe(
        'download_failed_branch'
      );
      expect(
        userscriptInstall.classifyManagerDownloadConsole('downs: "private" is not whitelisted')
      ).toBe('not_whitelisted_branch');
      expect(
        userscriptInstall.classifyManagerDownloadConsole('downs: unable to query download ID 123')
      ).toBe('native_query_failed_branch');
      expect(
        userscriptInstall.classifyManagerDownloadConsole(
          'downs: this download mode is not supported'
        )
      ).toBe('not_supported_branch');
      expect(userscriptInstall.classifyManagerDownloadConsole('downs: start private')).toBe(
        'manager_request_branch'
      );
      expect(
        userscriptInstall.classifyManagerDownloadConsole('downs: unrelated private')
      ).toBeNull();
    } finally {
      watcher.dispose();
    }
    expect(context.listenerCount('serviceworker')).toBe(0);
    expect(worker.listenerCount('console')).toBe(0);
    expect(worker.listenerCount('close')).toBe(0);
  });

  it('follows only the exact manager service worker across restarts and bounds events', () => {
    const id = 'b'.repeat(32);
    const ownedUrl = `chrome-extension://${id}/background.js`;
    const context = new EventEmitter() as EventEmitter & { serviceWorkers(): EventEmitter[] };
    context.serviceWorkers = () => [];
    const worker = (url: string) => Object.assign(new EventEmitter(), { url: () => url });
    const foreign = worker(`chrome-extension://${'c'.repeat(32)}/background.js`);
    const first = worker(ownedUrl);
    const second = worker(ownedUrl);
    const watcher = userscriptInstall.watchManagerDownloadConsole(context, id);
    try {
      const before = watcher.mark();
      context.emit('serviceworker', foreign);
      foreign.emit('console', { text: () => 'downs: download failed' });
      context.emit('serviceworker', first);
      first.emit('console', { text: () => 'downs: download failed' });
      first.emit('close');
      context.emit('serviceworker', second);
      for (let i = 0; i < 20; i++) {
        second.emit('console', { text: () => 'downs: download failed' });
      }
      expect(watcher.snapshotSince(before)).toMatchObject({
        status: 'known-branch-observed',
        matchedEvents: 16,
        availability: 'attached-after-click',
        branchCounts: { download_failed_branch: 16 },
        workersAttachedBeforeClick: 0,
        workersAttachedAfterClick: 2,
        eventOverflow: true,
      });
      expect(first.listenerCount('console')).toBe(0);
    } finally {
      watcher.dispose();
    }
    expect(context.listenerCount('serviceworker')).toBe(0);
    expect(second.listenerCount('console')).toBe(0);
    expect(second.listenerCount('close')).toBe(0);
    expect(foreign.listenerCount('console')).toBe(0);
  });

  it('reports silent and capped manager console observation as inconclusive', () => {
    const id = 'd'.repeat(32);
    const context = new EventEmitter() as EventEmitter & { serviceWorkers(): EventEmitter[] };
    context.serviceWorkers = () => [];
    const watcher = userscriptInstall.watchManagerDownloadConsole(context, id);
    const workers = Array.from({ length: 9 }, () =>
      Object.assign(new EventEmitter(), { url: () => `chrome-extension://${id}/background.js` })
    );
    try {
      const before = watcher.mark();
      expect(watcher.snapshotSince(before)).toMatchObject({
        status: 'inconclusive',
        availability: 'no-worker-observed',
        matchedEvents: 0,
      });
      for (const worker of workers) {
        context.emit('serviceworker', worker);
      }
      for (let i = 0; i < 260; i++) {
        workers[0]?.emit('console', { text: () => 'downs: unrelated private' });
      }
      expect(watcher.snapshotSince(before)).toMatchObject({
        status: 'inconclusive',
        availability: 'attached-after-click',
        matchedEvents: 0,
        workersAttachedAfterClick: 8,
        attachmentOverflow: true,
        messageOverflow: true,
      });
      expect(workers[8]?.listenerCount('console')).toBe(0);
    } finally {
      watcher.dispose();
    }
    expect(context.listenerCount('serviceworker')).toBe(0);
    expect(workers.every((worker) => worker.listenerCount('console') === 0)).toBe(true);
  });

  it('limits manager history to the exact first fixture request and redacts native fields', async () => {
    const fixtureUrl = 'https://pbs.twimg.com/media/GkE1234ABCDEF.jpg?format=jpg&name=orig';
    const expectedName = 'testuser_1234567890123456789_0.jpg';
    const expectedPath = `C:\\owned\\${expectedName}`;
    const search = vi.fn(async () => [
      {
        id: 11,
        url: fixtureUrl,
        filename: expectedPath,
        fileSize: 4237,
        state: 'interrupted',
        error: 'NETWORK_FAILED',
        finalUrl: 'https://secret.example/',
        byExtensionId: 'secret-id',
        referrer: 'https://private.example/',
      },
      {
        id: 12,
        url: `${fixtureUrl}&other=1`,
        filename: 'C:\\private\\file.jpg',
        state: 'complete',
      },
    ]);
    vi.stubGlobal('location', { href: 'chrome-extension://manager/options.html' });
    vi.stubGlobal('chrome', { downloads: { search } });
    try {
      const observation = await userscriptInstall.inspectManagerDownloadHistoryDocument({
        managerId: 'manager',
        fixtureUrl,
        expectedName,
        expectedPath,
        expectedBytes: 4237,
      });
      expect(search).toHaveBeenCalledWith({ url: fixtureUrl, limit: 9 });
      expect(observation).toEqual({
        status: 'observed',
        items: [
          {
            id: 11,
            state: 'interrupted',
            interruptReason: 'NETWORK_FAILED',
            requestedNameMatch: true,
            ownedPathMatch: true,
            expectedSizeMatch: true,
            fixtureUrlMatch: true,
          },
        ],
      });
      expect(JSON.stringify(observation)).not.toMatch(
        /private|secret|chrome-extension|pbs\.twimg/u
      );
      expect(
        userscriptInstall.firstCurrentManagerDownloadHistory(
          { status: 'observed', items: [] },
          observation
        )
      ).toMatchObject({
        status: 'observed',
        items: [{ id: 11 }],
      });
      expect(
        userscriptInstall.firstCurrentManagerDownloadHistory(observation, observation)
      ).toMatchObject({ status: 'observed', items: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('observes manager history on its owned options hash and rejects other routes', async () => {
    const args = {
      managerId: 'manager',
      fixtureUrl: 'https://pbs.twimg.com/media/first.jpg',
      expectedName: 'first.jpg',
      expectedPath: 'C:\\owned\\first.jpg',
      expectedBytes: 5,
    };
    const search = vi.fn(async () => []);
    vi.stubGlobal('chrome', { downloads: { search } });
    try {
      const ownedHash = 'chrome-extension://manager/options.html#/downloads';
      vi.stubGlobal('location', { href: ownedHash });
      expect(userscriptInstall.isOwnedManagerOptionsUrl(ownedHash, args.managerId)).toBe(true);
      expect(await userscriptInstall.inspectManagerDownloadHistoryDocument(args)).toEqual({
        status: 'observed',
        items: [],
      });
      expect(search).toHaveBeenCalledExactlyOnceWith({ url: args.fixtureUrl, limit: 9 });

      for (const url of [
        'chrome-extension://foreign/options.html#/downloads',
        'chrome-extension://manager/options.html?token=private#/downloads',
        'chrome-extension://manager/other.html#/downloads',
        'chrome-extension://manager/options.html/child#/downloads',
      ]) {
        search.mockClear();
        vi.stubGlobal('location', { href: url });
        expect(userscriptInstall.isOwnedManagerOptionsUrl(url, args.managerId)).toBe(false);
        expect(await userscriptInstall.inspectManagerDownloadHistoryDocument(args)).toEqual({
          status: 'unowned-page',
          items: [],
        });
        expect(search).not.toHaveBeenCalled();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('records only an exact owned native redirect destination match', async () => {
    const fixtureUrl = 'https://pbs.twimg.com/media/GkE1234ABCDEF.jpg?format=jpg&name=orig';
    vi.stubGlobal('location', { href: 'chrome-extension://manager/options.html' });
    vi.stubGlobal('chrome', {
      downloads: {
        search: vi.fn(async () => [
          {
            id: 17,
            url: fixtureUrl,
            finalUrl: 'https://pbs.twimg.com/media/xeg-owned-redirect-final.jpg',
            filename: 'C:\\owned\\first.jpg',
            fileSize: 5,
            state: 'complete',
          },
        ]),
      },
    });
    try {
      const observation = await userscriptInstall.inspectManagerDownloadHistoryDocument({
        managerId: 'manager',
        fixtureUrl,
        expectedName: 'first.jpg',
        expectedPath: 'C:\\owned\\first.jpg',
        expectedBytes: 5,
      });
      expect(observation.items).toMatchObject([{ declaredRedirectFinalUrlMatch: true }]);
      expect(JSON.stringify(observation)).not.toContain('pbs.twimg.com');
      expect(
        userscriptInstall.selectCompletedManagerDownload(
          { status: 'observed', items: [] },
          observation
        )
      ).toMatchObject({ declaredRedirectFinalUrlMatch: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marks incomplete or ambiguous manager history unknown without leaking items', async () => {
    const args = {
      managerId: 'manager',
      fixtureUrl: 'https://pbs.twimg.com/media/first.jpg',
      expectedName: 'first.jpg',
      expectedPath: 'C:\\owned\\first.jpg',
      expectedBytes: 5,
    };
    vi.stubGlobal('location', { href: 'chrome-extension://manager/options.html' });
    vi.stubGlobal('chrome', {
      downloads: {
        search: vi.fn(async () =>
          Array.from({ length: 9 }, (_, id) => ({
            id,
            url: args.fixtureUrl,
            state: 'complete',
            filename: 'first.jpg',
          }))
        ),
      },
    });
    try {
      const overflow = await userscriptInstall.inspectManagerDownloadHistoryDocument(args);
      expect(overflow).toEqual({ status: 'overflow', items: [] });
      expect(
        userscriptInstall.firstCurrentManagerDownloadHistory(
          { status: 'observed', items: [] },
          overflow
        )
      ).toEqual({
        status: 'unknown',
        baselineStatus: 'observed',
        queryStatus: 'overflow',
        items: [],
      });
      expect(
        userscriptInstall.firstCurrentManagerDownloadHistory(
          { status: 'observed', items: [] },
          { status: 'observed', items: [{ id: 1 }, { id: 2 }] }
        )
      ).toEqual({ status: 'ambiguous', baselineCount: 0, items: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires one fresh complete native item with exact owned filename, path, and size', () => {
    const valid = {
      id: 2,
      state: 'complete',
      interruptReason: null,
      fixtureUrlMatch: true,
      requestedNameMatch: true,
      ownedPathMatch: true,
      expectedSizeMatch: true,
    };
    const baseline = { status: 'observed', items: [{ ...valid, id: 1 }] };
    const observationWithItems = (items: unknown[]) => ({ status: 'observed', items });
    expect(
      userscriptInstall.selectCompletedManagerDownload(
        baseline,
        observationWithItems([{ ...valid, id: 1 }])
      )
    ).toBeUndefined();
    expect(
      userscriptInstall.selectCompletedManagerDownload(
        baseline,
        observationWithItems([
          { ...valid, id: 1 },
          { ...valid, state: 'in_progress' },
        ])
      )
    ).toBeUndefined();
    expect(
      userscriptInstall.selectCompletedManagerDownload(
        baseline,
        observationWithItems([{ ...valid, id: 1 }, valid])
      )
    ).toEqual({
      nativeId: 2,
      nativeState: 'complete',
      completionSource: 'chrome.downloads.search',
    });
    expect(() =>
      userscriptInstall.selectCompletedManagerDownload(
        baseline,
        observationWithItems([{ ...valid, id: 1 }, valid, { ...valid, id: 3 }])
      )
    ).toThrow(/multiple/u);
    for (const changed of [
      { requestedNameMatch: false },
      { ownedPathMatch: false },
      { expectedSizeMatch: false },
      { fixtureUrlMatch: false },
      { state: 'interrupted', interruptReason: 'NETWORK_FAILED' },
    ]) {
      expect(() =>
        userscriptInstall.selectCompletedManagerDownload(
          baseline,
          observationWithItems([
            { ...valid, id: 1 },
            { ...valid, ...changed },
          ])
        )
      ).toThrow();
    }
    expect(() =>
      userscriptInstall.selectCompletedManagerDownload(baseline, { status: 'overflow', items: [] })
    ).toThrow(/unavailable/u);
  });

  it('projects exact native path and size matches without returning private fields', async () => {
    const fixtureUrl = 'https://pbs.twimg.com/media/GkE1234ABCDEF.jpg?format=jpg&name=orig';
    const expectedName = 'first (1).jpg';
    const expectedPath = `C:\\owned\\${expectedName}`;
    vi.stubGlobal('location', { href: 'chrome-extension://manager/options.html' });
    vi.stubGlobal('chrome', {
      downloads: {
        search: vi.fn(async () => [
          {
            id: 1,
            url: fixtureUrl,
            filename: 'C:\\other\\first (1).jpg',
            fileSize: 5,
            state: 'complete',
            byExtensionId: 'private-extension',
          },
          { id: 2, url: fixtureUrl, filename: expectedPath, fileSize: 4, state: 'complete' },
        ]),
      },
    });
    try {
      const result = await userscriptInstall.inspectManagerDownloadHistoryDocument({
        managerId: 'manager',
        fixtureUrl,
        expectedName,
        expectedPath,
        expectedBytes: 5,
      });
      expect(result.items).toMatchObject([
        { id: 1, requestedNameMatch: true, ownedPathMatch: false, expectedSizeMatch: true },
        { id: 2, requestedNameMatch: true, ownedPathMatch: true, expectedSizeMatch: false },
      ]);
      expect(JSON.stringify(result)).not.toMatch(/C:\\\\|private-extension|pbs\.twimg/u);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('binds native completion to the browser download GUID without manager privileges', async () => {
    const cdp = Object.assign(new EventEmitter(), { send: vi.fn(async () => ({})) });
    const observer = userscriptInstall.createBrowserDownloadObserver(cdp);
    const since = observer.snapshot();
    cdp.emit('Browser.downloadWillBegin', {
      guid: 'owned-download',
      suggestedFilename: 'image.jpg',
      url: 'blob:https://x.com/owned',
    });
    cdp.emit('Browser.downloadProgress', {
      guid: 'owned-download',
      state: 'completed',
      receivedBytes: 5,
      totalBytes: 5,
    });
    await expect(observer.waitForCompletion(since, 'image.jpg')).resolves.toMatchObject({
      guid: 'owned-download',
      state: 'completed',
      receivedBytes: 5,
    });
    await expect(
      observer.assertNoneSince(observer.snapshot(), 'cancelled action')
    ).resolves.toBeUndefined();
    expect(observer.events()).toEqual([
      {
        guid: 'owned-download',
        suggestedFilename: 'image.jpg',
        source: { scheme: 'blob:', origin: 'https://x.com' },
      },
    ]);
    expect(cdp.send).toHaveBeenCalledWith('Browser.getVersion');
    observer.dispose();
    expect(cdp.listenerCount('Browser.downloadWillBegin')).toBe(0);
    expect(cdp.listenerCount('Browser.downloadProgress')).toBe(0);
  });

  it('requires a page-origin Blob URL for a ZIP save', () => {
    expect(userscriptInstall.requirePageBlobZipSource('blob:https://x.com/owned')).toEqual({
      scheme: 'blob:',
      origin: 'https://x.com',
    });
    expect(() =>
      userscriptInstall.requirePageBlobZipSource('blob:https://other.example/owned')
    ).toThrow('page-origin Blob URL');
    expect(() => userscriptInstall.requirePageBlobZipSource('https://x.com/archive.zip')).toThrow(
      'page-origin Blob URL'
    );
  });

  it('catches a native save dispatched after the routed response returns', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'xeg-late-native-save-'));
    const cdp = Object.assign(new EventEmitter(), { send: vi.fn(async () => ({})) });
    const observer = userscriptInstall.createBrowserDownloadObserver(cdp);
    const since = observer.snapshot();
    const lateEvent = setTimeout(
      () =>
        cdp.emit('Browser.downloadWillBegin', {
          guid: 'late-save',
          suggestedFilename: 'late.zip',
          url: 'blob:https://x.com/late',
        }),
      25
    );
    try {
      await expect(
        userscriptInstall.observeNoNativeDownload(
          observer,
          since,
          new Set(),
          directory,
          'late response',
          150
        )
      ).rejects.toThrow('created a native download');
    } finally {
      clearTimeout(lateEvent);
      observer.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('catches a late owned file even when no CDP begin event arrived', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'xeg-late-native-file-'));
    const cdp = Object.assign(new EventEmitter(), { send: vi.fn(async () => ({})) });
    const observer = userscriptInstall.createBrowserDownloadObserver(cdp);
    const lateFile = setTimeout(() => writeFileSync(join(directory, 'late.zip'), 'late'), 25);
    try {
      await expect(
        userscriptInstall.observeNoNativeDownload(
          observer,
          observer.snapshot(),
          new Set(),
          directory,
          'late response',
          150
        )
      ).rejects.toThrow('left a file');
    } finally {
      clearTimeout(lateFile);
      observer.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('permits one interrupted held native ID but rejects completion or duplicate dispatch', () => {
    const item = {
      id: 41,
      state: 'interrupted',
      interruptReason: 'USER_CANCELED',
      requestedNameMatch: true,
      ownedPathMatch: true,
      expectedSizeMatch: false,
      fixtureUrlMatch: true,
      managerOwnerMatch: true,
      filenameEmpty: false,
    };
    const transfer = {
      phase: 'held',
      cohort: 'held',
      index: 0,
      purpose: 'transfer',
      method: 'GET',
      result: 'aborted',
      bytes: 0,
      sha256: null,
    };
    const input = {
      before: { status: 'observed', items: [] },
      after: { status: 'observed', items: [item] },
      browserBegins: [
        {
          guid: 'held-guid',
          url: 'https://pbs.twimg.com/media/GkH1234ABCDEF.jpg?format=jpg&name=orig',
          suggestedFilename: 'held.jpg',
        },
      ],
      expectedUrl: 'https://pbs.twimg.com/media/GkH1234ABCDEF.jpg?format=jpg&name=orig',
      expectedNames: ['held.jpg'],
      requireNativeId: true,
      transferEvents: [transfer],
      beforeFiles: new Set(['earlier.jpg']),
      files: ['earlier.jpg'],
    };
    expect(userscriptInstall.assertHeldSingleCancellationState(input)).toEqual({
      nativeIds: [
        {
          id: 41,
          state: 'interrupted',
          interruptReason: 'USER_CANCELED',
          filenameEmpty: false,
          filenameEvidence: 'requested name and owned path verified',
        },
      ],
      browserStarts: 1,
    });
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, state: 'complete' }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, state: 'in_progress' }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, managerOwnerMatch: false }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, fixtureUrlMatch: false }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, requestedNameMatch: false }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, ownedPathMatch: false }] },
      })
    ).toThrow('owned interrupted');
    const emptyCanceled = {
      ...item,
      filenameEmpty: true,
      requestedNameMatch: false,
      ownedPathMatch: false,
    };
    expect(
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [emptyCanceled] },
      }).nativeIds
    ).toEqual([
      {
        id: 41,
        state: 'interrupted',
        interruptReason: 'USER_CANCELED',
        filenameEmpty: true,
        filenameEvidence: 'native filename empty; requested name and path unverified',
      },
    ]);
    for (const changed of [
      { ...emptyCanceled, interruptReason: null },
      { ...emptyCanceled, interruptReason: 'NETWORK_FAILED' },
      { ...emptyCanceled, managerOwnerMatch: false },
      { ...emptyCanceled, fixtureUrlMatch: false },
      { ...emptyCanceled, state: 'complete' },
    ]) {
      expect(() =>
        userscriptInstall.assertHeldSingleCancellationState({
          ...input,
          after: { status: 'observed', items: [changed] },
        })
      ).toThrow('owned interrupted');
    }
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [item, { ...item, id: 42 }] },
      })
    ).toThrow('multiple native IDs');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [] },
      })
    ).toThrow('no native ID');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        requireNativeId: false,
        after: { status: 'observed', items: [] },
      })
    ).toThrow('no owned native ID');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        after: { status: 'observed', items: [{ ...item, interruptReason: 'NETWORK_FAILED' }] },
      })
    ).toThrow('owned interrupted');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        transferEvents: [transfer, { ...transfer, result: 'started' }],
      })
    ).toThrow('duplicate transfer requests');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        browserBegins: [...input.browserBegins, { ...input.browserBegins[0]!, guid: 'other' }],
      })
    ).toThrow('multiple CDP downloads');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        browserBegins: [{ ...input.browserBegins[0]!, url: 'https://pbs.twimg.com/other' }],
      })
    ).toThrow('selected original');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        browserBegins: [{ ...input.browserBegins[0]!, suggestedFilename: 'other.jpg' }],
      })
    ).toThrow('selected original');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        files: ['earlier.jpg', 'late.jpg'],
      })
    ).toThrow('native file');
    expect(() =>
      userscriptInstall.assertHeldSingleCancellationState({
        ...input,
        files: ['earlier.jpg', 'late.crdownload'],
      })
    ).toThrow('native file');
  });

  it('records an empty held filename only from a literal empty native field', async () => {
    const fixtureUrl = 'https://pbs.twimg.com/media/GkH1234ABCDEF.jpg?format=jpg&name=orig';
    const item = {
      id: 41,
      url: fixtureUrl,
      filename: '',
      state: 'interrupted',
      error: 'USER_CANCELED',
      byExtensionId: 'manager',
    };
    let nativeFilename: string | undefined = '';
    const search = vi.fn(async () => [{ ...item, filename: nativeFilename }]);
    vi.stubGlobal('location', { href: 'chrome-extension://manager/options.html' });
    vi.stubGlobal('chrome', { downloads: { search } });
    const args = {
      managerId: 'manager',
      fixtureUrl,
      expectedName: 'held.jpg',
      expectedPath: 'C:\\owned\\held.jpg',
      expectedBytes: 4_237,
      captureFilenameEmpty: true,
    };
    try {
      const empty = await userscriptInstall.inspectManagerDownloadHistoryDocument(args);
      expect(empty.items[0]).toMatchObject({
        filenameEmpty: true,
        managerOwnerMatch: true,
        requestedNameMatch: false,
        ownedPathMatch: false,
      });
      nativeFilename = undefined;
      const missing = await userscriptInstall.inspectManagerDownloadHistoryDocument(args);
      expect(missing.items[0]).toMatchObject({ filenameEmpty: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects a paused in-progress download after all bytes have arrived', () => {
    const download = {
      bytesReceived: 256 * 1024 * 1024,
      id: 7,
      paused: true,
      state: 'in_progress',
      totalBytes: 256 * 1024 * 1024,
    };
    expect(() => installProfile.assertDownloadIncomplete(download, 'before worker stop')).toThrow(
      /before worker stop.*bytesReceived.*268435456.*totalBytes.*268435456/u
    );
    expect(() =>
      installProfile.assertDownloadIncomplete(
        {
          ...download,
          bytesReceived: download.totalBytes - 1,
        },
        'before worker stop'
      )
    ).not.toThrow();
  });

  it('uses the visible Edge switch and its checked property, while keeping Chrome controls', async () => {
    for (const browserName of ['msedge', 'chrome']) {
      const visible = { checked: browserName === 'chrome', getAttribute: () => 'false' };
      const click = vi.fn(async () => {
        visible.checked = true;
      });
      const locator = vi.fn((selector: string) => {
        const expected = browserName === 'msedge' ? '#dev-switch:visible' : '#devMode';
        if (selector !== expected) {
          throw new Error('Selected a hidden or unsupported toggle');
        }
        return {
          waitFor: vi.fn(async () => {}),
          evaluate: async (read: (element: typeof visible) => boolean) => read(visible),
          click,
        };
      });
      const page = { goto: vi.fn(async () => {}), locator, close: vi.fn(async () => {}) };
      await installPreparation.enableDeveloperMode({ newPage: async () => page }, browserName);
      expect(page.goto).toHaveBeenCalledWith(
        browserName === 'msedge' ? 'edge://extensions/' : 'chrome://extensions/'
      );
      expect(locator).toHaveBeenCalledWith(
        browserName === 'msedge' ? '#dev-switch:visible' : '#devMode'
      );
      expect(click).toHaveBeenCalledTimes(browserName === 'msedge' ? 1 : 0);
      expect(visible.checked).toBe(true);
      expect(page.close).toHaveBeenCalledOnce();
    }
  });

  it('rejects an Edge switch that remains disabled after clicking', async () => {
    const switchElement = { checked: false };
    const page = {
      goto: vi.fn(async () => {}),
      locator: vi.fn(() => ({
        waitFor: async () => {},
        evaluate: async (read: (element: typeof switchElement) => boolean) => read(switchElement),
        click: async () => {},
      })),
      close: vi.fn(async () => {}),
    };
    await expect(
      installPreparation.enableDeveloperMode({ newPage: async () => page }, 'msedge')
    ).rejects.toThrow('developer mode is disabled');
    expect(page.close).toHaveBeenCalledOnce();
  });

  it('accepts only exact public X and Twitter status URLs', () => {
    expect(
      livePage.validateLiveUrls([
        'https://x.com/user_1/status/1',
        'https://twitter.com/ABCDEFGHIJKLMNO/status/9876543210',
      ])
    ).toEqual([
      'https://x.com/user_1/status/1',
      'https://twitter.com/ABCDEFGHIJKLMNO/status/9876543210',
    ]);

    for (const value of [
      'http://x.com/user/status/1',
      'https://www.x.com/user/status/1',
      'https://x.com/user-name/status/1',
      'https://x.com/abcdefghijklmnop/status/1',
      'https://x.com/user/status/not-digits',
      'https://x.com/user/status/1/',
      'https://x.com/user/status/1?view=1',
      'https://x.com/user/status/1#media',
      'https://user:password@x.com/user/status/1',
      'https://x.com:443/user/status/1',
      'https://x.com\\user\\status\\1',
      ' https://x.com/user/status/1',
      'https://x.com/user/status/1\n',
    ]) {
      expect(() => livePage.validateLiveUrls([value]), value).toThrow();
    }
  });

  it('bounds live URLs and rejects duration observation', () => {
    expect(() => livePage.validateLiveUrls('https://x.com/user/status/1')).toThrow();
    expect(() =>
      livePage.validateLiveUrls([
        'https://x.com/a/status/1',
        'https://x.com/b/status/2',
        'https://x.com/c/status/3',
        'https://x.com/d/status/4',
      ])
    ).toThrow('At most three');
    expect(() => livePage.validateLiveObservation(null)).not.toThrow();
    expect(() =>
      livePage.validateLiveObservation({ mode: 'duration', durationSeconds: 1200 })
    ).toThrow('does not support duration');
  });

  it('defaults an omitted live observation to the fixture-compatible null mode', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-live-observation-default-'));
    const output = join(root, 'output');
    const chromium = {
      launchPersistentContext: vi.fn(async (): Promise<never> => {
        throw new Error('browser launch reached');
      }),
    };
    try {
      // This temporary root deliberately has no native fixture certificate helper.
      await expect(
        installProfile.run({
          browserName: 'chrome',
          chromium,
          headless: true,
          installation: 'extension',
          liveUrls: [],
          output,
          root,
        })
      ).rejects.toThrow('fixture-certificate-unavailable');
      const receipt = JSON.parse(readFileSync(join(output, 'installation-result.json'), 'utf8'));
      expect(receipt.liveObservation).toBeNull();
      expect(receipt.liveUrls).toEqual([]);
      expect(receipt.cleanup).toMatchObject({ profileRemoved: true, errorCount: 0 });
      expect(chromium.launchPersistentContext).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects installed userscript public URLs without an exact photo selector', async () => {
    const chromium = {
      launchPersistentContext: async (): Promise<never> => {
        throw new Error('browser must not launch');
      },
    };
    await expect(
      installProfile.run({
        browserName: 'chrome',
        chromium,
        headless: true,
        installation: 'userscript',
        liveUrls: ['https://x.com/a/status/1'],
        output: '/unused',
        root: '/unused',
      })
    ).rejects.toThrow('Installed userscript public URL requires the exact reported photo selector');
  });

  it('opens a reported live photo through its sibling hit-tested action', async () => {
    const target = {
      pageUrl: 'https://x.com/fixture/status/123',
      mediaBasename: 'PhotoOne',
    };
    const imageTarget = {
      kind: 'image' as const,
      articleIndex: 0,
      imageIndex: 0,
      imageLoaded: true,
      imageSource: { host: 'pbs.twimg.com', path: '/media/PhotoOne' },
      imageVisible: true,
    };
    const hit = {
      actionAriaLabel: 'View media',
      actionIndex: 4,
      actionPath: '/fixture/status/123/photo/1',
      duplicateActionCount: 1,
    };
    const order: string[] = [];
    const action = {
      evaluate: vi.fn(async () => {
        order.push('binding');
        return {
          imageSource: 'https://pbs.twimg.com/media/PhotoOne?format=jpg&name=small',
          actionUrl: 'https://x.com/fixture/status/123/photo/1',
          width: 500,
          height: 400,
          actionIndex: 4,
        };
      }),
      click: vi.fn(async () => {
        order.push('click');
      }),
      dispose: vi.fn(async () => {}),
    };
    const actionReference = { asElement: () => action, dispose: vi.fn(async () => {}) };
    const image = {
      scrollIntoViewIfNeeded: vi.fn(async () => {}),
      evaluate: vi.fn(async () => {
        order.push('hit');
        return hit;
      }),
      evaluateHandle: vi.fn(async () => actionReference),
    };
    const imageReference = { asElement: () => image, dispose: vi.fn(async () => {}) };
    const readinessReference = {
      jsonValue: vi.fn(async () => ({ state: 'ready', target: imageTarget })),
      dispose: vi.fn(async () => {}),
    };
    const page = {
      waitForFunction: vi
        .fn()
        .mockResolvedValueOnce(readinessReference)
        .mockResolvedValueOnce(imageReference),
      screenshot: vi.fn(async () => {
        order.push('screenshot');
      }),
      locator: vi.fn(() => {
        throw new Error('Descendant anchor locator must not be used');
      }),
    };
    const open = () =>
      userscriptInstall.openUserscriptLivePhoto(
        page as unknown as Parameters<typeof userscriptInstall.openUserscriptLivePhoto>[0],
        target,
        '/output'
      );
    await expect(open()).resolves.toMatchObject({
      readiness: imageTarget,
      action: hit,
      beforeScreenshot: 'userscript-live-entry-before.png',
    });
    expect(order).toEqual(['hit', 'screenshot', 'binding', 'click']);
    expect(page.locator).not.toHaveBeenCalled();
    expect(page.screenshot).toHaveBeenCalledWith({
      path: join('/output', 'userscript-live-entry-before.png'),
      timeout: 5_000,
    });
    expect(action.dispose).toHaveBeenCalledOnce();
    expect(imageReference.dispose).toHaveBeenCalledOnce();

    page.waitForFunction.mockReset().mockResolvedValueOnce({
      jsonValue: async () => ({
        state: 'ready',
        target: { ...imageTarget, imageSource: { host: 'pbs.twimg.com', path: '/media/Other' } },
      }),
      dispose: async () => {},
    });
    await expect(open()).rejects.toThrow('Live image differs from reported media');
    expect(page.screenshot).toHaveBeenCalledOnce();

    hit.actionPath = '/other/status/123/photo/1';
    page.waitForFunction
      .mockReset()
      .mockResolvedValueOnce(readinessReference)
      .mockResolvedValueOnce(imageReference);
    await expect(open()).rejects.toThrow('Live photo action path or uniqueness changed');
    expect(action.click).toHaveBeenCalledOnce();
  });

  it('keeps live observation opt-in and bundles its imported module', async () => {
    await expect(
      livePage.observeLiveUrls({
        context: null,
        extensionId: 'fixture-extension',
        liveUrls: [],
        output: '',
      })
    ).resolves.toEqual({
      status: 'not-requested',
      evidenceStatus: 'not-applicable',
      pages: [],
    });

    const profile = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../validation/windows/profile.json'), 'utf8')
    ) as { installation?: { assets?: string[] } };
    expect(profile.installation?.assets).toContain('validation/windows/live-page.ts');
    expect(profile.installation?.assets).toContain('validation/windows/live-page-document.ts');
    expect(profile.installation?.assets).toContain('validation/windows/install-preparation.ts');
    expect(profile.installation?.assets).toContain('validation/windows/userscript-install.ts');
    expect(profile.installation?.assets).toContain('validation/windows/userscript-document.ts');
    expect(profile.installation?.assets).toContain('dist/xcom-enhanced-gallery.user.js');
  });

  it('changes only the supported video click setting in a complete task-owned copy', () => {
    const prior = {
      __schemaHash: '1',
      version: '1',
      lastModified: 42,
      gallery: { theme: 'dark', videoClickMode: 'block-controls-only', preloadCount: 3 },
      toolbar: { autoHideDelay: 3000 },
      features: { gallery: true },
    };
    const controlled = livePage.createControlledVideoSettings(prior, 100);
    expect(controlled).toEqual({
      ...prior,
      gallery: { ...prior.gallery, videoClickMode: 'allow-all' },
    });
    expect(prior.gallery.videoClickMode).toBe('block-controls-only');
    expect(livePage.createControlledVideoSettings(null, 100)).toMatchObject({
      version: '1',
      lastModified: 100,
      __schemaHash: '1',
      gallery: { videoClickMode: 'allow-all' },
    });
  });

  it('restores raw settings through separate browser evaluations without touching other keys', async () => {
    const snapshots = [
      { exists: false, value: null },
      { exists: true, value: null },
      { exists: true, value: { gallery: { videoClickMode: 'allow-all' } } },
      { exists: true, value: '{"gallery":{"videoClickMode":"allow-all"}}' },
      { exists: true, value: { __xegStorageEnvelope: 1, updatedAt: 42, value: 'raw' } },
      { exists: true, value: ['raw', null] },
    ];
    for (const previous of snapshots) {
      const storage = new Map<string, unknown>([
        ['xeg-app-settings', 'changed'],
        ['unrelated', { retained: true }],
      ]);
      const operations: string[] = [];
      const local = {
        set: async (values: Record<string, unknown>) => {
          operations.push('set');
          for (const [key, value] of Object.entries(values)) {
            storage.set(key, value);
          }
        },
        remove: async (key: string) => {
          operations.push('remove');
          storage.delete(key);
        },
        get: async (key: string) => {
          operations.push('get');
          return storage.has(key) ? { [key]: storage.get(key) } : {};
        },
      };
      const page = {
        evaluate: async (callback: (...args: unknown[]) => unknown, argument: unknown) => {
          operations.push('evaluate');
          return runInNewContext(`(${callback.toString()})(argument)`, {
            argument: structuredClone(argument),
            chrome: { storage: { local } },
          }) as Promise<unknown>;
        },
      } as unknown as Page;
      expect(await livePage.restoreStoredVideoSettings(page, previous)).toBe(true);
      expect(operations).toEqual([
        'evaluate',
        previous.exists ? 'set' : 'remove',
        'evaluate',
        'get',
      ]);
      expect(storage.has('xeg-app-settings')).toBe(previous.exists);
      if (previous.exists) {
        expect(storage.get('xeg-app-settings')).toEqual(previous.value);
      }
      expect(storage.get('unrelated')).toEqual({ retained: true });
    }
  });

  it('returns false on readback mismatch and propagates write and read failures', async () => {
    const previous = { exists: true, value: { gallery: { videoClickMode: 'allow-all' } } };
    const run = async (stage: 'mismatch' | 'write' | 'read') => {
      const operations: string[] = [];
      const page = {
        evaluate: async (callback: (...args: unknown[]) => unknown, argument: unknown) => {
          operations.push('evaluate');
          const local = {
            set: async () => {
              operations.push('set');
              if (stage === 'write') {
                throw new Error('write failed');
              }
            },
            remove: async () => {
              throw new Error('unexpected remove');
            },
            get: async () => {
              operations.push('get');
              if (stage === 'read') {
                throw new Error('read failed');
              }
              return { 'xeg-app-settings': { different: true } };
            },
          };
          return runInNewContext(`(${callback.toString()})(argument)`, {
            argument: structuredClone(argument),
            chrome: { storage: { local } },
          }) as Promise<unknown>;
        },
      } as unknown as Page;
      return { result: livePage.restoreStoredVideoSettings(page, previous), operations };
    };
    const mismatch = await run('mismatch');
    await expect(mismatch.result).resolves.toBe(false);
    expect(mismatch.operations).toEqual(['evaluate', 'set', 'evaluate', 'get']);
    const write = await run('write');
    await expect(write.result).rejects.toThrow('write failed');
    expect(write.operations).toEqual(['evaluate', 'set']);
    const read = await run('read');
    await expect(read.result).rejects.toThrow('read failed');
    expect(read.operations).toEqual(['evaluate', 'set', 'evaluate', 'get']);
  });

  it('requires exact C API photo, selected index/source, and canonical owner path', () => {
    const photo = {
      id: '789',
      type: 'photo',
      poster: { host: 'pbs.twimg.com', path: '/media/c.png' },
      playableVariants: [],
    };
    const api = {
      tweetResultByRestId: { requests: 1, responses: [200] },
      observations: [
        {
          operation: 'TweetResultByRestId',
          requestedTweetId: '456',
          httpStatus: 200,
          providerErrors: false,
          result: { id: '456', media: [photo] },
          directQuote: null,
          nestedQuoteId: null,
        },
      ],
      overflow: 0,
    } as Parameters<LivePageModule['summarizeNativePreviewEvidence']>[0];
    const selected = {
      imageSource: { host: 'pbs.twimg.com', path: '/media/c.png' },
      itemIndex: 0,
      itemVisible: true,
      positionValue: 1,
    };
    const verify = (value = api, item = selected, owner = '/inner/status/456') =>
      livePage.summarizeNativePreviewEvidence(value, '456', 1, item, owner, '/inner/status/456');
    expect(verify()).toMatchObject({
      providerConfirmed: true,
      selectedConfirmed: true,
      ownerConfirmed: true,
      apiMediaIndex: 0,
      source: { path: '/media/c.png' },
    });
    expect(verify(api, { ...selected, itemIndex: 1 })).toMatchObject({ selectedConfirmed: false });
    expect(verify(api, { ...selected, itemVisible: false })).toMatchObject({
      selectedConfirmed: false,
    });
    expect(
      verify(api, { ...selected, imageSource: { host: 'pbs.twimg.com', path: '/media/b.png' } })
    ).toMatchObject({ selectedConfirmed: false });
    expect(verify(api, selected, '/inner/status/456/photo/1')).toMatchObject({
      ownerConfirmed: false,
    });
    expect(verify(api, selected, '/other/status/456')).toMatchObject({ ownerConfirmed: false });
    expect(
      verify({ ...api, observations: [...api.observations, api.observations[0]!] })
    ).toMatchObject({ providerConfirmed: false });
    expect(verify({ ...api, overflow: 1 })).toMatchObject({ providerConfirmed: false });
    expect(verify({ ...api, observations: [] })).toMatchObject({ providerConfirmed: false });
    expect(
      verify({ ...api, observations: [{ ...api.observations[0]!, httpStatus: 403, result: null }] })
    ).toMatchObject({
      providerConfirmed: false,
      providerRejection: { httpStatus: 403, requestedTweetId: '456' },
    });
    expect(
      verify({ ...api, observations: [{ ...api.observations[0]!, requestedTweetId: '123' }] })
    ).toMatchObject({ providerConfirmed: false });
    expect(
      verify({
        ...api,
        observations: [
          {
            operation: 'TweetResultByRestId',
            requestedTweetId: '123',
            httpStatus: 200,
            providerErrors: false,
            result: { id: '123', media: [] },
            directQuote: { id: '789', media: [] },
            nestedQuoteId: '456',
          },
        ],
      })
    ).toMatchObject({ providerConfirmed: false });
  });

  it('downgrades native preview success when final API or diagnostics arrive late', () => {
    const cResponse = {
      operation: 'TweetResultByRestId',
      requestedTweetId: '456',
      httpStatus: 200,
      providerErrors: false,
      result: {
        id: '456',
        media: [
          {
            id: '789',
            type: 'photo',
            poster: { host: 'pbs.twimg.com', path: '/media/c.png' },
            playableVariants: [],
          },
        ],
      },
      directQuote: null,
      nestedQuoteId: null,
    };
    const makeObservation = () =>
      ({
        target: {
          kind: 'native-preview-photo',
          ownerHandle: 'inner',
          ownerStatusId: '456',
          photoNumber: 1,
        },
        gallery: {
          opened: {
            selectedGallery: {
              imageSource: { host: 'pbs.twimg.com', path: '/media/c.png' },
              itemIndex: 0,
              itemVisible: true,
              positionValue: 1,
            },
          },
          ownerPath: '/inner/status/456',
        },
        api: {
          tweetResultByRestId: { requests: 1, responses: [200] },
          observations: [cResponse],
          overflow: 0,
        },
        requiredAssertions: {
          exactCProviderPhoto: true,
          selectedCPhoto: true,
          canonicalCOwner: true,
          noProductErrors: true,
          noPageErrors: true,
        },
        missingAssertions: [] as string[],
        productErrors: [] as unknown[],
        productErrorOverflow: 0,
        pageErrors: [] as unknown[],
        pageErrorOverflow: 0,
        hostDiagnostics: [] as unknown[],
        hostDiagnosticOverflow: 0,
        status: 'core-flow-observed',
        evidenceStatus: 'observed',
      }) as unknown as Parameters<LivePageModule['refreshNativePreviewObservation']>[0];

    const lateRejection = makeObservation();
    expect(livePage.refreshNativePreviewObservation(lateRejection)).toEqual([]);
    lateRejection.api.tweetResultByRestId.requests += 1;
    lateRejection.api.tweetResultByRestId.responses.push(403);
    lateRejection.api.observations.push({ ...cResponse, httpStatus: 403, result: null });
    expect(livePage.refreshNativePreviewObservation(lateRejection)).toContain(
      'exactCProviderPhoto'
    );
    expect(lateRejection).toMatchObject({
      status: 'failed',
      evidenceStatus: 'unverified',
      classification: 'provider-rejection-observed-gallery-unverified',
      providerRejection: { httpStatus: 403, requestedTweetId: '456' },
    });

    const duplicate = makeObservation();
    duplicate.api.tweetResultByRestId.requests += 1;
    duplicate.api.tweetResultByRestId.responses.push(200);
    duplicate.api.observations.push(cResponse);
    expect(livePage.refreshNativePreviewObservation(duplicate)).toContain('exactCProviderPhoto');
    expect(duplicate).toMatchObject({ status: 'failed', evidenceStatus: 'unverified' });

    const lateError = makeObservation();
    lateError.productErrors.push({ kind: 'console' });
    lateError.pageErrors.push({ kind: 'page-error' });
    expect(livePage.refreshNativePreviewObservation(lateError)).toEqual([
      'noProductErrors',
      'noPageErrors',
    ]);
    expect(lateError).toMatchObject({ status: 'failed', evidenceStatus: 'unverified' });

    const lateHostDiagnostic = makeObservation();
    lateHostDiagnostic.hostDiagnostics.push({ kind: 'http-response', status: 500 });
    expect(livePage.refreshNativePreviewObservation(lateHostDiagnostic)).toEqual([]);
    expect(lateHostDiagnostic).toMatchObject({
      status: 'core-flow-observed',
      evidenceStatus: 'unverified',
    });

    const pendingResponse = makeObservation();
    pendingResponse.api.tweetResultByRestId.requests += 1;
    expect(livePage.refreshNativePreviewObservation(pendingResponse)).toContain(
      'exactCProviderPhoto'
    );
    expect(pendingResponse).toMatchObject({ status: 'failed', evidenceStatus: 'unverified' });
  });

  it('accepts only aborts from the selected, proven quoted video', () => {
    const source = { host: 'video.twimg.com', path: '/amplify_video/456/vid/clip.mp4' };
    const abort = {
      kind: 'request-failed',
      error: 'net::ERR_ABORTED',
      url: 'https://video.twimg.com/amplify_video/456/aud/chunk.m4s',
    };
    const observation = {
      requiredAssertions: Object.fromEntries(
        Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
      ),
      gallery: {
        owner: { status: 'matched-direct-quote-variant', mediaId: '456' },
        opened: { selectedVideo: { source } },
      },
      hostDiagnostics: [abort],
      hostDiagnosticOverflow: 0,
      productErrors: [] as unknown[],
      productErrorOverflow: 0,
      pageErrors: [] as unknown[],
      pageErrorOverflow: 0,
      missingAssertions: [] as string[],
    };
    expect(livePage.classifyLiveHostDiagnostics(observation)).toEqual({
      expectedLifecycleCancellationCount: 1,
      ownedPageCloseAbortCount: 0,
      evidenceStatus: 'observed',
    });
    const unverified = (override: Record<string, unknown>): void => {
      expect(
        livePage.classifyLiveHostDiagnostics({ ...observation, ...override }).evidenceStatus
      ).toBe('unverified');
    };
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://video.twimg.com/amplify_video/789/aud/chunk.m4s' },
      ],
    });
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://video.twimg.com/ext_tw_video/456/aud/chunk.m4s' },
      ],
    });
    unverified({ hostDiagnostics: [{ ...abort, error: 'HTTP 403' }] });
    unverified({ hostDiagnostics: [{ ...abort, hadQuery: true }] });
    unverified({ hostDiagnostics: [{ ...abort, hadCredentials: true }] });
    unverified({ hostDiagnostics: [{ ...abort, hadPort: true }] });
    unverified({ hostDiagnostics: [{ ...abort, url: `${abort.url}?private=redacted` }] });
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://user:pass@video.twimg.com/amplify_video/456/aud/chunk.m4s' },
      ],
    });
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://video.twimg.com:444/amplify_video/456/aud/chunk.m4s' },
      ],
    });
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://video.twimg.com:443/amplify_video/456/aud/chunk.m4s' },
      ],
    });
    unverified({
      hostDiagnostics: [
        {
          kind: 'http-response',
          status: 403,
          url: 'https://x.com/i/api/graphql/TweetResultByRestId',
        },
      ],
    });
    unverified({
      hostDiagnostics: [
        { ...abort, url: 'https://foreign.example/amplify_video/456/aud/chunk.m4s' },
      ],
    });
    unverified({
      hostDiagnostics: [{ kind: 'console', location: 'https://x.com', text: 'Host failed' }],
    });
    unverified({
      requiredAssertions: { ...observation.requiredAssertions, playbackProgress: false },
    });
    unverified({ hostDiagnosticOverflow: 1 });
    unverified({
      gallery: {
        ...observation.gallery,
        opened: {
          selectedVideo: { source: { ...source, path: '/amplify_video/789/vid/clip.mp4' } },
        },
      },
    });

    // A page or product error can arrive while the post-close screenshot is awaited.
    observation.productErrors.push({ kind: 'console' });
    expect(livePage.classifyLiveHostDiagnostics(observation).evidenceStatus).toBe('unverified');
    expect(livePage.refreshQuotedVideoErrorAssertions(observation)).toContain('noProductErrors');
    expect(observation.requiredAssertions.noProductErrors).toBe(false);
    observation.productErrors.pop();
    observation.pageErrors.push({ kind: 'page-error' });
    expect(livePage.refreshQuotedVideoErrorAssertions(observation)).toContain('noPageErrors');
    expect(observation.requiredAssertions.noPageErrors).toBe(false);
  });

  it('qualifies a direct owned-photo video abort only with complete return and exact API URL proof', () => {
    const source = { host: 'video.twimg.com', path: '/amplify_video/456/vid/clip.mp4' };
    const photo = { host: 'pbs.twimg.com', path: '/media/photo.jpg' };
    const fullUrl = `https://${source.host}${source.path}?tag=opaque`;
    const abort = {
      kind: 'request-failed',
      error: 'net::ERR_ABORTED',
      url: `https://${source.host}${source.path}`,
      hadQuery: true,
      hadFragment: false,
      hadCredentials: false,
      hadPort: false,
    };
    const observation = {
      requestedUrl: 'https://x.com/owner/status/123',
      requiredAssertions: {
        ...Object.fromEntries(
          Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
        ),
        mixedVideoNavigation: true,
        directStatusVideoOwner: true,
      },
      missingAssertions: [] as string[],
      gallery: {
        owner: {
          status: 'matched-direct-owner-variant',
          ownerId: '123',
          mediaId: '456',
          mediaIndex: 1,
        },
        opened: {
          selectedGallery: { itemIndex: 0, imageSource: photo },
          selectedVideo: { source },
        },
        playback: { progressed: true },
      },
      actualSiteVideoNavigation: {
        entryKind: 'owned-photo',
        status: 'observed',
        original: { index: 0, kind: 'image', source: { ...photo }, otherPlayingVideos: 0 },
        neighbor: { index: 1, kind: 'video', source, otherPlayingVideos: 0 },
        returned: { index: 0, kind: 'image', source: { ...photo }, otherPlayingVideos: 0 },
        selectedVideo: { source },
        playback: { control: 'native-space', progressed: true },
      },
      api: { overflow: 0 },
      hostDiagnostics: [abort],
      hostDiagnosticOverflow: 0,
      productErrors: [] as unknown[],
      productErrorOverflow: 0,
      pageErrors: [] as unknown[],
      pageErrorOverflow: 0,
    };
    const proof = {
      expectedCsp: [],
      identities: {
        selectedVideo: { source, rawUrl: fullUrl },
        apiVariants: [{ ownerId: '123', mediaId: '456', mediaIndex: 1, source, rawUrl: fullUrl }],
        apiVariantOverflow: false,
        requestUrls: [{ record: abort, rawUrl: fullUrl }],
        requestUrlOverflow: false,
      },
    };
    expect(livePage.classifyLiveHostDiagnostics(observation, proof)).toEqual({
      expectedLifecycleCancellationCount: 1,
      ownedPageCloseAbortCount: 0,
      qualifiedCspCount: 0,
      evidenceStatus: 'observed',
    });
    expect(abort).toMatchObject({ queryIdentityMatched: true });
    const rejects = (change: (candidate: typeof proof, observed: typeof observation) => void) => {
      const candidate = structuredClone(proof);
      const observed = structuredClone(observation);
      candidate.identities.requestUrls[0]!.record = observed.hostDiagnostics[0]!;
      change(candidate, observed);
      expect(livePage.classifyLiveHostDiagnostics(observed, candidate).evidenceStatus).toBe(
        'unverified'
      );
    };
    rejects((_proof, observed) => {
      observed.actualSiteVideoNavigation.status = 'failed';
    });
    rejects((_proof, observed) => {
      observed.actualSiteVideoNavigation.returned.source.path = '/media/other.jpg';
    });
    rejects((_proof, observed) => {
      observed.gallery.opened.selectedGallery.imageSource.path = '/media/other.jpg';
    });
    rejects((_proof, observed) => {
      observed.gallery.opened.selectedGallery.itemIndex = 1;
    });
    rejects((_proof, observed) => {
      observed.gallery.owner.ownerId = '999';
    });
    rejects((_proof, observed) => {
      observed.requiredAssertions.mixedVideoNavigation = false;
    });
    rejects((candidate) => {
      candidate.identities.apiVariants[0]!.ownerId = '999';
    });
    rejects((candidate) => {
      candidate.identities.apiVariants[0]!.rawUrl += '&other=1';
    });
    rejects((candidate) => {
      candidate.identities.apiVariants.push({
        ...candidate.identities.apiVariants[0]!,
        rawUrl: `${fullUrl}&second=1`,
      });
    });
    rejects((candidate) => {
      candidate.identities.selectedVideo.rawUrl += '&other=1';
    });
    rejects((candidate) => {
      candidate.identities.requestUrls[0]!.rawUrl += '&other=1';
    });
    rejects((_proof, observed) => {
      observed.hostDiagnostics[0]!.hadQuery = false;
    });
    rejects((candidate) => {
      candidate.identities.apiVariantOverflow = true;
    });
    rejects((candidate) => {
      candidate.identities.requestUrlOverflow = true;
    });
    rejects((_proof, observed) => {
      observed.hostDiagnosticOverflow = 1;
    });
    rejects((_proof, observed) => {
      observed.hostDiagnostics.push({ ...abort, kind: 'console' });
    });
    const changedAfterMatch = { ...observation, hostDiagnosticOverflow: 1 };
    expect(livePage.classifyLiveHostDiagnostics(changedAfterMatch, proof).evidenceStatus).toBe(
      'unverified'
    );
    expect(abort).not.toHaveProperty('queryIdentityMatched');
    expect(abort).not.toHaveProperty('urlIdentitySha256');
    expect(livePage.classifyLiveHostDiagnostics(observation).evidenceStatus).toBe('unverified');
  });

  it('binds a borrowed CSP baseline to the same profile, source, URLs, and restored inventory', () => {
    const url = 'https://x.com/tester/status/12345';
    const script =
      'https://abs.twimg.com/responsive-web/client-web/loader.TimelineRenderer.abc123.js';
    const fingerprint = {
      kind: 'console-error',
      script,
      sourceKind: 'x-host-script-location',
      inlineHandlerCsp: true,
      messageSha256: 'd'.repeat(64),
      messageByteLength: 100,
    };
    const baseline = {
      receiptSha256: '1'.repeat(64),
      sourceSha: 'a'.repeat(40),
      coreSha: 'b'.repeat(40),
      bundleSha256: 'c'.repeat(64),
      browserPid: 123,
      browserBirthUtcTicks: '639284716450486670',
      browserSessionId: 2,
      browserSidSha256: '6'.repeat(64),
      profilePathSha256: '2'.repeat(64),
      portReceiptSha256: '3'.repeat(64),
      status: 'baseline-observed',
      completedAtUtc: new Date().toISOString(),
      ownedPagesClosed: true,
      originalPagesPreserved: true,
      focusRestored: true,
      disconnected: true,
      inventory: {
        count: 5,
        developerMode: false,
        relatedCount: 0,
        unrelatedDigest: '4'.repeat(64),
      },
      pages: [
        {
          requestedUrl: url,
          finalUrl: url,
          responseStatus: 200,
          articleVisible: true,
          closed: true,
          consoleErrors: [fingerprint],
          consoleOverflow: 0,
          pageErrorCount: 0,
          pageErrorOverflow: 0,
        },
      ],
    };
    const current = {
      sourceSha: baseline.sourceSha,
      coreSha: baseline.coreSha,
      bundleSha256: baseline.bundleSha256,
      browserPid: baseline.browserPid,
      browserBirthUtcTicks: baseline.browserBirthUtcTicks,
      browserSessionId: baseline.browserSessionId,
      browserSidSha256: baseline.browserSidSha256,
      profilePathSha256: baseline.profilePathSha256,
      portReceiptSha256: baseline.portReceiptSha256,
      unrelatedCount: 5,
      unrelatedDigest: baseline.inventory.unrelatedDigest,
      targetCount: 1,
      runtimeResourceCount: 12,
      runtimeResourceBinding: 'matched',
      extensionSourcePathVerified: true,
    };
    const proof = { schemaVersion: 1, kind: 'BorrowedHostDiagnosticProof', baseline, current };
    expect(livePage.validateBorrowedHostProof(proof, [url])).toEqual(
      new Map([
        [
          url,
          [
            {
              script,
              messageSha256: fingerprint.messageSha256,
              messageByteLength: fingerprint.messageByteLength,
            },
          ],
        ],
      ])
    );
    const rejects = (change: (candidate: typeof proof) => void) => {
      const candidate = structuredClone(proof);
      change(candidate);
      expect(livePage.validateBorrowedHostProof(candidate, [url])).toBeNull();
    };
    rejects((item) => {
      item.current.profilePathSha256 = '5'.repeat(64);
    });
    rejects((item) => {
      item.baseline.completedAtUtc = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    });
    rejects((item) => {
      item.current.browserPid = 124;
    });
    rejects((item) => {
      item.current.browserSessionId = 3;
    });
    rejects((item) => {
      item.current.browserSidSha256 = '7'.repeat(64);
    });
    rejects((item) => {
      item.current.sourceSha = '0'.repeat(40);
    });
    rejects((item) => {
      item.current.bundleSha256 = '0'.repeat(64);
    });
    rejects((item) => {
      item.current.unrelatedCount = 6;
    });
    rejects((item) => {
      item.current.targetCount = 0;
    });
    rejects((item) => {
      item.current.runtimeResourceCount = 11;
    });
    rejects((item) => {
      item.baseline.inventory.relatedCount = 1;
    });
    rejects((item) => {
      item.baseline.pages[0]!.requestedUrl = 'https://x.com/other/status/12345';
    });
    rejects((item) => {
      item.baseline.pages[0]!.consoleErrors[0]!.messageSha256 = 'bad';
    });
    rejects((item) => {
      item.baseline.pages[0]!.consoleErrors[0]!.messageByteLength = 4097;
    });
    rejects((item) => {
      item.baseline.pages[0]!.consoleErrors.push({
        ...fingerprint,
        kind: 'http-response',
      });
    });
    rejects((item) => {
      item.baseline.pages[0]!.consoleOverflow = 1;
    });
    expect(
      livePage.validateBorrowedHostProof(proof, ['https://x.com/other/status/12345'])
    ).toBeNull();

    const canonicalProof = structuredClone(proof);
    Object.assign(canonicalProof.baseline.pages[0]!.consoleErrors[0]!, {
      nonceCanonical: {
        algorithm: 'script-src-quoted-nonce-v1',
        sha256: 'e'.repeat(64),
        count: 1,
        lengths: [48],
      },
    });
    expect(livePage.validateBorrowedHostProof(canonicalProof, [url])?.get(url)?.[0]).toMatchObject({
      nonceCanonical: {
        algorithm: 'script-src-quoted-nonce-v1',
        sha256: 'e'.repeat(64),
        count: 1,
        lengths: [48],
      },
    });
    for (const changed of [
      { algorithm: 'all-nonce-values-v1' },
      { sha256: 'bad' },
      { count: 0 },
      { lengths: [47, 48] },
      { lengths: [0] },
    ]) {
      const invalid = structuredClone(canonicalProof);
      Object.assign(invalid.baseline.pages[0]!.consoleErrors[0]!, {
        nonceCanonical: {
          algorithm: 'script-src-quoted-nonce-v1',
          sha256: 'e'.repeat(64),
          count: 1,
          lengths: [48],
          ...changed,
        },
      });
      expect(livePage.validateBorrowedHostProof(invalid, [url])).toBeNull();
    }
  });

  it('qualifies only a strict quoted script-src nonce change with full-message bounds', () => {
    const script =
      'https://abs.twimg.com/responsive-web/client-web/loader.TimelineRenderer.abc123.js';
    const csp = (nonce: string, tail = '', policy = "'self'") =>
      `Executing inline event handler violates the following Content Security Policy directive 'script-src ${policy} 'nonce-${nonce}' https://x.com/'. Either a nonce or a hash is required.${tail}`;
    const baselineRaw = csp('A'.repeat(48));
    const baseline = livePage.fingerprintKnownInlineHandlerCsp(baselineRaw, script);
    const current = livePage.fingerprintKnownInlineHandlerCsp(csp('B'.repeat(48)), script);
    expect(baseline?.nonceCanonical).toMatchObject({
      algorithm: 'script-src-quoted-nonce-v1',
      count: 1,
      lengths: [48],
    });
    expect(current?.messageSha256).not.toBe(baseline?.messageSha256);
    expect(current?.nonceCanonical?.sha256).toBe(baseline?.nonceCanonical?.sha256);
    if (!baseline?.nonceCanonical) {
      throw new Error('Nonce fixture was not parsed');
    }
    const finalNonce = livePage.fingerprintKnownInlineHandlerCsp(
      `Executing inline event handler violates the following Content Security Policy directive 'script-src 'self' 'nonce-${'A'.repeat(48)}''. Either a nonce is required.`,
      script
    );
    expect(finalNonce?.nonceCanonical?.count).toBe(1);
    const proof = {
      expectedCsp: [baseline],
      identities: {
        selectedVideo: null,
        apiVariants: [],
        apiVariantOverflow: false,
        requestUrls: [],
        requestUrlOverflow: false,
      },
    };
    const classify = (
      raw: string,
      rawScript = script,
      extra: unknown[] = [],
      candidateProof: unknown = proof
    ) => {
      const fingerprint = livePage.fingerprintKnownInlineHandlerCsp(raw, rawScript);
      const observation = {
        requiredAssertions: Object.fromEntries(
          Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
        ),
        missingAssertions: [],
        gallery: { owner: null },
        api: { overflow: 0 },
        hostDiagnostics: [
          {
            kind: 'console',
            location: rawScript,
            inlineHandlerCsp: Boolean(fingerprint),
            messageSha256: fingerprint?.messageSha256,
            messageByteLength: fingerprint?.messageByteLength,
            ...(fingerprint?.nonceCanonical ? { nonceCanonical: fingerprint.nonceCanonical } : {}),
          },
          ...extra,
        ],
        hostDiagnosticOverflow: 0,
        productErrors: [],
        productErrorOverflow: 0,
        pageErrors: [],
        pageErrorOverflow: 0,
      };
      return livePage.classifyLiveHostDiagnostics(observation, candidateProof);
    };
    expect(classify(csp('B'.repeat(48)))).toMatchObject({
      qualifiedCspCount: 1,
      evidenceStatus: 'observed',
    });
    expect(classify(baselineRaw)).toMatchObject({
      qualifiedCspCount: 1,
      evidenceStatus: 'observed',
    });
    const forgedProof = {
      ...proof,
      expectedCsp: [
        {
          ...baseline,
          nonceCanonical: {
            ...baseline.nonceCanonical,
            sha256: 'f'.repeat(64),
          },
        },
      ],
    };
    expect(classify(csp('B'.repeat(48)), script, [], forgedProof).evidenceStatus).toBe(
      'unverified'
    );
    expect(
      classify(csp('B'.repeat(48)), script, [{ kind: 'http-response', status: 500 }]).evidenceStatus
    ).toBe('unverified');
    for (const raw of [
      csp('B'.repeat(47)),
      csp('B'.repeat(48), 'Other suffix'),
      csp('B'.repeat(48), '', "'sha256-other' 'self'"),
      csp('B'.repeat(48), '', "'unsafe-inline'"),
      csp('B'.repeat(48), ` Outside 'nonce-${'C'.repeat(48)}'`),
      csp('B'.repeat(48)).replace('https://x.com/', 'https://twitter.com/'),
      csp('B'.repeat(48)).replace("'nonce-", 'nonce-'),
      csp('B'.repeat(48)).replace("'nonce-", "'nonce-!!!"),
      csp('B'.repeat(48)).replace(" 'nonce-", "x'nonce-"),
      csp('B'.repeat(48)).replace(" 'nonce-", " https://evil/'nonce-"),
      csp('B'.repeat(48)).replace("' https://x.com/", "'suffix https://x.com/"),
      csp('B'.repeat(48)).replace("https://x.com/'", ` 'nonce-${'C'.repeat(48)}' https://x.com/'`),
    ]) {
      expect(classify(raw).evidenceStatus).toBe('unverified');
    }
    expect(classify(csp('B'.repeat(48)), script + '?variant=1').evidenceStatus).toBe('unverified');
    expect(
      classify(
        csp('B'.repeat(48)),
        `https://abs.twimg.com/responsive-web/client-web/loader.TimelineRenderer.${'a'.repeat(260)}.js`
      ).evidenceStatus
    ).toBe('unverified');
    expect(classify(csp('B'.repeat(48)) + 'x'.repeat(4096)).evidenceStatus).toBe('unverified');
    expect(
      livePage.classifyLiveHostDiagnostics({
        requiredAssertions: Object.fromEntries(
          Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
        ),
        missingAssertions: [],
        gallery: { owner: null },
        api: { overflow: 0 },
        hostDiagnostics: [{ kind: 'console', location: script }],
        hostDiagnosticOverflow: 0,
        productErrors: [],
        productErrorOverflow: 0,
        pageErrors: [],
        pageErrorOverflow: 0,
      }).evidenceStatus
    ).toBe('unverified');
  });

  it('captures only bounded exact raw API video variants before retaining path-only evidence', () => {
    const path = '/amplify_video/456/vid/clip.mp4';
    const full = `https://video.twimg.com${path}?tag=opaque`;
    const secondQuery = `${full}&second=1`;
    expect(livePage.fullVideoUrlIdentity(full)).toEqual({
      rawUrl: full,
      source: { host: 'video.twimg.com', path },
      hadQuery: true,
    });
    for (const value of [
      full.replace('video.twimg.com/', 'video.twimg.com:443/'),
      full.replace('video.twimg.com/', 'user:pass@video.twimg.com/'),
      `${full}#fragment`,
      `${full}\n`,
      `${full}${'x'.repeat(2049)}`,
      full.replace('https:', 'http:'),
    ]) {
      expect(livePage.fullVideoUrlIdentity(value)).toBeNull();
    }
    const variants = [
      full,
      secondQuery,
      full.replace('video.twimg.com/', 'video.twimg.com:443/'),
      `${full}#fragment`,
    ].map((url) => ({ content_type: 'video/mp4', url }));
    const body = {
      data: {
        tweetResult: {
          result: {
            result: {
              rest_id: '123',
              quoted_status_result: {
                result: {
                  rest_id: '789',
                  legacy: {
                    extended_entities: {
                      media: [
                        {
                          id_str: '456',
                          type: 'video',
                          video_info: { variants },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const summary = livePage.summarizeTweetResultResponse(
      'https://x.com/i/api/graphql/TweetResultByRestId',
      200,
      body
    );
    expect(summary?.directQuote?.media[0]?.playableVariants).toHaveLength(4);
    if (!summary) {
      throw new Error('API fixture was not summarized');
    }
    const identities: Parameters<typeof livePage.captureApiVideoIdentities>[2] = {
      selectedVideo: null,
      apiVariants: [],
      apiVariantOverflow: false,
      requestUrls: [],
      requestUrlOverflow: false,
    };
    livePage.captureApiVideoIdentities(body, summary, identities);
    expect(identities.apiVariants.map((entry) => entry.rawUrl)).toEqual([full, secondQuery]);
    expect(JSON.stringify(summary)).not.toContain('opaque');
    // Repeated responses cannot grow the ephemeral identity set without bound.
    for (let index = 0; index < 49; index += 1) {
      livePage.captureApiVideoIdentities(body, summary, identities);
    }
    expect(identities.apiVariantOverflow).toBe(true);
    expect(identities.apiVariants.length).toBe(96);
  });

  it('qualifies only exact borrowed CSP and full selected API video URL identities', () => {
    const source = { host: 'video.twimg.com', path: '/amplify_video/456/vid/clip.mp4' };
    const fullUrl = `https://${source.host}${source.path}?tag=opaque`;
    const fullHash = createHash('sha256').update(fullUrl).digest('hex');
    const csp = {
      kind: 'console',
      location: 'https://abs.twimg.com/responsive-web/client-web/loader.TimelineRenderer.abc123.js',
      text: 'Executing inline event handler violates CSP',
      inlineHandlerCsp: true,
      messageSha256: 'd'.repeat(64),
      messageByteLength: 100,
    };
    const abort = {
      kind: 'request-failed',
      error: 'net::ERR_ABORTED',
      url: `https://${source.host}${source.path}`,
      hadQuery: true,
      hadFragment: false,
      hadCredentials: false,
      hadPort: false,
    };
    const observation = {
      requiredAssertions: Object.fromEntries(
        Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
      ),
      missingAssertions: [] as string[],
      gallery: {
        owner: {
          status: 'matched-direct-quote-variant',
          ownerId: '789',
          mediaId: '456',
          mediaIndex: 0,
        },
        opened: { selectedVideo: { source } },
      },
      api: { overflow: 0 },
      hostDiagnostics: [csp, csp, abort],
      hostDiagnosticOverflow: 0,
      productErrors: [] as unknown[],
      productErrorOverflow: 0,
      pageErrors: [] as unknown[],
      pageErrorOverflow: 0,
    };
    const proof = {
      expectedCsp: [csp, csp].map((item) => ({
        script: item.location,
        messageSha256: item.messageSha256,
        messageByteLength: item.messageByteLength,
      })),
      identities: {
        selectedVideo: { source, rawUrl: fullUrl },
        apiVariants: [{ ownerId: '789', mediaId: '456', mediaIndex: 0, source, rawUrl: fullUrl }],
        apiVariantOverflow: false,
        requestUrls: [{ record: abort, rawUrl: fullUrl }],
        requestUrlOverflow: false,
      },
    };
    expect(livePage.classifyLiveHostDiagnostics(observation, proof)).toEqual({
      expectedLifecycleCancellationCount: 1,
      ownedPageCloseAbortCount: 0,
      qualifiedCspCount: 2,
      evidenceStatus: 'observed',
    });
    expect(abort).toHaveProperty('queryIdentityMatched', true);
    expect(abort).toHaveProperty('urlIdentitySha256', fullHash);
    const rejects = (change: (candidate: typeof proof, observed: typeof observation) => void) => {
      const candidate = structuredClone(proof);
      const observed = structuredClone(observation);
      const observedAbort = observed.hostDiagnostics[2];
      if (!observedAbort || !('error' in observedAbort)) {
        throw new Error('Quoted-video abort fixture was not retained');
      }
      candidate.identities.requestUrls = [{ record: observedAbort, rawUrl: fullUrl }];
      change(candidate, observed);
      expect(livePage.classifyLiveHostDiagnostics(observed, candidate).evidenceStatus).toBe(
        'unverified'
      );
    };
    rejects((item) => {
      item.expectedCsp[0]!.messageSha256 = 'e'.repeat(64);
    });
    rejects((item) => {
      item.expectedCsp[0]!.messageByteLength = 101;
    });
    rejects((item) => {
      item.expectedCsp.pop();
    });
    rejects((_item, observed) => {
      observed.hostDiagnostics.push({
        ...csp,
        location: 'https://other.example/script.js',
      });
    });
    rejects((item) => {
      item.identities.selectedVideo.rawUrl += '&other=1';
    });
    rejects((item) => {
      item.identities.apiVariants[0]!.rawUrl += '&other=1';
    });
    rejects((item) => {
      item.identities.apiVariants.push({
        ...item.identities.apiVariants[0]!,
        rawUrl: `${fullUrl}&second=1`,
      });
    });
    rejects((item) => {
      item.identities.apiVariantOverflow = true;
    });
    rejects((item) => {
      item.identities.requestUrlOverflow = true;
    });
    rejects((item) => {
      item.identities.requestUrls.length = 0;
    });
    rejects((item) => {
      item.identities.requestUrls[0]!.rawUrl = fullUrl.replace(
        'video.twimg.com/',
        'video.twimg.com:443/'
      );
    });
    rejects((item) => {
      item.identities.requestUrls[0]!.rawUrl += '#fragment';
    });
    rejects((item) => {
      item.identities.requestUrls[0]!.rawUrl += '\n';
    });
    rejects((item) => {
      item.identities.requestUrls[0]!.rawUrl += 'x'.repeat(2049);
    });
    rejects((_item, observed) => {
      observed.hostDiagnosticOverflow = 1;
    });
    rejects((_item, observed) => {
      observed.requiredAssertions.playbackProgress = false;
    });
    rejects((_item, observed) => {
      observed.missingAssertions.push('playbackProgress');
    });
    rejects((_item, observed) => {
      observed.productErrors.push({ kind: 'console' });
    });
    rejects((_item, observed) => {
      observed.api.overflow = 1;
    });
    rejects((item) => {
      item.identities.requestUrls[0]!.rawUrl += '&other=1';
    });
    rejects((_item, observed) => {
      observed.hostDiagnostics[2]!.kind = 'console';
    });
    rejects((_item, observed) => {
      Object.assign(observed.hostDiagnostics[2]!, { error: 'HTTP 403' });
    });
    expect(livePage.classifyLiveHostDiagnostics(observation).evidenceStatus).toBe('unverified');
  });

  it('qualifies known CSP only within each validated main-frame document', () => {
    const firstUrl = 'https://x.com/owner/status/123';
    const nextUrl = 'https://x.com/owner/status/456';
    const location =
      'https://abs.twimg.com/responsive-web/client-web/loader.TimelineRenderer.abc123.js';
    const fingerprint = (sha: string) => ({
      script: location,
      messageSha256: sha.repeat(64),
      messageByteLength: 100,
    });
    const csp = (id: string, url: string, sha: string) => ({
      kind: 'console',
      location,
      inlineHandlerCsp: true,
      messageSha256: sha.repeat(64),
      messageByteLength: 100,
      documentId: id,
      documentUrl: url,
    });
    const observation = {
      requiredAssertions: Object.fromEntries(
        Array.from({ length: 13 }, (_, index) => [`assertion${index}`, true])
      ),
      missingAssertions: [] as string[],
      gallery: {},
      api: { overflow: 0 },
      hostDiagnostics: [
        csp('first-loader', firstUrl, 'a'),
        csp('first-reload', firstUrl, 'a'),
        csp('second-reload', firstUrl, 'a'),
        csp('destination', nextUrl, 'b'),
      ],
      hostDiagnosticOverflow: 0,
      productErrors: [],
      productErrorOverflow: 0,
      pageErrors: [] as unknown[],
      pageErrorOverflow: 0,
    };
    const proof = {
      expectedCsp: [fingerprint('a')],
      documentBaselines: new Map([
        [firstUrl, [fingerprint('a')]],
        [nextUrl, [fingerprint('b')]],
      ]),
      identities: {
        selectedVideo: null,
        apiVariants: [],
        apiVariantOverflow: false,
        requestUrls: [],
        requestUrlOverflow: false,
      },
    };
    expect(livePage.classifyLiveHostDiagnostics(observation, proof)).toEqual({
      expectedLifecycleCancellationCount: 0,
      ownedPageCloseAbortCount: 0,
      qualifiedCspCount: 4,
      evidenceStatus: 'observed',
    });
    const rejects = (change: (candidate: typeof observation) => void) => {
      const candidate = structuredClone(observation);
      change(candidate);
      expect(livePage.classifyLiveHostDiagnostics(candidate, proof).evidenceStatus).toBe(
        'unverified'
      );
    };
    rejects((candidate) => {
      candidate.hostDiagnostics[0]!.documentId = '';
    });
    rejects((candidate) => {
      candidate.hostDiagnostics[3]!.documentUrl = 'https://x.com/other/status/999';
    });
    rejects((candidate) => {
      candidate.hostDiagnostics[3]!.documentId = 'first-loader';
    });
    rejects((candidate) => {
      candidate.hostDiagnostics[1]!.messageSha256 = 'c'.repeat(64);
    });
    rejects((candidate) => {
      candidate.hostDiagnostics.push(csp('first-reload', firstUrl, 'a'));
    });
    rejects((candidate) => {
      candidate.hostDiagnostics.push({
        ...csp('foreign', firstUrl, 'a'),
        location: 'https://other.example/script.js',
      });
    });
    rejects((candidate) => {
      candidate.hostDiagnostics.push({
        ...csp('foreign', firstUrl, 'a'),
        kind: 'request-failed',
      });
    });
    rejects((candidate) => {
      candidate.pageErrors.push({ kind: 'page-error' });
    });
  });

  it('uses only the indexed owner photo from parsed provider evidence as a canonical path', () => {
    const source = { host: 'pbs.twimg.com', path: '/media/target' };
    const api: Parameters<LivePageModule['canonicalOwnedPhotoPath']>[0] = {
      tweetResultByRestId: { requests: 1, responses: [200] },
      overflow: 0,
      observations: [
        {
          operation: 'TweetResultByRestId',
          requestedTweetId: '123',
          httpStatus: 200,
          providerErrors: false,
          bodyOutcome: 'parsed',
          directQuote: null,
          nestedQuoteId: null,
          result: {
            id: '123',
            media: [
              {
                id: '1',
                type: 'photo',
                poster: { host: 'pbs.twimg.com', path: '/media/target.jpg' },
                playableVariants: [],
              },
              {
                id: '2',
                type: 'photo',
                poster: { host: 'pbs.twimg.com', path: '/media/other.jpg' },
                playableVariants: [],
              },
            ],
          },
        },
      ],
    };
    const canonical = () => livePage.canonicalOwnedPhotoPath(api, '123', 1, source);
    expect(canonical()).toBe('/media/target.jpg');
    expect(livePage.canonicalOwnedPhotoPath(api, '123', 2, source)).toBeNull();
    expect(livePage.canonicalOwnedPhotoPath(api, '456', 1, source)).toBeNull();
    const parsed = api.observations[0]!;
    parsed.result!.media[0]!.poster = { host: 'pbs.twimg.com', path: '/media/targetx.jpg' };
    expect(canonical()).toBeNull();
    parsed.result!.media[0]!.poster = { host: 'other.example', path: '/media/target.jpg' };
    expect(canonical()).toBeNull();
    parsed.result!.media[0]!.poster = { host: 'pbs.twimg.com', path: '/media/target.jpg' };
    api.overflow = 1;
    expect(canonical()).toBeNull();
    api.overflow = 0;
    const video = parsed.result!.media[1]!;
    video.id = '456';
    video.type = 'video';
    video.playableVariants = [
      { host: 'video.twimg.com', path: '/ext_tw_video/456/pu/vid/720x1280/clip.mp4' },
    ];
    expect(
      livePage.ownedMixedPhotoVideo(api, '123', 1, {
        host: 'pbs.twimg.com',
        path: '/media/target.jpg',
      })
    ).toMatchObject({ mediaId: '456', mediaIndex: 1 });
    video.playableVariants = [
      { host: 'video.twimg.com', path: '/ext_tw_video/999/pu/vid/720x1280/clip.mp4' },
    ];
    expect(
      livePage.ownedMixedPhotoVideo(api, '123', 1, {
        host: 'pbs.twimg.com',
        path: '/media/target.jpg',
      })
    ).toBeNull();
  });

  it('summarizes direct quote API relationships and playable variants without response text', () => {
    const url =
      'https://x.com/i/api/graphql/query/TweetResultByRestId?variables=%7B%22tweetId%22%3A%22123%22%7D';
    const result = livePage.summarizeTweetResultResponse(url, 200, {
      data: {
        tweetResult: {
          result: {
            rest_id: '123',
            legacy: { full_text: 'Private text' },
            quoted_status_result: {
              result: {
                rest_id: '456',
                legacy: {
                  full_text: 'Another private text',
                  extended_entities: {
                    media: [
                      {
                        id_str: '789',
                        type: 'video',
                        media_url_https:
                          'https://pbs.twimg.com/ext_tw_video_thumb/456/pu/img/poster.jpg',
                        video_info: {
                          variants: [
                            {
                              content_type: 'video/mp4',
                              url: 'https://video.twimg.com/ext_tw_video/456/pu/vid/clip.mp4?token=secret',
                            },
                            {
                              content_type: 'application/x-mpegURL',
                              url: 'https://video.twimg.com/playlist.m3u8',
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(result).toMatchObject({
      operation: 'TweetResultByRestId',
      requestedTweetId: '123',
      httpStatus: 200,
      result: { id: '123' },
      directQuote: {
        id: '456',
        media: [
          {
            id: '789',
            type: 'video',
            playableVariants: [
              { host: 'video.twimg.com', path: '/ext_tw_video/456/pu/vid/clip.mp4' },
            ],
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /Private text|Another private text|secret|playlist/u
    );
  });

  it('marks a rejected quote lookup without inferring login or product success', () => {
    const rejection = livePage.summarizeQuoteProviderRejection({
      tweetResultByRestId: { responses: [403] },
      observations: [
        {
          operation: 'TweetResultByRestId',
          requestedTweetId: '456',
          httpStatus: 403,
          providerErrors: false,
          result: null,
          bodyOutcome: 'not-readable',
        },
      ],
    });
    expect(rejection).toEqual({
      operation: 'TweetResultByRestId',
      kind: 'http-rejection',
      httpStatus: 403,
      requestedTweetId: '456',
    });
    expect(
      livePage.classifyLiveFailure(
        'controlled-media-click-did-not-open-gallery',
        'attempting',
        rejection
      )
    ).toBe('provider-rejection-observed-gallery-unverified');
    expect(
      livePage.classifyLiveFailure(
        'controlled-media-click-did-not-open-gallery',
        'attempting',
        null
      )
    ).toBe('controlled-media-click-did-not-open-gallery');
    expect(
      livePage.summarizeQuoteProviderRejection({
        tweetResultByRestId: { responses: [200] },
        observations: [
          {
            operation: 'TweetResultByRestId',
            requestedTweetId: '456',
            httpStatus: 200,
            providerErrors: true,
          },
        ],
      })
    ).toEqual({
      operation: 'TweetResultByRestId',
      kind: 'graphql-errors',
      httpStatus: 200,
      requestedTweetId: '456',
    });
    expect(
      livePage.summarizeQuoteProviderRejection({
        tweetResultByRestId: { responses: [403] },
        observations: [],
      })
    ).toEqual({
      operation: 'TweetResultByRestId',
      kind: 'http-rejection',
      httpStatus: 403,
      requestedTweetId: null,
    });
    expect(
      livePage.summarizeQuoteProviderRejection({
        tweetResultByRestId: { responses: [200] },
        observations: [],
      })
    ).toBeNull();
  });

  it('keeps a C gallery fallback unverified after C API rejection', () => {
    const owner = '7555555555555555555';
    const source = '/media/CompactQuoteSelected';
    const rejected = livePage.summarizeCompactImageEvidence(
      {
        tweetResultByRestId: { requests: 1, responses: [403] },
        overflow: 0,
        observations: [
          {
            operation: 'TweetResultByRestId',
            requestedTweetId: owner,
            httpStatus: 403,
            providerErrors: false,
            result: null,
            directQuote: null,
            nestedQuoteId: null,
          },
        ],
      },
      owner,
      source,
      0
    );
    expect(rejected).toMatchObject({
      providerConfirmed: false,
      providerRejection: { kind: 'http-rejection', requestedTweetId: owner, httpStatus: 403 },
    });
    const healthyApi = {
      tweetResultByRestId: { requests: 1, responses: [200] },
      overflow: 0,
      observations: [
        {
          operation: 'TweetResultByRestId',
          requestedTweetId: owner,
          httpStatus: 200,
          providerErrors: false,
          directQuote: null,
          nestedQuoteId: null,
          result: {
            id: owner,
            media: [
              {
                id: '101',
                type: 'photo',
                poster: { host: 'pbs.twimg.com', path: '/media/CompactQuoteFirst.jpg' },
                playableVariants: [],
              },
              {
                id: '102',
                type: 'photo',
                poster: { host: 'pbs.twimg.com', path: '/media/CompactQuoteSelected.jpg' },
                playableVariants: [],
              },
            ],
          },
        },
      ],
    };
    const healthy = livePage.summarizeCompactImageEvidence(healthyApi, owner, source, 1);
    expect(healthy).toEqual({ providerConfirmed: true, providerRejection: null, apiMediaIndex: 1 });
    expect(
      livePage.summarizeCompactImageEvidence({ ...healthyApi, overflow: 1 }, owner, source, 1)
        .providerConfirmed
    ).toBe(false);
    expect(
      livePage.summarizeCompactImageEvidence(
        {
          tweetResultByRestId: { requests: 0, responses: [] },
          observations: [],
          overflow: 0,
        },
        owner,
        source,
        0
      ).providerConfirmed
    ).toBe(false);
  });
});
