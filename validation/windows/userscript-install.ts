// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import type {
  BrowserContext,
  BrowserType,
  CDPSession,
  ConsoleMessage,
  ElementHandle,
  Locator,
  Page,
  Request,
  Response,
  Route,
  Worker,
} from '@playwright/test';
import {
  expectedStoredZipBytes,
  readExactDownloadFile,
  verifyStoredZip,
} from './download-memory.ts';
import { expectedLiveFilename, liveFilenameConforms } from './live-filename.ts';
import { fetchBoundedLiveOriginal } from './live-original-fetch.ts';
import { readOwnedNativeBytes } from './firefox-install.ts';
import { isLiveFilenameOriginal, type LiveFilenameTarget } from './live-filename-target.ts';
import {
  runLivePhotoCollection,
  type PhotoCollectionContract,
  type PhotoManagerApiObserver,
} from './live-photo-collection.ts';
import { runInstalledLargePhotoFixture } from './installed-large-photo-fixture.ts';
import {
  inspectHitTestedAction,
  inspectLiveCandidateDocument,
  inspectLiveTargetDocument,
  resolveLiveImageActionDocument,
  resolveLiveImageDocument,
} from './live-page-document.ts';
import { resolveFilenameCaptureLine } from './filename-correlation.ts';
import {
  createPreArmPauseGuard,
  createInstalledUserscriptApiTrace,
  resolveUserscriptApiOnloadLine,
  withTimeout as withUserscriptTraceTimeout,
  createInstalledUserscriptFrameTrace,
  type FrameGmCall,
  type FrameMedia,
  type InstalledUserscriptFrameTrace,
} from './userscript-frame-trace.ts';
import {
  createImageFixtures,
  enableDeveloperMode,
  installFixtureRoutes,
  verifyDownloadDirectory,
} from './install-preparation.ts';
import {
  captureGalleryVolumeFailure,
  captureUpgradeSettingsFailure,
  observeDefaultVideoClick,
  observeGalleryKeyboardNavigation,
  observeGalleryVolume,
} from './release-upgrade/gallery-volume.ts';
import { readUpgradeInput, requireManagerEditorSource, sha256 } from './release-upgrade/source.ts';
import { startUserscriptFixtureLoopback } from './userscript-loopback.ts';
import {
  FIXTURE_URL,
  TWEET_ID,
  MEDIA_COHORTS,
  PUBLIC_AVATAR_PATH,
  isUnavailablePreviewFixtureUrl,
  isPublicAvatarFixtureUrl,
  FIXTURE_ZIP_NAME,
  fixtureZipEntries,
  fixtureFilename as filename,
  attachmentFilenameUserscriptHtml,
  requireManagerDownloadsHeading,
  managerSettingRow,
  inspectFirstCurrentDownload,
} from './userscript-document.ts';
export {
  MEDIA_COHORTS,
  PUBLIC_AVATAR_PATH,
  isUnavailablePreviewFixtureUrl,
  isPublicAvatarFixtureUrl,
  FIXTURE_ZIP_NAME,
  fixtureZipEntries,
  requireManagerDownloadsHeading,
  managerSettingRowLabel,
  managerSettingRow,
  inspectFirstCurrentDownload,
} from './userscript-document.ts';

const SCRIPT_NAME = 'X.com Enhanced Gallery';
const MANAGER_SCRIPT_NAME_SELECTOR = 'span.nameNname16';
const PROFILE_PREFIX = 'xeg-userscript-install-';
const MOBILE_MANAGER_DENIAL_URL = `https://mobile.x.com/testuser/status/${TWEET_ID}?xeg-manager-denial=1`;

const MAX_DOWNLOADS = 8;
// The selected B20/A40/DOM20 fixture adds three singles and three ZIPs.
const PHOTO_FIXTURE_DOWNLOADS = 6;
const PHOTO_FIXTURE_MAX_NATIVE_ENTRIES = 14;
const FIRST_MEDIA_URL = `https://pbs.twimg.com/media/${MEDIA_COHORTS.normal[0]}.jpg?format=jpg&name=orig`;
const MANAGER_PREFLIGHT_NAME = 'PiesP native manager download preflight';
const MANAGER_PREFLIGHT_JPEG_SHA256 =
  'e7f125b0f35e51fee4af43a927302101f78f2a3a2ab8ed27f827f2c7d29cfb0c';
const execFileAsync = promisify(execFile);
const NATIVE_PERMISSION_RECEIPT = 'userscript-manager-native-permission.json';
const MAX_NATIVE_PERMISSION_RECEIPT_BYTES = 256 * 1024;
const NATIVE_PERMISSION_ACTION_RECEIPT = 'userscript-manager-native-permission-action.json';
const EDGE_WARNING_RECEIPT = 'userscript-manager-edge-warning.json';
const EDGE_WARNING_ACTION_RECEIPT = 'userscript-manager-edge-warning-action.json';
const EDGE_WARNING_TITLE = '개발자 모드에서 확장 사용 해제';
const EDGE_WARNING_BODY =
  '개발자 모드에서 확장을 실행하면 장치를 손상시킬 수 있습니다. 개발자가 아닌 경우 개발자 모드에서 확장 사용을 해제하여 장치를 보호하세요.';
const SAFE_EDGE_WARNING_PREDECESSORS = new Set([
  'action-identity-or-prompt-mismatch',
  'window-identity-changed',
  'action-identity-changed-before-invoke',
  'edge-refocus-identity-changed',
]);
const CHROME_KO_PERMISSION_TITLE = "'Tampermonkey'이(가) 추가 승인을 요청했습니다.";
const EDGE_KO_PERMISSION_TITLE = '"Tampermonkey" 이(가) 사용 권한을 요청했습니다.';
const CHROME_KO_PRIOR_PERMISSIONS_LABEL = '이전에 가능했던 대상:';
const CHROME_KO_DOWNLOADS_PERMISSION_LABEL = '다운로드 관리';
const EDGE_KO_PRIOR_PERMISSIONS_LABEL = '확장은 다음을 할 수 있습니다.';
const EDGE_KO_DOWNLOADS_PERMISSION_LABEL = '• 다운로드 관리';
const EDGE_PERMISSION_SCOPE_21: ReadonlyArray<readonly [string, string, number]> = [
  ['ControlType.Window', EDGE_KO_PERMISSION_TITLE, 0],
  ['ControlType.Pane', '', 1],
  ['ControlType.Pane', '', 2],
  ['ControlType.Pane', '', 3],
  ['ControlType.Pane', '', 3],
  ['ControlType.Pane', '', 4],
  ['ControlType.Pane', '', 4],
  ['ControlType.Pane', '', 4],
  ['ControlType.Button', '허용', 4],
  ['ControlType.Button', '거부', 4],
  ['ControlType.Pane', '', 5],
  ['ControlType.Pane', '', 5],
  ['ControlType.Text', EDGE_KO_PERMISSION_TITLE, 6],
  ['ControlType.Pane', '', 6],
  ['ControlType.Pane', '', 6],
  ['ControlType.Pane', '', 7],
  ['ControlType.Pane', '', 8],
  ['ControlType.Pane', '', 9],
  ['ControlType.Text', EDGE_KO_PRIOR_PERMISSIONS_LABEL, 10],
  ['ControlType.Pane', '', 10],
  ['ControlType.Text', EDGE_KO_DOWNLOADS_PERMISSION_LABEL, 11],
];
const PROMPT_SCOPE_REASONS = new Set([
  'prompt-window-not-unique',
  'prompt-identity-changed',
  'provider-error',
  'runtime-id-unavailable',
  'duplicate-runtime-id',
  'cross-process',
  'name-cap',
  'depth-cap',
  'sibling-cap',
  'node-cap',
]);
const NATIVE_OBSERVER_STAGES = new Set([
  'native-helper',
  'browser-ownership',
  'window-ownership',
  'uia-initialize',
  'uia-inspect',
  'identity-recheck',
]);
const NATIVE_OBSERVER_REASONS = new Set([
  'browser-process-unavailable',
  'browser-executable-unverified',
  'browser-profile-unverified',
  'browser-session-unverified',
  'window-enumeration-limit',
  'owned-window-not-foreground',
  'uia-root-unverified',
  'uia-inspection-unavailable',
  'uia-inspection-empty',
  'window-identity-changed',
  'native-capture-unavailable',
]);
type NativeObservationStage =
  | 'profile-admission'
  | 'browser-identification'
  | 'subprocess'
  | 'receipt-read'
  | 'receipt-parse'
  | 'receipt-schema'
  | 'receipt-identity';

type ProcessInfo = { processInfo?: { type: string; id: number }[] };
type NativeControl = {
  controlType?: string;
  name?: string;
  depth?: number;
  isEnabled?: boolean;
  isOffscreen?: boolean;
};
type NativePromptReceipt = {
  status?: string;
  stage?: string;
  observationId?: string;
  capture?: string;
  screenshot?: string;
  permissionGrantAttempted?: boolean;
  truncated?: boolean;
  visitedControls?: number;
  foregroundOwnedAndVisible?: boolean;
  browserPid?: number;
  uiaRootProcessId?: number;
  browserSessionId?: number;
  observerSessionId?: number;
  creationUtcTicks?: string;
  foregroundHandle?: string;
  windowOwnership?: {
    browserPid?: number;
    foregroundIsOwned?: boolean;
    foregroundPid?: number;
    foregroundHandle?: string;
    creationUtcTicks?: string;
    browserSessionId?: number;
    observerSessionId?: number;
    ownedVisibleWindowCount?: number;
    ownedVisibleHandles?: string[];
  };
  identityRecheck?: {
    ownedVisibleWindowCount?: number;
    ownedVisibleHandles?: string[];
    sameCreation?: boolean;
    sameForeground?: boolean;
    afterForegroundOwned?: boolean;
    originalForegroundOwnedAndVisible?: boolean;
    ownedVisibleWindowEnumeration?: string;
    beforeForegroundHandle?: string;
    afterForegroundHandle?: string;
    beforeCreationUtcTicks?: string;
    afterCreationUtcTicks?: string;
    afterForegroundPid?: number;
  };
  controls?: NativeControl[];
  promptScope?: {
    complete?: boolean;
    nameTruncated?: boolean;
    windowCount?: number;
    reason?: string | null;
    rootProcessId?: number;
    visitedControls?: number;
    attemptedNodes?: number;
    controls?: NativeControl[];
  };
  reason?: string;
};
type EdgeWarningReceipt = {
  status?: string;
  mode?: 'after-permission' | 'warning-first';
  capture?: string;
  screenshot?: string;
  laterAttempted?: boolean;
  reason?: string | null;
  browserPid?: number;
  creationUtcTicks?: string;
  browserSessionId?: number;
  originalPermissionHandle?: string | null;
  warningHandle?: string;
  warningScope?: {
    complete?: boolean;
    reason?: string | null;
    visitedControls?: number;
    attemptedNodes?: number;
    controls?: Array<NativeControl & { depth?: number }>;
  };
};
type EdgeWarningIdentity = {
  browserPid: number;
  creationUtcTicks: string;
  browserSessionId: number;
  foregroundHandle: string;
};
type EdgeWarningFirstEntry = {
  kind: 'initial-warning' | 'owned-foreground-drift';
  identity: EdgeWarningIdentity;
};
type FixtureMediaEvent = {
  kind: string;
  cohort: string;
  index: number;
  method: string;
  resourceType: string;
  status: number | null;
};
type ManagerUiLabels = { utilities: string; install: string; installedUserscripts: string };
type ManagerHistoryItem = {
  id: number;
  state: string;
  declaredRedirectFinalUrlMatch?: true;
  managerOwnerMatch?: boolean;
  filenameEmpty?: boolean;
  interruptReason: string | null;
  requestedNameMatch: boolean;
  ownedPathMatch: boolean;
  expectedSizeMatch: boolean;
  fixtureUrlMatch: boolean;
};
type ManagerHistory = { status: string; items: ManagerHistoryItem[]; errorType?: string };
type BrowserDownloadBegin = { guid: string; suggestedFilename: string; url: string };
type BrowserDownloadProgress = {
  guid: string;
  state: string;
  receivedBytes: number;
  totalBytes: number;
  filePath?: string;
};
type BrowserDownloadStatus = {
  state: string;
  receivedBytes: number;
  totalBytes: number;
  filePath: string | null;
};
type ManagerFrameSummary = {
  index: number;
  url: string | null;
  skipped?: string;
  document?: unknown;
  errorType?: string;
};
type ManagerPermissionDiagnostics = {
  api: Awaited<ReturnType<typeof probeManagerUserScripts>>;
  requestedUrl: string | null;
  finalUrl?: string | null;
  title?: string;
  allowUserScriptsVisible?: boolean;
  toggleControls?: { id: string; ariaLabel: string | null; checked: boolean }[];
  captureErrorType?: string;
  frameCount?: number;
  frames?: ManagerFrameSummary[];
  frameErrorType?: string;
  ariaSnapshot?: { labelContext: string | null };
  ariaSnapshotErrorType?: string;
};
type UserscriptLoopback = Awaited<ReturnType<typeof startUserscriptFixtureLoopback>>;
type UserscriptLoopbackEvent = NonNullable<ReturnType<UserscriptLoopback['findSince']>>;
type FixtureRouteRecord = {
  phase: string;
  mediaPhase: string;
  index: number;
  resourceType: string;
  method: string;
  result?: string;
};
type FixtureRouteFailure = {
  phase: string;
  error: ReturnType<typeof safeRouteError>;
  request: { host: string; pathKind: string; resourceType: string };
};
type FixtureDownload = {
  kind: string;
  guid: string | null;
  requestedName: string;
  filename: string;
  source: { scheme: string; origin: string };
  bytes: number;
  sha256: string;
  nativeState: string;
  browserBytesReceived: number | null;
  repetition?: number;
  nativeId?: number;
  completionSource?: string;
  cdpObservation?: string;
  entryOrder?: string[];
  included?: number;
  omitted?: number;
  countSource?: string;
};
type FixtureResult = {
  status: string;
  downloads: FixtureDownload[];
  routes: FixtureRouteRecord[];
  routeFailures: FixtureRouteFailure[];
  routeFailureOverflow: number;
  transportReceipts: {
    normalZip?: {
      firstResponses: UserscriptLoopbackEvent[];
      repeated?: { source: string; additionalTransferResponses: number };
    };
    networkFailure?: UserscriptLoopbackEvent;
    partialZip?: UserscriptLoopbackEvent;
  };
  cases: Record<string, unknown>;
  cleanup: {
    managerConsoleListenersRemoved?: boolean;
    pageError?: string;
    routeRemoved?: boolean;
    routeError?: string;
    heldFrameTraceError?: string;
    heldPauseGuardError?: string;
    heldDebuggerDetachError?: string;
  };
  firstCurrentDownload?: unknown;
  browserDownloadEvents?: ReturnType<ReturnType<typeof createBrowserDownloadObserver>['events']>;
  fixtureMediaNetwork?: { events: FixtureMediaEvent[]; overflow: number };
  loopbackTransport?: ReturnType<UserscriptLoopback['snapshot']>;
  error?: ReturnType<typeof safeRouteError>;
};
type UpgradeConfirmationEvent = {
  phase: string;
  event: string;
  url?: string;
  title?: string;
  translatedTitle?: string;
  updateLabel?: string;
};
type UserscriptUpgradeReceipt = {
  status: string;
  previousVersion: string;
  candidateVersion: string;
  previousSourceSha256: string;
  candidateSourceSha256: string;
  managerId: string;
  volumeFailure?: unknown;
  volumePersistenceReadbacks?: Record<
    string,
    { expected: number; observed: number | null; attempts: number }
  >;
  baselineClickModeUi?: string;
  keyboardAfter?: unknown;
  keyboardBefore?: unknown;
  candidateClickModeReadback?: { observedMode: string | null; attempts: number };
  candidateClickModeUi?: { selected: string; persistedInNewPage: boolean };
  settingsFailure?: unknown;
  videoClickBefore?: unknown;
  volumeBefore?: unknown;
  volumeBeforeReloaded?: unknown;
  beforeReadback?: unknown;
  updateConfirmationEvents?: UpgradeConfirmationEvent[];
  afterDeferralReadback?: unknown;
  afterDeferralPreferences?: unknown;
  afterDeferralVolume?: unknown;
  afterReadback?: unknown;
  videoClickAfter?: unknown;
  nondefaultClickCrossUpdate?: string;
  volumeAfter?: unknown;
  volumeAfterReloaded?: unknown;
  fixtureDefaultsRestoredThroughUi?: boolean;
  settings?: {
    fit: string;
    videoClickMode: string;
    language: string;
    videoVolume: number;
    keyboardShortcutUsedForVolume: boolean;
    crossUpdateUiVerified: string[];
  };
  method?: string;
  error?: ReturnType<typeof safeRouteError>;
  cleanupError?: ReturnType<typeof safeRouteError>;
};
type UserscriptInstallationResult = {
  status: string;
  browserName: string;
  installation: string;
  installationMethod: string;
  sourceSha256: string;
  profileId: string;
  profilePrefix: string;
  scope: string;
  cleanup: {
    browserDownloadObserverRemoved?: boolean;
    activeLoopbackResponsesDestroyed?: boolean;
    managerUninstalled?: boolean;
    browserClosed?: boolean;
    loopbackClosed?: boolean;
    profileRemoved?: boolean;
    profilePreserved?: boolean;
    failedNativeRetentionVerified?: boolean;
    errorCount?: number;
    errors?: string[];
  };
  fixtureTransport?: {
    kind: string;
    bind: string;
    port: number;
    hosts: string[];
    certificateScope: string;
  };
  browserVersion?: string;
  downloadDirectoryVerified?: boolean;
  manager?: Awaited<ReturnType<typeof installUserscript>>;
  upgrade?: UserscriptUpgradeReceipt;
  fixtureLimits?: {
    imageBytes: number[];
    imageSha256: string[];
    maxDownloads: number;
    maxObservedDownloads: number;
    maxFailedNativeEntries: number;
    maxRoutedImageRequests: number;
    maxLoopbackRequests: number;
    maxLoopbackImageBytes: number;
    maxLoopbackServedBytes: number;
    maxLoopbackApiServedBytes: number;
    productionBudget: string;
  };
  fixture?: FixtureResult;
  managerDownloadPreflight?: Awaited<ReturnType<typeof runManagerDownloadPreflight>>;
  largePhotoFixture?: Awaited<ReturnType<typeof runInstalledLargePhotoFixture>>;
  failedNativeRetention?: Awaited<ReturnType<typeof retainFailedLiveNativeFiles>>;
  error?: string;
};

declare global {
  interface Element {
    CodeMirror?: { getValue(): string };
  }
}

declare const chrome: {
  userScripts: { getScripts(): Promise<unknown[]> };
  i18n: { getMessage(key: string): string };
  permissions: { contains(query: { permissions: string[] }): Promise<boolean> };
  downloads: {
    search(query: { url?: string; limit?: number }): Promise<
      Array<{
        id: number;
        url: string;
        filename: string;
        state: string;
        error?: string;
        fileSize?: number;
      }>
    >;
  };
};

export function browserProcessId(processInfo: ProcessInfo) {
  if (!Array.isArray(processInfo?.processInfo)) {
    return null;
  }
  const browsers = processInfo.processInfo.filter((process) => process?.type === 'browser');
  const browser = browsers[0];
  return browsers.length === 1 &&
    browser &&
    Number.isSafeInteger(browser.id) &&
    browser.id > 0 &&
    browser.id <= 2_147_483_647
    ? browser.id
    : null;
}

function nativeObserverProcessFailure(error: unknown, deadline: AbortSignal) {
  const failure = typeof error === 'object' && error !== null ? error : {};
  const code = 'code' in failure ? failure.code : null;
  if (
    code === 'ABORT_ERR' &&
    deadline.aborted &&
    'cause' in failure &&
    failure.cause === deadline.reason
  ) {
    return { reason: 'observer-timed-out' };
  }
  if (typeof code === 'number' && Number.isSafeInteger(code) && code !== 0) {
    return { reason: 'observer-exited', exitCode: code };
  }
  if (code === 'ENOENT') {
    return { reason: 'observer-executable-unavailable' };
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return { reason: 'observer-launch-rejected' };
  }
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return { reason: 'observer-output-limit' };
  }
  if ('signal' in failure && typeof failure.signal === 'string') {
    return { reason: 'observer-terminated' };
  }
  return { reason: 'observer-failed' };
}

/** Read-only native UIA evidence only: no screen capture, click, or permission grant. */
export async function captureNativeManagerPermission(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  browserName: string,
  run = execFileAsync
) {
  const scratch = await mkdtemp(join(output, '.native-permission-'));
  try {
    return await observeNativeManagerPermission(
      cdp,
      root,
      output,
      profile,
      browserName,
      run,
      scratch
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function observeNativeManagerPermission(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  browserName: string,
  run: typeof execFileAsync,
  scratch: string
) {
  const receiptPath = join(output, NATIVE_PERMISSION_RECEIPT);
  async function publishReceipt(body: Buffer | string) {
    const staged = join(scratch, 'publish.json');
    // Rename replaces the directory entry without following a stale link.
    await writeFile(staged, body, { flag: 'wx' });
    await rename(staged, receiptPath);
  }
  async function unavailable(stage: NativeObservationStage, reason: string, exitCode?: number) {
    const outcome = {
      status: 'unavailable',
      stage,
      reason,
      ...(exitCode === undefined ? {} : { exitCode }),
    };
    await publishReceipt(
      JSON.stringify(
        {
          ...outcome,
          capture: 'uia-only',
          screenshot: 'not-captured',
          permissionGrantAttempted: false,
        },
        null,
        2
      )
    );
    return outcome;
  }

  try {
    assertOwned(root, profile);
  } catch {
    return unavailable('profile-admission', 'profile-not-owned');
  }
  if (browserName !== 'chrome' && browserName !== 'msedge') {
    return unavailable('profile-admission', 'browser-not-supported');
  }
  let pid: number | null;
  try {
    pid = browserProcessId(await cdp.send('SystemInfo.getProcessInfo'));
  } catch {
    return unavailable('browser-identification', 'cdp-query-failed');
  }
  if (pid === null) {
    return unavailable('browser-identification', 'browser-pid-not-unique');
  }

  const observationId = randomUUID();
  const deadline = AbortSignal.timeout(12_000);
  try {
    await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(root, 'validation/windows/manager-permission-window.ps1'),
        '-BrowserPid',
        String(pid),
        '-BrowserName',
        browserName,
        '-Profile',
        profile,
        '-Output',
        scratch,
        '-ObservationId',
        observationId,
      ],
      { signal: deadline, windowsHide: true, maxBuffer: 4_096 }
    );
  } catch (error) {
    const failure = nativeObserverProcessFailure(error, deadline);
    return unavailable('subprocess', failure.reason, failure.exitCode);
  }

  let body: Buffer;
  try {
    ({ bytes: body } = await readOwnedNativeBytes(
      resolve(scratch),
      resolve(scratch, NATIVE_PERMISSION_RECEIPT),
      MAX_NATIVE_PERMISSION_RECEIPT_BYTES
    ));
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return unavailable('receipt-read', missing ? 'receipt-missing' : 'receipt-unreadable');
  }
  let receipt: NativePromptReceipt | null;
  try {
    receipt = JSON.parse(body.toString('utf8'));
  } catch {
    return unavailable('receipt-parse', 'receipt-malformed');
  }
  if (
    !receipt ||
    (receipt.status !== 'captured' && receipt.status !== 'skipped') ||
    receipt.capture !== 'uia-only' ||
    receipt.screenshot !== 'not-captured' ||
    receipt.permissionGrantAttempted !== false ||
    typeof receipt.observationId !== 'string' ||
    (receipt.status === 'captured'
      ? typeof receipt.browserPid !== 'number'
      : !NATIVE_OBSERVER_STAGES.has(receipt.stage ?? '') ||
        !NATIVE_OBSERVER_REASONS.has(receipt.reason ?? ''))
  ) {
    return unavailable('receipt-schema', 'receipt-invalid');
  }
  if (receipt.observationId !== observationId) {
    return unavailable('receipt-identity', 'receipt-stale');
  }
  if (
    (receipt.status === 'captured' && receipt.browserPid !== pid) ||
    (receipt.windowOwnership && receipt.windowOwnership.browserPid !== pid)
  ) {
    return unavailable('receipt-identity', 'receipt-browser-mismatch');
  }
  await publishReceipt(body);
  if (receipt.status === 'skipped') {
    return { status: receipt.status, stage: receipt.stage, reason: receipt.reason };
  }
  const promptScopeReason = receipt.promptScope?.reason;
  return {
    status: receipt.status,
    reason: null,
    ...(promptScopeReason && PROMPT_SCOPE_REASONS.has(promptScopeReason)
      ? { promptScopeReason }
      : {}),
  };
}

/** Only a complete known Korean downloads-only prompt is eligible for native Invoke. */
export function isObservedNativeDownloadPrompt(
  receipt: NativePromptReceipt | null,
  browserName: string
) {
  const title =
    browserName === 'chrome'
      ? CHROME_KO_PERMISSION_TITLE
      : browserName === 'msedge'
        ? EDGE_KO_PERMISSION_TITLE
        : null;
  const priorPermissionsLabel =
    browserName === 'msedge' ? EDGE_KO_PRIOR_PERMISSIONS_LABEL : CHROME_KO_PRIOR_PERMISSIONS_LABEL;
  const downloadsPermissionLabel =
    browserName === 'msedge'
      ? EDGE_KO_DOWNLOADS_PERMISSION_LABEL
      : CHROME_KO_DOWNLOADS_PERMISSION_LABEL;
  const scope = receipt?.promptScope;
  if (
    title === null ||
    receipt?.status !== 'captured' ||
    receipt.capture !== 'uia-only' ||
    receipt.screenshot !== 'not-captured' ||
    receipt.permissionGrantAttempted !== false ||
    receipt.foregroundOwnedAndVisible !== true ||
    typeof receipt.browserPid !== 'number' ||
    !Number.isSafeInteger(receipt.browserPid) ||
    receipt.browserPid <= 0 ||
    receipt.uiaRootProcessId !== receipt.browserPid ||
    typeof receipt.browserSessionId !== 'number' ||
    !Number.isSafeInteger(receipt.browserSessionId) ||
    receipt.browserSessionId <= 0 ||
    receipt.observerSessionId !== receipt.browserSessionId ||
    typeof receipt.creationUtcTicks !== 'string' ||
    !/^\d{15,20}$/u.test(receipt.creationUtcTicks) ||
    typeof receipt.foregroundHandle !== 'string' ||
    !/^[1-9]\d{0,19}$/u.test(receipt.foregroundHandle) ||
    !Array.isArray(receipt.controls) ||
    receipt.controls.length > 256 ||
    scope?.complete !== true ||
    scope.nameTruncated !== false ||
    scope.windowCount !== 1 ||
    scope.reason !== null ||
    scope.rootProcessId !== receipt.browserPid ||
    typeof scope.visitedControls !== 'number' ||
    !Number.isSafeInteger(scope.visitedControls) ||
    scope.visitedControls <= 0 ||
    scope.visitedControls > 128 ||
    !Array.isArray(scope.controls) ||
    scope.controls.length !== scope.visitedControls ||
    scope.attemptedNodes !== scope.visitedControls
  ) {
    return false;
  }
  const controls = scope.controls;
  const count = (type: string, name: string) =>
    controls.filter((control) => control.controlType === type && control.name === name).length;
  return (
    receipt.controls.filter(
      (control) => control.controlType === 'ControlType.Window' && control.name === title
    ).length === 1 &&
    count('ControlType.Window', title) === 1 &&
    count('ControlType.Text', title) === 1 &&
    count('ControlType.Text', priorPermissionsLabel) === 1 &&
    count('ControlType.Text', downloadsPermissionLabel) === 1 &&
    count('ControlType.Button', '허용') === 1 &&
    count('ControlType.Button', '거부') === 1 &&
    controls.filter(
      (control) =>
        control.name &&
        ![title, priorPermissionsLabel, downloadsPermissionLabel, '허용', '거부'].includes(
          control.name ?? ''
        )
    ).length === 0 &&
    controls
      .filter(
        (control) =>
          control.controlType === 'ControlType.Button' &&
          ['허용', '거부'].includes(control.name ?? '')
      )
      .every((control) => control.isEnabled === true && control.isOffscreen === false)
  );
}

/** Preserve the Chrome-specific predicate for existing validator callers. */
export function isObservedChromeNativeDownloadPrompt(receipt: NativePromptReceipt | null) {
  return isObservedNativeDownloadPrompt(receipt, 'chrome');
}

/** A stable owned Edge foreground warning may precede the permission prompt. */
export function isObservedInitialEdgeWarning(receipt: NativePromptReceipt | null) {
  const ownership = receipt?.windowOwnership;
  const recheck = receipt?.identityRecheck;
  if (
    receipt?.status !== 'captured' ||
    receipt.capture !== 'uia-only' ||
    receipt.screenshot !== 'not-captured' ||
    receipt.permissionGrantAttempted !== false ||
    receipt.truncated !== false ||
    receipt.foregroundOwnedAndVisible !== true ||
    !Number.isSafeInteger(receipt.browserPid) ||
    receipt.browserPid! <= 0 ||
    receipt.uiaRootProcessId !== receipt.browserPid ||
    !Number.isSafeInteger(receipt.browserSessionId) ||
    receipt.browserSessionId! <= 0 ||
    receipt.observerSessionId !== receipt.browserSessionId ||
    typeof receipt.creationUtcTicks !== 'string' ||
    !/^\d{15,20}$/u.test(receipt.creationUtcTicks) ||
    typeof receipt.foregroundHandle !== 'string' ||
    !/^[1-9]\d{0,19}$/u.test(receipt.foregroundHandle) ||
    !ownership ||
    ownership.browserPid !== receipt.browserPid ||
    ownership.foregroundIsOwned !== true ||
    ownership.foregroundPid !== receipt.browserPid ||
    ownership.foregroundHandle !== receipt.foregroundHandle ||
    ownership.creationUtcTicks !== receipt.creationUtcTicks ||
    ownership.browserSessionId !== receipt.browserSessionId ||
    ownership.observerSessionId !== receipt.browserSessionId ||
    !Number.isSafeInteger(ownership.ownedVisibleWindowCount) ||
    ownership.ownedVisibleWindowCount! <= 0 ||
    ownership.ownedVisibleWindowCount! > 8 ||
    !Array.isArray(ownership.ownedVisibleHandles) ||
    ownership.ownedVisibleHandles.length !== ownership.ownedVisibleWindowCount ||
    !ownership.ownedVisibleHandles.includes(receipt.foregroundHandle) ||
    recheck?.sameCreation !== true ||
    recheck.sameForeground !== true ||
    recheck.afterForegroundOwned !== true ||
    recheck.originalForegroundOwnedAndVisible !== true ||
    recheck.ownedVisibleWindowEnumeration !== 'complete' ||
    recheck.beforeForegroundHandle !== receipt.foregroundHandle ||
    recheck.afterForegroundHandle !== receipt.foregroundHandle ||
    recheck.beforeCreationUtcTicks !== receipt.creationUtcTicks ||
    recheck.afterCreationUtcTicks !== receipt.creationUtcTicks ||
    recheck.afterForegroundPid !== receipt.browserPid ||
    receipt.promptScope?.complete !== false ||
    receipt.promptScope.visitedControls !== 0 ||
    receipt.promptScope.attemptedNodes !== 0 ||
    receipt.promptScope.reason !== 'prompt-window-not-unique' ||
    !Array.isArray(receipt.controls) ||
    receipt.controls.length !== 14 ||
    !Number.isSafeInteger(receipt.visitedControls) ||
    receipt.visitedControls! < 14 ||
    receipt.visitedControls! > 256
  ) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const control of receipt.controls) {
    if (!Number.isSafeInteger(control.depth) || control.depth! < 0 || control.depth! > 16) {
      return false;
    }
    if (control.name === '' && control.controlType === 'ControlType.Pane') {
      continue;
    }
    const key = `${control.controlType}:${control.name}`;
    if (
      ![
        `ControlType.Pane:${EDGE_WARNING_TITLE}`,
        `ControlType.Text:${EDGE_WARNING_TITLE}`,
        'ControlType.Button:닫기',
        'ControlType.Button:확장 사용 해제',
        'ControlType.Button:나중에',
        `ControlType.Text:${EDGE_WARNING_BODY}`,
        'ControlType.Hyperlink:자세히 알아보기',
      ].includes(key) ||
      (key === `ControlType.Pane:${EDGE_WARNING_TITLE}` && control.depth !== 0)
    ) {
      return false;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (
    counts.get(`ControlType.Pane:${EDGE_WARNING_TITLE}`) === 1 &&
    counts.get(`ControlType.Text:${EDGE_WARNING_TITLE}`) === 2 &&
    counts.get('ControlType.Button:닫기') === 1 &&
    counts.get('ControlType.Button:확장 사용 해제') === 1 &&
    counts.get('ControlType.Button:나중에') === 1 &&
    counts.get(`ControlType.Text:${EDGE_WARNING_BODY}`) === 1 &&
    counts.get('ControlType.Hyperlink:자세히 알아보기') === 1
  );
}

/** Eligible to inspect a new foreground HWND; this does not identify it as a warning. */
export function observedOwnedEdgeForegroundDrift(
  receipt: NativePromptReceipt | null
): EdgeWarningIdentity | null {
  const before = receipt?.windowOwnership;
  const after = receipt?.identityRecheck;
  const scope = receipt?.promptScope;
  const validHandles = (handles: unknown, count: unknown) =>
    Array.isArray(handles) &&
    Number.isSafeInteger(count) &&
    Number(count) > 0 &&
    Number(count) <= 8 &&
    handles.length === count &&
    handles.every((handle) => typeof handle === 'string' && /^[1-9]\d{0,19}$/u.test(handle)) &&
    new Set(handles).size === handles.length;
  if (
    receipt?.status !== 'skipped' ||
    receipt.reason !== 'window-identity-changed' ||
    receipt.capture !== 'uia-only' ||
    receipt.screenshot !== 'not-captured' ||
    receipt.permissionGrantAttempted !== false ||
    !before ||
    !after ||
    !Number.isSafeInteger(before.browserPid) ||
    before.browserPid! <= 0 ||
    typeof before.creationUtcTicks !== 'string' ||
    !/^\d{15,20}$/u.test(before.creationUtcTicks) ||
    !Number.isSafeInteger(before.browserSessionId) ||
    before.browserSessionId! <= 0 ||
    before.observerSessionId !== before.browserSessionId ||
    before.foregroundIsOwned !== true ||
    before.foregroundPid !== before.browserPid ||
    typeof before.foregroundHandle !== 'string' ||
    !/^[1-9]\d{0,19}$/u.test(before.foregroundHandle) ||
    !validHandles(before.ownedVisibleHandles, before.ownedVisibleWindowCount) ||
    !before.ownedVisibleHandles?.includes(before.foregroundHandle) ||
    after.sameCreation !== true ||
    after.sameForeground !== false ||
    after.afterForegroundOwned !== true ||
    after.originalForegroundOwnedAndVisible !== true ||
    after.ownedVisibleWindowEnumeration !== 'complete' ||
    after.beforeCreationUtcTicks !== before.creationUtcTicks ||
    after.afterCreationUtcTicks !== before.creationUtcTicks ||
    after.beforeForegroundHandle !== before.foregroundHandle ||
    typeof after.afterForegroundHandle !== 'string' ||
    !/^[1-9]\d{0,19}$/u.test(after.afterForegroundHandle) ||
    after.afterForegroundHandle === before.foregroundHandle ||
    after.afterForegroundPid !== before.browserPid ||
    !validHandles(after.ownedVisibleHandles, after.ownedVisibleWindowCount) ||
    !after.ownedVisibleHandles?.includes(before.foregroundHandle) ||
    !after.ownedVisibleHandles?.includes(after.afterForegroundHandle) ||
    (receipt.browserPid !== undefined && receipt.browserPid !== before.browserPid) ||
    (receipt.creationUtcTicks !== undefined &&
      receipt.creationUtcTicks !== before.creationUtcTicks) ||
    (receipt.browserSessionId !== undefined &&
      receipt.browserSessionId !== before.browserSessionId) ||
    (receipt.foregroundHandle !== undefined &&
      receipt.foregroundHandle !== before.foregroundHandle) ||
    scope?.complete !== true ||
    scope.reason !== null ||
    scope.nameTruncated !== false ||
    scope.windowCount !== 1 ||
    scope.rootProcessId !== before.browserPid ||
    scope.visitedControls !== 21 ||
    scope.attemptedNodes !== 21 ||
    !Array.isArray(scope.controls) ||
    scope.controls.length !== EDGE_PERMISSION_SCOPE_21.length ||
    !scope.controls.every((control, index) => {
      const [type, name, depth] = EDGE_PERMISSION_SCOPE_21[index]!;
      return (
        control.controlType === type &&
        control.name === name &&
        control.depth === depth &&
        control.isEnabled === true &&
        control.isOffscreen === false
      );
    })
  ) {
    return null;
  }
  return {
    browserPid: before.browserPid!,
    creationUtcTicks: before.creationUtcTicks,
    browserSessionId: before.browserSessionId!,
    foregroundHandle: after.afterForegroundHandle,
  };
}

export function isObservedEdgeWarning(
  receipt: EdgeWarningReceipt | null,
  original: EdgeWarningIdentity,
  mode: 'after-permission' | 'warning-first' = 'after-permission'
) {
  const scope = receipt?.warningScope;
  if (
    !(
      receipt?.status === 'captured' &&
      receipt.mode === mode &&
      receipt.capture === 'uia-only' &&
      receipt.screenshot === 'not-captured' &&
      receipt.laterAttempted === false &&
      receipt.browserPid === original.browserPid &&
      receipt.creationUtcTicks === original.creationUtcTicks &&
      receipt.browserSessionId === original.browserSessionId &&
      receipt.originalPermissionHandle ===
        (mode === 'after-permission' ? original.foregroundHandle : null) &&
      typeof receipt.warningHandle === 'string' &&
      /^[1-9]\d{0,19}$/u.test(receipt.warningHandle) &&
      (mode === 'after-permission'
        ? receipt.warningHandle !== original.foregroundHandle
        : receipt.warningHandle === original.foregroundHandle) &&
      scope?.complete === true &&
      scope.reason === null &&
      typeof scope.visitedControls === 'number' &&
      scope.visitedControls >= 8 &&
      scope.visitedControls <= 128 &&
      scope.attemptedNodes === scope.visitedControls &&
      Array.isArray(scope.controls) &&
      scope.controls.length === scope.visitedControls
    )
  ) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const control of scope.controls) {
    if (
      typeof control.isEnabled !== 'boolean' ||
      typeof control.isOffscreen !== 'boolean' ||
      !Number.isSafeInteger(control.depth) ||
      control.depth! < 0 ||
      control.depth! > 16
    ) {
      return false;
    }
    if (control.name === '' && control.controlType === 'ControlType.Pane') {
      continue;
    }
    const key = `${control.controlType}:${control.name}`;
    if (
      ![
        `ControlType.Pane:${EDGE_WARNING_TITLE}`,
        `ControlType.Text:${EDGE_WARNING_TITLE}`,
        'ControlType.Button:닫기',
        'ControlType.Button:확장 사용 해제',
        'ControlType.Button:나중에',
        `ControlType.Text:${EDGE_WARNING_BODY}`,
        'ControlType.Hyperlink:자세히 알아보기',
      ].includes(key)
    ) {
      return false;
    }
    if (key === `ControlType.Pane:${EDGE_WARNING_TITLE}` && control.depth !== 0) {
      return false;
    }
    if (
      key === 'ControlType.Button:나중에' &&
      (control.isEnabled !== true || control.isOffscreen !== false)
    ) {
      return false;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (
    counts.get(`ControlType.Pane:${EDGE_WARNING_TITLE}`) === 1 &&
    counts.get(`ControlType.Text:${EDGE_WARNING_TITLE}`) === 2 &&
    counts.get('ControlType.Button:닫기') === 1 &&
    counts.get('ControlType.Button:확장 사용 해제') === 1 &&
    counts.get('ControlType.Button:나중에') === 1 &&
    counts.get(`ControlType.Text:${EDGE_WARNING_BODY}`) === 1 &&
    counts.get('ControlType.Hyperlink:자세히 알아보기') === 1
  );
}

/** A known skipped permission action may expose the separate owned Edge warning. */
export async function dismissObservedEdgeWarningOnce(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  ask: Page,
  managerId: string,
  context: BrowserContext,
  original: NativePromptReceipt,
  originalAction: NativePromptReceipt,
  run = execFileAsync
) {
  const skipped = (reason: string) => ({ status: 'skipped', reason });
  if (
    !isObservedNativeDownloadPrompt(original, 'msedge') ||
    originalAction.status !== 'skipped' ||
    originalAction.permissionGrantAttempted !== false ||
    !SAFE_EDGE_WARNING_PREDECESSORS.has(originalAction.reason ?? '') ||
    originalAction.browserPid !== original.browserPid ||
    originalAction.creationUtcTicks !== original.creationUtcTicks ||
    originalAction.browserSessionId !== original.browserSessionId ||
    originalAction.foregroundHandle === original.foregroundHandle ||
    typeof originalAction.foregroundHandle !== 'string' ||
    !/^[1-9]\d{0,19}$/u.test(originalAction.foregroundHandle)
  ) {
    return skipped('predecessor-not-safe');
  }
  return captureAndDismissEdgeWarningOnce(
    cdp,
    root,
    output,
    profile,
    ask,
    managerId,
    context,
    original,
    {
      browserPid: original.browserPid!,
      creationUtcTicks: original.creationUtcTicks!,
      browserSessionId: original.browserSessionId!,
      foregroundHandle: original.foregroundHandle!,
    },
    'after-permission',
    originalAction.foregroundHandle,
    originalAction,
    run
  );
}

async function dismissObservedEdgeWarningFirstOnce(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  ask: Page,
  managerId: string,
  context: BrowserContext,
  initial: NativePromptReceipt,
  entry: EdgeWarningFirstEntry,
  run: typeof execFileAsync
) {
  const observed =
    entry.kind === 'initial-warning'
      ? isObservedInitialEdgeWarning(initial)
        ? {
            browserPid: initial.browserPid!,
            creationUtcTicks: initial.creationUtcTicks!,
            browserSessionId: initial.browserSessionId!,
            foregroundHandle: initial.foregroundHandle!,
          }
        : null
      : observedOwnedEdgeForegroundDrift(initial);
  if (!observed || !isDeepStrictEqual(observed, entry.identity)) {
    return { status: 'skipped', reason: 'initial-warning-not-exact' };
  }
  return captureAndDismissEdgeWarningOnce(
    cdp,
    root,
    output,
    profile,
    ask,
    managerId,
    context,
    initial,
    entry.identity,
    'warning-first',
    entry.identity.foregroundHandle,
    null,
    run
  );
}

async function captureAndDismissEdgeWarningOnce(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  ask: Page,
  managerId: string,
  context: BrowserContext,
  initial: NativePromptReceipt,
  identity: EdgeWarningIdentity,
  mode: 'after-permission' | 'warning-first',
  expectedWarningHandle: string,
  originalAction: NativePromptReceipt | null,
  run: typeof execFileAsync
) {
  const skipped = (reason: string) => ({ status: 'skipped', reason });
  const askCurrent = () =>
    !ask.isClosed() &&
    ask.context() === context &&
    isOwnedManagerPermissionAskUrl(ask.url(), managerId);
  try {
    assert(askCurrent(), 'manager-ask-not-current');
    const options = context
      .pages()
      .filter((page) => !page.isClosed() && isOwnedManagerOptionsUrl(page.url(), managerId));
    assert.equal(options.length, 1, 'manager-options-not-unique');
    const pending = async () => {
      assert(askCurrent(), 'manager-ask-not-current');
      assert.equal(
        await probeManagerDownloadsPermission(options[0]!, managerId),
        false,
        'downloads-permission-not-pending'
      );
    };
    await pending();
    assert.equal(
      browserProcessId(await cdp.send('SystemInfo.getProcessInfo')),
      identity.browserPid,
      'browser-pid-changed'
    );
    const initialBytes = await readFile(join(output, NATIVE_PERMISSION_RECEIPT));
    assert.deepEqual(JSON.parse(initialBytes.toString('utf8')), initial);
    await writeFile(
      join(output, 'userscript-manager-native-permission-initial.json'),
      initialBytes
    );
    if (originalAction) {
      const actionBytes = await readFile(join(output, NATIVE_PERMISSION_ACTION_RECEIPT));
      assert.deepEqual(JSON.parse(actionBytes.toString('utf8')), originalAction);
      await writeFile(
        join(output, 'userscript-manager-native-permission-initial-action.json'),
        actionBytes
      );
    }
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(root, 'validation/windows/manager-edge-warning-window.ps1'),
      '-BrowserPid',
      String(identity.browserPid),
      '-Profile',
      profile,
      '-Output',
      output,
      '-Mode',
      mode,
      '-ExpectedCreationUtcTicks',
      identity.creationUtcTicks,
      '-ExpectedSessionId',
      String(identity.browserSessionId),
      '-ExpectedWarningHandle',
      expectedWarningHandle,
    ];
    if (mode === 'after-permission') {
      args.push('-OriginalPermissionHandle', identity.foregroundHandle);
    }
    await run('powershell.exe', args, { timeout: 12_000, windowsHide: true, maxBuffer: 4_096 });
    const warning: EdgeWarningReceipt = JSON.parse(
      await readFile(join(output, EDGE_WARNING_RECEIPT), 'utf8')
    );
    if (!isObservedEdgeWarning(warning, identity, mode)) {
      return skipped('warning-not-exact');
    }
    await pending();
    assert.equal(
      browserProcessId(await cdp.send('SystemInfo.getProcessInfo')),
      identity.browserPid,
      'browser-pid-changed'
    );
    await run('powershell.exe', [...args, '-InvokeLater'], {
      timeout: 12_000,
      windowsHide: true,
      maxBuffer: 4_096,
    });
    const action: EdgeWarningReceipt = JSON.parse(
      await readFile(join(output, EDGE_WARNING_ACTION_RECEIPT), 'utf8')
    );
    if (action.status !== 'invoked' || action.laterAttempted !== true) {
      return { status: action.status ?? 'unavailable', reason: action.reason ?? null };
    }
    if (
      action.capture !== 'uia-only' ||
      action.screenshot !== 'not-captured' ||
      action.mode !== warning.mode ||
      action.browserPid !== warning.browserPid ||
      action.creationUtcTicks !== warning.creationUtcTicks ||
      action.browserSessionId !== warning.browserSessionId ||
      action.originalPermissionHandle !== warning.originalPermissionHandle ||
      action.warningHandle !== warning.warningHandle ||
      !action.warningScope ||
      !warning.warningScope ||
      !isObservedEdgeWarning(
        { ...action, status: 'captured', laterAttempted: false },
        identity,
        mode
      )
    ) {
      return { status: 'unavailable', reason: 'warning-action-identity-changed' };
    }
    assert.deepEqual(action.warningScope, warning.warningScope, 'Warning signature changed');
    return { status: 'invoked', reason: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : typeof error;
    return {
      status: [
        'manager-ask-not-current',
        'manager-options-not-unique',
        'downloads-permission-not-pending',
        'browser-pid-changed',
      ].some((known) => reason.startsWith(known))
        ? 'skipped'
        : 'unavailable',
      reason,
    };
  }
}

async function retryNativePermissionAfterWarning(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  ask: Page,
  managerId: string,
  context: BrowserContext,
  run: typeof execFileAsync
) {
  const diagnostic = await captureNativeManagerPermission(
    cdp,
    root,
    output,
    profile,
    'msedge',
    run
  );
  if (diagnostic.status !== 'captured') {
    return { status: 'skipped', reason: 'prompt-not-captured' };
  }
  const receipt: NativePromptReceipt = JSON.parse(
    await readFile(join(output, NATIVE_PERMISSION_RECEIPT), 'utf8')
  );
  if (!isObservedNativeDownloadPrompt(receipt, 'msedge')) {
    return { status: 'skipped', reason: 'prompt-not-exact' };
  }
  if (
    ask.isClosed() ||
    ask.context() !== context ||
    !isOwnedManagerPermissionAskUrl(ask.url(), managerId)
  ) {
    return { status: 'skipped', reason: 'manager-ask-not-current' };
  }
  if (browserProcessId(await cdp.send('SystemInfo.getProcessInfo')) !== receipt.browserPid) {
    return { status: 'skipped', reason: 'browser-pid-changed' };
  }
  const options = context
    .pages()
    .filter((page) => !page.isClosed() && isOwnedManagerOptionsUrl(page.url(), managerId));
  if (options.length !== 1 || (await probeManagerDownloadsPermission(options[0]!, managerId))) {
    return { status: 'skipped', reason: 'downloads-permission-not-pending' };
  }
  await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(root, 'validation/windows/manager-permission-window.ps1'),
      '-BrowserPid',
      String(receipt.browserPid),
      '-BrowserName',
      'msedge',
      '-Profile',
      profile,
      '-Output',
      output,
      '-InvokeAllow',
      '-ExpectedCreationUtcTicks',
      receipt.creationUtcTicks!,
      '-ExpectedSessionId',
      String(receipt.browserSessionId),
      '-ExpectedForegroundHandle',
      receipt.foregroundHandle!,
    ],
    { timeout: 12_000, windowsHide: true, maxBuffer: 4_096 }
  );
  const action: NativePromptReceipt = JSON.parse(
    await readFile(join(output, NATIVE_PERMISSION_ACTION_RECEIPT), 'utf8')
  );
  if (
    !['skipped', 'invoked', 'unverified-after-invoke'].includes(action.status ?? '') ||
    action.permissionGrantAttempted !== (action.status !== 'skipped')
  ) {
    return { status: 'unavailable', reason: 'invalid-native-action-receipt' };
  }
  return { status: action.status, reason: action.reason ?? null };
}

/** Recheck the owned manager ask before a second, OS-bound UIA-only Invoke pass. */
export async function inspectAndAllowNativeManagerPermission(
  cdp: CDPSession,
  root: string,
  output: string,
  profile: string,
  browserName: string,
  ask: Page,
  managerId: string,
  context: BrowserContext,
  run = execFileAsync
) {
  const diagnostic = await captureNativeManagerPermission(
    cdp,
    root,
    output,
    profile,
    browserName,
    run
  );
  const skipped = (reason: string) => ({ ...diagnostic, action: { status: 'skipped', reason } });
  if (browserName !== 'chrome' && browserName !== 'msedge') {
    return skipped('browser-not-observed');
  }
  const mayBeOwnedDrift =
    browserName === 'msedge' &&
    diagnostic.status === 'skipped' &&
    diagnostic.reason === 'window-identity-changed';
  if (diagnostic.status !== 'captured' && !mayBeOwnedDrift) {
    return skipped('prompt-not-captured');
  }
  try {
    const receipt = JSON.parse(await readFile(join(output, NATIVE_PERMISSION_RECEIPT), 'utf8'));
    const driftIdentity = mayBeOwnedDrift ? observedOwnedEdgeForegroundDrift(receipt) : null;
    const warningEntry: EdgeWarningFirstEntry | null =
      browserName === 'msedge' &&
      diagnostic.status === 'captured' &&
      isObservedInitialEdgeWarning(receipt)
        ? {
            kind: 'initial-warning',
            identity: {
              browserPid: receipt.browserPid,
              creationUtcTicks: receipt.creationUtcTicks,
              browserSessionId: receipt.browserSessionId,
              foregroundHandle: receipt.foregroundHandle,
            },
          }
        : driftIdentity
          ? { kind: 'owned-foreground-drift', identity: driftIdentity }
          : null;
    if (warningEntry) {
      const warning = await dismissObservedEdgeWarningFirstOnce(
        cdp,
        root,
        output,
        profile,
        ask,
        managerId,
        context,
        receipt,
        warningEntry,
        run
      );
      const outcome = {
        ...diagnostic,
        warningEntryKind: warningEntry.kind,
        inspectionCandidate: warningEntry.identity,
        action: {
          status: 'skipped',
          reason: 'warning-before-permission-action',
          permissionGrantAttempted: false,
        },
        warning,
      };
      if (warning.status !== 'invoked') {
        return outcome;
      }
      let retry;
      try {
        retry = await retryNativePermissionAfterWarning(
          cdp,
          root,
          output,
          profile,
          ask,
          managerId,
          context,
          run
        );
      } catch (error) {
        retry = {
          status: 'unavailable',
          reason: error instanceof Error ? error.name : typeof error,
        };
      }
      return { ...outcome, retry };
    }
    if (diagnostic.status !== 'captured') {
      return skipped('prompt-not-captured');
    }
    if (receipt.promptScope?.complete === false) {
      const reason = PROMPT_SCOPE_REASONS.has(receipt.promptScope.reason)
        ? receipt.promptScope.reason
        : 'incomplete';
      return skipped(`prompt-scope-${reason}`);
    }
    if (!isObservedNativeDownloadPrompt(receipt, browserName)) {
      return skipped('prompt-not-exact');
    }
    const currentPid = browserProcessId(await cdp.send('SystemInfo.getProcessInfo'));
    if (currentPid !== receipt.browserPid) {
      return skipped('browser-pid-changed');
    }
    if (
      ask.isClosed() ||
      ask.context() !== context ||
      !isOwnedManagerPermissionAskUrl(ask.url(), managerId)
    ) {
      return skipped('manager-ask-not-current');
    }
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(root, 'validation/windows/manager-permission-window.ps1'),
      '-BrowserPid',
      String(currentPid),
      '-BrowserName',
      browserName,
      '-Profile',
      profile,
      '-Output',
      output,
      '-InvokeAllow',
      '-ExpectedCreationUtcTicks',
      receipt.creationUtcTicks,
      '-ExpectedSessionId',
      String(receipt.browserSessionId),
      '-ExpectedForegroundHandle',
      receipt.foregroundHandle,
    ];
    await run('powershell.exe', args, { timeout: 12_000, windowsHide: true, maxBuffer: 4_096 });
    const action = JSON.parse(
      await readFile(join(output, NATIVE_PERMISSION_ACTION_RECEIPT), 'utf8')
    );
    assert(
      ['skipped', 'invoked', 'unverified-after-invoke'].includes(action.status),
      'Invalid native action receipt'
    );
    assert.equal(action.capture, 'uia-only');
    assert.equal(action.screenshot, 'not-captured');
    assert.equal(
      action.permissionGrantAttempted,
      action.status !== 'skipped',
      'Native action attempt marker differs'
    );
    if (action.status === 'invoked') {
      assert.equal(action.postProcessStable, true);
      assert.equal(action.postForegroundOwned, true);
    }
    const outcome = {
      ...diagnostic,
      action: {
        status: action.status,
        reason: action.reason ?? null,
        permissionGrantAttempted: action.permissionGrantAttempted,
        postProcessStable: action.postProcessStable ?? null,
        postForegroundOwned: action.postForegroundOwned ?? null,
      },
    };
    if (browserName !== 'msedge' || action.status !== 'skipped') {
      return outcome;
    }
    const warning = await dismissObservedEdgeWarningOnce(
      cdp,
      root,
      output,
      profile,
      ask,
      managerId,
      context,
      receipt,
      action,
      run
    );
    if (warning.status !== 'invoked') {
      return { ...outcome, warning };
    }
    let retry;
    try {
      retry = await retryNativePermissionAfterWarning(
        cdp,
        root,
        output,
        profile,
        ask,
        managerId,
        context,
        run
      );
    } catch (error) {
      retry = { status: 'unavailable', reason: error instanceof Error ? error.name : typeof error };
    }
    return { ...outcome, warning, retry };
  } catch (error) {
    return {
      ...diagnostic,
      action: { status: 'unavailable', reason: error instanceof Error ? error.name : typeof error },
    };
  }
}

function delay(ms: number) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

export function summarizeDownloadUrl(value: string) {
  const url = new URL(value);
  return { scheme: url.protocol, origin: url.origin };
}

export function requirePageBlobZipSource(value: string) {
  const source = summarizeDownloadUrl(value);
  assert.deepEqual(
    source,
    { scheme: 'blob:', origin: 'https://x.com' },
    'ZIP must be saved from a page-origin Blob URL'
  );
  return source;
}

async function waitFor<T>(
  read: () => T | undefined | Promise<T | undefined>,
  label: string,
  timeoutMs = 15_000
): Promise<T> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function observeManagerNotificationCreates(context: BrowserContext, managerId: string) {
  const worker = await waitFor(
    () =>
      context
        .serviceWorkers()
        .find((item) => item.url() === `chrome-extension://${managerId}/background.js`),
    'installed Tampermonkey background worker'
  );
  const marker = '__xegManagerNativeNotificationObserver';
  await worker.evaluate((key) => {
    if (Reflect.has(globalThis, key)) {
      throw new Error('Manager notification observer is already installed');
    }
    const notifications: unknown = Reflect.get(chrome, 'notifications');
    if (typeof notifications !== 'object' || notifications === null) {
      throw new Error('Manager native notifications are unavailable');
    }
    const original: unknown = Reflect.get(notifications, 'create');
    if (typeof original !== 'function') {
      throw new Error('Manager native notification creation is unavailable');
    }
    const state = {
      original,
      wrapper: null as ((...args: unknown[]) => unknown) | null,
      calls: [] as Array<{ id: string | null; message: string | null }>,
      overflow: false,
    };
    state.wrapper = function (this: unknown, ...args: unknown[]) {
      const [id, options] = args;
      const message: unknown =
        typeof options === 'object' && options !== null
          ? Reflect.get(options, 'message')
          : undefined;
      if (state.calls.length < 8) {
        state.calls.push({
          id: typeof id === 'string' ? id.slice(0, 128) : null,
          message: typeof message === 'string' ? message.slice(0, 512) : null,
        });
      } else {
        state.overflow = true;
      }
      return Reflect.apply(original, this, args);
    };
    if (
      !Reflect.set(globalThis, key, state) ||
      !Reflect.set(notifications, 'create', state.wrapper)
    ) {
      Reflect.deleteProperty(globalThis, key);
      throw new Error('Manager native notification observer could not be installed');
    }
  }, marker);
  return {
    async snapshot() {
      const state = await worker.evaluate((key) => {
        const value: unknown = Reflect.get(globalThis, key);
        if (typeof value !== 'object' || value === null) {
          return null;
        }
        const notifications: unknown = Reflect.get(chrome, 'notifications');
        return {
          calls: Reflect.get(value, 'calls') as Array<{
            id: string | null;
            message: string | null;
          }>,
          overflow: Reflect.get(value, 'overflow') as boolean,
          intact:
            typeof notifications === 'object' &&
            notifications !== null &&
            Reflect.get(notifications, 'create') === Reflect.get(value, 'wrapper'),
        };
      }, marker);
      assert(state?.intact, 'Manager native notification observer was replaced');
      assert.equal(state.overflow, false, 'Manager notification observation exceeded eight calls');
      return state.calls;
    },
    async dispose() {
      const restored = await worker.evaluate((key) => {
        const state: unknown = Reflect.get(globalThis, key);
        const notifications: unknown = Reflect.get(chrome, 'notifications');
        if (
          typeof state !== 'object' ||
          state === null ||
          typeof notifications !== 'object' ||
          notifications === null
        ) {
          return false;
        }
        const original: unknown = Reflect.get(state, 'original');
        const reset = Reflect.set(notifications, 'create', original);
        const exact = Reflect.get(notifications, 'create') === original;
        const removed = Reflect.deleteProperty(globalThis, key);
        return reset && exact && removed && !Reflect.has(globalThis, key);
      }, marker);
      assert.equal(restored, true, 'Manager native notification observer was not restored');
    },
  };
}

async function chooseTrustedVideoClickMode(page: Page, select: Locator, target: string) {
  assert(
    target === 'block-all' || target === 'block-controls-only' || target === 'allow-all',
    'Video click mode must be a declared option'
  );
  const current = await select.inputValue();
  if (current === target) {
    return;
  }
  await select.focus();
  const key =
    target === 'allow-all'
      ? 'End'
      : target === 'block-all'
        ? 'Home'
        : current === 'allow-all'
          ? 'ArrowUp'
          : 'ArrowDown';
  await page.keyboard.press(key);
  await page.waitForFunction((expected) => {
    const control = document.querySelector(
      '[data-xeg-gallery-container] #settings-video-click-select'
    );
    return control instanceof HTMLSelectElement && !control.disabled && control.value === expected;
  }, target);
}

function assertOwned(root: string, profile: string) {
  assert.equal(dirname(resolve(profile)), resolve(root), 'Profile is outside the task root');
  assert(basename(profile).startsWith(PROFILE_PREFIX), 'Profile prefix differs');
}

function safeRouteError(error: unknown) {
  const name = error instanceof Error ? error.name : typeof error;
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/[^\s)]+/gu, '[url]')
    .slice(0, 256);
  return { name, message };
}

/** Report only the twelve fixture media identities, without URLs or response bodies. */
export function watchFixtureMediaNetwork(context: BrowserContext) {
  const events: FixtureMediaEvent[] = [];
  let overflow = 0;
  const identify = (request: Request) => {
    try {
      const url = new URL(request.url());
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com') {
        return null;
      }
      for (const [cohort, markers] of Object.entries(MEDIA_COHORTS)) {
        const index = markers.findIndex((marker) => url.pathname === `/media/${marker}.jpg`);
        if (index >= 0) {
          return { cohort, index };
        }
      }
    } catch {
      /* Ignore non-URL browser requests. */
    }
    return null;
  };
  const append = (kind: string, request: Request, status: number | null = null) => {
    const media = identify(request);
    if (!media) {
      return;
    }
    if (events.length >= 64) {
      overflow += 1;
      return;
    }
    events.push({
      kind,
      ...media,
      method: request.method(),
      resourceType: request.resourceType(),
      status,
    });
  };
  const onRequest = (request: Request) => append('request', request);
  const onResponse = (response: Response) =>
    append('response', response.request(), response.status());
  const onFailed = (request: Request) => append('requestfailed', request);
  context.on('request', onRequest);
  context.on('response', onResponse);
  context.on('requestfailed', onFailed);
  return {
    events,
    overflow: () => overflow,
    dispose() {
      context.off('request', onRequest);
      context.off('response', onResponse);
      context.off('requestfailed', onFailed);
    },
  };
}

export function managerDetailsUrl(browserName: string, id: string) {
  assert(['chrome', 'msedge'].includes(browserName), 'Unsupported manager browser');
  return `${browserName === 'msedge' ? 'edge' : 'chrome'}://extensions/?id=${encodeURIComponent(id)}`;
}

export async function probeManagerUserScripts(page: Page) {
  try {
    return await page.evaluate(async () => {
      try {
        const scripts = await chrome.userScripts.getScripts();
        return { available: true, registeredScriptCount: scripts.length };
      } catch (error) {
        return {
          available: false,
          errorType:
            error !== null &&
            (typeof error === 'object' || typeof error === 'function') &&
            'name' in error &&
            typeof error.name === 'string'
              ? error.name
              : typeof error,
        };
      }
    });
  } catch {
    return { available: false, errorType: 'PageEvaluationError' };
  }
}

export async function findEdgeUserScriptsControl(page: Page, managerId: string) {
  assert(/^[a-p]{32}$/u.test(managerId), 'Invalid manager extension ID');
  assert(
    isOwnedManagerDetailsUrl(page.url(), managerDetailsUrl('msedge', managerId)),
    'Edge permission control requires owned extension details'
  );
  const section = page.locator('access-section').filter({
    has: page.getByText(/^(?:사용자 스크립트 허용|Allow user scripts)$/iu),
  });
  await section.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await section.count(), 1, 'Expected exactly one owned Edge access section');
  assert(
    await section.evaluate((element, id) => element.id === id, managerId),
    'Labeled Edge access section belongs to another extension'
  );
  const row = section.locator('standard-row').filter({
    has: page.getByText(/^(?:사용자 스크립트 허용|Allow user scripts)$/iu),
  });
  assert.equal(await row.count(), 1, 'Expected exactly one labeled Edge user-scripts row');
  const control = row.locator('fluent-switch#checkbox-1');
  await control.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await control.count(), 1, 'Expected exactly one Edge user-scripts switch');
  assert(await control.isVisible(), 'Edge user-scripts permission control is hidden');
  return control;
}

export function hasKnownChromeUserScriptsLabel(text: string) {
  return text
    .split(/\r?\n/u)
    .some((line) => /^(?:사용자 스크립트 허용|Allow user scripts)$/iu.test(line.trim()));
}

export function summarizeManagerFrameUrl(value: string, managerId: string) {
  try {
    const url = new URL(value);
    if (['edge:', 'chrome:'].includes(url.protocol) && url.hostname === 'extensions') {
      return `${url.protocol}//${url.hostname}${url.pathname}`;
    }
    if (url.protocol === 'chrome-extension:' && url.hostname === managerId) {
      return `${url.protocol}//${url.hostname}${url.pathname}`;
    }
  } catch {
    /* Unknown frame URLs are deliberately omitted. */
  }
  return null;
}

export function isOwnedManagerDetailsUrl(value: string, detailsUrl: string) {
  try {
    const actual = new URL(value);
    const expected = new URL(detailsUrl);
    return (
      ['edge:', 'chrome:'].includes(expected.protocol) &&
      expected.hostname === 'extensions' &&
      expected.pathname === '/' &&
      expected.searchParams.size === 1 &&
      expected.searchParams.has('id') &&
      actual.href === expected.href
    );
  } catch {
    return false;
  }
}

export function isOwnedManagerInspectionUrl(value: string, detailsUrl: string, managerId: string) {
  if (
    !isOwnedManagerDetailsUrl(detailsUrl, detailsUrl) ||
    new URL(detailsUrl).searchParams.get('id') !== managerId
  ) {
    return false;
  }
  if (isOwnedManagerDetailsUrl(value, detailsUrl)) {
    return true;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'chrome-extension:' && url.hostname === managerId && !url.search && !url.hash
    );
  } catch {
    return false;
  }
}

export function isOwnedManagerOptionsUrl(value: string, managerId: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'chrome-extension:' &&
      url.hostname === managerId &&
      url.pathname === '/options.html' &&
      !url.search
    );
  } catch {
    return false;
  }
}

export function isOwnedManagerPermissionAskUrl(value: string, managerId: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'chrome-extension:' &&
      url.hostname === managerId &&
      url.pathname === '/ask.html' &&
      !url.hash &&
      url.searchParams.size === 1 &&
      Boolean(url.searchParams.get('aid'))
    );
  } catch {
    return false;
  }
}

export async function captureAndConfirmManagerPermissionAsk(
  ask: Page,
  managerId: string,
  output: string | null,
  okLabel: string
) {
  assert(
    isOwnedManagerPermissionAskUrl(ask.url(), managerId),
    'Manager permission confirmation navigated away'
  );
  if (output) {
    const screenshot = await ask.screenshot();
    assert(
      isOwnedManagerPermissionAskUrl(ask.url(), managerId),
      'Manager permission confirmation navigated away during capture'
    );
    await writeFile(join(output, 'userscript-manager-download-permission.png'), screenshot);
  }
  assert(
    isOwnedManagerPermissionAskUrl(ask.url(), managerId),
    'Manager permission confirmation navigated away before confirmation'
  );
  await ask.bringToFront();
  assert(
    isOwnedManagerPermissionAskUrl(ask.url(), managerId),
    'Manager permission confirmation navigated away before confirmation'
  );
  await ask.getByRole('button', { name: okLabel, exact: true }).click();
}

export function requireManagerUiLabels(labels: ManagerUiLabels) {
  assert(
    labels && typeof labels === 'object' && !Array.isArray(labels),
    'Manager returned invalid UI labels'
  );
  assert.deepEqual(
    Object.keys(labels).sort(),
    ['install', 'installedUserscripts', 'utilities'],
    'Manager UI label keys differ'
  );
  for (const value of Object.values(labels)) {
    assert(
      typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 80 &&
        value.trim() === value &&
        !Array.from(value).some((character) => character.charCodeAt(0) < 32),
      'Manager returned an invalid UI label'
    );
  }
  return labels;
}

export async function readManagerUiLabels(page: Page, managerId: string) {
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager labels require its owned options page'
  );
  const labels = await page.evaluate((expectedId) => {
    const url = new URL(location.href);
    if (
      url.protocol !== 'chrome-extension:' ||
      url.hostname !== expectedId ||
      url.pathname !== '/options.html' ||
      url.search
    ) {
      throw new Error('Manager options page navigated away');
    }
    return {
      utilities: chrome.i18n.getMessage('Utilities'),
      install: chrome.i18n.getMessage('Install'),
      installedUserscripts: chrome.i18n.getMessage('Installed_userscripts'),
    };
  }, managerId);
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager options page navigated away after label lookup'
  );
  return requireManagerUiLabels(labels);
}

async function openManagerDomainBlacklist(page: Page, managerId: string, output: string) {
  const optionsUrl = `chrome-extension://${managerId}/options.html`;
  await page.goto(optionsUrl, { waitUntil: 'domcontentloaded' });
  const labels = await readManagerUiLabels(page, managerId);
  const securityLabels = await page.evaluate((expectedId) => {
    const url = new URL(location.href);
    if (
      url.protocol !== 'chrome-extension:' ||
      url.hostname !== expectedId ||
      url.pathname !== '/options.html' ||
      url.search
    ) {
      throw new Error('Manager security settings navigated away');
    }
    return {
      settings: chrome.i18n.getMessage('Settings'),
      security: chrome.i18n.getMessage('XHR_Security'),
      blacklist: chrome.i18n.getMessage('User_domain_blacklist'),
      add: chrome.i18n.getMessage('Add'),
      remove: chrome.i18n.getMessage('Remove'),
      prompt: chrome.i18n.getMessage('Enter_the_new_rule'),
    };
  }, managerId);
  assert(
    Object.values(securityLabels).every(
      (label) =>
        typeof label === 'string' &&
        label.length > 0 &&
        label.length <= 120 &&
        label.trim() === label
    ),
    'Manager returned invalid security setting labels'
  );
  await page.getByText(labels.installedUserscripts, { exact: true }).first().click();
  const row = await requireInstalledManagerRow(page, output, 'security');
  await row.locator(MANAGER_SCRIPT_NAME_SELECTOR).click();
  const settingsTab = page
    .locator('div[tvid="settings"][name^="tabview_tab"]:not([name="tabview_tabmain"]):visible')
    .filter({
      hasText: securityLabels.settings,
    });
  await settingsTab.waitFor({ state: 'visible' });
  assert.equal(await settingsTab.count(), 1, 'Expected one script-specific Settings tab');
  await settingsTab.click();
  const heading = page.locator('div.section_head:visible').filter({
    hasText: securityLabels.security,
  });
  await heading.waitFor({ state: 'visible' });
  assert.equal(await heading.count(), 1, 'Expected one script-specific XHR Security heading');
  assert.equal(
    (await heading.innerText()).trim(),
    securityLabels.security,
    'Manager XHR Security heading differs'
  );
  const section = heading.locator('xpath=..');
  assert.equal(await section.count(), 1, 'Expected one script-specific XHR Security section');
  assert.equal(
    await section.evaluate((element) => element.classList.contains('section')),
    true,
    'Manager XHR Security heading is outside a section'
  );
  const blacklist = section
    .getByText(securityLabels.blacklist, { exact: true })
    .locator(
      'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " cludes ")][1]'
    );
  assert.equal(await blacklist.count(), 1, 'Expected one script-specific domain blacklist');
  assert.equal(
    await blacklist.locator('select').count(),
    1,
    'Expected one domain blacklist selector'
  );
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager security settings navigated away'
  );
  return { blacklist, labels: securityLabels };
}

async function managerDomainBlacklistValues(blacklist: Locator) {
  return blacklist.locator('select').evaluate((element) => {
    if (!(element instanceof HTMLSelectElement)) {
      throw new Error('Manager domain blacklist is not a selector');
    }
    return Array.from(element.options, (option) => option.value);
  });
}

async function waitForManagerDomainBlacklist(
  page: Page,
  managerId: string,
  output: string,
  expected: string[]
) {
  return waitFor(async () => {
    const view = await openManagerDomainBlacklist(page, managerId, output);
    const values = await managerDomainBlacklistValues(view.blacklist);
    return JSON.stringify(values) === JSON.stringify(expected) ? view : undefined;
  }, 'persisted script-specific manager domain blacklist');
}

export async function probeManagerDownloadsPermission(page: Page, managerId: string) {
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager downloads permission requires its owned options page'
  );
  const granted = await page.evaluate(async (expectedId) => {
    const url = new URL(location.href);
    if (
      url.protocol !== 'chrome-extension:' ||
      url.hostname !== expectedId ||
      url.pathname !== '/options.html' ||
      url.search
    ) {
      throw new Error('Manager options page navigated away');
    }
    return chrome.permissions.contains({ permissions: ['downloads'] });
  }, managerId);
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager options page navigated away after permission lookup'
  );
  assert.equal(typeof granted, 'boolean', 'Manager returned invalid downloads permission');
  return granted;
}

/** Select Tampermonkey's own Browser API option through its ordinary options UI. */
export async function configureManagerBrowserDownloads(
  page: Page,
  managerId: string,
  output: string,
  captureNativePermission: (
    ask: Page,
    managerId: string,
    context: BrowserContext
  ) => Promise<unknown> = async () => null
) {
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager download settings require its owned options page'
  );
  const labels = await page.evaluate((expectedId) => {
    const url = new URL(location.href);
    if (
      url.protocol !== 'chrome-extension:' ||
      url.hostname !== expectedId ||
      url.pathname !== '/options.html' ||
      url.search
    ) {
      throw new Error('Manager options page navigated away');
    }
    return {
      Settings: chrome.i18n.getMessage('Settings'),
      Config_Mode: chrome.i18n.getMessage('Config_Mode'),
      Beginner: chrome.i18n.getMessage('Beginner'),
      Downloads: chrome.i18n.getMessage('Downloads'),
      Download_Mode: chrome.i18n.getMessage('Download_Mode'),
      Browser_API: chrome.i18n.getMessage('Browser_API'),
      Whitelisted_File_Extensions: chrome.i18n.getMessage('Whitelisted_File_Extensions'),
      Save: chrome.i18n.getMessage('Save'),
      Browser_API_Downloads: chrome.i18n.getMessage('Browser_API_Downloads'),
      Click_here_to_allow_TM_to_start_downloads: chrome.i18n.getMessage(
        'Click_here_to_allow_TM_to_start_downloads'
      ),
      Ok: chrome.i18n.getMessage('Ok'),
    };
  }, managerId);
  for (const label of Object.values(labels)) {
    assert(
      typeof label === 'string' && label.length > 0 && label.length <= 120,
      'Manager returned an invalid download setting label'
    );
  }
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  await page.getByText(labels.Settings, { exact: true }).first().click();
  const configRow = managerSettingRow(page, labels.Config_Mode);
  await configRow.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await configRow.count(), 1, 'Expected exactly one manager config-mode row');
  const configSelect = configRow.locator('select');
  assert.equal(await configSelect.count(), 1, 'Expected one manager config-mode selector');
  await configSelect.selectOption({ label: labels.Beginner });
  assert.equal(await configSelect.inputValue(), '50', 'Manager did not select Beginner mode');
  const downloads = page.locator('div.section.type_downloads');
  await downloads.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await downloads.count(), 1, 'Expected exactly one manager Downloads section');
  requireManagerDownloadsHeading(
    await downloads.locator('.section_head').innerText(),
    labels.Downloads
  );
  const whitelistRow = managerSettingRow(downloads, labels.Whitelisted_File_Extensions);
  assert.equal(await whitelistRow.count(), 1, 'Expected exactly one manager whitelist row');
  const whitelist = await whitelistRow.locator('input, textarea').evaluateAll((elements) =>
    elements
      .slice(0, 64)
      .map((element) =>
        element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
          ? element.value
          : null
      )
      .filter((value) => typeof value === 'string')
  );
  assert(
    whitelist.some((value) => value.includes('jpe?g')) &&
      whitelist.some((value) => value.includes('zip')),
    'Manager whitelist does not visibly include JPG and ZIP'
  );
  const modeRow = managerSettingRow(downloads, labels.Download_Mode);
  assert.equal(await modeRow.count(), 1, 'Expected exactly one manager Download Mode row');
  const modeSelect = modeRow.locator('select');
  assert.equal(await modeSelect.count(), 1, 'Expected one manager Download Mode selector');
  await modeSelect.selectOption({ label: labels.Browser_API });
  assert.equal(await modeSelect.inputValue(), 'chrome', 'Manager did not select Browser API');
  const save = downloads.getByRole('button', { name: labels.Save, exact: true });
  assert.equal(await save.count(), 1, 'Expected exactly one manager Downloads Save button');
  assert.equal(await save.inputValue(), labels.Save, 'Manager Downloads Save label differs');
  const context = page.context();
  const permissionWasGranted = await probeManagerDownloadsPermission(page, managerId);
  const askPromise = permissionWasGranted
    ? null
    : context
        .waitForEvent('page', {
          timeout: 5_000,
        })
        .catch(() => null);
  await save.click();
  let permissionAskShown = false;
  let permissionOkClicked = false;
  const ask = await askPromise;
  if (ask) {
    await ask.waitForURL(`chrome-extension://${managerId}/ask.html*`, { timeout: 5_000 });
    assert(
      isOwnedManagerPermissionAskUrl(ask.url(), managerId),
      'Manager permission confirmation navigated away'
    );
    await ask
      .getByText(labels.Browser_API_Downloads, { exact: true })
      .waitFor({ state: 'visible', timeout: 5_000 });
    await ask
      .getByText(labels.Click_here_to_allow_TM_to_start_downloads, { exact: true })
      .waitFor({ state: 'visible', timeout: 5_000 });
    permissionAskShown = true;
    assert(
      isOwnedManagerPermissionAskUrl(ask.url(), managerId),
      'Manager permission confirmation navigated away'
    );
    await captureAndConfirmManagerPermissionAsk(ask, managerId, output, labels.Ok);
    permissionOkClicked = true;
  }
  const nativeDiagnostic =
    permissionOkClicked && ask ? await captureNativePermission(ask, managerId, context) : null;
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  await page.getByText(labels.Settings, { exact: true }).first().click();
  const savedMode = managerSettingRow(
    page.locator('div.section.type_downloads'),
    labels.Download_Mode
  ).locator('select');
  await savedMode.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await savedMode.count(), 1, 'Expected one saved manager Download Mode selector');
  const observed = await savedMode.inputValue();
  assert.equal(observed, 'chrome', 'Manager Browser API mode did not persist');
  const downloadsPermissionGranted = await probeManagerDownloadsPermission(page, managerId);
  return {
    requested: 'chrome',
    observed,
    configMode: '50',
    whitelistJpgZipPresent: true,
    permissionAskShown,
    permissionOkClicked,
    downloadsPermissionGranted,
    permissionPending: !downloadsPermissionGranted,
    nativeDiagnostic,
  };
}

/** Enable only the ordinary Info setting in this owned manager profile. */
export async function configureManagerInfoLogging(page: Page, managerId: string) {
  assert(
    isOwnedManagerOptionsUrl(page.url(), managerId),
    'Manager logging requires its owned options page'
  );
  const labels = await page.evaluate((expectedId) => {
    const url = new URL(location.href);
    if (
      url.protocol !== 'chrome-extension:' ||
      url.hostname !== expectedId ||
      url.pathname !== '/options.html' ||
      url.search
    ) {
      throw new Error('Manager options page navigated away');
    }
    return {
      Settings: chrome.i18n.getMessage('Settings'),
      General: chrome.i18n.getMessage('General'),
      LogLevel: chrome.i18n.getMessage('LogLevel'),
      Info: chrome.i18n.getMessage('Info'),
    };
  }, managerId);
  for (const label of Object.values(labels)) {
    assert(
      typeof label === 'string' &&
        label.length > 0 &&
        label.length <= 120 &&
        label.trim() === label &&
        !Array.from(label).some((character) => character.charCodeAt(0) < 32),
      'Manager returned an invalid logging label'
    );
  }
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  await page.getByText(labels.Settings, { exact: true }).first().click();
  const general = page.locator('div.section.type_general');
  await general.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await general.count(), 1, 'Expected exactly one manager General section');
  assert.equal(
    (await general.locator('.section_head').innerText()).trim(),
    labels.General,
    'Manager General heading differs'
  );
  const row = managerSettingRow(general, labels.LogLevel);
  await row.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await row.count(), 1, 'Expected exactly one manager LogLevel row');
  const select = row.locator('select');
  assert.equal(await select.count(), 1, 'Expected one manager LogLevel selector');
  const original = await select.inputValue();
  assert(['0', '30', '60', '80'].includes(original), 'Unknown manager LogLevel value');
  const info = select.locator('option[value="60"]');
  assert.equal(await info.count(), 1, 'Expected one manager Info logging option');
  assert.equal((await info.innerText()).trim(), labels.Info, 'Manager Info label differs');
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  await select.selectOption({ label: labels.Info });
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  assert.equal(await select.inputValue(), '60', 'Manager did not select Info logging');
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  await page.getByText(labels.Settings, { exact: true }).first().click();
  const savedGeneral = page.locator('div.section.type_general');
  await savedGeneral.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await savedGeneral.count(), 1, 'Expected one saved manager General section');
  const savedRow = managerSettingRow(savedGeneral, labels.LogLevel);
  await savedRow.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await savedRow.count(), 1, 'Expected one saved manager LogLevel row');
  const savedSelect = savedRow.locator('select');
  assert.equal(await savedSelect.count(), 1, 'Expected one saved manager LogLevel selector');
  const observed = await savedSelect.inputValue();
  assert.equal(observed, '60', 'Manager Info logging did not persist');
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager options page navigated away');
  return { original, requested: '60', observed, scope: 'fresh-owned-profile' };
}

async function captureManagerDownloadsPermission(context: BrowserContext, managerId: string) {
  let page: Page | undefined;
  try {
    page = await context.newPage();
    await page.goto(`chrome-extension://${managerId}/options.html`, {
      waitUntil: 'domcontentloaded',
      timeout: 10_000,
    });
    return { granted: await probeManagerDownloadsPermission(page, managerId) };
  } catch (error) {
    return { errorType: error instanceof Error ? error.name : typeof error };
  } finally {
    await page?.close().catch(() => {});
  }
}

/** Run only in the owned manager options page; return no download URL or local path. */
export async function inspectManagerDownloadHistoryDocument({
  managerId,
  fixtureUrl,
  expectedName,
  expectedPath,
  expectedBytes,
  captureFilenameEmpty = false,
}: {
  managerId: string;
  fixtureUrl: string;
  expectedName: string;
  expectedPath: string;
  expectedBytes: number;
  captureFilenameEmpty?: boolean;
}): Promise<ManagerHistory> {
  const current = new URL(location.href);
  if (
    current.protocol !== 'chrome-extension:' ||
    current.hostname !== managerId ||
    current.pathname !== '/options.html' ||
    current.search
  ) {
    return { status: 'unowned-page', items: [] };
  }
  if (!chrome.downloads?.search) {
    return { status: 'api-unavailable', items: [] };
  }
  let found: Awaited<ReturnType<typeof chrome.downloads.search>>;
  try {
    found = await chrome.downloads.search({ url: fixtureUrl, limit: 9 });
  } catch {
    return { status: 'query-rejected', items: [] };
  }
  if (!Array.isArray(found)) {
    return { status: 'invalid-result', items: [] };
  }
  if (found.length > 8) {
    return { status: 'overflow', items: [] };
  }
  const reasons = new Set([
    'FILE_FAILED',
    'FILE_ACCESS_DENIED',
    'FILE_NO_SPACE',
    'FILE_NAME_TOO_LONG',
    'FILE_TOO_LARGE',
    'FILE_VIRUS_INFECTED',
    'FILE_TRANSIENT_ERROR',
    'FILE_BLOCKED',
    'FILE_SECURITY_CHECK_FAILED',
    'FILE_TOO_SHORT',
    'FILE_HASH_MISMATCH',
    'FILE_SAME_AS_SOURCE',
    'NETWORK_FAILED',
    'NETWORK_TIMEOUT',
    'NETWORK_DISCONNECTED',
    'NETWORK_SERVER_DOWN',
    'NETWORK_INVALID_REQUEST',
    'SERVER_FAILED',
    'SERVER_NO_RANGE',
    'SERVER_BAD_CONTENT',
    'SERVER_UNAUTHORIZED',
    'SERVER_CERT_PROBLEM',
    'SERVER_FORBIDDEN',
    'SERVER_UNREACHABLE',
    'SERVER_CONTENT_LENGTH_MISMATCH',
    'SERVER_CROSS_ORIGIN_REDIRECT',
    'USER_CANCELED',
    'USER_SHUTDOWN',
    'CRASH',
  ]);
  const items: ManagerHistoryItem[] = [];
  for (const item of found) {
    if (item?.url !== fixtureUrl) {
      continue;
    }
    if (
      !Number.isSafeInteger(item.id) ||
      item.id < 0 ||
      !['in_progress', 'interrupted', 'complete'].includes(item.state)
    ) {
      return { status: 'invalid-item', items: [] };
    }
    const nameMatch =
      typeof item.filename === 'string' && item.filename.split(/[\\/]/u).at(-1) === expectedName;
    const pathMatch =
      typeof item.filename === 'string' &&
      item.filename.replaceAll('/', '\\').toLowerCase() ===
        expectedPath.replaceAll('/', '\\').toLowerCase();
    const finalUrl: unknown = Reflect.get(item, 'finalUrl');
    const byExtensionId: unknown = Reflect.get(item, 'byExtensionId');
    items.push({
      id: item.id,
      state: item.state,
      ...(byExtensionId === managerId && { managerOwnerMatch: true }),
      ...(captureFilenameEmpty && { filenameEmpty: item.filename === '' }),
      ...(finalUrl === 'https://pbs.twimg.com/media/xeg-owned-redirect-final.jpg'
        ? { declaredRedirectFinalUrlMatch: true as const }
        : {}),
      interruptReason:
        item.error === undefined ? null : reasons.has(item.error) ? item.error : 'unknown',
      requestedNameMatch: nameMatch,
      ownedPathMatch: pathMatch,
      expectedSizeMatch: item.fileSize === expectedBytes,
      fixtureUrlMatch: true,
    });
  }
  if (new Set(items.map(({ id }) => id)).size !== items.length) {
    return { status: 'ambiguous-ids', items: [] };
  }
  return { status: 'observed', items };
}

async function captureManagerDownloadHistory(
  context: BrowserContext,
  managerId: string,
  downloads: string,
  savedName: string,
  expectedBytes: number,
  fixtureUrl = FIRST_MEDIA_URL,
  captureFilenameEmpty = false
): Promise<ManagerHistory> {
  let page: Page | undefined;
  try {
    page = await context.newPage();
    await page.goto(`chrome-extension://${managerId}/options.html`, {
      waitUntil: 'domcontentloaded',
      timeout: 10_000,
    });
    if (!isOwnedManagerOptionsUrl(page.url(), managerId)) {
      return { status: 'unowned-page', items: [] };
    }
    const result = await page.evaluate(inspectManagerDownloadHistoryDocument, {
      managerId,
      fixtureUrl,
      expectedName: savedName,
      expectedPath: join(downloads, savedName),
      expectedBytes,
      ...(captureFilenameEmpty && { captureFilenameEmpty: true }),
    });
    if (!isOwnedManagerOptionsUrl(page.url(), managerId)) {
      return { status: 'unowned-page', items: [] };
    }
    return result;
  } catch (error) {
    return {
      status: 'capture-error',
      errorType: error instanceof Error ? error.name : typeof error,
      items: [],
    };
  } finally {
    await page?.close().catch(() => {});
  }
}

export function firstCurrentManagerDownloadHistory(before: ManagerHistory, after: ManagerHistory) {
  if (before.status !== 'observed' || after.status !== 'observed') {
    return {
      status: 'unknown',
      baselineStatus: before.status,
      queryStatus: after.status,
      items: [],
    };
  }
  const seen = new Set(before.items.map(({ id }) => id));
  const items = after.items.filter(({ id }) => !seen.has(id));
  return {
    status: items.length > 1 ? 'ambiguous' : 'observed',
    baselineCount: before.items.length,
    items: items.length > 1 ? [] : items,
  };
}

/** Each action must produce one new, complete native item with the exact saved file. */
export function selectCompletedManagerDownload(before: ManagerHistory, after: ManagerHistory) {
  assert.equal(before.status, 'observed', 'Native download baseline is unavailable');
  assert.equal(after.status, 'observed', 'Native download history is unavailable');
  const seen = new Set(before.items.map(({ id }) => id));
  const created = after.items.filter(({ id }) => !seen.has(id));
  assert(created.length <= 1, 'One action created multiple native download items');
  if (!created.length) {
    return undefined;
  }
  const item = created[0];
  assert(item);
  if (item.state === 'in_progress') {
    return undefined;
  }
  assert.equal(item.state, 'complete', 'Native download did not complete');
  assert.equal(item.interruptReason, null, 'Completed native download has an interrupt reason');
  assert.equal(item.fixtureUrlMatch, true, 'Native download URL differs');
  assert.equal(item.requestedNameMatch, true, 'Native saved filename differs');
  assert.equal(item.ownedPathMatch, true, 'Native download escaped the owned directory');
  assert.equal(item.expectedSizeMatch, true, 'Native download size differs');
  return {
    nativeId: item.id,
    nativeState: 'complete',
    ...(item.declaredRedirectFinalUrlMatch && { declaredRedirectFinalUrlMatch: true }),
    completionSource: 'chrome.downloads.search',
  };
}

export function assertManagerDownloadPreflightReady(
  permissionGranted: boolean | undefined,
  before: ManagerHistory
) {
  assert.equal(permissionGranted, true, 'Manager downloads permission could not be confirmed');
  assert.equal(before.status, 'observed', 'Manager download history baseline is unavailable');
  assert.equal(before.items.length, 0, 'Manager preflight starts with existing fixture history');
}

export function selectCompletedManagerPreflightDownload(
  before: ManagerHistory,
  after: ManagerHistory
) {
  const completed = selectCompletedManagerDownload(before, after);
  if (completed) {
    assert.equal(
      after.items.find(({ id }) => id === completed.nativeId)?.managerOwnerMatch,
      true,
      'Preflight native download does not belong to the installed manager'
    );
  }
  return completed;
}

async function captureManagerPermissionDiagnostics(
  page: Page,
  detailsUrl: string,
  output: string,
  probe: Awaited<ReturnType<typeof probeManagerUserScripts>>
) {
  const managerId = new URL(detailsUrl).searchParams.get('id') ?? '';
  const diagnostics: ManagerPermissionDiagnostics = {
    api: probe,
    requestedUrl: summarizeManagerFrameUrl(detailsUrl, managerId),
  };
  let ownedDetailsPage = false;
  try {
    await page.goto(detailsUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 });
    assert(
      isOwnedManagerDetailsUrl(page.url(), detailsUrl),
      'Permission diagnostic did not reach the owned extension details page'
    );
    ownedDetailsPage = true;
    const title = (await page.title()).slice(0, 120);
    assert(
      isOwnedManagerDetailsUrl(page.url(), detailsUrl),
      'Permission details page navigated away'
    );
    const screenshot = await page.screenshot();
    assert(
      isOwnedManagerDetailsUrl(page.url(), detailsUrl),
      'Permission details page navigated away'
    );
    const allowUserScriptsVisible = await page.locator('#allow-user-scripts cr-toggle').isVisible();
    const toggleControls = await page.locator('cr-toggle').evaluateAll((elements) =>
      elements.slice(0, 32).map((element) => ({
        id: element.id.slice(0, 80),
        ariaLabel: element.getAttribute('aria-label')?.slice(0, 80) ?? null,
        checked: Boolean('checked' in element && element.checked),
      }))
    );
    assert(
      isOwnedManagerDetailsUrl(page.url(), detailsUrl),
      'Permission details page navigated away'
    );
    await writeFile(join(output, 'userscript-manager-permission.png'), screenshot);
    diagnostics.finalUrl = summarizeManagerFrameUrl(page.url(), managerId);
    diagnostics.title = title;
    diagnostics.allowUserScriptsVisible = allowUserScriptsVisible;
    diagnostics.toggleControls = toggleControls;
  } catch (error) {
    diagnostics.captureErrorType = error instanceof Error ? error.name : typeof error;
  }
  diagnostics.frameCount = page.frames().length;
  if (!ownedDetailsPage || !isOwnedManagerDetailsUrl(page.url(), detailsUrl)) {
    const skipped = {
      api: probe,
      requestedUrl: diagnostics.requestedUrl,
      frameCount: diagnostics.frameCount,
      captureErrorType: diagnostics.captureErrorType ?? null,
      contentSkipped: 'unowned-or-unavailable-details-page',
    };
    await writeFile(
      join(output, 'userscript-manager-permission.json'),
      JSON.stringify(skipped, null, 2)
    );
    return;
  }
  try {
    const frames = page.frames();
    diagnostics.frames = await Promise.all(
      frames.slice(0, 12).map(async (frame, index) => {
        const summary: ManagerFrameSummary = {
          index,
          url: summarizeManagerFrameUrl(frame.url(), managerId),
        };
        if (
          !isOwnedManagerDetailsUrl(page.url(), detailsUrl) ||
          !isOwnedManagerInspectionUrl(frame.url(), detailsUrl, managerId)
        ) {
          summary.skipped = 'unowned-frame';
          return summary;
        }
        try {
          summary.document = await frame.evaluate(
            ({ expectedDetailsUrl, expectedManagerId }) => {
              const current = new URL(location.href);
              const ownedDetails = location.href === expectedDetailsUrl;
              const ownedExtension =
                current.protocol === 'chrome-extension:' &&
                current.hostname === expectedManagerId &&
                !current.search &&
                !current.hash;
              if (!ownedDetails && !ownedExtension) {
                return { skipped: 'frame-navigated-away' };
              }
              const knownLabels = new Set(['사용자 스크립트 허용', 'Allow user scripts']);
              const describe = (element: Element) => ({
                tag: element.tagName.toLowerCase().slice(0, 40),
                id: element.id?.slice(0, 80) ?? null,
                role: element.getAttribute('role')?.slice(0, 40) ?? null,
                type: element.getAttribute('type')?.slice(0, 40) ?? null,
                label:
                  (
                    element.getAttribute('label') ??
                    ('labels' in element && element.labels instanceof NodeList
                      ? element.labels[0]?.textContent?.trim()
                      : null)
                  )?.slice(0, 80) ?? null,
                ariaLabel: element.getAttribute('aria-label')?.slice(0, 80) ?? null,
                ariaChecked: element.getAttribute('aria-checked')?.slice(0, 12) ?? null,
                checked:
                  'checked' in element && typeof element.checked === 'boolean'
                    ? element.checked
                    : null,
              });
              const labels: {
                ancestry: ReturnType<typeof describe>[];
                nearbyControls: ReturnType<typeof describe>[];
              }[] = [];
              const controls: ReturnType<typeof describe>[] = [];
              const embedded: ReturnType<typeof describe>[] = [];
              let visited = 0;
              const parentElementOrHost = (element: Element): Element | null => {
                const root = element.getRootNode();
                return element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
              };
              const visit = (node: Node) => {
                if (++visited > 4_000) {
                  return;
                }
                if (
                  node.nodeType === Node.TEXT_NODE &&
                  labels.length < 4 &&
                  knownLabels.has(node.textContent?.trim() ?? '')
                ) {
                  const ancestry: ReturnType<typeof describe>[] = [];
                  const nearbyControls: ReturnType<typeof describe>[] = [];
                  for (
                    let element: Element | null = node.parentElement;
                    element && ancestry.length < 5;
                    element = parentElementOrHost(element)
                  ) {
                    ancestry.push(describe(element));
                    if (ancestry.length <= 3) {
                      const candidates = element.querySelectorAll(
                        'input, button, [role="switch"], [role="checkbox"], fluent-switch, cr-toggle'
                      );
                      for (const candidate of Array.from(candidates).slice(0, 8)) {
                        if (nearbyControls.length < 16) {
                          nearbyControls.push(describe(candidate));
                        }
                      }
                    }
                  }
                  labels.push({ ancestry, nearbyControls });
                }
                if (node instanceof Element) {
                  const tag = node.tagName.toLowerCase();
                  if (
                    controls.length < 64 &&
                    (/switch|toggle|checkbox/u.test(tag) ||
                      ['input', 'button'].includes(tag) ||
                      ['switch', 'checkbox'].includes(node.getAttribute('role') ?? ''))
                  ) {
                    controls.push(describe(node));
                  }
                  if (embedded.length < 16 && ['iframe', 'webview', 'object'].includes(tag)) {
                    embedded.push(describe(node));
                  }
                  if (node.shadowRoot) {
                    visit(node.shadowRoot);
                  }
                }
                for (const child of node.childNodes) {
                  if (visited >= 4_000) {
                    break;
                  }
                  visit(child);
                }
              };
              visit(document.documentElement);
              return {
                readyState: document.readyState,
                visitedNodes: visited,
                labelMatches: labels,
                controls,
                embedded,
              };
            },
            { expectedDetailsUrl: detailsUrl, expectedManagerId: managerId }
          );
        } catch (error) {
          summary.errorType = error instanceof Error ? error.name : typeof error;
        }
        return summary;
      })
    );
  } catch (error) {
    diagnostics.frameErrorType = error instanceof Error ? error.name : typeof error;
  }
  if (isOwnedManagerDetailsUrl(page.url(), detailsUrl)) {
    try {
      const snapshot = await page.locator('body').ariaSnapshot({ timeout: 5_000 });
      assert(
        isOwnedManagerDetailsUrl(page.url(), detailsUrl),
        'Permission details page navigated away'
      );
      const safe = snapshot
        .replace(/[A-Za-z]:\\[^\n]*/gu, '[path]')
        .replace(/https?:\/\/[^\s"']+/gu, '[url]');
      const lines = safe.split('\n');
      const labelIndex = lines.findIndex(
        (line) => line.includes('사용자 스크립트 허용') || line.includes('Allow user scripts')
      );
      diagnostics.ariaSnapshot = {
        labelContext:
          labelIndex < 0
            ? null
            : lines
                .slice(Math.max(0, labelIndex - 1), labelIndex + 2)
                .join('\n')
                .slice(0, 1_024),
      };
    } catch (error) {
      diagnostics.ariaSnapshotErrorType = error instanceof Error ? error.name : typeof error;
    }
  }
  if (!isOwnedManagerDetailsUrl(page.url(), detailsUrl)) {
    const skipped = {
      api: probe,
      requestedUrl: diagnostics.requestedUrl,
      frameCount: diagnostics.frameCount,
      contentSkipped: 'details-page-navigated-away',
    };
    await writeFile(
      join(output, 'userscript-manager-permission.json'),
      JSON.stringify(skipped, null, 2)
    );
    return;
  }
  await writeFile(
    join(output, 'userscript-manager-permission.json'),
    JSON.stringify(diagnostics, null, 2)
  );
}

async function installUserscript(
  context: BrowserContext,
  id: string,
  root: string,
  output: string,
  browserName: string,
  sourceSha256: string,
  profile: string,
  captureNativePermission: (
    ask: Page,
    managerId: string,
    context: BrowserContext
  ) => Promise<unknown>,
  sourcePath = 'dist/xcom-enhanced-gallery.user.js',
  sourceVersion: string | null = null,
  scriptName = SCRIPT_NAME
) {
  const manifest = JSON.parse(
    await readFile(join(root, 'test-tools/userscript-manager/manifest.json'), 'utf8')
  );
  assert(/^\d+(?:\.\d+){1,3}$/.test(manifest.version), 'Manager version is invalid');
  assert(manifest.permissions?.includes('userScripts'), 'Manager lacks userScripts permission');
  const page = await context.newPage();
  const detailsUrl = managerDetailsUrl(browserName, id);
  const optionsUrl = `chrome-extension://${id}/options.html`;
  try {
    await page.goto(optionsUrl);
    let permission = await probeManagerUserScripts(page);
    let permissionPath = 'already-enabled';
    if (!permission.available) {
      try {
        await page.goto(detailsUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 });
        if (browserName === 'msedge') {
          const control = await findEdgeUserScriptsControl(page, id);
          if (!(await control.evaluate((element) => 'checked' in element && element.checked))) {
            await control.click();
          }
          await waitFor(
            async () =>
              (await control.evaluate((element) => 'checked' in element && element.checked))
                ? true
                : undefined,
            'Edge user-scripts permission enabled',
            5_000
          );
          await page.reload({ waitUntil: 'domcontentloaded' });
          assert(
            isOwnedManagerDetailsUrl(page.url(), detailsUrl),
            'Edge extension details navigated away after permission change'
          );
          permissionPath = 'edge-labeled-ui-control';
        } else {
          const toggle = page.locator('#allow-user-scripts cr-toggle');
          const label = page.locator('#allow-user-scripts');
          if (
            (await toggle.count()) !== 1 ||
            !(await toggle.isVisible()) ||
            (await label.count()) !== 1 ||
            !hasKnownChromeUserScriptsLabel(await label.innerText())
          ) {
            throw new Error(
              'Manager userScripts API unavailable and no verified UI permission control'
            );
          }
          if (!(await toggle.evaluate((element) => 'checked' in element && element.checked))) {
            await toggle.click();
          }
          assert(
            await toggle.evaluate((element) => 'checked' in element && element.checked),
            'Manager user-scripts control stayed disabled'
          );
          const keep = page.getByRole('button', { name: 'Keep', exact: true });
          if (await keep.isVisible()) {
            await keep.click();
          }
          const reload = page.locator('extensions-detail-view #dev-reload-button');
          assert(
            await reload.isVisible(),
            'Manager permission changed but extension reload control is unavailable'
          );
          const restarted = context.waitForEvent('serviceworker', {
            predicate: (worker) => worker.url().startsWith(`chrome-extension://${id}/`),
            timeout: 15_000,
          });
          await reload.click();
          await restarted;
          permissionPath = 'chrome-labeled-ui-toggle-and-reload';
        }
        await page.goto(optionsUrl);
        permission = await probeManagerUserScripts(page);
        assert(
          permission.available,
          'Manager userScripts API unavailable after UI permission change'
        );
      } catch (error) {
        await captureManagerPermissionDiagnostics(page, detailsUrl, output, permission);
        throw error;
      }
    }
    assert(isOwnedManagerOptionsUrl(page.url(), id), 'Manager options page is not owned');
    const admission = {
      browserName,
      managerId: id,
      managerVersion: manifest.version,
      sourceSha256,
      permission: {
        path: permissionPath,
        available: permission.available,
        registeredScriptCount: permission.registeredScriptCount,
      },
    };
    const admissionPath = join(output, 'userscript-manager-admission.json');
    await writeFile(admissionPath, JSON.stringify(admission, null, 2));
    const optionsScreenshot = await page.screenshot();
    assert(isOwnedManagerOptionsUrl(page.url(), id), 'Manager options page navigated away');
    await writeFile(join(output, 'userscript-manager-options.png'), optionsScreenshot);
    const labels = await readManagerUiLabels(page, id);
    await writeFile(admissionPath, JSON.stringify({ ...admission, labels }, null, 2));
    let downloadMode: Awaited<ReturnType<typeof configureManagerBrowserDownloads>>;
    try {
      downloadMode = await configureManagerBrowserDownloads(
        page,
        id,
        output,
        captureNativePermission
      );
    } catch (error) {
      const ownedOptions = isOwnedManagerOptionsUrl(page.url(), id);
      const diagnostic: {
        errorType: string;
        ownedOptions: boolean;
        downloadsSections: number | null;
        captureErrorType: string | null;
      } = {
        errorType: error instanceof Error ? error.name : typeof error,
        ownedOptions,
        downloadsSections: null,
        captureErrorType: null,
      };
      if (ownedOptions) {
        try {
          diagnostic.downloadsSections = await page.locator('div.section.type_downloads').count();
          const screenshot = await page.screenshot();
          assert(isOwnedManagerOptionsUrl(page.url(), id), 'Manager options page navigated away');
          await writeFile(
            join(output, 'userscript-manager-download-settings-failed.png'),
            screenshot
          );
        } catch (captureError) {
          diagnostic.captureErrorType =
            captureError instanceof Error ? captureError.name : typeof captureError;
        }
      }
      await writeFile(
        join(output, 'userscript-manager-download-settings-failed.json'),
        JSON.stringify(diagnostic, null, 2)
      );
      throw error;
    }
    await writeFile(admissionPath, JSON.stringify({ ...admission, labels, downloadMode }, null, 2));
    assertOwned(root, profile);
    assert.equal(manifest.version, '5.5.1', 'Unknown manager logging source version');
    assert.equal(
      sha256(await readFile(join(root, 'test-tools/userscript-manager/background.js'))),
      MANAGER_BACKGROUND_SHA256,
      'Manager logging source changed'
    );
    const logging = await configureManagerInfoLogging(page, id);
    await writeFile(
      admissionPath,
      JSON.stringify({ ...admission, labels, downloadMode, logging }, null, 2)
    );
    await page.getByText(labels.utilities, { exact: true }).click();
    const confirmationPromise = context.waitForEvent('page');
    await page.locator('input[type=file]').setInputFiles(join(root, sourcePath));
    const confirmation = await confirmationPromise;
    await confirmation.waitForURL(`chrome-extension://${id}/ask.html*`);
    const confirmationUrl = new URL(confirmation.url());
    assert(
      confirmationUrl.protocol === 'chrome-extension:' &&
        confirmationUrl.hostname === id &&
        confirmationUrl.pathname === '/ask.html',
      'Manager confirmation page is not owned'
    );
    const closed = confirmation.waitForEvent('close');
    await confirmation.getByRole('button', { name: labels.install, exact: true }).click();
    await closed;
    await page.reload();
    assert(
      isOwnedManagerOptionsUrl(page.url(), id),
      'Manager options page is not owned after reload'
    );
    await page.getByText(labels.installedUserscripts, { exact: true }).first().click();
    const installedRow = await requireInstalledManagerRow(page, output, 'installed', scriptName);
    if (sourceVersion) {
      assert.match(
        await installedRow.innerText(),
        new RegExp(`\\b${sourceVersion.replaceAll('.', '\\.')}\\b`, 'u')
      );
    }
    if (scriptName === MANAGER_PREFLIGHT_NAME) {
      await installedRow.locator(MANAGER_SCRIPT_NAME_SELECTOR).click();
      const editor = page.locator('.CodeMirror:visible').first();
      await editor.waitFor({ state: 'visible' });
      const script = await editor.evaluate((element) => element.CodeMirror?.getValue());
      assert(isOwnedManagerOptionsUrl(page.url(), id), 'Manager preflight editor navigated away');
      assert(
        typeof script === 'string' && script.length <= 4_096,
        'Manager preflight editor source is unavailable'
      );
      assert.equal(
        sha256(Buffer.from(script, 'utf8')),
        sourceSha256,
        'Manager preflight script bytes differ'
      );
    }
    await page.screenshot({ path: join(output, 'userscript-installed.png') });
    return {
      id,
      managerName: 'Tampermonkey',
      managerVersion: manifest.version,
      scriptName,
      method: 'real-manager-ui-import',
      userScriptsPermission: {
        path: permissionPath,
        available: permission.available,
        registeredScriptCount: permission.registeredScriptCount,
      },
      downloadMode,
      logging,
    };
  } finally {
    await page.close();
  }
}

/** Browser-level events require no optional permissions from Tampermonkey. */
export function createBrowserDownloadObserver(cdp: CDPSession, photoCollectionFixture = false) {
  const maximumBegins = MAX_DOWNLOADS + 4 + (photoCollectionFixture ? PHOTO_FIXTURE_DOWNLOADS : 0);
  const begun: BrowserDownloadBegin[] = [];
  const progress = new Map<string, BrowserDownloadStatus>();
  const onBegin = (event: BrowserDownloadBegin) => {
    assert(begun.length < maximumBegins, 'Too many task-profile downloads');
    begun.push({ guid: event.guid, suggestedFilename: event.suggestedFilename, url: event.url });
  };
  const onProgress = (event: BrowserDownloadProgress) => {
    progress.set(event.guid, {
      state: event.state,
      receivedBytes: event.receivedBytes,
      totalBytes: event.totalBytes,
      filePath: event.filePath ?? null,
    });
  };
  cdp.on('Browser.downloadWillBegin', onBegin);
  cdp.on('Browser.downloadProgress', onProgress);
  return {
    snapshot: () => begun.length,
    beginsSince(since: number) {
      assert(Number.isSafeInteger(since) && since >= 0 && since <= begun.length);
      return begun.slice(since).map((item) => ({ ...item }));
    },
    events: () =>
      begun.map(({ guid, suggestedFilename, url }) => ({
        guid,
        suggestedFilename,
        source: summarizeDownloadUrl(url),
      })),
    async flush() {
      await cdp.send('Browser.getVersion');
    },
    async waitForCompletion(since: number, ...expectedNames: string[]) {
      const item = await waitFor(
        () => {
          const created = begun.slice(since);
          assert(created.length <= 1, `One action created ${created.length} native downloads`);
          if (!created.length) {
            return undefined;
          }
          const candidate = created[0];
          assert(candidate);
          if (expectedNames.length) {
            assert(
              expectedNames.includes(candidate.suggestedFilename),
              'Browser download request used an unexpected filename'
            );
          }
          const status = progress.get(candidate.guid);
          if (status?.state === 'canceled') {
            throw new Error('Browser canceled the native download');
          }
          return status?.state === 'completed' ? { ...candidate, ...status } : undefined;
        },
        `CDP native completion of ${expectedNames[0]}`,
        30_000
      );
      return item;
    },
    async assertNoneSince(since: number, label: string) {
      await cdp.send('Browser.getVersion');
      assert.deepEqual(begun.slice(since), [], `${label} created a native download`);
    },
    dispose() {
      cdp.off('Browser.downloadWillBegin', onBegin);
      cdp.off('Browser.downloadProgress', onProgress);
    },
  };
}

async function waitForDownload(
  observer: ReturnType<typeof createBrowserDownloadObserver>,
  since: number,
  beforeFiles: Set<string>,
  requestedName: string,
  savedName: string,
  downloads: string,
  expectedBytes: number
) {
  const item = await observer.waitForCompletion(since, requestedName, savedName);
  const source = requestedName.endsWith('.zip')
    ? requirePageBlobZipSource(item.url)
    : summarizeDownloadUrl(item.url);
  if (item.filePath !== null) {
    assert(
      resolve(item.filePath) === resolve(downloads, savedName),
      'CDP completed a file outside the exact owned download path'
    );
  }
  const bytes = await readOwnedDownload(beforeFiles, savedName, downloads, expectedBytes);
  return {
    guid: item.guid,
    requestedName,
    filename: savedName,
    source,
    bytes,
    sha256: sha256(bytes),
    nativeState: item.state,
    browserBytesReceived: item.receivedBytes,
  };
}

async function readOwnedDownload(
  beforeFiles: Set<string>,
  savedName: string,
  downloads: string,
  expectedBytes: number
) {
  const added = await waitFor(async () => {
    const names = await readdir(downloads);
    const newNames = names.filter(
      (name) => !beforeFiles.has(name) && !name.endsWith('.crdownload')
    );
    assert(newNames.length <= 1, `One action saved ${newNames.length} files`);
    return newNames.length ? newNames : undefined;
  }, `native saved file for ${savedName}`);
  assert(added.length === 1 && added[0] === savedName, 'Native saved filename differs');
  const { bytes } = await readExactDownloadFile(join(downloads, savedName), expectedBytes);
  assert.equal(
    (await readdir(downloads)).filter((name) => name.endsWith('.crdownload')).length,
    0,
    'Partial native download remained'
  );
  return bytes;
}

async function waitForManagerDownload(
  context: BrowserContext,
  managerId: string,
  observer: ReturnType<typeof createBrowserDownloadObserver>,
  since: number,
  beforeFiles: Set<string>,
  historyBefore: ManagerHistory,
  requestedName: string,
  savedName: string,
  downloads: string,
  expectedBytes: number,
  select = selectCompletedManagerDownload
) {
  const native = await waitFor(
    async () =>
      select(
        historyBefore,
        await captureManagerDownloadHistory(context, managerId, downloads, savedName, expectedBytes)
      ),
    `native manager completion of ${savedName}`,
    30_000
  );
  const bytes = await readOwnedDownload(beforeFiles, savedName, downloads, expectedBytes);
  await observer.flush();
  const cdpCount = observer.snapshot() - since;
  assert(cdpCount <= 1, 'One manager action created multiple CDP downloads');
  const cdpItem = cdpCount
    ? await observer.waitForCompletion(since, requestedName, savedName)
    : null;
  if (cdpItem) {
    assert(cdpItem.url === FIRST_MEDIA_URL, 'Manager CDP download URL differs');
    assert.equal(cdpItem.receivedBytes, expectedBytes, 'Manager CDP received byte count differs');
    if (cdpItem.filePath !== null) {
      assert(
        resolve(cdpItem.filePath) === resolve(downloads, savedName),
        'Manager CDP completed outside the owned download path'
      );
    }
  }
  return {
    ...native,
    guid: cdpItem?.guid ?? null,
    requestedName,
    filename: savedName,
    source: summarizeDownloadUrl(FIRST_MEDIA_URL),
    bytes,
    sha256: sha256(bytes),
    browserBytesReceived: cdpItem?.receivedBytes ?? null,
    cdpObservation: cdpItem ? 'completed' : 'absent',
  };
}

function browserFilename(name: string, duplicate: number) {
  if (duplicate === 0) {
    return name;
  }
  const dot = name.lastIndexOf('.');
  return `${name.slice(0, dot)} (${duplicate})${name.slice(dot)}`;
}

export async function observeNoNativeDownload(
  observer: ReturnType<typeof createBrowserDownloadObserver>,
  since: number,
  beforeFiles: Set<string>,
  downloads: string,
  label: string,
  durationMs = 0
) {
  assert(
    Number.isSafeInteger(durationMs) && durationMs >= 0 && durationMs <= 5_000,
    'Native absence observation must be bounded'
  );
  const started = Date.now();
  let samples = 0;
  for (;;) {
    await observer.assertNoneSince(since, label);
    assert.deepEqual(
      (await readdir(downloads)).sort(),
      [...beforeFiles].sort(),
      `${label} left a file in the owned directory`
    );
    samples += 1;
    const remaining = durationMs - (Date.now() - started);
    if (remaining <= 0) {
      break;
    }
    await delay(Math.min(50, remaining));
  }
  return {
    observedMs: Date.now() - started,
    samples,
    boundary:
      'bounded browser events and owned files after held request terminal; not manager callback completion',
  };
}

/** A canceled GM single may have one interrupted native ID, but never a saved result. */
export function assertHeldSingleCancellationState(input: {
  before: ManagerHistory;
  after: ManagerHistory;
  browserBegins: BrowserDownloadBegin[];
  expectedUrl: string;
  expectedNames: string[];
  requireNativeId?: boolean;
  transferEvents: UserscriptLoopbackEvent[];
  beforeFiles: Set<string>;
  files: string[];
}) {
  const {
    before,
    after,
    browserBegins,
    expectedUrl,
    expectedNames,
    requireNativeId,
    transferEvents,
    beforeFiles,
    files,
  } = input;
  assert.equal(before.status, 'observed', 'Held native baseline is unavailable');
  assert.equal(after.status, 'observed', 'Held native inventory is unavailable');
  const seen = new Set(before.items.map(({ id }) => id));
  const created = after.items.filter(({ id }) => !seen.has(id));
  assert(created.length <= 1, 'Held single created multiple native IDs');
  if (requireNativeId) {
    assert.equal(created.length, 1, 'Header-released held single has no native ID');
  }
  assert(
    created.every(
      (item) =>
        item.fixtureUrlMatch &&
        item.managerOwnerMatch === true &&
        item.state === 'interrupted' &&
        (item.filenameEmpty === true
          ? item.interruptReason === 'USER_CANCELED'
          : item.filenameEmpty === false &&
            item.requestedNameMatch &&
            item.ownedPathMatch &&
            (item.interruptReason === null || item.interruptReason === 'USER_CANCELED'))
    ),
    'Held native ID did not end as an owned interrupted download'
  );
  assert(browserBegins.length <= 1, 'Held single created multiple CDP downloads');
  assert(
    browserBegins.length === 0 || created.length === 1,
    'Held CDP start has no owned native ID'
  );
  assert(
    browserBegins.every(
      (item) => item.url === expectedUrl && expectedNames.includes(item.suggestedFilename)
    ),
    'Held CDP start differs from the selected original'
  );
  assert.equal(transferEvents.length, 1, 'Held single created duplicate transfer requests');
  assert.equal(transferEvents[0]?.method, 'GET');
  assert.equal(transferEvents[0]?.result, 'aborted');
  assert.deepEqual(files.sort(), [...beforeFiles].sort(), 'Held single left a native file');
  return {
    nativeIds: created.map(({ id, state, interruptReason, filenameEmpty }) => ({
      id,
      state,
      interruptReason,
      filenameEmpty,
      filenameEvidence: filenameEmpty
        ? 'native filename empty; requested name and path unverified'
        : 'requested name and owned path verified',
    })),
    browserStarts: browserBegins.length,
  };
}

const MANAGER_CONSOLE_BRANCHES = [
  'manager_request_branch',
  'permission_true',
  'permission_false',
  'not_enabled_branch',
  'not_supported_branch',
  'not_permitted_branch',
  'download_failed_branch',
  'not_whitelisted_branch',
  'native_interrupted_branch',
  'native_query_failed_branch',
];
const MANAGER_BACKGROUND_SHA256 =
  '7377109daee3340f6f1f89d06f8099e92583229231b25d0f950653a63fb7dd32';

/** Match only known Tampermonkey 5.5.1 background.js download log shapes. */
export function classifyManagerDownloadConsole(value: unknown) {
  if (typeof value !== 'string' || value.length > 4_096) {
    return null;
  }
  const offset = value.indexOf('downs: ');
  if (offset < 0 || offset > 64) {
    return null;
  }
  const line = value.slice(offset);
  if (/^downs: start(?:\s|$)/u.test(line)) {
    return 'manager_request_branch';
  }
  if (line === 'downs: permission to use downloads -> true') {
    return 'permission_true';
  }
  if (line === 'downs: permission to use downloads -> false') {
    return 'permission_false';
  }
  if (line === 'downs: feature is not enabled') {
    return 'not_enabled_branch';
  }
  if (
    /^downs: (?:this download mode is not supported|invalid transferable|can't get URL from transferable)$/u.test(
      line
    )
  ) {
    return 'not_supported_branch';
  }
  if (line === 'downs: download permission is missing') {
    return 'not_permitted_branch';
  }
  if (line === 'downs: download failed') {
    return 'download_failed_branch';
  }
  if (/^downs: "[^\n]+" is not whitelisted$/u.test(line)) {
    return 'not_whitelisted_branch';
  }
  if (/^downs: download of .+ \(.+\) failed(?:\s.*)?$/u.test(line)) {
    return 'native_interrupted_branch';
  }
  if (/^downs: unable to query download ID(?:\s.*)?$/u.test(line)) {
    return 'native_query_failed_branch';
  }
  return null;
}

/** Passive, bounded observation of the one admitted manager's service worker. */
export function watchManagerDownloadConsole(context: BrowserContext, managerId: string) {
  assert(/^[a-p]{32}$/u.test(managerId), 'Invalid manager extension ID');
  const expectedUrl = `chrome-extension://${managerId}/background.js`;
  const listeners = new Map<
    Worker,
    { onConsole: (message: ConsoleMessage) => void; onClose: () => void }
  >();
  const counts: Record<string, number> = Object.fromEntries(
    MANAGER_CONSOLE_BRANCHES.map((branch) => [branch, 0])
  );
  let attachments = 0;
  let attachmentOverflow = false;
  let inspectedMessages = 0;
  let messageOverflow = false;
  let recognizedEvents = 0;
  let eventOverflow = false;
  let consoleUnavailable = false;
  let disposed = false;
  const attach = (worker: Worker) => {
    if (disposed || listeners.has(worker)) {
      return;
    }
    try {
      if (worker.url() !== expectedUrl) {
        return;
      }
    } catch {
      consoleUnavailable = true;
      return;
    }
    if (attachments >= 8) {
      attachmentOverflow = true;
      return;
    }
    const onConsole = (message: ConsoleMessage) => {
      if (disposed) {
        return;
      }
      if (inspectedMessages >= 256) {
        messageOverflow = true;
        return;
      }
      inspectedMessages++;
      let value: string;
      try {
        value = message.text();
      } catch {
        consoleUnavailable = true;
        return;
      }
      const branch = classifyManagerDownloadConsole(value);
      if (!branch) {
        return;
      }
      if (recognizedEvents >= 16) {
        eventOverflow = true;
        return;
      }
      counts[branch] = (counts[branch] ?? 0) + 1;
      recognizedEvents++;
    };
    const onClose = () => {
      worker.off('console', onConsole);
      worker.off('close', onClose);
      listeners.delete(worker);
    };
    try {
      worker.on('console', onConsole);
      worker.on('close', onClose);
    } catch {
      worker.off('console', onConsole);
      worker.off('close', onClose);
      consoleUnavailable = true;
      return;
    }
    listeners.set(worker, { onConsole, onClose });
    attachments++;
  };
  context.on('serviceworker', attach);
  try {
    for (const worker of context.serviceWorkers()) {
      attach(worker);
    }
  } catch {
    consoleUnavailable = true;
  }
  const mark = () => ({ counts: { ...counts }, attachments, recognizedEvents });
  return {
    mark,
    snapshotSince(before: ReturnType<typeof mark>) {
      const branches = Object.fromEntries(
        MANAGER_CONSOLE_BRANCHES.map((branch) => [
          branch,
          (counts[branch] ?? 0) - (before.counts[branch] ?? 0),
        ])
      );
      const matched = recognizedEvents - before.recognizedEvents;
      return {
        status: matched > 0 ? 'known-branch-observed' : 'inconclusive',
        availability: consoleUnavailable
          ? 'unavailable'
          : before.attachments > 0
            ? 'attached-before-click'
            : attachments > 0
              ? 'attached-after-click'
              : 'no-worker-observed',
        branchCounts: branches,
        matchedEvents: matched,
        workersAttachedBeforeClick: before.attachments,
        workersAttachedAfterClick: attachments,
        attachmentOverflow,
        messageOverflow,
        eventOverflow,
        consoleUnavailable,
      };
    },
    dispose() {
      disposed = true;
      context.off('serviceworker', attach);
      for (const [worker, { onConsole, onClose }] of listeners) {
        worker.off('console', onConsole);
        worker.off('close', onClose);
      }
      listeners.clear();
    },
  };
}

async function runFixture(
  context: BrowserContext,
  observer: ReturnType<typeof createBrowserDownloadObserver>,
  root: string,
  output: string,
  downloads: string,
  images: Buffer[],
  loopback: UserscriptLoopback,
  managerId: string,
  managerVersion: string,
  profile: string,
  sourceSha256: string,
  attachmentFilenameProbe = false
) {
  const imageAt = (index: number): Buffer => {
    const bytes = images[index];
    assert(bytes, `Missing fixture image ${index}`);
    return bytes;
  };
  const html = await readFile(join(root, 'test/e2e/fixtures/installed-gallery-page.html'), 'utf8');
  const noDomHtml = await readFile(
    join(root, 'test/e2e/fixtures/installed-unavailable-sequence-page.html'),
    'utf8'
  );
  const settingsPageUrl = `${FIXTURE_URL}?xeg-settings-readback=1`;
  const apiPageUrl = `${FIXTURE_URL}?xeg-api-admission=1`;
  const filenamePageUrl = `${FIXTURE_URL}?xeg-attachment-filename=1`;
  const filenameMarker = MEDIA_COHORTS.normal[0];
  assert(filenameMarker);
  const filenameHtml = attachmentFilenameUserscriptHtml(filenameMarker);
  const compactHtml = (
    imageCount: 1 | 3
  ) => `<!doctype html><html lang="en"><head><meta charset="UTF-8"></head><body>
    <article data-phase="normal" data-testid="tweet">
      <span>Test User</span><span>@testuser</span>
      <a href="/testuser/status/${TWEET_ID}"><time datetime="2026-06-25T10:00:00.000Z">Jun 25, 2026</time></a>
      ${MEDIA_COHORTS.normal
        .slice(0, imageCount)
        .map(
          (marker, index) =>
            `<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/${marker}.jpg?format=jpg&amp;name=large" alt="Fixture image ${index + 1}" width="320" height="180" tabindex="0"></div>`
        )
        .join('')}
    </article></body></html>`;
  const settingsHtml = compactHtml(1);
  const apiHtml = compactHtml(3);
  const managerDenialHtml = apiHtml.replace(
    '</article>',
    '<button type="button" data-testid="native-action" onclick="this.dataset.clicks=String(Number(this.dataset.clicks||0)+1)">Host action</button></article>'
  );
  const routeRecords: FixtureRouteRecord[] = [];
  const result: FixtureResult = {
    status: 'failed',
    downloads: [],
    routes: routeRecords,
    routeFailures: [],
    routeFailureOverflow: 0,
    transportReceipts: {},
    cases: {},
    cleanup: {},
  };
  let phase = 'normal';
  let apiMode: 'healthy' | 'capacity' | 'redirect-allowed' | 'redirect-blocked' | null = null;
  let managerConsole: ReturnType<typeof watchManagerDownloadConsole> | undefined;
  let heldDebuggerSession: CDPSession | undefined;
  let heldPauseGuard: ReturnType<typeof createPreArmPauseGuard> | undefined;
  let heldFrameTrace: InstalledUserscriptFrameTrace | undefined;
  let heldTraceStopped = false;
  let heldSingleBrowserStarts: number | undefined;
  const mediaNetwork = watchFixtureMediaNetwork(context);
  const routeFixture = async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'chrome-extension:') {
      await route.continue();
      return;
    }
    if (
      url.hostname === 'mobile.x.com' &&
      route.request().isNavigationRequest() &&
      url.href === MOBILE_MANAGER_DENIAL_URL
    ) {
      await route.fulfill({ status: 200, contentType: 'text/html', body: managerDenialHtml });
      return;
    }
    if (url.hostname === 'x.com' && route.request().isNavigationRequest()) {
      const noDom = url.href === `${FIXTURE_URL}?xeg-no-dom=1`;
      const settingsReadback = url.href === settingsPageUrl;
      const apiAdmission = url.href === apiPageUrl;
      const filenameAdmission = url.href === filenamePageUrl;
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: filenameAdmission
          ? filenameHtml
          : noDom
            ? noDomHtml
            : settingsReadback
              ? settingsHtml
              : apiAdmission
                ? apiHtml
                : html,
      });
      return;
    }
    if (['x.com', 'mobile.x.com'].includes(url.hostname) && url.pathname === '/favicon.ico') {
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (
      (url.hostname === 'pbs.twimg.com' && url.pathname === '/xeg-metadata-allowed.json') ||
      (url.hostname === 'x.com' && url.pathname === '/xeg-metadata-blocked.json')
    ) {
      await route.continue();
      return;
    }
    if (
      url.hostname === 'pbs.twimg.com' &&
      url.pathname === '/media/xeg-owned-redirect-final.jpg'
    ) {
      await route.continue();
      return;
    }
    if (apiMode === 'capacity' && isUnavailablePreviewFixtureUrl(url.href)) {
      assert.equal(
        route.request().method(),
        'GET',
        'Unavailable preview used an unexpected method'
      );
      assert.equal(
        route.request().resourceType(),
        'image',
        'Unavailable preview used an unexpected resource type'
      );
      await route.fulfill({ status: 200, contentType: 'image/jpeg', body: imageAt(0) });
      return;
    }
    if (url.hostname === 'pbs.twimg.com') {
      if (isPublicAvatarFixtureUrl(url.href)) {
        await route.fulfill({ status: 200, contentType: 'image/jpeg', body: imageAt(0) });
        return;
      }
      const cohort = Object.entries(MEDIA_COHORTS).find(([, markers]) =>
        markers.some((marker) => url.pathname.includes(marker))
      );
      assert(cohort, 'Unknown media fixture request');
      const [mediaPhase, markers] = cohort;
      const index = markers.findIndex((marker) => url.pathname.includes(marker));
      const marker = markers[index];
      assert(marker, 'Missing media marker');
      const isPreview = route.request().resourceType() === 'image';
      const allowedNames =
        isPreview && (apiMode === 'healthy' || apiMode === 'redirect-allowed')
          ? ['large', 'orig']
          : [isPreview ? 'large' : 'orig'];
      assert(
        allowedNames.some(
          (name) => url.href === `https://pbs.twimg.com/media/${marker}.jpg?format=jpg&name=${name}`
        ),
        'Fixture media URL differs from its declared purpose'
      );
      // The 56-route baseline plus three mobile previews and up to two three-item renders
      // can exceed 64; keep this cap aligned with fixtureLimits.maxRoutedImageRequests.
      assert(routeRecords.length < 80, 'Fixture exceeded its routed request limit');
      const record: FixtureRouteRecord = {
        phase,
        mediaPhase,
        index,
        resourceType: route.request().resourceType(),
        method: route.request().method(),
      };
      routeRecords.push(record);
      if (!isPreview) {
        assert.equal(route.request().method(), 'GET', 'Fixture download used an unexpected method');
        record.result = 'loopback';
        await route.continue();
        return;
      }
      if (mediaPhase === phase && (phase === 'failure' || (phase === 'partial' && index === 1))) {
        record.result = 'http-503';
        await route.fulfill({
          status: 503,
          contentType: 'text/plain',
          body: 'fixture unavailable',
        });
        return;
      }
      record.result ??= 'image';
      await route.fulfill({ status: 200, contentType: 'image/jpeg', body: imageAt(index) });
      return;
    }
    if (url.hostname === 'x.com' && url.pathname.endsWith('/TweetResultByRestId')) {
      if (apiMode) {
        await route.continue();
        return;
      }
      await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.abort('blockedbyclient');
  };
  const handler = async (route: Route) => {
    try {
      await routeFixture(route);
    } catch (error) {
      const url = new URL(route.request().url());
      if (result.routeFailures.length < 8) {
        result.routeFailures.push({
          phase,
          error: safeRouteError(error),
          request: {
            host: ['x.com', 'mobile.x.com', 'pbs.twimg.com'].includes(url.hostname)
              ? url.hostname
              : 'other',
            pathKind:
              url.pathname === PUBLIC_AVATAR_PATH
                ? 'fixture-avatar'
                : url.pathname.startsWith('/media/')
                  ? 'media'
                  : 'other',
            resourceType: route.request().resourceType(),
          },
        });
      } else {
        result.routeFailureOverflow += 1;
      }
      await route.abort('blockedbyclient').catch(() => {});
    }
  };
  await context.route('**/*', handler);
  const page = await context.newPage();
  const readFreshVideoClickMode = async () => {
    const readbackPage = await context.newPage();
    try {
      await readbackPage.goto(settingsPageUrl, { waitUntil: 'domcontentloaded' });
      await readbackPage.locator('html[data-xeg-gallery-ready="true"]').waitFor({
        state: 'attached',
        timeout: 15_000,
      });
      await readbackPage
        .locator('[data-phase="normal"] [data-testid="tweetPhoto"] img')
        .first()
        .click();
      const readbackGallery = readbackPage.locator('[data-xeg-gallery-container]');
      await readbackGallery.waitFor({ state: 'visible' });
      await readbackGallery.locator('#settings-button').click();
      const select = readbackGallery.locator('#settings-video-click-select');
      await select.waitFor({ state: 'visible' });
      return select.inputValue();
    } finally {
      await readbackPage.close();
    }
  };
  try {
    if (attachmentFilenameProbe) {
      await page.goto(filenamePageUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({ state: 'attached' });
      const trigger = page.locator('#filename-userscript-photo');
      await trigger.scrollIntoViewIfNeeded();
      const hit = await trigger.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return (
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) ===
          element
        );
      });
      assert(hit, 'Userscript filename target was not hit-tested');
      await trigger.click();
      const gallery = page.locator('[data-xeg-gallery-container]');
      await gallery.waitFor({ state: 'visible' });
      assert.equal(
        await gallery.locator('#xeg-toolbar-counter').getAttribute('data-position'),
        '1'
      );
      const requestedName = filename(1);
      const beforeFiles = new Set(await readdir(downloads));
      const beforeDownloads = observer.snapshot();
      const historyBefore = await captureManagerDownloadHistory(
        context,
        managerId,
        downloads,
        requestedName,
        imageAt(0).length
      );
      assert.equal(historyBefore.status, 'observed');
      const transportStart = loopback.mark();
      await gallery
        .locator('[data-gallery-element="toolbar"] button[aria-label="Download"]')
        .click();
      const saved = await waitForManagerDownload(
        context,
        managerId,
        observer,
        beforeDownloads,
        beforeFiles,
        historyBefore,
        requestedName,
        requestedName,
        downloads,
        imageAt(0).length
      );
      assert(saved.bytes.equals(imageAt(0)));
      const transport = await waitFor(
        () => loopback.findSince(transportStart, 'normal', 0, 'served'),
        'userscript owner-local filename original'
      );
      assert.equal(transport.sha256, sha256(imageAt(0)));
      const artifact = 'userscript-attachment-photo-2.jpg';
      await writeFile(join(output, artifact), saved.bytes, { flag: 'wx' });
      result.downloads.push({ kind: 'owner-local-photo-2', ...saved, bytes: saved.bytes.length });
      result.cases.attachmentFilename = {
        status: 'passed',
        requestedName,
        nativeName: saved.filename,
        artifact,
        bytes: saved.bytes.length,
        sha256: saved.sha256,
        nativeId: saved.nativeId,
        transport,
      };
      result.status = 'passed';
      return result;
    }
    await page.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });
    const trigger = page.locator('[data-phase="normal"] [data-testid="tweetPhoto"] img').first();
    await trigger.click();
    const gallery = page.locator('[data-xeg-gallery-container]');
    await gallery.waitFor({ state: 'visible' });
    const current = gallery.locator(
      '[data-gallery-element="toolbar"] button[aria-label="Download"]'
    );
    const all = gallery.locator(
      '[data-gallery-element="toolbar"] button[aria-label="Download 3 shown files as ZIP"]'
    );
    const expectedEntries = fixtureZipEntries(images);
    const showPhase = async (nextPhase: string) => {
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
      loopback.setPhase(nextPhase);
      phase = nextPhase;
      await page.locator('main').evaluate((main, selected) => {
        main.dataset.fixturePhase = selected;
      }, nextPhase);
      const nextTrigger = page
        .locator(`[data-phase="${nextPhase}"] [data-testid="tweetPhoto"] img`)
        .first();
      await nextTrigger.click();
      await gallery.waitFor({ state: 'visible' });
      return nextTrigger;
    };
    assert.equal(observer.snapshot(), 0, 'Task profile has prior native downloads');
    assert.deepEqual(await readdir(downloads), [], 'Task download directory is not empty');
    assertOwned(root, profile);
    assert.equal(managerVersion, '5.5.1', 'Unknown manager download log version');
    assert.equal(
      sha256(await readFile(join(root, 'test-tools/userscript-manager/background.js'))),
      MANAGER_BACKGROUND_SHA256,
      'Manager download log source changed'
    );
    assert.equal(
      sha256(await readFile(join(root, 'dist/xcom-enhanced-gallery.user.js'))),
      sourceSha256,
      'Userscript source changed before manager console observation'
    );
    managerConsole = watchManagerDownloadConsole(context, managerId);
    for (let repetition = 0; repetition < 2; repetition++) {
      const singleSince = observer.snapshot();
      const singleBefore = new Set(await readdir(downloads));
      const savedSingleName = browserFilename(filename(0), repetition);
      const historyBefore = await captureManagerDownloadHistory(
        context,
        managerId,
        downloads,
        savedSingleName,
        imageAt(0).length
      );
      assert.equal(historyBefore.status, 'observed', 'Native download baseline is unavailable');
      const consoleBefore = repetition === 0 ? managerConsole.mark() : null;
      const singleTransportStart = loopback.mark();
      let single: Awaited<ReturnType<typeof waitForManagerDownload>>;
      try {
        await current.click();
        single = await waitForManagerDownload(
          context,
          managerId,
          observer,
          singleSince,
          singleBefore,
          historyBefore,
          filename(0),
          savedSingleName,
          downloads,
          imageAt(0).length
        );
      } catch (error) {
        if (repetition === 0) {
          assert(consoleBefore);
          const managerConsoleClick = managerConsole.snapshotSince(consoleBefore);
          result.firstCurrentDownload = {
            fixture: await inspectFirstCurrentDownload(page).catch((captureError) => ({
              errorType: captureError instanceof Error ? captureError.name : typeof captureError,
            })),
            managerDownloadsPermission: await captureManagerDownloadsPermission(context, managerId),
            managerConsole: managerConsoleClick,
            managerDownloadHistory: firstCurrentManagerDownloadHistory(
              historyBefore,
              await captureManagerDownloadHistory(
                context,
                managerId,
                downloads,
                savedSingleName,
                imageAt(0).length
              )
            ),
          };
        }
        throw error;
      }
      const singleTransport = await waitFor(
        () => loopback.findSince(singleTransportStart, 'normal', 0, 'served'),
        'first media HTTPS loopback response'
      );
      assert.equal(singleTransport.sha256, sha256(imageAt(0)));
      assert(single.bytes.equals(imageAt(0)), 'Single saved bytes differ');
      result.downloads.push({ kind: 'single', repetition, ...single, bytes: single.bytes.length });
      await waitFor(
        async () => ((await current.isEnabled()) ? true : undefined),
        'single control ready'
      );
      const zipSince = observer.snapshot();
      const zipBefore = new Set(await readdir(downloads));
      const zipTransportStart = loopback.mark();
      await all.click();
      const zipName = FIXTURE_ZIP_NAME;
      const zip = await waitForDownload(
        observer,
        zipSince,
        zipBefore,
        zipName,
        browserFilename(zipName, repetition),
        downloads,
        expectedStoredZipBytes(expectedEntries)
      );
      const verified = verifyStoredZip(zip.bytes, expectedEntries);
      if (repetition === 0) {
        const firstResponses = [];
        for (const index of [0, 1, 2]) {
          const transport = await waitFor(
            () => loopback.findSince(zipTransportStart, 'normal', index, 'served'),
            `first ZIP media ${index} HTTPS loopback response`
          );
          assert.equal(transport.sha256, sha256(imageAt(index)));
          firstResponses.push({ ...transport });
        }
        result.transportReceipts.normalZip = { firstResponses };
      } else {
        const normalZip = result.transportReceipts.normalZip;
        assert(normalZip);
        assert.equal(
          normalZip.firstResponses.length,
          3,
          'Repeated ZIP has no verified first ZIP transport provenance'
        );
        normalZip.repeated = {
          source: 'same-page-first-zip-verified-media-cache-or-refetch',
          additionalTransferResponses: loopback
            .snapshot()
            .events.slice(zipTransportStart)
            .filter(
              (event) =>
                event.phase === 'normal' &&
                event.purpose === 'transfer' &&
                event.result === 'served'
            ).length,
        };
      }
      result.downloads.push({
        kind: 'zip',
        repetition,
        ...zip,
        bytes: zip.bytes.length,
        entryOrder: verified.entryOrder,
        included: verified.entries.length,
        omitted: 0,
      });
      await waitFor(async () => ((await all.isEnabled()) ? true : undefined), 'ZIP control ready');
    }
    result.cases.repeated = 'passed';
    assert(result.downloads.length <= MAX_DOWNLOADS, 'Fixture created too many downloads');

    await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
    await gallery.waitFor({ state: 'detached' });
    await trigger.click();
    await gallery.waitFor({ state: 'visible' });
    result.cases.closeReopen = 'passed';

    await showPhase('failure');
    const failureSince = observer.snapshot();
    const failureBefore = new Set(await readdir(downloads));
    const failureTransportStart = loopback.mark();
    await all.click();
    const failedTransport = await waitFor(
      () => loopback.findSince(failureTransportStart, 'failure', 0, 'http-503'),
      'post-click HTTPS loopback transport failure'
    );
    result.transportReceipts.networkFailure = { ...failedTransport };
    await waitFor(async () => ((await all.isEnabled()) ? true : undefined), 'failed control ready');
    await observeNoNativeDownload(
      observer,
      failureSince,
      failureBefore,
      downloads,
      'Transport failure'
    );
    result.cases.networkFailure = 'passed';

    await showPhase('partial');
    const partialSince = observer.snapshot();
    const partialBefore = new Set(await readdir(downloads));
    const partialTransportStart = loopback.mark();
    await all.click();
    const includedEntries = expectedEntries.filter((_, index) => index !== 1);
    const partialName = FIXTURE_ZIP_NAME;
    const partial = await waitForDownload(
      observer,
      partialSince,
      partialBefore,
      partialName,
      browserFilename(partialName, 2),
      downloads,
      expectedStoredZipBytes(includedEntries)
    );
    const partialZip = verifyStoredZip(partial.bytes, includedEntries);
    result.downloads.push({
      kind: 'partial-zip',
      ...partial,
      bytes: partial.bytes.length,
      entryOrder: partialZip.entryOrder,
      included: partialZip.entries.length,
      omitted: expectedEntries.length - partialZip.entries.length,
      countSource: 'verified-zip-inventory-vs-expected-fixture',
    });
    const partialFailedTransport = await waitFor(
      () => loopback.findSince(partialTransportStart, 'partial', 1, 'http-503'),
      'post-click partial ZIP HTTPS loopback failure'
    );
    for (const index of [0, 2]) {
      const transport = await waitFor(
        () => loopback.findSince(partialTransportStart, 'partial', index, 'served'),
        `partial ZIP media ${index} HTTPS loopback response`
      );
      assert.equal(transport.sha256, sha256(imageAt(index)));
    }
    result.transportReceipts.partialZip = { ...partialFailedTransport };
    result.cases.partialZip = 'passed';
    await waitFor(
      async () => ((await all.isEnabled()) ? true : undefined),
      'partial ZIP control ready'
    );

    const heldTrigger = await showPhase('held');
    loopback.armHeld();
    const heldSince = observer.snapshot();
    const heldBefore = new Set(await readdir(downloads));
    const heldTransportStart = loopback.mark();
    await all.click();
    await waitFor(
      () => loopback.findSince(heldTransportStart, 'held', 0, 'started'),
      'held HTTPS loopback request'
    );
    await page.keyboard.press('Escape');
    await gallery.waitFor({ state: 'detached' });
    const heldTerminal = await waitFor(
      () => loopback.findSince(heldTransportStart, 'held', 0, 'aborted'),
      'held HTTPS loopback response closure'
    );
    assert.equal(loopback.activeCount(), 0, 'Held response remains active after cancellation');
    // cleanupGallery() resets the busy signal synchronously. A detached gallery
    // and enabled toolbar cannot prove that an old manager callback has settled.
    // Keep this document alive after the exact held request reaches a terminal
    // state and inspect browser events and owned files during the bounded interval.
    await heldTrigger.click();
    await gallery.waitFor({ state: 'visible' });
    await waitFor(
      async () => ((await all.isEnabled()) ? true : undefined),
      'same-document toolbar ready after cancellation'
    );
    result.cases.lateAbsence = await observeNoNativeDownload(
      observer,
      heldSince,
      heldBefore,
      downloads,
      'Pre-dispatch cancellation',
      2_000
    );
    result.cases.preDispatchCancellation = 'passed';
    result.cases.delayedSettlement = {
      status: 'bounded-no-native-save',
      transport: { ...heldTerminal },
    };

    // The ZIP case above cancels before GM.download. Exercise an already
    // dispatched, abortable single on the same owned held transport.
    const heldOriginalUrl = `https://pbs.twimg.com/media/${MEDIA_COHORTS.held[0]}.jpg?format=jpg&name=orig`;
    const heldSavedName = browserFilename(filename(0), 2);
    const heldNativeBefore = await captureManagerDownloadHistory(
      context,
      managerId,
      downloads,
      heldSavedName,
      imageAt(0).length,
      heldOriginalUrl,
      true
    );
    assert.equal(heldNativeBefore.status, 'observed', 'Held native baseline is unavailable');
    assert.equal(heldNativeBefore.items.length, 0, 'Pre-dispatch ZIP created a held native ID');
    const installedSource = await readFile(
      join(root, 'dist/xcom-enhanced-gallery.user.js'),
      'utf8'
    );
    assert.equal(
      sha256(installedSource),
      sourceSha256,
      'Installed source changed before held trace'
    );
    heldDebuggerSession = await context.newCDPSession(page);
    const parsedScripts: Array<{ scriptId: string; url: string }> = [];
    let parsedOverflow = false;
    heldDebuggerSession.on('Debugger.scriptParsed', (item: { scriptId: string; url: string }) => {
      if (parsedScripts.length < 256) {
        parsedScripts.push(item);
      } else {
        parsedOverflow = true;
      }
    });
    heldPauseGuard = createPreArmPauseGuard(heldDebuggerSession);
    heldPauseGuard.start();
    await heldDebuggerSession.send('Runtime.enable');
    await heldDebuggerSession.send('Debugger.enable');
    assert(!parsedOverflow, 'Held installed script lookup exceeded its bound');
    let heldScript:
      | {
          scriptId: string;
          filenameLine: number;
          gmCallLine: number;
          gmCallerLines: { modern: number; legacy: number } | null;
          productBody: ReturnType<typeof bindInstalledUserscriptSource>;
        }
      | undefined;
    for (const candidate of parsedScripts) {
      const response: { scriptSource?: string } | null = await heldDebuggerSession
        .send('Debugger.getScriptSource', { scriptId: candidate.scriptId })
        .catch(() => null);
      const text: string | undefined = response?.scriptSource;
      if (!text || text.length > 5_000_000 || !text.includes('function downloadSingleFile(')) {
        continue;
      }
      const location = resolveFilenameCaptureLine(text);
      const gmCallLine = resolveUserscriptGMCallLine(text);
      assert(gmCallLine !== null, 'Held installed GM return site is missing');
      assert(text.includes('function downloadViaGM('), 'Held GM adapter shape changed');
      assert(!heldScript, 'Multiple installed XCOM download scripts in held page');
      heldScript = {
        scriptId: candidate.scriptId,
        filenameLine: location.lineNumber,
        gmCallLine,
        gmCallerLines: resolveUserscriptGMCallerLines(text),
        productBody: bindInstalledUserscriptSource(installedSource, text),
      };
    }
    assert(heldScript, 'Held page lacks the exact installed XCOM download script');
    heldPauseGuard.assertClean();
    heldFrameTrace = createInstalledUserscriptFrameTrace({
      session: heldDebuggerSession,
      scriptId: heldScript.scriptId,
      filenameLine: heldScript.filenameLine,
      gmCallLine: heldScript.gmCallLine,
      gmCallKind: 'shared',
      gmCallerLines: heldScript.gmCallerLines,
      target: { kind: 'held-fixture', originalUrl: heldOriginalUrl },
    });
    await heldFrameTrace.arm();
    await heldPauseGuard.handoff();
    const heldSingleSince = observer.snapshot();
    const heldSingleBefore = new Set(await readdir(downloads));
    const heldSingleTransportStart = loopback.mark();
    const heldManagerConsoleStart = managerConsole.mark();
    loopback.armHeld();
    await current.click();
    const heldMedia = await heldFrameTrace.waitForMedia();
    const heldCall = await heldFrameTrace.waitForGmCall();
    assert.equal(heldMedia.generatedFilename, filename(0));
    assert.equal(heldCall.apiName, 'GM.download', 'Held single used an unexpected manager API');
    assert.equal(heldCall.args.url, heldOriginalUrl);
    assert.equal(heldCall.args.name, heldMedia.generatedFilename);
    assert.equal(heldCall.abortType, 'function', 'GM.download returned no abort handle');
    await waitFor(
      () => loopback.findSince(heldSingleTransportStart, 'held', 0, 'started'),
      'dispatched held single HTTPS GET'
    );
    const heldTraceStop = await heldFrameTrace.stop();
    heldTraceStopped = heldTraceStop.removed && heldTraceStop.debuggerDisabled;
    assert(heldTraceStopped, 'Held call-frame trace remained installed');
    const heldTrace = heldFrameTrace.snapshot();
    assert.equal(heldTrace.pauseCount, 2, 'Held click had unexpected debugger pauses');
    assert.equal(heldTrace.captureJobs, 2, 'Held click did not capture exactly one GM call');
    await heldDebuggerSession.detach();
    heldDebuggerSession = undefined;
    const heldCase: Record<string, unknown> = {
      status: 'observing',
      originalUrl: heldOriginalUrl,
      installedBodySha256: heldScript.productBody.bodySha256,
      gmCall: heldCall,
      trace: heldTrace,
      diagnosticsRemovedBeforeEscape: heldTraceStopped,
    };
    result.cases.inFlightSingleCancellation = heldCase;
    const heldSingleNative = () =>
      captureManagerDownloadHistory(
        context,
        managerId,
        downloads,
        heldSavedName,
        imageAt(0).length,
        heldOriginalUrl,
        true
      );
    await page.keyboard.press('Escape');
    await gallery.waitFor({ state: 'detached' });
    heldCase.galleryDetachedBeforeHeaders = true;
    const preHeaderNative: Array<{
      elapsedMs: number;
      status: string;
      items: ManagerHistoryItem[];
    }> = [];
    heldCase.preHeaderNative = preHeaderNative;
    const preHeaderStart = Date.now();
    for (let sample = 0; sample < 2; sample += 1) {
      if (sample) {
        await delay(250);
      }
      const inventory = await heldSingleNative();
      preHeaderNative.push({
        elapsedMs: Date.now() - preHeaderStart,
        status: inventory.status,
        items: inventory.items,
      });
      assert.equal(inventory.status, 'observed', 'Pre-header manager inventory is unavailable');
    }
    heldCase.headerRelease = loopback.releaseHeldHeaders();
    const heldSingleTerminal = await waitFor(
      () => loopback.findSince(heldSingleTransportStart, 'held', 0, 'aborted'),
      'dispatched held single HTTPS GET abortion'
    );
    assert.equal(heldSingleTerminal.bytes, 1, 'Held GET aborted before its released body byte');
    heldCase.transport = { ...heldSingleTerminal };
    assert.equal(loopback.activeCount(), 0, 'Canceled held single retains an active response');
    assert(
      !page.isClosed() && context.browser()?.isConnected(),
      'Browser closed during cancellation'
    );
    const heldSingleEvents = () =>
      loopback
        .snapshot()
        .events.slice(heldSingleTransportStart)
        .filter(
          (event) =>
            event.phase === 'held' &&
            event.cohort === 'held' &&
            event.index === 0 &&
            event.purpose === 'transfer'
        );
    const terminalNativeSnapshots: Array<{
      elapsedMs: number;
      status: string;
      items: ManagerHistoryItem[];
    }> = [];
    heldCase.terminalNativeSnapshots = terminalNativeSnapshots;
    const terminalNativeStart = Date.now();
    const captureTerminalNative = async () => {
      const inventory = await heldSingleNative();
      if (terminalNativeSnapshots.length === 8) {
        terminalNativeSnapshots.shift();
      }
      terminalNativeSnapshots.push({
        elapsedMs: Date.now() - terminalNativeStart,
        status: inventory.status,
        items: inventory.items,
      });
      return inventory;
    };
    // A manager may briefly expose an in-progress ID and a .crdownload after
    // the socket closes. Wait for terminal cleanup before the absence window.
    const initialHeldState = await waitFor(
      async () => {
        const inventory = await captureTerminalNative();
        assert.equal(inventory.status, 'observed', 'Held native inventory is unavailable');
        const seen = new Set(heldNativeBefore.items.map(({ id }) => id));
        const created = inventory.items.filter(({ id }) => !seen.has(id));
        assert(created.length <= 1, 'Held single created multiple native IDs');
        const browserBegins = observer.beginsSince(heldSingleSince);
        assert(browserBegins.length <= 1, 'Held single created multiple CDP downloads');
        assert(
          browserBegins.every(
            (item) =>
              item.url === heldOriginalUrl &&
              [filename(0), heldSavedName].includes(item.suggestedFilename)
          ),
          'Held CDP start differs from the selected original'
        );
        const files = await readdir(downloads);
        const addedFiles = files.filter((name) => !heldSingleBefore.has(name));
        assert(
          addedFiles.every((name) => name.endsWith('.crdownload')),
          'Held single left a complete native file'
        );
        if (created[0]?.state === 'in_progress' || created.length === 0 || addedFiles.length) {
          return undefined;
        }
        return assertHeldSingleCancellationState({
          before: heldNativeBefore,
          after: inventory,
          browserBegins,
          expectedUrl: heldOriginalUrl,
          expectedNames: [filename(0), heldSavedName],
          requireNativeId: true,
          transferEvents: heldSingleEvents(),
          beforeFiles: heldSingleBefore,
          files,
        });
      },
      'held native terminal state and temporary file cleanup',
      15_000
    );
    const initialConsole = managerConsole.snapshotSince(heldManagerConsoleStart);
    const initialDispatches = initialConsole.branchCounts.manager_request_branch ?? -1;
    assert(initialDispatches >= 0 && initialDispatches <= 1);
    const absenceStart = Date.now();
    let absenceSamples = 0;
    while (Date.now() - absenceStart < 2_000) {
      const state = assertHeldSingleCancellationState({
        before: heldNativeBefore,
        after: await captureTerminalNative(),
        browserBegins: observer.beginsSince(heldSingleSince),
        expectedUrl: heldOriginalUrl,
        expectedNames: [filename(0), heldSavedName],
        requireNativeId: true,
        transferEvents: heldSingleEvents(),
        beforeFiles: heldSingleBefore,
        files: await readdir(downloads),
      });
      assert.deepEqual(state.nativeIds, initialHeldState.nativeIds, 'Late held native ID appeared');
      assert.equal(
        state.browserStarts,
        initialHeldState.browserStarts,
        'Late CDP download appeared'
      );
      assert.equal(
        managerConsole.snapshotSince(heldManagerConsoleStart).branchCounts.manager_request_branch,
        initialDispatches,
        'Late manager download dispatch appeared'
      );
      assert(
        !page.isClosed() && context.browser()?.isConnected(),
        'Browser closed during held absence'
      );
      absenceSamples += 1;
      await delay(100);
    }
    assert.deepEqual((await readdir(downloads)).sort(), [...heldSingleBefore].sort());
    heldSingleBrowserStarts = initialHeldState.browserStarts;
    result.cases.inFlightSingleCancellation = {
      ...heldCase,
      status: 'passed',
      nativeIds: initialHeldState.nativeIds,
      browserStarts: initialHeldState.browserStarts,
      managerDispatches: initialDispatches,
      observedMs: Date.now() - absenceStart,
      samples: absenceSamples,
    };

    await heldTrigger.click();
    await gallery.waitFor({ state: 'visible' });
    loopback.setPhase('normal');
    phase = 'normal';
    await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
    await gallery.waitFor({ state: 'detached' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await trigger.click();
    await gallery.waitFor({ state: 'visible' });
    const recoverySince = observer.snapshot();
    const recoveryBefore = new Set(await readdir(downloads));
    const recoveryName = browserFilename(filename(0), 2);
    const recoveryHistoryBefore = await captureManagerDownloadHistory(
      context,
      managerId,
      downloads,
      recoveryName,
      imageAt(0).length
    );
    assert.equal(
      recoveryHistoryBefore.status,
      'observed',
      'Recovery native download baseline is unavailable'
    );
    const recoveryTransportStart = loopback.mark();
    await current.click();
    const recovered = await waitForManagerDownload(
      context,
      managerId,
      observer,
      recoverySince,
      recoveryBefore,
      recoveryHistoryBefore,
      filename(0),
      recoveryName,
      downloads,
      imageAt(0).length
    );
    assert(recovered.bytes.equals(imageAt(0)), 'Reload recovery saved bytes differ');
    const recoveredTransport = await waitFor(
      () => loopback.findSince(recoveryTransportStart, 'normal', 0, 'served'),
      'reload recovery HTTPS loopback response'
    );
    assert.equal(recoveredTransport.sha256, sha256(imageAt(0)));
    result.downloads.push({
      kind: 'single-after-reload',
      ...recovered,
      bytes: recovered.bytes.length,
    });
    result.cases.reloadRecovery = 'passed';
    await waitFor(
      async () => ((await current.isEnabled()) ? true : undefined),
      'redirected single control ready'
    );
    loopback.armMediaRedirect();
    const redirectSince = observer.snapshot();
    const redirectBefore = new Set(await readdir(downloads));
    const redirectName = browserFilename(filename(0), 3);
    const redirectHistoryBefore = await captureManagerDownloadHistory(
      context,
      managerId,
      downloads,
      redirectName,
      imageAt(0).length
    );
    assert.equal(redirectHistoryBefore.status, 'observed');
    const redirectTransportStart = loopback.mark();
    await current.click();
    const redirected = await waitForManagerDownload(
      context,
      managerId,
      observer,
      redirectSince,
      redirectBefore,
      redirectHistoryBefore,
      filename(0),
      redirectName,
      downloads,
      imageAt(0).length
    );
    assert.equal(
      redirected.declaredRedirectFinalUrlMatch,
      true,
      'Manager native download did not report the exact allowed redirect destination'
    );
    assert(redirected.bytes.equals(imageAt(0)), 'Redirected native bytes differ');
    const redirectedTransport = loopback.snapshot().events.slice(redirectTransportStart);
    assert.deepEqual(
      redirectedTransport
        .filter((event) => event.result === 'redirect' || event.cohort === 'native-redirect-final')
        .map(({ cohort, result }) => [cohort, result]),
      [
        ['normal', 'redirect'],
        ['native-redirect-final', 'served'],
      ]
    );
    assert.equal(loopback.snapshot().mediaRedirectArmed, false);
    assert.equal(loopback.snapshot().mediaRedirectPending, false);
    result.downloads.push({
      kind: 'single-redirect',
      ...redirected,
      bytes: redirected.bytes.length,
    });
    result.cases.nativeMediaRedirect = { status: 'passed', transport: redirectedTransport };
    await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
    await gallery.waitFor({ state: 'detached' });
    const apiCases: Record<string, unknown> = {};
    for (const mode of ['healthy', 'redirect-allowed', 'redirect-blocked'] as const) {
      apiMode = mode;
      loopback.setApiMode(mode);
      const before = loopback.mark();
      await page.goto(apiPageUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({
        state: 'attached',
        timeout: 15_000,
      });
      await page.locator('[data-phase="normal"] [data-testid="tweetPhoto"] img').nth(1).click();
      await gallery.waitFor({ state: 'visible' });
      const selected = gallery.locator('[data-gallery-element="item"][data-index="1"] img');
      await selected.waitFor({ state: 'visible' });
      const expectedName = mode === 'redirect-blocked' ? 'large' : 'orig';
      const selectedUrl = await waitFor(async () => {
        const source = await selected.getAttribute('src');
        if (!source) {
          return undefined;
        }
        const url = new URL(source);
        return url.searchParams.get('name') === expectedName ? url : undefined;
      }, `${mode} selected metadata image quality`);
      assert.equal(selectedUrl.pathname, `/media/${MEDIA_COHORTS.normal[1]}.jpg`);
      assert.equal(
        selectedUrl.searchParams.get('name'),
        expectedName,
        `${mode} metadata response selected an unexpected image quality`
      );
      const apiEvents = await waitFor(() => {
        const events = loopback
          .snapshot()
          .events.slice(before)
          .filter((event) => event.cohort === 'api');
        const expectedCount = mode.startsWith('redirect-') ? 2 : 1;
        return events.length === expectedCount &&
          events.every((event) => event.result !== 'started')
          ? events
          : undefined;
      }, `${mode} installed GM metadata request`);
      assert.equal(
        apiEvents.length,
        mode.startsWith('redirect-') ? 2 : 1,
        `${mode} made an unexpected number of GM metadata requests`
      );
      if (mode === 'healthy') {
        assert.equal(apiEvents[0]?.result, 'served');
        assert((apiEvents[0]?.bytes ?? 0) > 0 && (apiEvents[0]?.bytes ?? 0) < 2 * 1024 * 1024);
      } else {
        assert.equal(apiEvents[0]?.result, 'redirect');
        assert.equal(apiEvents[0]?.bytes, 0);
        assert.equal(apiEvents[1]?.result, 'served');
        assert.equal(
          apiEvents[1]?.purpose,
          mode === 'redirect-allowed' ? 'allowed-final' : 'blocked-final'
        );
        assert((apiEvents[1]?.bytes ?? 0) > 0 && (apiEvents[1]?.bytes ?? 0) < 2 * 1024 * 1024);
      }
      apiCases[mode] = {
        requests: apiEvents.length,
        transport: apiEvents,
        selectedName: selectedUrl.searchParams.get('name'),
      };
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
    }
    result.cases.metadataAdmission = apiCases;
    apiMode = null;
    loopback.setApiMode(null);
    const managerDenialReceipt: Record<string, unknown> = {
      status: 'failed',
      managerVersion,
      sourceSha256,
      pageOrigin: 'https://mobile.x.com',
      blockedApiOrigin: 'https://x.com',
      rule: 'x.com',
      cleanup: {},
    };
    result.cases.managerDenial = managerDenialReceipt;
    const managerDenialCleanup: Record<string, unknown> = {};
    managerDenialReceipt.cleanup = managerDenialCleanup;
    let securityPage: Page | undefined;
    let originalBlacklist: string[] | undefined;
    let ruleMayHaveBeenAdded = false;
    let managerDenialError: unknown;
    let managerDenialFailed = false;
    const managerDenialCleanupErrors: unknown[] = [];
    const observeSelectedManagerImage = async (expectedName: 'large' | 'orig', label: string) => {
      const selected = gallery.locator('[data-gallery-element="item"][data-index="1"] img');
      await selected.waitFor({ state: 'visible' });
      return waitFor(async () => {
        const observation = await gallery.evaluate((root) => {
          const toolbar = root.querySelector('[data-gallery-element="toolbar"]');
          const counter = toolbar?.querySelector('#xeg-toolbar-counter');
          const item = root.querySelector('[data-gallery-element="item"][data-index="1"]');
          const image = item?.querySelector('img');
          return {
            currentIndex: toolbar?.getAttribute('data-current-index') ?? null,
            focusedIndex: toolbar?.getAttribute('data-focused-index') ?? null,
            counterPosition: counter?.getAttribute('data-position') ?? null,
            counterTotal: counter?.getAttribute('data-total') ?? null,
            counterFocusedIndex: counter?.getAttribute('data-focused-index') ?? null,
            itemIndex: item?.getAttribute('data-index') ?? null,
            mediaLoaded: item?.getAttribute('data-media-loaded') ?? null,
            source: image instanceof HTMLImageElement ? image.currentSrc || image.src : null,
            complete: image instanceof HTMLImageElement && image.complete,
            width: image instanceof HTMLImageElement ? image.naturalWidth : 0,
            height: image instanceof HTMLImageElement ? image.naturalHeight : 0,
          };
        });
        if (
          observation.currentIndex !== '1' ||
          observation.focusedIndex !== '1' ||
          observation.counterPosition !== '2' ||
          observation.counterTotal !== '3' ||
          observation.counterFocusedIndex !== '1' ||
          observation.itemIndex !== '1' ||
          observation.mediaLoaded !== 'true' ||
          !observation.source ||
          !observation.complete ||
          observation.width <= 0 ||
          observation.height <= 0
        ) {
          return undefined;
        }
        const source = new URL(observation.source);
        return source.origin === 'https://pbs.twimg.com' &&
          source.pathname === `/media/${MEDIA_COHORTS.normal[1]}.jpg` &&
          source.searchParams.get('name') === expectedName
          ? observation
          : undefined;
      }, label);
    };
    try {
      securityPage = await context.newPage();
      const initial = await openManagerDomainBlacklist(securityPage, managerId, output);
      originalBlacklist = await managerDomainBlacklistValues(initial.blacklist);
      assert(
        !originalBlacklist.some((rule) => rule === 'x.com'),
        'Task profile already blacklists x.com'
      );
      managerDenialReceipt.beforeRules = originalBlacklist;
      apiMode = 'healthy';
      loopback.setApiMode('healthy');
      const deniedStart = loopback.mark();
      const add = initial.blacklist.getByRole('button', {
        name: `${initial.labels.add}...`,
        exact: true,
      });
      assert.equal(await add.count(), 1, 'Expected one manager blacklist Add button');
      ruleMayHaveBeenAdded = true;
      const promptPromise = securityPage.waitForEvent('dialog', { timeout: 10_000 });
      const addClick = add.click();
      const prompt = await promptPromise;
      assert.equal(prompt.type(), 'prompt', 'Manager blacklist did not ask for a rule');
      assert.equal(prompt.message(), initial.labels.prompt, 'Manager blacklist prompt differs');
      await prompt.accept('x.com');
      await addClick;
      const addedRules = [...originalBlacklist, 'x.com'];
      const added = await waitForManagerDomainBlacklist(
        securityPage,
        managerId,
        output,
        addedRules
      );
      managerDenialReceipt.addedRules = addedRules;

      await page.goto(MOBILE_MANAGER_DENIAL_URL, { waitUntil: 'domcontentloaded' });
      assert.equal(new URL(page.url()).hostname, 'mobile.x.com');
      await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({
        state: 'attached',
        timeout: 15_000,
      });
      const middle = page.locator('[data-phase="normal"] [data-testid="tweetPhoto"] img').nth(1);
      await middle.click();
      await gallery.waitFor({ state: 'visible' });
      const deniedImage = await observeSelectedManagerImage(
        'large',
        'manager-denied decoded DOM image'
      );
      assert.equal(
        await gallery.locator('[data-gallery-element="item"]').count(),
        3,
        'Manager-denied DOM extraction did not retain the three visible photos'
      );
      await delay(1_000);
      const deniedApiEvents = loopback
        .snapshot()
        .events.slice(deniedStart)
        .filter((event) => event.cohort === 'api');
      assert.deepEqual(deniedApiEvents, [], 'Denied manager request reached the physical API');
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
      const nativeAction = page.getByRole('button', { name: 'Host action', exact: true });
      await nativeAction.click();
      assert.equal(await nativeAction.getAttribute('data-clicks'), '1');
      assert.deepEqual(
        loopback
          .snapshot()
          .events.slice(deniedStart)
          .filter((event) => event.cohort === 'api'),
        [],
        'Denied manager request reached the physical API after gallery close'
      );
      managerDenialReceipt.denied = {
        physicalApiRequests: deniedApiEvents.length,
        selectedName: 'large',
        selectedImage: deniedImage,
        visiblePhotoCount: 3,
        nativeHostClicks: 1,
      };
      const selectedRule = added.blacklist.locator('select');
      await selectedRule.selectOption('x.com');
      const remove = added.blacklist.getByRole('button', {
        name: added.labels.remove,
        exact: true,
      });
      assert.equal(await remove.count(), 1, 'Expected one manager blacklist Remove button');
      await remove.click();
      await waitForManagerDomainBlacklist(securityPage, managerId, output, originalBlacklist);
      ruleMayHaveBeenAdded = false;
      managerDenialReceipt.restoredRules = originalBlacklist;

      assert.equal(page.url(), MOBILE_MANAGER_DENIAL_URL, 'Recovery left the owned mobile page');
      const healthyStart = loopback.mark();
      await middle.click();
      await gallery.waitFor({ state: 'visible' });
      const healthyImage = await observeSelectedManagerImage(
        'orig',
        'manager-restored decoded original image'
      );
      const healthyApiEvents = await waitFor(() => {
        const events = loopback
          .snapshot()
          .events.slice(healthyStart)
          .filter((event) => event.cohort === 'api');
        return events.length === 1 && events[0]?.result === 'served' ? events : undefined;
      }, 'restored manager physical API response');
      assert.equal(healthyApiEvents[0]?.purpose, 'metadata');
      assert((healthyApiEvents[0]?.bytes ?? 0) > 0);
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
      await nativeAction.click();
      assert.equal(await nativeAction.getAttribute('data-clicks'), '2');
      await middle.click();
      await gallery.waitFor({ state: 'visible' });
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
      assert.equal(page.url(), MOBILE_MANAGER_DENIAL_URL, 'Healthy control left the mobile page');
      managerDenialReceipt.healthy = {
        firstClickPhysicalApiRequests: healthyApiEvents.length,
        responseStatus: 200,
        selectedName: 'orig',
        selectedImage: healthyImage,
        nativeHostClicks: 2,
        freshReopenAndClose: true,
      };
      managerDenialReceipt.status = 'passed';
    } catch (error) {
      managerDenialFailed = true;
      managerDenialError = error;
      managerDenialReceipt.error = safeRouteError(error);
      if (
        securityPage &&
        !securityPage.isClosed() &&
        isOwnedManagerOptionsUrl(securityPage.url(), managerId)
      ) {
        try {
          managerDenialReceipt.managerUiFailureShape = await securityPage.evaluate(() => {
            const visible = (element: Element) => {
              const style = getComputedStyle(element);
              const rect = element.getBoundingClientRect();
              return (
                style.display !== 'none' &&
                style.visibility !== 'hidden' &&
                rect.width > 0 &&
                rect.height > 0
              );
            };
            const label = (element: Element) => (element.textContent ?? '').trim().slice(0, 100);
            const elements = (selector: string, limit: number) =>
              Array.from(document.querySelectorAll(selector)).filter(visible).slice(0, limit);
            const countVisible = (selector: string) =>
              Array.from(document.querySelectorAll(selector)).filter(visible).length;
            return {
              tabs: elements('div[name^="tabview_tab"][tvid]', 12).map((element) => ({
                name: element.getAttribute('name'),
                tvid: element.getAttribute('tvid'),
              })),
              headings: elements('div.section_head', 16).map(label),
              buttonLabels: elements('button', 24).map(label),
              selectorCounts: {
                scriptSettingsTabs: countVisible(
                  'div[tvid="settings"][name^="tabview_tab"]:not([name="tabview_tabmain"])'
                ),
                visibleSections: countVisible('div.section'),
                visibleHeadings: countVisible('div.section_head'),
                visibleCludes: countVisible('div.cludes'),
                visibleSelects: countVisible('select'),
              },
            };
          });
        } catch (diagnosticError) {
          managerDenialReceipt.managerUiFailureShapeError = safeRouteError(diagnosticError);
        }
        try {
          const screenshot = 'userscript-manager-denial-ui-failure.png';
          await securityPage.screenshot({
            path: join(output, screenshot),
            mask: [securityPage.locator('input, select, textarea, pre, code, [contenteditable]')],
          });
          managerDenialReceipt.managerUiFailureScreenshot = screenshot;
        } catch (diagnosticError) {
          managerDenialReceipt.managerUiFailureScreenshotError = safeRouteError(diagnosticError);
        }
      }
    } finally {
      if (await gallery.isVisible().catch(() => false)) {
        await gallery
          .locator('[data-gallery-element="toolbar"] button[aria-label="Close"]')
          .click()
          .catch((error) => managerDenialCleanupErrors.push(error));
      }
      if (ruleMayHaveBeenAdded && securityPage && originalBlacklist) {
        try {
          const current = await openManagerDomainBlacklist(securityPage, managerId, output);
          const values = await managerDomainBlacklistValues(current.blacklist);
          if (values.some((rule) => rule === 'x.com')) {
            await current.blacklist.locator('select').selectOption('x.com');
            await current.blacklist
              .getByRole('button', { name: current.labels.remove, exact: true })
              .click();
          }
          await waitForManagerDomainBlacklist(securityPage, managerId, output, originalBlacklist);
          managerDenialCleanup.settingsRestored = true;
        } catch (error) {
          managerDenialCleanupErrors.push(error);
          managerDenialCleanup.settingsRestored = false;
        }
      } else if (originalBlacklist) {
        managerDenialCleanup.settingsRestored = true;
      }
      if (securityPage) {
        await securityPage.close().then(
          () => {
            managerDenialCleanup.managerPageClosed = true;
          },
          (error) => {
            managerDenialCleanupErrors.push(error);
          }
        );
      }
      if (loopback.activeCount() === 0) {
        apiMode = null;
        loopback.setApiMode(null);
        managerDenialCleanup.apiModeReset = true;
      } else {
        managerDenialCleanupErrors.push(
          new Error('Manager denial left an active loopback response')
        );
      }
      managerDenialReceipt.cleanupErrors = managerDenialCleanupErrors.map(safeRouteError);
      if (managerDenialCleanupErrors.length) {
        managerDenialReceipt.status = 'failed';
      }
      await writeFile(
        join(output, 'userscript-manager-denial-result.json'),
        JSON.stringify(managerDenialReceipt, null, 2)
      );
    }
    if (managerDenialFailed || managerDenialCleanupErrors.length) {
      throw new AggregateError(
        [...(managerDenialFailed ? [managerDenialError] : []), ...managerDenialCleanupErrors],
        'Installed Tampermonkey domain denial or restoration failed'
      );
    }
    const notificationPage = await context.newPage();
    let notificationObserver:
      | Awaited<ReturnType<typeof observeManagerNotificationCreates>>
      | undefined;
    let originalClickMode: string | undefined;
    let capacityFailure: unknown;
    let capacityFailed = false;
    const capacityCleanupErrors: unknown[] = [];
    try {
      await notificationPage.goto(`chrome-extension://${managerId}/options.html`, {
        waitUntil: 'domcontentloaded',
      });
      assert(isOwnedManagerOptionsUrl(notificationPage.url(), managerId));
      await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({ state: 'attached' });
      await page.locator('[data-phase="normal"] [data-testid="tweetPhoto"] img').first().click();
      await gallery.waitFor({ state: 'visible' });
      await gallery.locator('#settings-button').click();
      const clickMode = gallery.locator('#settings-video-click-select');
      originalClickMode = await clickMode.inputValue();
      await chooseTrustedVideoClickMode(page, clickMode, 'allow-all');
      await waitFor(
        async () => ((await readFreshVideoClickMode()) === 'allow-all' ? true : undefined),
        'userscript video click setting to persist'
      );
      await gallery.locator('[data-gallery-element="toolbar"] button[aria-label="Close"]').click();
      await gallery.waitFor({ state: 'detached' });
      apiMode = 'capacity';
      loopback.setApiMode('capacity');
      const capacityStart = loopback.mark();
      await page.goto(`${FIXTURE_URL}?xeg-no-dom=1`, { waitUntil: 'domcontentloaded' });
      await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({
        state: 'attached',
        timeout: 15_000,
      });
      const article = page.locator('[data-sequence-step="userscript-capacity"]');
      const preview = await article.evaluate((element) => {
        const video = element.querySelector('video');
        return {
          poster: video?.poster ?? null,
          src: video?.getAttribute('src') ?? null,
          sourceCount: video?.querySelectorAll('source').length ?? -1,
          imageCount: element.querySelectorAll('img').length,
        };
      });
      assert.deepEqual(preview, {
        poster: `https://pbs.twimg.com/ext_tw_video_thumb/${TWEET_ID}/pu/img/unavailable.jpg`,
        src: null,
        sourceCount: 0,
        imageCount: 0,
      });
      const knownNotifications = await notificationPage.evaluate(async () => {
        const extension = chrome as typeof chrome & {
          notifications: { getAll(): Promise<Record<string, unknown>> };
        };
        return Object.keys(await extension.notifications.getAll());
      });
      notificationObserver = await observeManagerNotificationCreates(context, managerId);
      await article.locator('.media-shell button').click();
      const notification = await waitFor(
        () =>
          notificationPage.evaluate(async (known) => {
            const extension = chrome as typeof chrome & {
              notifications: { getAll(): Promise<Record<string, unknown>> };
            };
            const active = await extension.notifications.getAll();
            const entry = Object.entries(active).find(([id]) => !known.includes(id));
            return entry ? { id: entry[0] } : undefined;
          }, knownNotifications),
        'real-manager metadata capacity notification'
      );
      const created = await waitFor(async () => {
        const calls = await notificationObserver?.snapshot();
        return calls?.find((call) => call.id === notification.id);
      }, 'real-manager native notification creation');
      assert(
        created.message?.startsWith(
          'This post exceeds the metadata size limit. Open it on X to view its media.'
        ),
        'Installed Tampermonkey did not report the metadata capacity category'
      );
      assert.equal(await page.locator('[data-xeg-gallery-container]').count(), 0);
      const apiEvents = loopback
        .snapshot()
        .events.slice(capacityStart)
        .filter((event) => event.cohort === 'api');
      assert.equal(apiEvents.length, 1);
      assert.equal(apiEvents[0]?.result, 'served');
      assert((apiEvents[0]?.bytes ?? 0) > 2 * 1024 * 1024);
      result.cases.metadataCapacity = {
        status: 'passed',
        notification: { id: notification.id, message: created.message },
        transport: apiEvents,
      };
    } catch (error) {
      capacityFailed = true;
      capacityFailure = error;
      result.cases.metadataCapacity = { status: 'failed', error: safeRouteError(error) };
    } finally {
      if (notificationObserver) {
        await notificationObserver.dispose().catch((error) => capacityCleanupErrors.push(error));
      }
      if (loopback.activeCount() === 0) {
        apiMode = null;
        loopback.setApiMode(null);
      }
      if (originalClickMode !== undefined) {
        try {
          await page.goto(settingsPageUrl, { waitUntil: 'domcontentloaded' });
          await page.locator('html[data-xeg-gallery-ready="true"]').waitFor({ state: 'attached' });
          await page
            .locator('[data-phase="normal"] [data-testid="tweetPhoto"] img')
            .first()
            .click();
          await gallery.waitFor({ state: 'visible' });
          await gallery.locator('#settings-button').click();
          const clickMode = gallery.locator('#settings-video-click-select');
          await chooseTrustedVideoClickMode(page, clickMode, originalClickMode);
          await waitFor(
            async () =>
              (await readFreshVideoClickMode()) === originalClickMode ? true : undefined,
            'userscript video click setting to restore'
          );
          await gallery
            .locator('[data-gallery-element="toolbar"] button[aria-label="Close"]')
            .click();
          await gallery.waitFor({ state: 'detached' });
        } catch (error) {
          capacityCleanupErrors.push(error);
        }
      }
      await notificationPage.close().catch((error) => capacityCleanupErrors.push(error));
    }
    if (capacityFailed || capacityCleanupErrors.length) {
      throw new AggregateError(
        [...(capacityFailed ? [capacityFailure] : []), ...capacityCleanupErrors],
        'Installed userscript capacity observation or restoration failed'
      );
    }
    apiMode = null;
    loopback.setApiMode(null);
    await observer.flush();
    assert.equal(
      result.routeFailures.length + result.routeFailureOverflow,
      0,
      'Fixture route failed'
    );
    assert(heldSingleBrowserStarts !== undefined, 'Held single cancellation was not observed');
    assert.equal(
      observer.snapshot(),
      result.downloads.filter((download) => download.guid).length + heldSingleBrowserStarts,
      'Unexpected CDP download count'
    );
    const loopbackResult = loopback.snapshot();
    assert.equal(loopbackResult.unexpectedCount, 0, 'Unexpected loopback request');
    assert.equal(loopbackResult.upgradeDenialEnabled, false, 'Upgrade API denial remained enabled');
    assert.equal(loopbackResult.overflow, false, 'Loopback fixture exceeded bounds');
    assert.equal(loopbackResult.serverError, false, 'Loopback server reported an error');
    assert.equal(loopbackResult.activeCount, 0, 'Loopback response remains active');
    assert(
      loopbackResult.events.every((event) => event.result !== 'started'),
      'Loopback transport lacks a terminal result'
    );
    await page.screenshot({ path: join(output, 'userscript-fixture.png') });
    result.status = 'passed';
    return result;
  } catch (error) {
    result.error = safeRouteError(error);
    throw error;
  } finally {
    if (heldFrameTrace && !heldTraceStopped) {
      try {
        await heldFrameTrace.stop();
      } catch (error) {
        result.cleanup.heldFrameTraceError = safeRouteError(error).name;
      }
    }
    if (heldPauseGuard) {
      try {
        const stopped = await heldPauseGuard.stop();
        if (stopped.errors.length) {
          result.cleanup.heldPauseGuardError = stopped.errors.join('; ').slice(0, 160);
        }
      } catch (error) {
        result.cleanup.heldPauseGuardError = safeRouteError(error).name;
      }
    }
    if (heldDebuggerSession) {
      try {
        await heldDebuggerSession.detach();
      } catch (error) {
        result.cleanup.heldDebuggerDetachError = safeRouteError(error).name;
      }
    }
    if (managerConsole) {
      try {
        managerConsole.dispose();
        result.cleanup.managerConsoleListenersRemoved = true;
      } catch {
        result.cleanup.managerConsoleListenersRemoved = false;
      }
    }
    await page.close().catch((error) => {
      result.cleanup.pageError = String(error);
    });
    mediaNetwork.dispose();
    await context.unroute('**/*', handler).then(
      () => {
        result.cleanup.routeRemoved = true;
      },
      (error) => {
        result.cleanup.routeError = String(error);
      }
    );
    result.browserDownloadEvents = observer.events();
    result.fixtureMediaNetwork = { events: mediaNetwork.events, overflow: mediaNetwork.overflow() };
    result.loopbackTransport = loopback.snapshot();
    await writeFile(
      join(output, 'userscript-fixture-result.json'),
      JSON.stringify(result, null, 2)
    );
    assert.deepEqual(
      result.cleanup,
      managerConsole
        ? { managerConsoleListenersRemoved: true, routeRemoved: true }
        : { routeRemoved: true },
      'Fixture cleanup failed'
    );
  }
}

export async function requireInstalledManagerRow(
  page: Page,
  output: string,
  phase: string,
  scriptName = SCRIPT_NAME
) {
  const rows = page.locator('tr.scripttr:visible').filter({
    has: page.locator(MANAGER_SCRIPT_NAME_SELECTOR).getByText(scriptName, { exact: true }),
  });
  await page.getByText(scriptName, { exact: true }).first().waitFor({ state: 'visible' });
  const count = await rows.count();
  if (count !== 1) {
    const visibleEntries = await page.locator('tr.scripttr:visible').evaluateAll((elements) =>
      elements.slice(0, 8).map((element) => ({
        name: element.querySelector('span.nameNname16')?.textContent?.trim().slice(0, 100),
        version: element.querySelector('.script_version')?.textContent?.trim().slice(0, 40),
      }))
    );
    await page
      .screenshot({ path: join(output, `userscript-${phase}-identity.png`) })
      .catch(() => {});
    assert.equal(
      count,
      1,
      `Manager must show exactly one installed script identity; visible entries: ${JSON.stringify(visibleEntries)}`
    );
  }
  return rows.first();
}

export function managerRowShowsVersion(rowText: string, version: string) {
  return rowText.split(/\s+/u).includes(version);
}

async function observeInstalledManagerSource(
  page: Page,
  managerId: string,
  labels: ManagerUiLabels,
  version: string,
  expectedSha256: string,
  output: string,
  phase: string
) {
  const optionsUrl = `chrome-extension://${managerId}/options.html`;
  await page.goto(optionsUrl);
  assert.equal(page.url(), optionsUrl, 'Manager options page navigated away');
  await page.getByText(labels.installedUserscripts, { exact: true }).first().click();
  const row = await requireInstalledManagerRow(page, output, phase);
  const rowText = (await row.innerText()).replace(/\s+/gu, ' ').trim();
  assert(
    managerRowShowsVersion(rowText, version),
    `Manager did not show installed version ${version}`
  );
  await row.locator(MANAGER_SCRIPT_NAME_SELECTOR).click();
  const editor = page.locator('.CodeMirror:visible').first();
  await editor.waitFor({ state: 'visible' });
  const source = await editor.evaluate((element) => element.CodeMirror?.getValue());
  const readback = requireManagerEditorSource(source, expectedSha256, version);
  assert(isOwnedManagerOptionsUrl(page.url(), managerId), 'Manager editor navigated away');
  return { ...readback, rowText: rowText.slice(0, 200) };
}

async function runUserscriptUpgrade({
  context,
  managerId,
  root,
  output,
  input,
}: {
  context: BrowserContext;
  managerId: string;
  root: string;
  output: string;
  input: NonNullable<Awaited<ReturnType<typeof readUpgradeInput>>>;
}) {
  const receipt: UserscriptUpgradeReceipt = {
    status: 'failed',
    previousVersion: input.previousVersion,
    candidateVersion: input.candidateVersion,
    previousSourceSha256: input.previousUserscript.sha256,
    candidateSourceSha256: input.candidateUserSha256,
    managerId,
  };
  const observeUpgradeVolume = (
    phase: string,
    options: Parameters<typeof observeGalleryVolume>[1]
  ) =>
    observeGalleryVolume(context, {
      ...options,
      galleryFixture: 'direct',
      waitForPersistedVolume:
        options.after === undefined
          ? null
          : async (expected) => {
              const deadline = Date.now() + 15_000;
              let observed = null;
              let attempts = 0;
              do {
                const readback = await observeGalleryVolume(context, {
                  before: null,
                  galleryFixture: 'direct',
                  onFailure: async (page, consoleEvents) => {
                    receipt.volumeFailure ??= await captureGalleryVolumeFailure(
                      page,
                      output,
                      'userscript',
                      `${phase}-readback`,
                      consoleEvents
                    );
                  },
                });
                observed = readback.before;
                attempts++;
                receipt.volumePersistenceReadbacks ??= {};
                receipt.volumePersistenceReadbacks[phase] = { expected, observed, attempts };
                if (observed !== null && Math.abs(observed - expected) < 0.011) {
                  return;
                }
              } while (Date.now() < deadline);
              throw new Error(
                `Userscript gallery volume was ${observed} after ${attempts} fresh-page readbacks; expected ${expected}`
              );
            },
      onFailure: async (page, consoleEvents) => {
        receipt.volumeFailure ??= await captureGalleryVolumeFailure(
          page,
          output,
          'userscript',
          phase,
          consoleEvents
        );
      },
    });
  const images = await createImageFixtures(context);
  const displayImages = await createImageFixtures(context, 0.25);
  const routes = await installFixtureRoutes(context, root, images, displayImages);
  const options = await context.newPage();
  let primaryError: unknown;
  let caughtPrimaryError = false;
  let cleanupFailure: unknown;
  let caughtCleanupFailure = false;
  try {
    const inspectGallery = async (
      expected: boolean,
      restore = false,
      afterUpdate = false,
      screenshotPhase: string | null = null
    ) => {
      const page = await context.newPage();
      try {
        await page.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });
        await page.locator('[data-phase="normal"] [data-testid="tweetPhoto"] img').first().click();
        const gallery = page.locator('[data-xeg-gallery-container]');
        await gallery.waitFor({ state: 'visible' });
        const toolbar = gallery.locator('[data-gallery-element="toolbar"]');
        let publicPreferences = null;
        if (!expected) {
          await toolbar.getByRole('button', { name: 'Fit Height', exact: true }).click();
          await toolbar.locator('#settings-button').click();
          assert.equal(
            await gallery.locator('#settings-video-click-select').inputValue(),
            'block-controls-only',
            'Public 2.3.6 video-click control must show the default mode'
          );
          await gallery.locator('#settings-language-select').selectOption('ko');
          receipt.baselineClickModeUi = 'block-controls-only';
        } else {
          await toolbar.locator('#settings-button').click();
          if (afterUpdate) {
            assert.equal(
              await gallery.locator('#settings-video-click-select').inputValue(),
              'block-controls-only'
            );
          } else {
            publicPreferences = {
              videoClickMode: await gallery.locator('#settings-video-click-select').inputValue(),
              language: await gallery.locator('#settings-language-select').inputValue(),
              fitHeightPressed: await toolbar
                .getByRole('button', { name: '높이 맞춤', exact: true })
                .getAttribute('aria-pressed'),
            };
            assert.equal(publicPreferences.videoClickMode, 'block-controls-only');
          }
          assert.equal(
            publicPreferences?.language ??
              (await gallery.locator('#settings-language-select').inputValue()),
            'ko'
          );
          assert.equal(
            publicPreferences?.fitHeightPressed ??
              (await toolbar
                .getByRole('button', { name: '높이 맞춤', exact: true })
                .getAttribute('aria-pressed')),
            'true'
          );
        }
        await page.screenshot({
          path: join(
            output,
            screenshotPhase
              ? `userscript-${screenshotPhase}.png`
              : afterUpdate
                ? 'userscript-after-upgrade.png'
                : 'userscript-before-upgrade.png'
          ),
        });
        if (expected) {
          await toolbar.locator('#settings-button').click();
          const keyboard = await observeGalleryKeyboardNavigation(page, gallery);
          if (afterUpdate) {
            receipt.keyboardAfter = keyboard;
          } else {
            receipt.keyboardBefore = keyboard;
          }
          if (restore) {
            await toolbar.locator('#settings-button').click();
          }
        }
        if (restore) {
          const clickModeSelect = gallery.locator('#settings-video-click-select');
          await clickModeSelect.focus();
          await page.keyboard.press('End');
          await page.waitForFunction((expected) => {
            const select = document.querySelector(
              '[data-xeg-gallery-container] #settings-video-click-select'
            );
            return (
              select instanceof HTMLSelectElement && !select.disabled && select.value === expected
            );
          }, 'allow-all');
          const deadline = Date.now() + 15_000;
          let observedMode = null;
          let attempts = 0;
          do {
            const modePage = await context.newPage();
            try {
              await modePage.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });
              await modePage
                .locator('[data-phase="normal"] [data-testid="tweetPhoto"] img')
                .first()
                .click();
              const modeGallery = modePage.locator('[data-xeg-gallery-container]');
              await modeGallery.waitFor({ state: 'visible' });
              await modeGallery.locator('#settings-button').click();
              const modeSelect = modeGallery.locator('#settings-video-click-select');
              await modeSelect.waitFor({ state: 'visible' });
              observedMode = await modeSelect.inputValue();
            } finally {
              await modePage.close();
            }
            attempts++;
            receipt.candidateClickModeReadback = { observedMode, attempts };
          } while (observedMode !== 'allow-all' && Date.now() < deadline);
          assert.equal(
            observedMode,
            'allow-all',
            'Candidate click mode did not persist in fresh UI'
          );
          receipt.candidateClickModeUi = { selected: 'allow-all', persistedInNewPage: true };
          await page.bringToFront();
          await gallery.locator('#settings-language-select').selectOption('en');
          await clickModeSelect.focus();
          await page.keyboard.press('ArrowUp');
          await page.waitForFunction((expected) => {
            const select = document.querySelector(
              '[data-xeg-gallery-container] #settings-video-click-select'
            );
            return (
              select instanceof HTMLSelectElement && !select.disabled && select.value === expected
            );
          }, 'block-controls-only');
          await toolbar.locator('#settings-button').click();
          await toolbar.getByRole('button', { name: 'Fit Width', exact: true }).click();
        }
        return publicPreferences;
      } catch (error) {
        receipt.settingsFailure = await captureUpgradeSettingsFailure(
          page,
          output,
          'userscript',
          afterUpdate ? 'candidate' : 'public'
        );
        throw error;
      } finally {
        await page.close();
      }
    };
    await inspectGallery(false);
    await inspectGallery(true); // Verify saved settings before changing the installed script.
    receipt.videoClickBefore = await observeDefaultVideoClick(context);
    receipt.volumeBefore = await observeUpgradeVolume('public-changed', { before: 1, after: 0.9 });
    receipt.volumeBeforeReloaded = await observeUpgradeVolume('public-reloaded', {
      before: 0.9,
      waitForInitialVolume: true,
    });
    await options.goto(`chrome-extension://${managerId}/options.html`);
    const labels = await readManagerUiLabels(options, managerId);
    const updateLabel = await options.evaluate(() => chrome.i18n.getMessage('Update'));
    const updateTitle = await options.evaluate(() =>
      chrome.i18n.getMessage('You_are_about_to_update_a_UserScript_')
    );
    assert(updateLabel && updateTitle, 'Manager update labels are unavailable');
    receipt.beforeReadback = await observeInstalledManagerSource(
      options,
      managerId,
      labels,
      input.previousVersion,
      input.previousUserscript.sha256,
      output,
      'before-upgrade'
    );
    const updateConfirmationEvents: UpgradeConfirmationEvent[] = [];
    receipt.updateConfirmationEvents = updateConfirmationEvents;
    const openUpdateConfirmation = async (phase: string) => {
      await options.goto(`chrome-extension://${managerId}/options.html`);
      await options.getByText(labels.utilities, { exact: true }).click();
      const confirmationPromise = context.waitForEvent('page');
      await options
        .locator('input[type=file]')
        .setInputFiles(join(root, 'dist/xcom-enhanced-gallery.user.js'));
      const confirmation = await confirmationPromise;
      try {
        await confirmation.waitForURL(`chrome-extension://${managerId}/ask.html*`);
        const title = await confirmation.title();
        if (title !== updateTitle) {
          await confirmation
            .getByText(updateTitle, { exact: true })
            .first()
            .waitFor({ state: 'visible', timeout: 10_000 });
        }
        const updateAction = confirmation.getByRole('button', { name: updateLabel, exact: true });
        await updateAction.waitFor({ state: 'visible' });
        assert.equal(await updateAction.count(), 1, 'Manager Update action is ambiguous');
        assert.equal(
          await confirmation.getByRole('button', { name: labels.install, exact: true }).isVisible(),
          false,
          'Manager offered Install instead of Update'
        );
        await confirmation.screenshot({
          path: join(output, `userscript-update-confirmation-${phase}.png`),
        });
        updateConfirmationEvents.push({
          phase,
          event: 'observed',
          url: confirmation.url(),
          title,
          translatedTitle: updateTitle,
          updateLabel,
        });
        return { confirmation, updateAction };
      } catch (error) {
        await confirmation.close().catch(() => {});
        throw error;
      }
    };
    const deferred = await openUpdateConfirmation('deferred');
    await deferred.confirmation.close();
    assert(deferred.confirmation.isClosed(), 'Manager update confirmation did not close');
    updateConfirmationEvents.push({ phase: 'deferred', event: 'deferred' });
    receipt.afterDeferralReadback = await observeInstalledManagerSource(
      options,
      managerId,
      labels,
      input.previousVersion,
      input.previousUserscript.sha256,
      output,
      'after-deferral'
    );
    receipt.afterDeferralPreferences = await inspectGallery(true, false, false, 'after-deferral');
    receipt.afterDeferralVolume = await observeUpgradeVolume('public-deferred', {
      before: 0.9,
      waitForInitialVolume: true,
    });
    const approved = await openUpdateConfirmation('approved');
    try {
      const closed = approved.confirmation.waitForEvent('close');
      await approved.updateAction.click();
      await closed;
      updateConfirmationEvents.push({ phase: 'approved', event: 'approved' });
    } finally {
      await approved.confirmation.close().catch(() => {});
    }
    receipt.afterReadback = await observeInstalledManagerSource(
      options,
      managerId,
      labels,
      input.candidateVersion,
      input.candidateUserSha256,
      output,
      'after-upgrade'
    );
    await inspectGallery(true, true, true);
    receipt.videoClickAfter = await observeDefaultVideoClick(context);
    receipt.nondefaultClickCrossUpdate = 'not-exercised';
    receipt.volumeAfter = await observeUpgradeVolume('candidate-changed', {
      before: 0.9,
      after: 1,
    });
    receipt.volumeAfterReloaded = await observeUpgradeVolume('candidate-reloaded', {
      before: 1,
      waitForInitialVolume: true,
    });
    const restored = await context.newPage();
    try {
      await restored.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });
      await restored
        .locator('[data-phase="normal"] [data-testid="tweetPhoto"] img')
        .first()
        .click();
      const gallery = restored.locator('[data-xeg-gallery-container]');
      await gallery.waitFor({ state: 'visible' });
      await gallery.locator('#settings-button').click();
      assert.equal(
        await gallery.locator('#settings-video-click-select').inputValue(),
        'block-controls-only'
      );
      assert.equal(await gallery.locator('#settings-language-select').inputValue(), 'en');
      assert.equal(
        await gallery
          .getByRole('button', { name: 'Fit Width', exact: true })
          .getAttribute('aria-pressed'),
        'true'
      );
    } finally {
      await restored.close();
    }
    receipt.fixtureDefaultsRestoredThroughUi = true;
    receipt.settings = {
      fit: 'fitHeight',
      videoClickMode: 'block-controls-only',
      language: 'ko',
      videoVolume: 0.9,
      keyboardShortcutUsedForVolume: true,
      crossUpdateUiVerified: ['fit', 'language', 'videoVolume'],
    };
    receipt.method = 'same-manager-profile-utilities-import-defer-then-update';
    routes.assertNoQualityRequestOverflow();
    receipt.status = 'passed';
  } catch (error) {
    receipt.error = safeRouteError(error);
    caughtPrimaryError = true;
    primaryError = error;
  } finally {
    await options.close();
    try {
      await routes.remove();
    } catch (error) {
      receipt.status = 'failed';
      receipt.cleanupError = safeRouteError(error);
      caughtCleanupFailure = true;
      cleanupFailure = error;
    }
    await writeFile(join(output, 'userscript-upgrade.json'), JSON.stringify(receipt, null, 2));
  }
  if (caughtPrimaryError && caughtCleanupFailure) {
    throw new AggregateError(
      [primaryError, cleanupFailure],
      'Userscript upgrade and cleanup failed'
    );
  }
  if (caughtPrimaryError) {
    throw primaryError;
  }
  if (caughtCleanupFailure) {
    throw cleanupFailure;
  }
  return receipt;
}

export function createManagerDownloadPreflightProbe(id: string) {
  assert(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id), 'Invalid probe identity');
  const url = `https://x.com/xeg-manager-download-preflight-${id}`;
  const filename = `xeg-manager-preflight-${id}.jpg`;
  const source = `// ==UserScript==
// @name ${MANAGER_PREFLIGHT_NAME}
// @namespace https://piesp.invalid/windows-validation
// @version 1.0.0
// @match ${url}
// @grant GM_download
// @connect pbs.twimg.com
// @run-at document-idle
// ==/UserScript==

(() => {
  if (location.href !== ${JSON.stringify(url)}) return;
  const button = document.querySelector('#manager-preflight-save');
  if (!(button instanceof HTMLButtonElement)) return;
  button.addEventListener('click', (event) => {
    if (!event.isTrusted || button.dataset.download !== 'ready') return;
    button.dataset.download = 'pending';
    GM_download({
      url: ${JSON.stringify(FIRST_MEDIA_URL)},
      name: ${JSON.stringify(filename)},
      onload: () => { button.dataset.download = 'complete'; },
      onerror: () => { button.dataset.download = 'error'; },
      ontimeout: () => { button.dataset.download = 'timeout'; },
    });
  });
  button.dataset.download = 'ready';
})();
`;
  return { url, filename, source, sourceSha256: sha256(Buffer.from(source)) };
}

async function runManagerDownloadPreflight(
  context: BrowserContext,
  manager: Awaited<ReturnType<typeof installUserscript>>,
  observer: ReturnType<typeof createBrowserDownloadObserver>,
  downloads: string,
  output: string,
  loopback: UserscriptLoopback,
  input: ReturnType<typeof createManagerDownloadPreflightProbe>,
  jpeg: Buffer
) {
  const receipt = {
    status: 'failed',
    stage: 'permission',
    sourceSha256: input.sourceSha256,
    expectedJpegSha256: MANAGER_PREFLIGHT_JPEG_SHA256,
    filename: input.filename,
    downloadsPermission: 'unavailable',
    historyBaseline: null as string | null,
    historyCount: null as number | null,
    clickAttempted: false,
    managerCallback: null as 'complete' | 'error' | 'timeout' | null,
    download: null as Omit<Awaited<ReturnType<typeof waitForManagerDownload>>, 'bytes'> | null,
    transport: null as { bytes: number; sha256: string | null; transfers: number } | null,
  };
  let page: Page | undefined;
  try {
    assert.equal(manager.downloadMode.observed, 'chrome');
    assert.equal(manager.downloadMode.whitelistJpgZipPresent, true);
    assert.equal(sha256(jpeg), MANAGER_PREFLIGHT_JPEG_SHA256);
    const permission = await captureManagerDownloadsPermission(context, manager.id);
    receipt.downloadsPermission =
      'granted' in permission ? (permission.granted ? 'granted' : 'not-granted') : 'unavailable';
    const before = await captureManagerDownloadHistory(
      context,
      manager.id,
      downloads,
      input.filename,
      jpeg.length
    );
    receipt.historyBaseline = before.status;
    receipt.historyCount = before.status === 'observed' ? before.items.length : null;
    if (permission.granted) {
      receipt.stage = 'history-baseline';
    }
    assertManagerDownloadPreflightReady(permission.granted, before);
    assert.equal(observer.snapshot(), 0, 'Preflight started after an existing browser download');
    assert.deepEqual(await readdir(downloads), [], 'Preflight directory is not empty');

    receipt.stage = 'fixture-document';
    page = await context.newPage();
    await page.route('**/*', (route) =>
      route.request().url() === input.url &&
      route.request().method() === 'GET' &&
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<!doctype html><title>Manager download preflight</title><link rel="icon" href="data:,"><button id="manager-preflight-save" type="button">Save fixture JPEG</button>',
          })
        : route.abort('blockedbyclient')
    );
    const response = await page.goto(input.url, { waitUntil: 'domcontentloaded' });
    assert.equal(response?.status(), 200, 'Manager preflight document is unavailable');
    assert.equal(page.url(), input.url, 'Manager preflight document changed');
    const stage = page.locator('#manager-preflight-save');
    await page
      .locator('#manager-preflight-save[data-download="ready"]')
      .waitFor({ timeout: 10_000 });
    assert.equal(page.url(), input.url, 'Manager preflight document changed before click');
    const transportStart = loopback.mark();
    receipt.stage = 'manager-download';
    receipt.clickAttempted = true;
    await stage.click();
    await page
      .locator(
        '#manager-preflight-save[data-download="complete"], #manager-preflight-save[data-download="error"], #manager-preflight-save[data-download="timeout"]'
      )
      .waitFor({ timeout: 30_000 });
    const callback = await stage.getAttribute('data-download');
    if (callback === 'complete' || callback === 'error' || callback === 'timeout') {
      receipt.managerCallback = callback;
    }
    assert.equal(
      receipt.managerCallback,
      'complete',
      'Manager preflight callback did not complete'
    );
    receipt.stage = 'native-download';
    const { bytes, ...download } = await waitForManagerDownload(
      context,
      manager.id,
      observer,
      0,
      new Set(),
      before,
      input.filename,
      input.filename,
      downloads,
      jpeg.length,
      selectCompletedManagerPreflightDownload
    );
    receipt.download = download;
    assert(bytes.equals(jpeg), 'Preflight saved JPEG bytes differ');
    const transport = await waitFor(
      () => loopback.findSince(transportStart, 'normal', 0, 'served'),
      'manager preflight fixture transport'
    );
    const observed = loopback.snapshot();
    receipt.transport = {
      bytes: transport.bytes,
      sha256: transport.sha256,
      transfers: observed.events.length,
    };
    assert.equal(transport.bytes, jpeg.length, 'Preflight served JPEG byte count differs');
    assert.equal(
      transport.sha256,
      MANAGER_PREFLIGHT_JPEG_SHA256,
      'Preflight served JPEG bytes differ'
    );
    assert.equal(observed.unexpectedCount, 0, 'Preflight received unexpected loopback requests');
    assert.equal(observed.overflow, false, 'Preflight loopback observer overflowed');
    assert.equal(
      observed.events.length,
      1,
      'Preflight did not observe exactly one fixture transfer'
    );
    await writeFile(join(output, input.filename), bytes, { flag: 'wx' });
    receipt.status = 'passed';
    receipt.stage = 'complete';
    return receipt;
  } finally {
    try {
      await page?.close();
    } finally {
      await writeFile(
        join(output, 'userscript-manager-download-preflight.json'),
        JSON.stringify(receipt, null, 2)
      );
    }
  }
}

export async function runUserscriptInstallation({
  chromium,
  root,
  output,
  browserName,
  headless,
  attachmentFilenameProbe = false,
  photoCollectionFixture = false,
  managerDownloadPreflight = false,
}: {
  chromium: BrowserType;
  root: string;
  output: string;
  browserName: string;
  headless: boolean;
  attachmentFilenameProbe?: boolean;
  photoCollectionFixture?: boolean;
  managerDownloadPreflight?: boolean;
}) {
  assert(
    ['chrome', 'msedge'].includes(browserName),
    'HTTPS userscript fixture supports installed Chrome and Edge only'
  );
  const upgradeInput = await readUpgradeInput(root);
  if (managerDownloadPreflight) {
    assert.equal(browserName, 'chrome', 'Manager download preflight requires installed Chrome');
    assert(
      !headless && !attachmentFilenameProbe && !photoCollectionFixture && !upgradeInput,
      'Manager download preflight requires an exclusive desktop fixture'
    );
  }
  assert(
    !attachmentFilenameProbe || !upgradeInput,
    'Filename fixture cannot share userscript upgrade'
  );
  await mkdir(output, { recursive: true });
  const preflight = managerDownloadPreflight
    ? createManagerDownloadPreflightProbe(randomUUID())
    : null;
  const source = preflight
    ? Buffer.from(preflight.source)
    : await readFile(join(root, 'dist/xcom-enhanced-gallery.user.js'));
  const profile = await mkdtemp(join(root, PROFILE_PREFIX));
  assertOwned(root, profile);
  const downloads = join(profile, 'downloads');
  await mkdir(downloads);
  await mkdir(join(profile, 'Default'));
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      download: {
        default_directory: downloads,
        prompt_for_download: false,
        directory_upgrade: true,
      },
    })
  );
  const result: UserscriptInstallationResult = {
    status: 'failed',
    browserName,
    installation: 'userscript',
    installationMethod: 'real-manager-ui-import',
    sourceSha256: sha256(source),
    profileId: 'xeg-gallery',
    profilePrefix: PROFILE_PREFIX,
    scope: preflight
      ? 'Tampermonkey Browser API download admission for one source-known HTTPS loopback JPEG'
      : 'small HTTPS loopback fixture; singles require native downloads.search completion and owned saved bytes; ZIPs require CDP completion and owned saved bytes; no heap/RSS or native Save As claim',
    cleanup: {},
  };
  let context: BrowserContext | undefined;
  let cdp: CDPSession | undefined;
  let managerId: string | undefined;
  let observer: ReturnType<typeof createBrowserDownloadObserver> | undefined;
  let loopback: UserscriptLoopback | undefined;
  let primaryError: unknown;
  let caughtPrimaryError = false;
  let cleanupError: AggregateError | undefined;
  try {
    const preflightPath = join(profile, 'manager-download-preflight.user.js');
    if (preflight) {
      await writeFile(preflightPath, source, { flag: 'wx' });
    }
    loopback = await startUserscriptFixtureLoopback(
      join(root, 'validation/windows/userscript-fixture-certificate.ps1'),
      MEDIA_COHORTS,
      PUBLIC_AVATAR_PATH
    );
    result.fixtureTransport = {
      kind: 'task-owned-https-loopback',
      bind: '127.0.0.1',
      port: loopback.port,
      hosts: ['pbs.twimg.com', 'x.com', 'mobile.x.com'],
      certificateScope: 'one-run-spki',
    };
    context = await chromium.launchPersistentContext(profile, {
      channel: browserName,
      headless,
      acceptDownloads: true,
      downloadsPath: downloads,
      locale: 'en-US',
      viewport: { width: 1280, height: 800 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [
        '--enable-unsafe-extension-debugging',
        `--host-resolver-rules=MAP pbs.twimg.com:443 127.0.0.1:${loopback.port},MAP x.com:443 127.0.0.1:${loopback.port},MAP mobile.x.com:443 127.0.0.1:${loopback.port}`,
        `--ignore-certificate-errors-spki-list=${loopback.spkiSha256}`,
      ],
    });
    const browser = context.browser();
    assert(browser);
    result.browserVersion = browser.version();
    await enableDeveloperMode(context, browserName);
    await verifyDownloadDirectory(context, downloads);
    result.downloadDirectoryVerified = true;
    cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true });
    ({ id: managerId } = await cdp.send('Extensions.loadUnpacked', {
      path: join(root, 'test-tools/userscript-manager'),
    }));
    assert(typeof managerId === 'string');
    const browserCdp = cdp;
    const manager = await installUserscript(
      context,
      managerId,
      root,
      output,
      browserName,
      upgradeInput ? upgradeInput.previousUserscript.sha256 : result.sourceSha256,
      profile,
      (ask, id, context) =>
        inspectAndAllowNativeManagerPermission(
          browserCdp,
          root,
          output,
          profile,
          browserName,
          ask,
          id,
          context
        ),
      preflight ? relative(root, preflightPath) : upgradeInput?.previousUserscript.path,
      preflight ? '1.0.0' : (upgradeInput?.previousVersion ?? null),
      preflight ? MANAGER_PREFLIGHT_NAME : SCRIPT_NAME
    );
    result.manager = manager;
    if (preflight) {
      const jpeg = await readFile(join(root, 'test/e2e/fixtures/native-original.jpg'));
      loopback.setImages([jpeg, jpeg, jpeg]);
      observer = createBrowserDownloadObserver(cdp);
      result.managerDownloadPreflight = await runManagerDownloadPreflight(
        context,
        manager,
        observer,
        downloads,
        output,
        loopback,
        preflight,
        jpeg
      );
    } else {
      if (upgradeInput) {
        loopback.setUpgradeDenial(true);
        try {
          result.upgrade = await runUserscriptUpgrade({
            context,
            managerId,
            root,
            output,
            input: upgradeInput,
          });
        } finally {
          loopback.setUpgradeDenial(false);
        }
      }
      const images: Buffer[] = await createImageFixtures(context);
      loopback.setImages(images);
      result.fixtureLimits = {
        imageBytes: images.map((image) => image.length),
        imageSha256: images.map(sha256),
        maxDownloads: MAX_DOWNLOADS,
        maxObservedDownloads:
          MAX_DOWNLOADS + 4 + (photoCollectionFixture ? PHOTO_FIXTURE_DOWNLOADS : 0),
        maxFailedNativeEntries: photoCollectionFixture
          ? PHOTO_FIXTURE_MAX_NATIVE_ENTRIES
          : MAX_DOWNLOADS,
        maxRoutedImageRequests: 80,
        maxLoopbackRequests: 64,
        maxLoopbackImageBytes: 64 * 1024,
        maxLoopbackServedBytes: 2 * 1024 * 1024,
        maxLoopbackApiServedBytes: 3 * 1024 * 1024,
        productionBudget: 'unchanged',
      };
      observer = createBrowserDownloadObserver(cdp, photoCollectionFixture);
      result.fixture = await runFixture(
        context,
        observer,
        root,
        output,
        downloads,
        images,
        loopback,
        managerId,
        manager.managerVersion,
        profile,
        result.sourceSha256,
        attachmentFilenameProbe
      );
      if (photoCollectionFixture) {
        result.largePhotoFixture = await runInstalledLargePhotoFixture({
          context,
          extensionId: managerId,
          downloads,
          output,
          root,
          managerObserver: observer,
          managerApiObserver: createManagerPhotoApiObserver(
            context,
            managerId,
            source.toString('utf8')
          ),
          installNative: ({ originals, apiResponses }) =>
            loopback!.setLargePhotos(originals, apiResponses),
          installDomNative: ({ dom }) =>
            loopback!.setLargeDomPhotos(dom.originals, dom.contract.requested.statusId),
          nativeSnapshot: () => loopback!.snapshot(),
        });
      }
    }
    result.status = 'passed';
  } catch (error) {
    caughtPrimaryError = true;
    primaryError = error;
    result.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } finally {
    const errors = [];
    if (observer) {
      observer.dispose();
      result.cleanup.browserDownloadObserverRemoved = true;
    }
    if (loopback?.activeCount()) {
      loopback.destroyActive();
      result.cleanup.activeLoopbackResponsesDestroyed = true;
    }
    if (cdp && managerId) {
      await cdp.send('Extensions.uninstall', { id: managerId }).then(
        () => {
          result.cleanup.managerUninstalled = true;
        },
        (error) => errors.push(error)
      );
    }
    if (context) {
      await context.close().then(
        () => {
          result.cleanup.browserClosed = true;
        },
        (error) => errors.push(error)
      );
    }
    if (loopback) {
      await loopback.close().then(
        () => {
          result.cleanup.loopbackClosed = true;
        },
        () => errors.push(new Error('fixture-loopback-cleanup-failed'))
      );
    }
    let failureRetentionComplete = true;
    if (caughtPrimaryError && (result.cleanup.browserClosed || !context)) {
      try {
        assertOwned(root, profile);
        result.failedNativeRetention = await retainFailedLiveNativeFiles(
          downloads,
          output,
          observer?.events(),
          photoCollectionFixture ? PHOTO_FIXTURE_MAX_NATIVE_ENTRIES : 8
        );
        result.cleanup.failedNativeRetentionVerified = true;
      } catch (error) {
        failureRetentionComplete = false;
        result.cleanup.failedNativeRetentionVerified = false;
        errors.push(error);
      }
    }
    if ((result.cleanup.browserClosed || !context) && failureRetentionComplete) {
      try {
        assertOwned(root, profile);
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        assert.equal(
          await stat(profile).then(
            () => true,
            () => false
          ),
          false,
          'Owned profile remains after cleanup'
        );
        result.cleanup.profileRemoved = true;
      } catch (error) {
        errors.push(error);
      }
    } else {
      result.cleanup.profilePreserved = true;
    }
    result.cleanup.errorCount = errors.length;
    if (errors.length) {
      result.status = 'failed';
      result.cleanup.errors = errors.map(String);
    }
    await writeFile(join(output, 'installation-result.json'), JSON.stringify(result, null, 2));
    if (caughtPrimaryError && errors.length) {
      cleanupError = new AggregateError(
        [primaryError, ...errors],
        'Userscript installation and cleanup failed'
      );
    } else if (errors.length) {
      cleanupError = new AggregateError(errors, 'Userscript installation cleanup failed');
    }
  }
  if (cleanupError) {
    throw cleanupError;
  }
  if (caughtPrimaryError) {
    throw primaryError;
  }
  return result;
}

type LiveNativeItem = {
  id: number;
  state: string;
  filename: string;
  url: string;
  finalUrl?: string;
  error?: string;
  fileSize?: number;
  byExtensionId?: string;
};

async function liveNativeInventory(page: Page): Promise<LiveNativeItem[]> {
  return page.evaluate(async (): Promise<LiveNativeItem[]> => {
    const rows = await chrome.downloads.search({ limit: 32 });
    if (!Array.isArray(rows) || rows.length >= 32) {
      throw new Error('Live manager download inventory exceeded its bound');
    }
    return rows.map((item) => {
      const finalUrl: unknown = Reflect.get(item, 'finalUrl');
      const byExtensionId: unknown = Reflect.get(item, 'byExtensionId');
      return {
        id: item.id,
        state: item.state,
        filename: item.filename,
        url: item.url,
        ...(typeof finalUrl === 'string' ? { finalUrl } : {}),
        ...(typeof item.error === 'string' ? { error: item.error } : {}),
        ...(typeof item.fileSize === 'number' ? { fileSize: item.fileSize } : {}),
        ...(typeof byExtensionId === 'string' ? { byExtensionId } : {}),
      };
    });
  });
}

export async function retainFailedLiveNativeFiles(
  downloads: string,
  output: string,
  nativeAttempts: unknown,
  maxEntries: 4 | 8 | 14 = 4
) {
  assert([4, 8, 14].includes(maxEntries), 'Unsupported failed native entry bound');
  const names = await readdir(downloads);
  assert(names.length <= maxEntries, 'Failed profile has too many native entries to retain');
  const retained: Record<string, unknown>[] = [];
  let total = 0;
  for (const name of names) {
    assert.equal(basename(name), name, 'Native entry has an unsafe basename');
    const originalPath = join(downloads, name);
    const observed = await readOwnedNativeBytes(downloads, originalPath, 4 * 1024 * 1024);
    total += observed.bytes.length;
    assert(total <= 16 * 1024 * 1024, 'Failed live native retention exceeded total bound');
    const neutral = 'failure-native-' + (retained.length + 1) + '.bin';
    const retainedPath = join(output, neutral);
    await writeFile(retainedPath, observed.bytes, { flag: 'wx' });
    const verified = await readFile(retainedPath);
    assert.equal(sha256(verified), sha256(observed.bytes), 'Retained native copy differs');
    const attempts = Array.isArray(nativeAttempts)
      ? nativeAttempts.filter(
          (item) =>
            item && typeof item === 'object' && basename(String(item.filename ?? '')) === name
        )
      : [];
    retained.push({
      originalPath: observed.filename,
      originalBasename: name,
      bytes: observed.bytes.length,
      sha256: sha256(observed.bytes),
      retained: neutral,
      nativeAttempts: attempts,
    });
  }
  return retained;
}

const LIVE_SANDBOX_PROBE = `(() => {
  const info = typeof GM_info === 'object' && GM_info !== null ? GM_info : null;
  const globalInfo = typeof globalThis.GM_info === 'object' && globalThis.GM_info !== null
    ? globalThis.GM_info : null;
  return {
    scriptName: info?.script?.name ?? null,
    scriptVersion: info?.script?.version ?? null,
    scriptHandler: info?.scriptHandler ?? null,
    handlerVersion: info?.version ?? null,
    globalScriptName: globalInfo?.script?.name ?? null,
    globalHandler: globalInfo?.scriptHandler ?? null,
    grants: Array.isArray(info?.script?.grant) ? info.script.grant.slice(0, 24) : null,
    legacyDownloadType: typeof GM_download,
    modernDownloadType: typeof GM === 'object' ? typeof GM.download : 'undefined',
    globalLegacyDownloadType: typeof globalThis.GM_download,
    globalModernDownloadType: typeof globalThis.GM?.download,
    managerMode: info?.downloadMode ?? null
  };
})()`;

/** Bind the executed manager wrapper to the exact installed product body. */
export function bindInstalledUserscriptSource(installed: string, executed: string) {
  assert(Buffer.byteLength(installed, 'utf8') <= 4 * 1024 * 1024);
  assert(Buffer.byteLength(executed, 'utf8') <= 5 * 1024 * 1024);
  const headerEnd = /^\/\/ ==\/UserScript==[ \t]*\r?$/mu.exec(installed);
  assert(headerEnd, 'Installed userscript metadata boundary is missing');
  const body = installed.slice(headerEnd.index + headerEnd[0].length).trim();
  assert(body.length > 0, 'Installed userscript body is empty');
  const bodyOffsetUtf16 = executed.indexOf(body);
  assert(bodyOffsetUtf16 >= 0, 'Executed manager wrapper differs from installed product body');
  assert.equal(
    executed.indexOf(body, bodyOffsetUtf16 + 1),
    -1,
    'Installed product body is ambiguous in executed wrapper'
  );
  return {
    installedSha256: sha256(installed),
    wrapperSha256: sha256(executed),
    bodySha256: sha256(body),
    bodyBytes: Buffer.byteLength(body, 'utf8'),
    bodyOffsetUtf16,
  };
}

/** Observe only the selected owner's GM metadata callback in the exact installed product. */
export function createManagerPhotoApiObserver(
  context: BrowserContext,
  managerId: string,
  installed: string
): PhotoManagerApiObserver {
  assert(/^[a-p]{32}$/u.test(managerId), 'API observer manager identity is invalid');
  resolveUserscriptApiOnloadLine(installed);
  return async (page, requestedId, capture) => {
    assert.equal(page.context(), context, 'API observer page left its owned context');
    const target = new URL(page.url());
    assert(
      target.protocol === 'https:' &&
        target.hostname === 'x.com' &&
        !target.username &&
        !target.password &&
        !target.port &&
        !target.search &&
        !target.hash &&
        new RegExp(`^/[A-Za-z0-9_]{1,15}/status/${requestedId}$`, 'u').test(target.pathname),
      'API observer target is not the declared owner page'
    );
    const session = await context.newCDPSession(page);
    const scripts: Array<{ scriptId: string; url: string; executionContextId: number }> = [];
    let overflow = false;
    let detached = false;
    let stopped = false;
    let trace: ReturnType<typeof createInstalledUserscriptApiTrace> | null = null;
    let binding: Record<string, unknown> | null = null;
    const guard = createPreArmPauseGuard(session);
    const parsed = (item: { scriptId: string; url: string; executionContextId: number }) => {
      if (scripts.length >= 256) {
        overflow = true;
        return;
      }
      scripts.push(item);
    };
    const detach = async () => {
      if (!detached && !trace?.snapshot().debuggerDetached && !guard.snapshot().detached) {
        await withUserscriptTraceTimeout(session.detach(), 4000, 'API source observer detach');
      }
      detached = true;
    };
    session.on('Debugger.scriptParsed', parsed);
    guard.start();
    try {
      await withUserscriptTraceTimeout(
        session.send('Runtime.enable'),
        4000,
        'API source runtime enable'
      );
      await withUserscriptTraceTimeout(
        session.send('Debugger.enable'),
        4000,
        'API source debugger enable'
      );
      const candidates = scripts.filter(
        (item) =>
          item.url.includes(managerId) ||
          /(?:user-script|userscript|\.user\.js)/iu.test(item.url) ||
          item.url === ''
      );
      assert(
        !overflow && candidates.length <= 64,
        'Installed API script discovery exceeded its bound'
      );
      let selected: { scriptId: string; responseLine: number } | null = null;
      const discoveryDeadline = Date.now() + 12_000;
      for (const item of candidates) {
        assert(Date.now() < discoveryDeadline, 'Installed API source discovery timed out');
        const value = await withUserscriptTraceTimeout(
          session.send('Debugger.getScriptSource', { scriptId: item.scriptId }),
          4000,
          'API source read'
        ).catch(() => null);
        const text = value?.scriptSource;
        if (
          !text ||
          Buffer.byteLength(text, 'utf8') > 5 * 1024 * 1024 ||
          !text.includes('function downloadSingleFile(')
        ) {
          continue;
        }
        const product = bindInstalledUserscriptSource(installed, text);
        const location = resolveUserscriptApiOnloadLine(text);
        assert(!selected, 'Installed API product source is ambiguous');
        assert(
          Number.isSafeInteger(item.executionContextId) && item.executionContextId > 0,
          'Installed API source realm is unavailable'
        );
        selected = { scriptId: item.scriptId, responseLine: location.lineNumber };
        binding = {
          ...product,
          scriptId: item.scriptId,
          executionContextId: item.executionContextId,
          responseLine: location.lineNumber,
          parsedScripts: scripts.length,
          candidates: candidates.length,
        };
      }
      assert(selected && binding, 'Installed API product source was not uniquely identified');
      guard.assertClean();
      trace = createInstalledUserscriptApiTrace({
        session,
        scriptId: selected.scriptId,
        responseLine: selected.responseLine,
        requestedId,
        onResponse: capture,
      });
      await trace.arm();
      await guard.handoff();
      session.off('Debugger.scriptParsed', parsed);
      return {
        snapshot: () => ({
          ...trace!.snapshot(),
          sourceBinding: binding,
          sessionDetached: detached,
        }),
        async stop() {
          if (stopped) {
            return;
          }
          try {
            await trace!.stop();
          } finally {
            session.off('Debugger.scriptParsed', parsed);
            await guard.stop();
            await detach();
            stopped = true;
          }
        },
      };
    } catch (error) {
      try {
        if (trace) {
          await trace.stop();
        }
      } catch {
        /* The outer failed visit remains unverified. */
      }
      try {
        await guard.stop();
      } finally {
        session.off('Debugger.scriptParsed', parsed);
        await detach();
      }
      throw error;
    }
  };
}

export function resolveUserscriptGMCallLine(source: string): number | null {
  const lines = source.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^\s*function downloadViaGM\(/u.test(line));
  if (start < 0) {
    const older = lines.findIndex((line) => /^\s*const handle = gmDownloadModern\(\{/u.test(line));
    if (older < 0) {
      return null;
    }
    const next = lines.findIndex(
      (line, index) =>
        index > older && index <= older + 15 && /^\s*if \(settled\) return;/u.test(line)
    );
    assert(next > older, 'Older installed GM call return site changed');
    return next;
  }
  const end = lines.findIndex((line, index) => index > start && /^\s*function \w+\(/u.test(line));
  const range = lines.slice(start, end < 0 ? undefined : end);
  const calls = range.flatMap((line, index) =>
    /^\s*Promise\.resolve\(handle\)\.then\(/u.test(line) ? [start + index] : []
  );
  assert.equal(calls.length, 1, 'Expected one installed GM call return site');
  assert(
    range.some((line) => /^\s*handle = gmDownload\(\{/u.test(line)),
    'GM call source changed before return capture'
  );
  return calls[0]!;
}

/** Optional probe sites inside the exact installed adapter source. */
export function resolveUserscriptGMCallerLines(
  source: string
): { modern: number; legacy: number } | null {
  const lines = source.split(/\r?\n/u);
  const starts = lines.flatMap((line, index) =>
    /^\s*function getUserscript\(\) \{/u.test(line) ? [index] : []
  );
  if (starts.length !== 1) {
    return null;
  }
  const start = starts[0]!;
  const adapter = lines.slice(start, start + 80);
  if (
    !adapter.some((line) =>
      /^\s*const gmDownloadModern = asFunction\(g\.download\);/u.test(line)
    ) ||
    !adapter.some((line) =>
      /^\s*const gmDownloadLegacy = asFunction\(g\.downloadLegacy\);/u.test(line)
    )
  ) {
    return null;
  }
  const modern = adapter.flatMap((line, index) =>
    /^\s*if \(gmDownloadModern\) return downloadViaGM\("GM\.download", gmDownloadModern, url, filename, signal\);/u.test(
      line
    )
      ? [start + index]
      : []
  );
  const legacy = adapter.flatMap((line, index) =>
    /^\s*if \(gmDownloadLegacy\) return downloadViaGM\("GM_download", gmDownloadLegacy, url, filename, signal\);/u.test(
      line
    )
      ? [start + index]
      : []
  );
  return modern.length === 1 && legacy.length === 1
    ? { modern: modern[0]!, legacy: legacy[0]! }
    : null;
}

function diagnosticScriptUrl(value: string): string {
  try {
    const parsed = new URL(value);
    return (parsed.origin + parsed.pathname).slice(0, 256);
  } catch {
    return value.split(/[?#]/u)[0]!.slice(0, 256);
  }
}

function livePhotoIdentity(target: LiveFilenameTarget) {
  const statusPath = new URL(target.pageUrl).pathname;
  const match = /^\/([A-Za-z0-9_]{1,15})\/status\/([1-9]\d*)$/u.exec(statusPath);
  assert(match, 'Live photo target has no exact status identity');
  return { statusPath, identity: { handle: match[1]!, statusId: match[2]! } };
}

/** Bind the displayed image and the hit-tested action; X may render them as siblings. */
export async function openUserscriptLivePhoto(
  page: Page,
  target: LiveFilenameTarget,
  output: string
) {
  const { statusPath, identity } = livePhotoIdentity(target);
  const readinessHandle = await page.waitForFunction(inspectLiveTargetDocument, identity, {
    timeout: 30_000,
    polling: 100,
  });
  const readiness = await readinessHandle.jsonValue().finally(() => readinessHandle.dispose());
  assert(readiness && readiness.state === 'ready', 'Live status image is not ready');
  assert.equal(readiness.target.kind, 'image', 'Live status target is not one image');
  const imageTarget = readiness.target;
  const sourceMedia = /^\/media\/([A-Za-z0-9_-]{1,40})(?:\.(?:jpg|jpeg|png|webp|gif))?$/u.exec(
    imageTarget.imageSource.path
  );
  assert.equal(imageTarget.imageSource.host, 'pbs.twimg.com');
  assert.equal(sourceMedia?.[1], target.mediaBasename, 'Live image differs from reported media');
  const imageReference = await page.waitForFunction(
    resolveLiveImageDocument,
    { identity, target: imageTarget },
    { timeout: 30_000, polling: 100 }
  );
  const image = imageReference.asElement() as ElementHandle<HTMLImageElement> | null;
  if (!image) {
    await imageReference.dispose();
    throw new Error('Live image did not resolve to one element');
  }
  let action: ElementHandle<HTMLAnchorElement> | null = null;
  try {
    await image.scrollIntoViewIfNeeded({ timeout: 20_000 });
    const hit = await inspectHitTestedAction(image, identity, imageTarget);
    assert(hit, 'Live photo has no owned hit-tested action');
    const photoSuffix = hit.actionPath.slice(statusPath.length);
    assert(
      hit.actionPath.toLowerCase().startsWith(statusPath.toLowerCase() + '/photo/') &&
        /^\/photo\/[1-9]\d*$/u.test(photoSuffix) &&
        hit.duplicateActionCount === 1,
      'Live photo action path or uniqueness changed'
    );
    const actionReference = await image.evaluateHandle(resolveLiveImageActionDocument, {
      actionIndex: hit.actionIndex,
      compactQuote: false,
    });
    action = actionReference.asElement() as ElementHandle<HTMLAnchorElement> | null;
    if (!action) {
      await actionReference.dispose();
      throw new Error('Live photo action detached');
    }
    const beforeScreenshot = 'userscript-live-entry-before.png';
    await page.screenshot({ path: join(output, beforeScreenshot), timeout: 5_000 });
    const binding = await action.evaluate(
      (element, expected) => {
        const image = expected.image;
        const article = image.closest('article');
        if (
          !(element instanceof HTMLAnchorElement) ||
          !(image instanceof HTMLImageElement) ||
          !image.isConnected ||
          !article ||
          element.closest('article') !== article ||
          !image.complete ||
          image.naturalWidth <= 0
        ) {
          return null;
        }
        const anchors = [...article.querySelectorAll<HTMLAnchorElement>('a[href]')];
        if (anchors.indexOf(element) !== expected.actionIndex) {
          return null;
        }
        const actionUrl = new URL(element.href, location.href);
        const imageUrl = new URL(image.currentSrc || image.src);
        if (
          !['x.com', 'twitter.com'].includes(actionUrl.hostname.toLowerCase()) ||
          actionUrl.pathname !== expected.actionPath ||
          imageUrl.origin !== 'https://pbs.twimg.com' ||
          imageUrl.pathname !== expected.imagePath ||
          !anchors.some((anchor) => {
            try {
              return (
                anchor.closest('article') === article &&
                new URL(anchor.href, location.href).pathname.toLowerCase() ===
                  expected.statusPath.toLowerCase()
              );
            } catch {
              return false;
            }
          })
        ) {
          return null;
        }
        const rectangle = image.getBoundingClientRect();
        const x = Math.max(0, Math.min(innerWidth - 1, rectangle.left + rectangle.width / 2));
        const y = Math.max(0, Math.min(innerHeight - 1, rectangle.top + rectangle.height / 2));
        const topAction = document
          .elementsFromPoint(x, y)
          .map((candidate) => candidate.closest('a[href]'))
          .find(Boolean);
        if (topAction !== element) {
          return null;
        }
        return {
          imageSource: image.currentSrc || image.src,
          actionUrl: element.href,
          width: image.naturalWidth,
          height: image.naturalHeight,
          actionIndex: expected.actionIndex,
        };
      },
      {
        image,
        actionIndex: hit.actionIndex,
        actionPath: hit.actionPath,
        imagePath: imageTarget.imageSource.path,
        statusPath,
      }
    );
    assert(binding, 'Live displayed photo and hit-tested action were not bound');
    await action.click();
    return { readiness: imageTarget, action: hit, binding, beforeScreenshot };
  } finally {
    await action?.dispose();
    await imageReference.dispose();
  }
}

async function captureUserscriptLiveEntryFailure(
  page: Page,
  target: LiveFilenameTarget,
  output: string
): Promise<Record<string, unknown>> {
  const { statusPath, identity } = livePhotoIdentity(target);
  const evidence: Record<string, unknown> = {
    url: diagnosticScriptUrl(page.url()),
    title: await page.title().then(
      (value) => value.slice(0, 160),
      () => null
    ),
    screenshot: 'not-captured',
  };
  evidence.candidates = await page
    .evaluate(inspectLiveCandidateDocument, identity)
    .catch(() => null);
  evidence.dom = await page
    .evaluate(
      ({ statusPath, mediaBasename }) => {
        const articles = document.querySelectorAll('article');
        const links = [...document.querySelectorAll<HTMLAnchorElement>('article a[href]')].slice(
          0,
          256
        );
        const exactStatusLinks = links.filter((anchor) => {
          try {
            return (
              new URL(anchor.href, location.href).pathname.toLowerCase() ===
              statusPath.toLowerCase()
            );
          } catch {
            return false;
          }
        }).length;
        const selectedImages = [...document.querySelectorAll<HTMLImageElement>('img')]
          .slice(0, 256)
          .flatMap((image) => {
            try {
              const source = new URL(image.currentSrc || image.src);
              const media =
                /^\/media\/([A-Za-z0-9_-]{1,40})(?:\.(?:jpg|jpeg|png|webp|gif))?$/u.exec(
                  source.pathname
                );
              if (source.hostname !== 'pbs.twimg.com' || media?.[1] !== mediaBasename) {
                return [];
              }
              const article = image.closest('article');
              return [
                {
                  sourcePath: source.pathname,
                  articleIndex: article ? [...articles].indexOf(article) : -1,
                  loaded: image.complete && image.naturalWidth > 0,
                  ownStatusLinkCount: article
                    ? [...article.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(
                        (anchor) => {
                          try {
                            return (
                              anchor.closest('article') === article &&
                              new URL(anchor.href, location.href).pathname.toLowerCase() ===
                                statusPath.toLowerCase()
                            );
                          } catch {
                            return false;
                          }
                        }
                      ).length
                    : 0,
                },
              ];
            } catch {
              return [];
            }
          });
        return {
          readyState: document.readyState,
          articleCount: Math.min(articles.length, 100),
          articleOverflow: articles.length > 100,
          exactStatusLinkCount: Math.min(exactStatusLinks, 100),
          selectedImages: selectedImages.slice(0, 8),
          selectedImageOverflow: selectedImages.length > 8,
          loginLinkCount: Math.min(
            document.querySelectorAll('a[href="/login"], a[href*="/i/flow/login"]').length,
            20
          ),
          dialogCount: Math.min(document.querySelectorAll('dialog, [role="dialog"]').length, 20),
        };
      },
      { statusPath, mediaBasename: target.mediaBasename }
    )
    .catch(() => null);
  try {
    await page.screenshot({
      path: join(output, 'userscript-live-entry-failure.png'),
      timeout: 5_000,
    });
    evidence.screenshot = 'userscript-live-entry-failure.png';
  } catch (error) {
    evidence.screenshotError = error instanceof Error ? error.name : typeof error;
  }
  return evidence;
}

/** Fresh owned manager profile for the declared 20/40 photo-only qualification. */
export async function runUserscriptPhotoCollectionInstallation(options: {
  chromium: BrowserType;
  root: string;
  output: string;
  browserName: string;
  headless: boolean;
  contract: PhotoCollectionContract;
}) {
  const { chromium, root, output, browserName, headless, contract } = options;
  assert(['chrome', 'msedge'].includes(browserName));
  await mkdir(output, { recursive: true });
  const source = await readFile(join(root, 'dist/xcom-enhanced-gallery.user.js'));
  const profile = await mkdtemp(join(root, PROFILE_PREFIX));
  assertOwned(root, profile);
  const downloads = join(profile, 'downloads');
  await mkdir(downloads);
  await mkdir(join(profile, 'Default'));
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      download: {
        default_directory: downloads,
        prompt_for_download: false,
        directory_upgrade: true,
      },
    })
  );
  const receipt: Record<string, unknown> = {
    status: 'failed',
    scope:
      'fresh installed Tampermonkey public 20/40 photo collection; no full actual-site campaign',
    sourceSha256: sha256(source),
    browserName,
    cleanup: {},
  };
  const cleanup = receipt.cleanup as Record<string, unknown>;
  const cleanupErrors: unknown[] = [];
  let primaryError: unknown;
  let context: BrowserContext | undefined;
  let cdp: CDPSession | undefined;
  let managerId: string | undefined;
  let managerPage: Page | undefined;
  let observer: ReturnType<typeof createBrowserDownloadObserver> | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: browserName,
      headless,
      acceptDownloads: true,
      downloadsPath: downloads,
      locale: 'en-US',
      viewport: { width: 1280, height: 800 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging'],
    });
    const browser = context.browser();
    assert(browser, 'Owned manager context has no browser');
    receipt.browserVersion = browser.version();
    receipt.profileTransport = 'public network without fixture host mappings or SPKI exception';
    await enableDeveloperMode(context, browserName);
    await verifyDownloadDirectory(context, downloads);
    cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true });
    ({ id: managerId } = await cdp.send('Extensions.loadUnpacked', {
      path: join(root, 'test-tools/userscript-manager'),
    }));
    assert(typeof managerId === 'string');
    receipt.manager = await installUserscript(
      context,
      managerId,
      root,
      output,
      browserName,
      sha256(source),
      profile,
      (ask, id, ownedContext) =>
        inspectAndAllowNativeManagerPermission(
          cdp!,
          root,
          output,
          profile,
          browserName,
          ask,
          id,
          ownedContext
        )
    );
    managerPage = await context.newPage();
    await managerPage.goto(`chrome-extension://${managerId}/options.html`);
    assert(isOwnedManagerOptionsUrl(managerPage.url(), managerId));
    observer = createBrowserDownloadObserver(cdp);
    const focused = await runLivePhotoCollection({
      context,
      extensionId: managerId,
      contract,
      downloads,
      output,
      managerObserver: observer,
      managerApiObserver: createManagerPhotoApiObserver(
        context,
        managerId,
        source.toString('utf8')
      ),
    });
    receipt.focused = focused;
    assert.equal(focused.status, 'observed', 'Manager photo collection proof is incomplete');
    receipt.status = 'observed';
  } catch (error) {
    primaryError = error;
    receipt.error = safeRouteError(error);
  } finally {
    if (observer) {
      receipt.browserDownloadEvents = observer.events();
      observer.dispose();
      cleanup.downloadObserverRemoved = true;
    }
    if (managerPage) {
      await managerPage.close().then(
        () => {
          cleanup.managerPageClosed = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    if (cdp && managerId) {
      await cdp.send('Extensions.uninstall', { id: managerId }).then(
        () => {
          cleanup.managerUninstalled = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    if (context) {
      await context.close().then(
        () => {
          cleanup.browserClosed = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    let failureRetained = true;
    if (primaryError || cleanupErrors.length) {
      try {
        receipt.failedNativeRetention = await retainFailedLiveNativeFiles(downloads, output, [], 8);
      } catch (error) {
        failureRetained = false;
        cleanupErrors.push(error);
        cleanup.failureRetentionError = safeRouteError(error);
      }
    }
    if ((cleanup.browserClosed || !context) && failureRetained) {
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).then(
        () => {
          cleanup.profileRemoved = true;
        },
        (error) => cleanupErrors.push(error)
      );
    } else {
      cleanup.profilePreserved = true;
    }
    if (cleanupErrors.length) {
      receipt.status = 'failed';
      cleanup.errors = cleanupErrors.map(safeRouteError);
    }
    await writeFile(
      join(output, 'userscript-photo-collection-installation.json'),
      JSON.stringify(receipt, null, 2),
      { flag: 'wx', mode: 0o600 }
    );
  }
  if (primaryError && cleanupErrors.length) {
    throw new AggregateError(
      [primaryError, ...cleanupErrors],
      'Photo manager qualification and cleanup failed'
    );
  }
  if (primaryError) {
    throw primaryError;
  }
  if (cleanupErrors.length) {
    throw new AggregateError(cleanupErrors, 'Photo manager cleanup failed');
  }
  return receipt;
}

/** Fresh manager profile: one observed live save and one repeat after diagnostics are removed. */
export async function runUserscriptLiveInstallation(options: {
  chromium: BrowserType;
  root: string;
  output: string;
  browserName: string;
  headless: boolean;
  target: LiveFilenameTarget;
}) {
  const { chromium, root, output, browserName, headless, target } = options;
  assert(['chrome', 'msedge'].includes(browserName));
  assert.equal(target.pageUrl, new URL(target.pageUrl).href);
  await mkdir(output, { recursive: true });
  const source = await readFile(join(root, 'dist/xcom-enhanced-gallery.user.js'));
  const profile = await mkdtemp(join(root, PROFILE_PREFIX));
  assertOwned(root, profile);
  const downloads = join(profile, 'downloads');
  await mkdir(downloads);
  await mkdir(join(profile, 'Default'));
  await writeFile(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      download: {
        default_directory: downloads,
        prompt_for_download: false,
        directory_upgrade: true,
      },
    })
  );
  const receipt: Record<string, unknown> = {
    schemaVersion: 1,
    status: 'incomplete',
    target,
    sourceSha256: sha256(source),
    browserName,
    scope: 'fresh installed manager and public X photo; original user profile unverified',
    saves: [],
    nativeAttempts: [],
    cleanup: {},
  };
  let context: BrowserContext | undefined;
  let cdp: CDPSession | undefined;
  let debuggerSession: CDPSession | undefined;
  let page: Page | undefined;
  let managerPage: Page | undefined;
  let managerId: string | undefined;
  let observer: ReturnType<typeof createBrowserDownloadObserver> | undefined;
  let pauseGuard: ReturnType<typeof createPreArmPauseGuard> | undefined;
  let frameTrace: InstalledUserscriptFrameTrace | undefined;
  let primaryError: unknown;
  let dispatchedClicks = 0;
  const cleanupErrors: unknown[] = [];
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: browserName,
      headless,
      acceptDownloads: true,
      downloadsPath: downloads,
      locale: 'en-US',
      viewport: { width: 1280, height: 800 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging'],
    });
    const browser = context.browser();
    assert(browser);
    receipt.browserVersion = browser.version();
    receipt.profileTransport = 'public network without fixture host mappings or SPKI exception';
    await enableDeveloperMode(context, browserName);
    await verifyDownloadDirectory(context, downloads);
    cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true });
    ({ id: managerId } = await cdp.send('Extensions.loadUnpacked', {
      path: join(root, 'test-tools/userscript-manager'),
    }));
    assert(typeof managerId === 'string');
    const manager = await installUserscript(
      context,
      managerId,
      root,
      output,
      browserName,
      sha256(source),
      profile,
      (ask, id, ownedContext) =>
        inspectAndAllowNativeManagerPermission(
          cdp!,
          root,
          output,
          profile,
          browserName,
          ask,
          id,
          ownedContext
        )
    );
    receipt.manager = manager;
    observer = createBrowserDownloadObserver(cdp);
    managerPage = await context.newPage();
    await managerPage.goto('chrome-extension://' + managerId + '/options.html');
    assert(isOwnedManagerOptionsUrl(managerPage.url(), managerId));
    page = await context.newPage();
    debuggerSession = await context.newCDPSession(page);
    const scripts: Array<{ scriptId: string; url: string; executionContextId: number }> = [];
    let scriptOverflow = 0;
    debuggerSession.on(
      'Debugger.scriptParsed',
      (item: { scriptId: string; url: string; executionContextId: number }) => {
        if (scripts.length < 256) {
          scripts.push(item);
        } else {
          scriptOverflow += 1;
        }
      }
    );
    pauseGuard = createPreArmPauseGuard(debuggerSession);
    pauseGuard.start();
    await debuggerSession.send('Runtime.enable');
    await debuggerSession.send('Debugger.enable');
    const navigation = await page.goto(target.pageUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    receipt.liveNavigation = {
      responseStatus: navigation?.status() ?? null,
      finalUrl: diagnosticScriptUrl(page.url()),
    };
    assert.equal(page.url(), target.pageUrl, 'Live status navigated away');
    pauseGuard.assertClean();
    const liveEntry = await openUserscriptLivePhoto(page, target, output);
    receipt.liveEntryReadiness = liveEntry.readiness;
    receipt.liveEntryAction = liveEntry.action;
    receipt.actionBinding = liveEntry.binding;
    receipt.liveEntryBeforeScreenshot = liveEntry.beforeScreenshot;
    const gallery = page.locator('[data-xeg-gallery-container]');
    await gallery.waitFor({ state: 'visible', timeout: 20_000 });
    assert.equal(
      await gallery.evaluate(
        (element) => element instanceof HTMLDialogElement && element.matches(':modal')
      ),
      true
    );
    const selected = await gallery.evaluate((element, mediaBasename) => {
      const toolbar = element.querySelector('[data-gallery-element="toolbar"]');
      const index = toolbar?.getAttribute('data-focused-index');
      const item = element.querySelector(
        '[data-gallery-element="item"][data-index="' + index + '"]'
      );
      const image = item?.querySelector('img');
      if (
        !(image instanceof HTMLImageElement) ||
        !image.complete ||
        image.naturalWidth <= 0 ||
        toolbar?.getAttribute('data-current-index') !== index
      ) {
        return null;
      }
      const source = new URL(image.currentSrc || image.src);
      const sourceMedia = /^\/media\/([A-Za-z0-9_-]{1,40})(?:\.(?:jpg|jpeg|png|webp|gif))?$/u.exec(
        source.pathname
      );
      return source.origin === 'https://pbs.twimg.com' && sourceMedia?.[1] === mediaBasename
        ? { index, source: image.currentSrc || image.src }
        : null;
    }, target.mediaBasename);
    assert(selected, 'Live gallery selection differs from reported photo');
    receipt.gallerySelection = selected;
    const sourceLookup: Record<string, unknown> = {
      parsedCount: scripts.length,
      overflow: scriptOverflow,
      taskCandidates: scripts
        .filter(
          (item) =>
            item.url.includes(managerId!) ||
            /(?:user-script|userscript|\.user\.js)/iu.test(item.url)
        )
        .slice(0, 16)
        .map((item) => ({
          url: diagnosticScriptUrl(item.url),
          executionContextId: item.executionContextId,
        })),
      matches: [],
    };
    receipt.scriptSourceLookup = sourceLookup;
    let script:
      | {
          scriptId: string;
          url: string;
          executionContextId: number;
          lineNumber: number;
          gmCallLine: number | null;
          gmCallKind: 'shared' | 'older-modern' | null;
          gmCallerLines: { modern: number; legacy: number } | null;
          sha256: string;
          productBody: ReturnType<typeof bindInstalledUserscriptSource>;
        }
      | undefined;
    for (const item of scripts) {
      const result = await debuggerSession
        .send('Debugger.getScriptSource', {
          scriptId: item.scriptId,
        })
        .catch(() => null);
      const text = result?.scriptSource;
      if (!text || text.length > 5_000_000 || !text.includes('function downloadSingleFile(')) {
        continue;
      }
      const location = resolveFilenameCaptureLine(text);
      (sourceLookup.matches as Record<string, unknown>[]).push({
        url: diagnosticScriptUrl(item.url),
        executionContextId: item.executionContextId,
        sha256: location.expectedSourceSha256,
      });
      assert(!script, 'Multiple installed XCOM download scripts');
      script = {
        ...item,
        lineNumber: location.lineNumber,
        gmCallLine: resolveUserscriptGMCallLine(text),
        gmCallerLines: resolveUserscriptGMCallerLines(text),
        gmCallKind: text.includes('function downloadViaGM(')
          ? 'shared'
          : text.includes('const handle = gmDownloadModern({')
            ? 'older-modern'
            : null,
        sha256: location.expectedSourceSha256,
        productBody: bindInstalledUserscriptSource(source.toString('utf8'), text),
      };
    }
    assert(script, 'Installed XCOM download source was not uniquely identified');
    pauseGuard.assertClean();
    assert(
      Number.isSafeInteger(script.executionContextId) && script.executionContextId > 0,
      'Installed XCOM script has no execution realm'
    );
    receipt.executedScript = script;
    const sandboxProbe = await debuggerSession
      .send('Runtime.evaluate', {
        contextId: script.executionContextId,
        expression: LIVE_SANDBOX_PROBE,
        returnByValue: true,
      })
      .catch(() => null);
    receipt.sandboxGlobalProbe = !sandboxProbe
      ? { status: 'transport-unavailable' }
      : sandboxProbe.exceptionDetails
        ? {
            status: 'expression-exception',
            text: String(sandboxProbe.exceptionDetails.text).slice(0, 160),
          }
        : { status: 'evaluated', value: sandboxProbe.result?.value ?? null };
    receipt.sandboxGlobalProbeScope = 'diagnostic-only; undefined does not establish API absence';
    assert(script.gmCallLine !== null && script.gmCallKind, 'Installed GM call site missing');
    frameTrace = createInstalledUserscriptFrameTrace({
      session: debuggerSession,
      scriptId: script.scriptId,
      filenameLine: script.lineNumber,
      gmCallLine: script.gmCallLine,
      gmCallKind: script.gmCallKind,
      gmCallerLines: script.gmCallerLines,
      target,
    });
    await frameTrace.arm();
    await pauseGuard.handoff();
    receipt.frameTraceArmed = frameTrace.snapshot();
    const button = gallery.locator(
      '[data-gallery-element="toolbar"] button[aria-label="Download"]'
    );
    const saves = receipt.saves as Record<string, unknown>[];
    let original: Buffer | undefined;
    let requestedName: string | undefined;
    let sentinelBytes: Buffer | undefined;
    let firstNativeName: string | undefined;
    for (let number = 1; number <= 2; number += 1) {
      assert.equal(
        await gallery
          .locator('[data-gallery-element="toolbar"]')
          .getAttribute('data-focused-index'),
        selected.index
      );
      const before: Set<number> = new Set(
        (await liveNativeInventory(managerPage)).map((item) => item.id)
      );
      const beforeFiles = new Set(await readdir(downloads));
      const since = observer.snapshot();
      dispatchedClicks += 1;
      await button.click();
      if (number === 1) {
        const captured: FrameMedia = await frameTrace.waitForMedia();
        receipt.selectedMedia = captured;
        receipt.sandbox = captured.gm ?? null;
        receipt.sandboxFrameGlobal = captured.frameGlobal;
        receipt.sandboxScope =
          'filename-frame visibility only; undefined does not establish API absence';
        const sourceUrl: unknown =
          (captured.downloadSource as { url?: unknown } | null)?.url ??
          captured.originalUrl ??
          captured.url;
        assert(isLiveFilenameOriginal(sourceUrl, target), 'Selected original source differs');
        const sourceUrlText = sourceUrl as string;
        const format = new URL(sourceUrlText).searchParams.get('format');
        assert(format);
        requestedName = expectedLiveFilename(captured, format);
        receipt.expectedFilename = requestedName;
        receipt.generatedFilename = captured.generatedFilename;
        receipt.selectedSource = sourceUrlText;
        const reference = await fetchBoundedLiveOriginal(sourceUrlText, format);
        original = reference.bytes;
        receipt.independentOriginal = {
          bytes: reference.contentLength,
          sha256: sha256(reference.bytes),
          contentType: reference.contentType,
          transport: 'independent bounded Node GET without redirect',
        };
      }
      const native: LiveNativeItem = await waitFor<LiveNativeItem>(
        async (): Promise<LiveNativeItem | undefined> => {
          const added: LiveNativeItem[] = (await liveNativeInventory(managerPage!)).filter(
            (item) => !before.has(item.id)
          );
          assert(added.length <= 1, 'One live click created multiple native IDs');
          const attempts = receipt.nativeAttempts as Record<string, unknown>[];
          const current = added[0];
          if (
            current &&
            !attempts.some(
              (item) =>
                item.number === number && item.id === current.id && item.state === current.state
            )
          ) {
            assert(attempts.length < 16, 'Live native observation bound exceeded');
            attempts.push({
              number,
              id: current.id,
              state: current.state,
              url: current.url,
              finalUrl: current.finalUrl ?? null,
              filename: current.filename,
              byExtensionId: current.byExtensionId ?? null,
              error: current.error ?? null,
            });
          }
          if (added[0]?.state === 'interrupted') {
            throw new Error('Native download interrupted: ' + added[0].error);
          }
          return added[0]?.state === 'complete' ? added[0] : undefined;
        },
        'unique live native completion',
        30_000
      );
      assert.equal(
        native.byExtensionId,
        managerId,
        'New native ID is not owned by the installed manager'
      );
      assert(original && requestedName);
      const newNames = (await readdir(downloads)).filter(
        (name) => !beforeFiles.has(name) && !name.endsWith('.crdownload')
      );
      assert.equal(newNames.length, 1, 'One live click must save one new original file');
      const observedName = newNames[0]!;
      assert.equal(
        resolve(native.filename),
        resolve(downloads, observedName),
        'Native ID did not own the sole new file'
      );
      const { bytes } = await readExactDownloadFile(join(downloads, observedName), original.length);
      assert.equal(
        sha256(bytes),
        sha256(original),
        'Native original bytes differ from independent GET'
      );
      await observer.flush();
      const eventCount: number = observer.snapshot() - since;
      assert(eventCount <= 1, 'One live click created multiple CDP downloads');
      const cdpItem: (BrowserDownloadBegin & BrowserDownloadStatus) | null = eventCount
        ? await observer.waitForCompletion(since)
        : null;
      if (cdpItem) {
        assert.equal(cdpItem.url, native.url, 'CDP GUID and native ID identify different URLs');
        assert.equal(cdpItem.receivedBytes, bytes.length);
      }
      const sourceUrl = receipt.selectedSource as string;
      assert(
        native.url === sourceUrl ||
          native.url.startsWith('blob:https://x.com/') ||
          native.url.startsWith('blob:chrome-extension://' + managerId + '/'),
        'Native URL is not the selected original or an owned Blob'
      );
      const nameConforms = liveFilenameConforms(observedName, requestedName);
      const retained =
        'live-original-' + number + '.' + (new URL(sourceUrl).searchParams.get('format') ?? 'bin');
      await writeFile(join(output, retained), bytes, { flag: 'wx' });
      saves.push({
        number,
        nativeId: native.id,
        nativeUrl: native.url,
        nativeState: native.state,
        nativeFinalUrl: native.finalUrl ?? null,
        nativeOriginalPath: native.filename,
        byExtensionId: native.byExtensionId,
        cdpGuid: cdpItem?.guid ?? null,
        cdpSuggestedFilename: cdpItem?.suggestedFilename ?? null,
        requestedFilename: requestedName,
        observedFilename: observedName,
        productObservedName: null,
        nameConforms,
        bytes: bytes.length,
        sha256: sha256(bytes),
        retained,
      });
      if (number === 1) {
        const call: FrameGmCall = await frameTrace.waitForGmCall();
        receipt.gmCalls = [call];
        assert.equal(call.args.url, sourceUrl);
        assert.equal(call.args.name, requestedName);
        receipt.route = { kind: 'GM', apiName: call.apiName };
        const traceStop: {
          removed: boolean;
          debuggerDisabled: boolean;
          debuggerDetached: boolean;
          errors: string[];
        } = await frameTrace.stop();
        receipt.frameTrace = frameTrace.snapshot();
        assert(traceStop.removed && traceStop.debuggerDisabled);
        receipt.diagnosticsRemovedBeforeRepeat = true;
        const gm = (receipt.sandbox as FrameMedia['gm'] | null) ?? null;
        receipt.gmInfoVisibility = {
          scope: 'filename-utility-frame-diagnostic-only',
          scriptNameMatches: gm?.scriptName == null ? null : gm.scriptName === SCRIPT_NAME,
          handlerMatches: gm?.handler == null ? null : gm.handler === 'Tampermonkey',
          versionMatches: gm?.version == null ? null : gm.version === manager.managerVersion,
          grantsIncludeDownload: gm?.grants == null ? null : gm.grants.includes('GM_download'),
        };
        assert.equal(
          receipt.generatedFilename,
          requestedName,
          'Executed product filename differs from independent MediaInfo policy'
        );
        assert(nameConforms, 'First native filename differs from selected attachment policy');
        firstNativeName = observedName;
        const sentinelName = browserFilename(requestedName, 1);
        assert(
          !(await readdir(downloads)).includes(sentinelName),
          'Sentinel candidate already exists'
        );
        sentinelBytes = Buffer.from('xeg-owned-distinct-same-name-sentinel-495');
        assert.notEqual(sha256(sentinelBytes), sha256(original));
        await writeFile(join(downloads, sentinelName), sentinelBytes, { flag: 'wx' });
        receipt.sameNameSentinel = {
          filename: sentinelName,
          sha256: sha256(sentinelBytes),
          firstOriginal: observedName,
        };
      } else {
        assert(sentinelBytes && firstNativeName);
        assert.equal(
          observedName,
          browserFilename(requestedName, 2),
          'Repeat did not use the expected conflict suffix'
        );
        const sentinel = await readExactDownloadFile(
          join(downloads, browserFilename(requestedName, 1)),
          sentinelBytes.length
        );
        assert.equal(
          sha256(sentinel.bytes),
          sha256(sentinelBytes),
          'Distinct same-name sentinel was overwritten'
        );
        const first = await readExactDownloadFile(
          join(downloads, firstNativeName),
          original.length
        );
        assert.equal(
          sha256(first.bytes),
          sha256(original),
          'First native original was overwritten'
        );
        receipt.sameNameSentinelPreserved = true;
      }
      assert(nameConforms, 'Observed native filename differs from selected attachment policy');
    }
    receipt.status = 'observed';
  } catch (error) {
    primaryError = error;
    receipt.status = 'failed';
    receipt.error = safeRouteError(error);
    if (page && dispatchedClicks === 0) {
      receipt.liveEntryFailure = await captureUserscriptLiveEntryFailure(
        page,
        target,
        output
      ).catch((captureError) => ({ captureError: safeRouteError(captureError) }));
    }
  } finally {
    const cleanup = receipt.cleanup as Record<string, unknown>;
    receipt.dispatchedClicks = dispatchedClicks;
    if (observer) {
      receipt.browserDownloadEvents = observer.events();
    }
    if (frameTrace && !receipt.diagnosticsRemovedBeforeRepeat) {
      try {
        const stopped = await frameTrace.stop();
        receipt.frameTrace = frameTrace.snapshot();
        cleanup.frameTraceStopped = stopped.removed && stopped.debuggerDisabled;
      } catch (error) {
        receipt.frameTrace = frameTrace.snapshot();
        cleanupErrors.push(error);
        cleanup.frameTraceStopError = safeRouteError(error);
      }
    }
    if (pauseGuard) {
      try {
        cleanup.preArmPauseGuard = await pauseGuard.stop();
      } catch (error) {
        cleanupErrors.push(error);
        cleanup.preArmPauseGuardError = safeRouteError(error);
      }
    }
    if (
      debuggerSession &&
      (frameTrace?.snapshot().debuggerDetached || pauseGuard?.snapshot().detached)
    ) {
      cleanup.debuggerDetached = true;
    } else if (debuggerSession) {
      await debuggerSession.detach().then(
        () => {
          cleanup.debuggerDetached = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    observer?.dispose();
    cleanup.downloadObserverRemoved = Boolean(observer);
    if (managerPage) {
      await managerPage.close().then(
        () => {
          cleanup.managerPageClosed = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    if (page) {
      await page.close().then(
        () => {
          cleanup.livePageClosed = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    if (cdp && managerId) {
      await cdp.send('Extensions.uninstall', { id: managerId }).then(
        () => {
          cleanup.managerUninstalled = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    if (context) {
      await context.close().then(
        () => {
          cleanup.browserClosed = true;
        },
        (error) => cleanupErrors.push(error)
      );
    }
    let failureRetentionComplete = true;
    if (dispatchedClicks > 0 && (primaryError || cleanupErrors.length)) {
      try {
        const retained = await retainFailedLiveNativeFiles(
          downloads,
          output,
          receipt.nativeAttempts
        );
        receipt.failedNativeRetention = retained;
        failureRetentionComplete = retained.length > 0;
        if (!failureRetentionComplete) {
          cleanup.failureRetentionError = 'No native file remained after a dispatched save';
        }
      } catch (error) {
        failureRetentionComplete = false;
        cleanupErrors.push(error);
        cleanup.failureRetentionError = safeRouteError(error);
      }
    }
    if ((cleanup.browserClosed || !context) && failureRetentionComplete) {
      try {
        assertOwned(root, profile);
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        cleanup.profileRemoved = true;
      } catch (error) {
        cleanupErrors.push(error);
      }
    } else {
      cleanup.profilePreserved = true;
      cleanup.profilePreservedReason = failureRetentionComplete
        ? 'browser-close-failed'
        : 'native-retention-unverified';
    }
    cleanup.errors = cleanupErrors.map(safeRouteError);
    if (cleanupErrors.length) {
      receipt.status = 'failed';
    }
    await writeFile(join(output, 'userscript-live-result.json'), JSON.stringify(receipt, null, 2));
  }
  if (primaryError || cleanupErrors.length) {
    throw new AggregateError(
      [...(primaryError ? [primaryError] : []), ...cleanupErrors],
      'Installed userscript live qualification failed'
    );
  }
  return receipt;
}
