// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Gallery state management with fine-grained signals
 *
 * Provides reactive gallery state management using Solid.js signals.
 * Gallery open/close transitions are committed through a dedicated session
 * update helper so subscribers observe a complete snapshot.
 *
 * @module gallery.signals
 */

import { clampIndex } from '@piesp/browser-core/util';
import { logger } from '@shared/logging/logger';
import type { MediaInfo } from '@shared/types/media.types';
import { createEventEmitter } from '@shared/utils/events/emitter';
import { batch, createSignal } from 'solid-js';
import {
  _setDownloadStatus,
  setBulkDownloadOutcome,
  setSingleDownloadOutcome,
} from './gallery-download-signals';
import {
  type NavigationDirection,
  resolveAdjacentNavigationTarget,
  resolveDisplayedIndex,
} from './gallery-navigation';
import {
  INITIAL_NAV_SOURCE,
  type NavigationSource,
  recordNavigation,
  resetNavigation,
  setNavIndex,
  setNavSource,
  setNavTimestamp,
} from './gallery-navigation-signals';

export type { NavigationSource };
export { recordNavigation, resetNavigation };

export interface GalleryState {
  readonly isOpen: boolean;
  readonly mediaItems: readonly MediaInfo[];
  readonly currentIndex: number;
  readonly error: string | null;
}

type GalleryErrorOwner = 'bulkDownload' | null;
const [errorOwnerSig, setErrorOwner] = createSignal<GalleryErrorOwner>(null);

interface GalleryNavigationSnapshot {
  readonly sessionRevision: number;
  readonly isOpen: boolean;
  readonly mediaItems: readonly MediaInfo[];
  readonly currentIndex: number;
  readonly focusedIndex: number | null;
  readonly recoveryScope: 'visible-tile' | 'visible-article' | 'api-supported-subset' | null;
}

export interface GalleryNavigateCompletePayload {
  readonly index: number;
  readonly trigger: NavigationSource;
}

const INITIAL_STATE: GalleryState = {
  isOpen: false,
  mediaItems: [],
  currentIndex: 0,
  error: null,
};

let _galleryIndexEvents: ReturnType<
  typeof createEventEmitter<{
    'navigate:complete': {
      readonly sessionRevision: number;
      readonly payload: GalleryNavigateCompletePayload;
    };
  }>
> | null = null;

function getGalleryIndexEvents() {
  if (!_galleryIndexEvents) {
    _galleryIndexEvents = createEventEmitter();
  }
  return _galleryIndexEvents;
}

export const galleryIndexEvents = {
  on(
    event: 'navigate:complete',
    listener: (payload: GalleryNavigateCompletePayload) => void
  ): VoidFunction {
    return getGalleryIndexEvents().on(event, ({ sessionRevision, payload }) => {
      if (sessionRevision === navigationSnapshot.sessionRevision) {
        listener(payload);
      }
    });
  },
};

const [isOpenSig, setIsOpenSig] = createSignal<boolean>(INITIAL_STATE.isOpen);
const [mediaItemsSig, setMediaItems] = createSignal<readonly MediaInfo[]>(INITIAL_STATE.mediaItems);
const [sessionRevisionSig, setSessionRevision] = createSignal(0);
const [recoveryScopeSig, setRecoveryScope] = createSignal<
  'visible-tile' | 'visible-article' | 'api-supported-subset' | null
>(null);
const [currentIndexSig, setCurrentIndex] = createSignal<number>(INITIAL_STATE.currentIndex);
const [focusedIndexSig, _setFocusedIndex] = createSignal<number | null>(null);

// Commands commit one snapshot before publishing to field-specific Solid subscribers.
const initialNavigationSnapshot: GalleryNavigationSnapshot = {
  sessionRevision: 0,
  isOpen: INITIAL_STATE.isOpen,
  mediaItems: INITIAL_STATE.mediaItems,
  currentIndex: INITIAL_STATE.currentIndex,
  focusedIndex: null,
  recoveryScope: null,
};
let navigationSnapshot = initialNavigationSnapshot;

function commitNavigationSnapshot(next: GalleryNavigationSnapshot): void {
  const previous = navigationSnapshot;
  navigationSnapshot = next;
  batch(() => {
    if (next.sessionRevision !== previous.sessionRevision) {
      setSessionRevision(next.sessionRevision);
    }
    if (next.isOpen !== previous.isOpen) {
      setIsOpenSig(next.isOpen);
    }
    if (next.mediaItems !== previous.mediaItems) {
      setMediaItems(next.mediaItems);
    }
    if (next.currentIndex !== previous.currentIndex) {
      setCurrentIndex(next.currentIndex);
    }
    if (next.focusedIndex !== previous.focusedIndex) {
      _setFocusedIndex(next.focusedIndex);
    }
    if (next.recoveryScope !== previous.recoveryScope) {
      setRecoveryScope(next.recoveryScope);
    }
  });
}

export const [currentVideoElementSig, setCurrentVideoElement] =
  createSignal<HTMLVideoElement | null>(null);

const [_errorSig, _setErrorSig] = createSignal<string | null>(INITIAL_STATE.error);

/**
 * Gallery state view. Navigation reads the committed snapshot and retains
 * field-specific subscriptions for reactive consumers.
 */
export const gallerySignals = {
  get isOpen(): boolean {
    isOpenSig();
    return navigationSnapshot.isOpen;
  },
  get mediaItems(): readonly MediaInfo[] {
    mediaItemsSig();
    return navigationSnapshot.mediaItems;
  },
  /** Changes on every open, close, or disposal, even when media IDs repeat. */
  get sessionRevision(): number {
    sessionRevisionSig();
    return navigationSnapshot.sessionRevision;
  },
  get recoveryScope(): GalleryNavigationSnapshot['recoveryScope'] {
    recoveryScopeSig();
    return navigationSnapshot.recoveryScope;
  },
  get currentIndex(): number {
    currentIndexSig();
    return navigationSnapshot.currentIndex;
  },
  get error(): string | null {
    return _errorSig();
  },
  get errorOwner(): GalleryErrorOwner {
    return errorOwnerSig();
  },
  get focusedIndex(): number | null {
    focusedIndexSig();
    return navigationSnapshot.focusedIndex;
  },
  get currentVideoElement(): HTMLVideoElement | null {
    return currentVideoElementSig();
  },
};

/** Commit a source check only to the same live media objects in this session. */
export function applyObservedDownloadSources(
  original: readonly MediaInfo[],
  resolved: readonly MediaInfo[],
  sessionRevision: number
): void {
  if (
    !navigationSnapshot.isOpen ||
    navigationSnapshot.sessionRevision !== sessionRevision ||
    original.length !== resolved.length
  ) {
    return;
  }
  const current = navigationSnapshot.mediaItems;
  if (
    current.length !== original.length ||
    current.some((media, index) => media !== original[index])
  ) {
    return;
  }
  let changed = false;
  const next = current.map((media, index) => {
    const replacement = resolved[index];
    if (
      media.downloadSource?.quality === 'unverified-original' &&
      replacement &&
      replacement !== media
    ) {
      changed = true;
      return replacement;
    }
    return media;
  });
  if (changed) {
    commitNavigationSnapshot({ ...navigationSnapshot, mediaItems: next });
  }
}

/**
 * Sets or clears the gallery error message.
 * Pass `null` to clear a previously set error.
 *
 * @param error - Error message string, or `null` to clear
 */
export function setError(error: string | null, owner: GalleryErrorOwner = null): void {
  batch(() => {
    setErrorOwner(error ? owner : null);
    _setErrorSig(error);
  });
}

function applyGallerySessionUpdate(
  state: Omit<GalleryNavigationSnapshot, 'sessionRevision'>
): void {
  batch(() => {
    setSingleDownloadOutcome(null);
    setErrorOwner(null);
    setCurrentVideoElement(null);
    _setErrorSig(null);
    commitNavigationSnapshot({
      ...state,
      sessionRevision: navigationSnapshot.sessionRevision + 1,
    });
  });
  drainNavigation();
}

/**
 * Opens the gallery with the given media items.
 * Resets navigation state and clears any previous error.
 * A new session commits a fresh navigation snapshot and retires prior commands.
 *
 * @param items - Media items to display in the gallery
 * @param startIndex - Initial focused item index (default: 0, clamped to valid range)
 */
export function openGallery(
  items: readonly MediaInfo[],
  startIndex = 0,
  recoveryScope: 'visible-tile' | 'visible-article' | 'api-supported-subset' | null = null
): void {
  const validIndex = clampIndex(startIndex, items.length);
  applyGallerySessionUpdate({
    isOpen: true,
    mediaItems: items,
    currentIndex: validIndex,
    focusedIndex: validIndex,
    recoveryScope,
  });
  resetNavigation();
  if (__DEV__) {
    logger.debug(`[Gallery] Opened with ${items.length} items, starting at index ${validIndex}`);
  }
}

/**
 * Closes the gallery and resets all session state.
 * Media items are cleared, indices reset, and navigation state is re-initialized.
 */
export function closeGallery(): void {
  applyGallerySessionUpdate({
    isOpen: false,
    currentIndex: 0,
    mediaItems: [],
    focusedIndex: null,
    recoveryScope: null,
  });
  resetNavigation();
  if (__DEV__) {
    logger.debug('[Gallery] Closed');
  }
}

/** The media item described by the toolbar and used for current-item actions. */
export function getDisplayedMediaIndex(): number | null {
  return resolveDisplayedIndex(
    gallerySignals.currentIndex,
    gallerySignals.focusedIndex,
    gallerySignals.mediaItems.length
  );
}

type GalleryNavigationCommand =
  | { readonly kind: 'adjacent'; direction: NavigationDirection; trigger: NavigationSource }
  | { readonly kind: 'target'; index: number; trigger: NavigationSource }
  | { readonly kind: 'focus'; index: number | null };

type ScheduleNavigation = (commit: VoidFunction) => void;

const navigationCommands: {
  readonly sessionRevision: number;
  readonly command: GalleryNavigationCommand;
  ready: boolean;
}[] = [];
let drainingNavigation = false;

function applyNavigationCommand(command: GalleryNavigationCommand): void {
  const snapshot = navigationSnapshot;
  if (command.kind === 'focus') {
    commitNavigationSnapshot({ ...snapshot, focusedIndex: command.index });
    return;
  }

  const itemCount = snapshot.mediaItems.length;
  const displayed = resolveDisplayedIndex(snapshot.currentIndex, snapshot.focusedIndex, itemCount);
  if (displayed === null) {
    return;
  }

  const index =
    command.kind === 'adjacent'
      ? resolveAdjacentNavigationTarget(displayed, command.direction, itemCount)
      : clampIndex(command.index, itemCount);
  if (index === null || (index === snapshot.currentIndex && index === displayed)) {
    return;
  }

  if (__DEV__ && command.kind === 'target' && index !== command.index) {
    logger.debug('gallery.navigate-clamped', {
      targetIndex: command.index,
      clampedIndex: index,
      itemCount,
    });
  }

  commitNavigationSnapshot({ ...snapshot, currentIndex: index, focusedIndex: index });
  if (navigationSnapshot.sessionRevision !== snapshot.sessionRevision) {
    return;
  }
  recordNavigation(index, command.trigger);
  getGalleryIndexEvents().emit('navigate:complete', {
    sessionRevision: snapshot.sessionRevision,
    payload: { index, trigger: command.trigger },
  });
}

function drainNavigation(): void {
  if (drainingNavigation) {
    return;
  }

  // Reentrant commands wait for the current observers. A deferred command
  // reserves its position before the browser starts a View Transition.
  drainingNavigation = true;
  let consumed = 0;
  try {
    for (const queued of navigationCommands) {
      const current = queued.sessionRevision === navigationSnapshot.sessionRevision;
      if (current && !queued.ready) {
        break;
      }
      consumed++;
      if (current) {
        applyNavigationCommand(queued.command);
      }
    }
  } finally {
    if (consumed === navigationCommands.length) {
      navigationCommands.length = 0;
    } else {
      navigationCommands.splice(0, consumed);
    }
    drainingNavigation = false;
  }
}

function dispatchNavigation(
  command: GalleryNavigationCommand,
  schedule?: ScheduleNavigation
): void {
  const queued = {
    sessionRevision: navigationSnapshot.sessionRevision,
    command,
    ready: !schedule,
  };
  navigationCommands.push(queued);

  if (schedule) {
    schedule(() => {
      if (queued.sessionRevision === navigationSnapshot.sessionRevision) {
        queued.ready = true;
        drainNavigation();
      }
    });
  } else {
    drainNavigation();
  }
}

/** Update measured scroll focus without requesting a scroll or a completion event. */
export function setFocusedIndexOnly(index: number | null): void {
  dispatchNavigation({ kind: 'focus', index });
}

/** Navigate relative to the displayed item. A boundary request leaves the snapshot unchanged. */
export function navigateNext(
  trigger: NavigationSource = 'click',
  schedule?: ScheduleNavigation
): void {
  dispatchNavigation({ kind: 'adjacent', direction: 1, trigger }, schedule);
}

export function navigatePrevious(
  trigger: NavigationSource = 'click',
  schedule?: ScheduleNavigation
): void {
  dispatchNavigation({ kind: 'adjacent', direction: -1, trigger }, schedule);
}

/** Select a clamped index, including an explicit return from measured scroll focus. */
export function navigateToItem(
  index: number,
  trigger: NavigationSource,
  schedule?: ScheduleNavigation
): void {
  dispatchNavigation({ kind: 'target', index, trigger }, schedule);
}

/**
 * Resets all gallery signals to their initial state.
 * Called during cleanup to prevent stale state across sessions.
 */
export function disposeGallerySignals(): void {
  _galleryIndexEvents?.dispose();
  _galleryIndexEvents = null;
  applyGallerySessionUpdate(initialNavigationSnapshot);
  setNavIndex(null);
  setNavSource(INITIAL_NAV_SOURCE);
  setNavTimestamp(0);

  _setDownloadStatus('idle');
  setBulkDownloadOutcome(null);
}
