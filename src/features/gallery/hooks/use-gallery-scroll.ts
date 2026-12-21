// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Tracks user scroll activity and reports scroll state for focus tracking.
 */

import { PROGRAMMATIC_SCROLL_WINDOW_MS, SCROLL_IDLE_TIMEOUT_MS } from '@constants/performance';
import { isGalleryInternalElement } from '@shared/dom/utils';
import { createTimeout } from '@shared/hooks/use-timer';
import { logger } from '@shared/logging/logger';
import { getEventManager } from '@shared/services/event-manager';
import { gallerySignals } from '@shared/state/signals/gallery.signals';
import { createPrefixedId } from '@shared/utils/id';
import type { MaybeAccessor } from '@shared/utils/solid/accessor-utils';
import { toAccessor } from '@shared/utils/solid/accessor-utils';
import type { Accessor } from 'solid-js';
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { installGalleryImagePan } from './gallery-image-pan';

/** Configuration for scroll tracking. */
interface UseGalleryScrollOptions {
  /** Gallery container element */
  readonly container: MaybeAccessor<HTMLElement | null>;
  /** Scroll target (defaults to container) */
  readonly scrollTarget?: MaybeAccessor<HTMLElement | null>;
  /** Callback when displacement ends, or bounded scroll input has no displacement */
  readonly onScrollEnd?: () => void;
  /** Whether scroll handling is enabled */
  readonly enabled?: MaybeAccessor<boolean>;
  /** Timestamp used to recognize the start of a programmatic scroll sequence */
  readonly programmaticScrollTimestamp?: Accessor<number>;
}

/** Return type for useGalleryScroll. */
interface UseGalleryScrollReturn {
  readonly isScrolling: Accessor<boolean>;
  readonly suppressItemTransitions: Accessor<boolean>;
  readonly lastScrollTime: Accessor<number>;
  /** Explicit navigation supersedes earlier user scroll activity. */
  readonly beginProgrammaticScroll: () => void;
  /** Gallery-background wheel is redirected before reaching the scrollport. */
  readonly claimRedirectedWheel: () => void;
}

/** Bounds user input when no scroll position changes and scrollend cannot fire. */
const INPUT_IDLE_TIMEOUT = SCROLL_IDLE_TIMEOUT_MS;

/** Window to recognize the first event in a programmatic scroll sequence. */
const PROGRAMMATIC_SCROLL_WINDOW = PROGRAMMATIC_SCROLL_WINDOW_MS;

/** Listener context prefix used for managed EventManager entries */
const LISTENER_CONTEXT_PREFIX = 'useGalleryScroll';

/**
 * Hook for tracking user scroll activity on the gallery container.
 *
 * Uses native scrollend for displaced scrolling. A short timer owns only
 * input without displacement, for which no scrollend is emitted.
 *
 * @param options - Container, scroll target, and end-of-scroll callback
 * @returns Reactive isScrolling signal and lastScrollTime timestamp
 */
export function useGalleryScroll({
  container,
  scrollTarget,
  onScrollEnd,
  enabled = true,
  programmaticScrollTimestamp,
}: UseGalleryScrollOptions): UseGalleryScrollReturn {
  const containerAccessor = toAccessor(container);
  const scrollTargetAccessor = toAccessor(scrollTarget ?? containerAccessor);
  const enabledAccessor = toAccessor(enabled);
  const programmaticTimestampAccessor = toAccessor(programmaticScrollTimestamp ?? 0);

  const [phase, setPhase] = createSignal<'idle' | 'active' | 'sustained'>('idle');
  const [userAt, setLastScrollTime] = createSignal(0);
  let ownerSession: number | null = null;
  const isCurrentOwner = () =>
    gallerySignals.isOpen && ownerSession === gallerySignals.sessionRevision;

  const inputIdleTimer = createTimeout();
  let inputAwaitingMovement = false;
  let userScrollObserved = false;
  let programmaticScrollActive = false;
  let imagePanning = false;
  let cancelImagePan: (() => void) | undefined;

  // Claim input immediately for navigation and focus. A lone wheel step can
  // move and settle in one frame, so avoid restyling every tile until a
  // second displacement before scrollend. Image panning owns a whole drag.
  const markScrolling = (continued = false): void => {
    setPhase((current) =>
      continued || imagePanning || current === 'sustained' ? 'sustained' : 'active'
    );
    setLastScrollTime(performance.now());
  };

  const settleScroll = (): void => {
    inputIdleTimer.clear();
    inputAwaitingMovement = false;
    userScrollObserved = false;
    setPhase('idle');
    if (__DEV__) {
      logger.debug('useGalleryScroll: Scroll ended');
    }
    onScrollEnd?.();
  };

  const shouldIgnoreScroll = (): boolean => {
    const programmaticAt = programmaticTimestampAccessor();
    return programmaticAt > 0 && performance.now() - programmaticAt < PROGRAMMATIC_SCROLL_WINDOW;
  };

  /**
   * Check if wheel event originated from toolbar or its panels
   * Toolbar scroll should not trigger gallery scroll state
   */
  const isToolbarScroll = (event: WheelEvent): boolean => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return false;
    }

    // Check for toolbar-related data attributes
    return !!(
      target.closest('[data-gallery-element="toolbar"]') ||
      target.closest('[data-gallery-element="settings-panel"]') ||
      target.closest('[data-gallery-element="tweet-panel"]') ||
      target.closest('[data-role="toolbar"]')
    );
  };

  const claimScrollInput = (): void => {
    markScrolling();
    programmaticScrollActive = false;
    if (userScrollObserved) {
      // A displaced scroll already has a native completion event. Boundary
      // input must not replace that ownership with an idle deadline.
      return;
    }
    inputAwaitingMovement = true;
    inputIdleTimer.set(() => {
      if (isCurrentOwner() && inputAwaitingMovement && !imagePanning) {
        settleScroll();
      }
    }, INPUT_IDLE_TIMEOUT);
  };

  const handleWheel = (event: WheelEvent): void => {
    if (!isCurrentOwner()) {
      return;
    }

    // Check if the event originated from a gallery-internal element.
    // Uses composedPath() for robustness with Shadow DOM and nested components.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    const isInternal =
      Array.isArray(path) &&
      path.some((el) => el instanceof HTMLElement && isGalleryInternalElement(el));
    if (!isInternal || isToolbarScroll(event)) {
      return;
    }
    claimScrollInput();
  };

  const handlePointerDown = (event: PointerEvent, scrollElement: HTMLElement): void => {
    if (
      !isCurrentOwner() ||
      event.target !== scrollElement ||
      !event.isPrimary ||
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      scrollElement.scrollHeight <= scrollElement.clientHeight ||
      (!programmaticScrollActive && !shouldIgnoreScroll())
    ) {
      return;
    }

    // Native scrollbar presses target the scrollport in both classic and
    // overlay engines. Direct surface input can interrupt smooth navigation;
    // descendant media, forms, and panels retain their own pointer handling.
    claimScrollInput();
    scrollElement.scrollTo({
      left: scrollElement.scrollLeft,
      top: scrollElement.scrollTop,
      behavior: 'instant',
    });
  };

  const beginProgrammaticScroll = (): void => {
    cancelImagePan?.();
    inputIdleTimer.clear();
    inputAwaitingMovement = false;
    userScrollObserved = false;
    programmaticScrollActive = false;
    setPhase('idle');
  };

  const handleScroll = (): void => {
    if (!isCurrentOwner()) {
      return;
    }
    if (
      !inputAwaitingMovement &&
      !userScrollObserved &&
      (programmaticScrollActive || shouldIgnoreScroll())
    ) {
      // Smooth programmatic scrolling can outlive the timestamp window.
      // Its native completion, or later user input, releases this ownership.
      programmaticScrollActive = true;
      return;
    }
    inputAwaitingMovement = false;
    inputIdleTimer.clear();
    const continued = userScrollObserved;
    userScrollObserved = true;
    markScrolling(continued);
  };

  const handleScrollEnd = (): void => {
    if (programmaticScrollActive) {
      programmaticScrollActive = false;
      return;
    }
    if (imagePanning) {
      userScrollObserved = false;
      return;
    }
    if (isCurrentOwner() && userScrollObserved) {
      settleScroll();
    }
  };

  const installScrollOwner = (eventTarget: HTMLElement | null, session: number) => {
    if (!eventTarget) {
      return;
    }

    ownerSession = session;
    const eventManager = getEventManager();
    const listenerContext = createPrefixedId(LISTENER_CONTEXT_PREFIX, ':');
    const registerListener = (type: string, handler: EventListener): void => {
      eventManager.addEventListener(eventTarget, type, handler, {
        passive: true,
        context: listenerContext,
      });
    };

    registerListener('wheel', handleWheel as EventListener);
    registerListener('pointerdown', ((event: PointerEvent) =>
      handlePointerDown(event, eventTarget)) as EventListener);
    registerListener('scroll', handleScroll as EventListener);
    registerListener('scrollend', handleScrollEnd as EventListener);

    const imagePan = installGalleryImagePan(
      eventTarget,
      () => {
        imagePanning = true;
        claimScrollInput();
      },
      () => {
        imagePanning = false;
        if (isCurrentOwner() && !userScrollObserved) {
          claimScrollInput();
        }
      }
    );
    cancelImagePan = imagePan.cancel;

    if (__DEV__) {
      logger.debug('useGalleryScroll: Listeners registered', { context: listenerContext });
    }

    return () => {
      eventManager.removeByContext(listenerContext);
      ownerSession = null;
      imagePan.dispose();
      cancelImagePan = undefined;
      beginProgrammaticScroll();
      setLastScrollTime(0);
    };
  };

  createEffect(() => {
    const session = gallerySignals.sessionRevision;
    const eventTarget =
      enabledAccessor() && gallerySignals.isOpen
        ? (scrollTargetAccessor() ?? containerAccessor())
        : null;
    const uninstall = installScrollOwner(eventTarget, session);
    if (uninstall) {
      onCleanup(uninstall);
    }
  });

  return {
    isScrolling: () => {
      const value = phase();
      return isCurrentOwner() && value !== 'idle';
    },
    suppressItemTransitions: () => {
      const value = phase();
      return isCurrentOwner() && value === 'sustained';
    },
    lastScrollTime: () => {
      const value = userAt();
      return isCurrentOwner() ? value : 0;
    },
    beginProgrammaticScroll,
    claimRedirectedWheel: () => {
      if (isCurrentOwner()) {
        claimScrollInput();
      }
    },
  };
}
