// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview Composed hook combining all gallery functionality into a single interface
 *
 * Integrates toolbar auto-hide, scroll state, navigation, focus tracking, lifecycle, and keyboard handling.
 */

import { useGalleryFocusTracker } from '@features/gallery/hooks/use-gallery-focus-tracker';
import { useGalleryItemScroll } from '@features/gallery/hooks/use-gallery-item-scroll';
import { useGalleryScroll } from '@features/gallery/hooks/use-gallery-scroll';
import { traceViewportDecision } from '@features/gallery/hooks/gallery-scroll-diagnostic';
import type { NavigationSource } from '@shared/state/signals/gallery.signals';
import type { Accessor } from 'solid-js';
import { createEffect } from 'solid-js';
import { useGalleryLifecycle } from './use-gallery-lifecycle';
import { useGalleryNavigation } from './use-gallery-navigation';
import { useToolbarAutoHide } from './use-toolbar-auto-hide';

/**
 * Configuration options for the composed VerticalGallery hook
 *
 * @property isVisible - Accessor indicating whether the gallery is currently visible
 * @property currentIndex - Accessor for the current active media item index
 * @property mediaItemsCount - Accessor for the total number of media items
 * @property containerEl - Accessor for the main gallery container element
 * @property toolbarWrapperEl - Accessor for the toolbar wrapper element
 * @property itemsContainerEl - Accessor for the scrollable items container element
 * @property onClose - Optional callback invoked when the gallery should close
 */
interface UseVerticalGalleryOptions {
  /** Whether gallery is currently visible */
  readonly isVisible: Accessor<boolean>;
  /** Current active media item index */
  readonly currentIndex: Accessor<number>;
  /** Total number of media items in the gallery */
  readonly mediaItemsCount: Accessor<number>;
  /** Main gallery container element */
  readonly containerEl: Accessor<HTMLDivElement | null>;
  /** Toolbar wrapper element for toolbar positioning */
  readonly toolbarWrapperEl: Accessor<HTMLDivElement | null>;
  /** Scrollable items container element */
  readonly itemsContainerEl: Accessor<HTMLElement | null>;
}

/**
 * Scroll state and handlers for gallery scrolling behavior
 */
interface ScrollState {
  /** Suppress transient tile effects during sustained user movement. */
  readonly suppressItemTransitions: Accessor<boolean>;
  /** Timestamp of the most recent user-controlled scroll */
  readonly lastUserScrollTime: Accessor<number>;
  /** Scroll to specific item by zero-based index */
  readonly scrollToItem: (index: number) => void;
  /** Scroll to the current active item */
  readonly scrollToCurrentItem: () => void;
  /** Claim wheel input redirected from gallery background to the scrollport. */
  readonly claimRedirectedWheel: () => void;
}

/**
 * Navigation state and handlers for tracking navigation triggers
 */
interface NavigationState {
  /** Last navigation trigger type (keyboard, scroll, etc.) */
  readonly lastNavigationTrigger: Accessor<NavigationSource | null>;
  /** Set the navigation trigger type */
  readonly setLastNavigationTrigger: (trigger: NavigationSource | null) => void;
  /** Timestamp of the last programmatic scroll */
  readonly programmaticScrollTimestamp: Accessor<number>;
  /** Set the programmatic scroll timestamp */
  readonly setProgrammaticScrollTimestamp: (timestamp: number) => void;
}

/**
 * Focus tracking state and handlers for keyboard navigation
 */
interface FocusState {
  /** Currently focused item index (null if no item focused) */
  readonly focusedIndex: Accessor<number | null>;
  /** Register item element for focus tracking by index */
  readonly registerItem: (index: number, element: HTMLElement | null) => void;
  /** Handle focus event on an item */
  readonly handleItemFocus: (index: number) => void;
  /** Force synchronization of focus state */
  readonly forceSync: () => void;
}

/**
 * Toolbar visibility state and controls
 */
interface ToolbarState {
  /** Whether toolbar should be initially visible */
  readonly isInitialToolbarVisible: Accessor<boolean>;
  /** Set initial toolbar visibility state */
  readonly setIsInitialToolbarVisible: (value: boolean) => void;
}

/**
 * Return value of the composed VerticalGallery hook
 */
interface UseVerticalGalleryResult {
  /** Scroll-related state and handlers */
  readonly scroll: ScrollState;
  /** Navigation-related state and handlers */
  readonly navigation: NavigationState;
  /** Focus-related state and handlers */
  readonly focus: FocusState;
  /** Toolbar visibility state */
  readonly toolbar: ToolbarState;
}

/**
 * Composed hook combining all gallery sub-hooks into a unified interface
 *
 * Manages dependencies between toolbar, navigation, scroll, focus, lifecycle, and keyboard hooks.
 *
 * @param options - Hook configuration with element refs and state accessors
 * @returns Composed state and handlers organized by functional domain
 */
export function useVerticalGallery(options: UseVerticalGalleryOptions): UseVerticalGalleryResult {
  const {
    isVisible,
    currentIndex,
    mediaItemsCount,
    containerEl,
    toolbarWrapperEl,
    itemsContainerEl,
  } = options;

  // Forward reference for focus sync to break circular dependency:
  // useGalleryScroll→useGalleryFocusTracker→useGalleryScroll
  let focusSyncCallback: (() => void) | null = null;

  // Toolbar auto-hide - Manages initial visibility and auto-hide timer
  const { isInitialToolbarVisible, setIsInitialToolbarVisible } = useToolbarAutoHide({
    isVisible,
    hasItems: () => mediaItemsCount() > 0,
  });

  // Navigation state - scrollToItem forward ref breaks circular dependency:
  // useGalleryNavigation→useGalleryItemScroll→useGalleryNavigation
  let scrollToItemRef: ((index: number) => void) | null = null;

  const navigationState = useGalleryNavigation({
    isVisible,
    scrollToItem: (index: number): void => scrollToItemRef?.(index),
  });

  // 3. Scroll tracking - Detects user scrolling and programmatic scroll timing
  const {
    isScrolling,
    suppressItemTransitions,
    lastScrollTime,
    beginProgrammaticScroll,
    claimRedirectedWheel,
  } = useGalleryScroll({
    container: containerEl,
    scrollTarget: itemsContainerEl,
    enabled: isVisible,
    programmaticScrollTimestamp: () => navigationState.programmaticScrollTimestamp(),
    onScrollEnd: (): void => focusSyncCallback?.(),
  });

  // 4. Item scroll handling - Provides scroll-to-item functionality
  const { scrollToItem, scrollToCurrentItem, realignToItem } = useGalleryItemScroll(
    containerEl,
    currentIndex,
    mediaItemsCount,
    {
      // Explicit navigation supersedes prior wheel activity; the hook's
      // automatic index effect still checks isScrolling separately.
      enabled: () => navigationState.lastNavigationTrigger() !== 'scroll',
      block: 'start',
      isScrolling,
      onScrollStart: (): void => {
        beginProgrammaticScroll();
        navigationState.setProgrammaticScrollTimestamp(performance.now());
      },
    }
  );

  // Connect forward reference now that scrollToItem is available
  scrollToItemRef = scrollToItem;

  // 5. Focus tracking - Tracks focused item for keyboard navigation
  const {
    focusedIndex,
    registerItem: registerFocusItem,
    handleItemFocus,
    forceSync: focusTrackerForceSync,
  } = useGalleryFocusTracker({
    container: containerEl,
    isEnabled: isVisible,
    isScrolling,
    lastNavigationTrigger: navigationState.lastNavigationTrigger,
  });

  // Connect focus sync forward ref (useGalleryScroll→useGalleryFocusTracker)
  focusSyncCallback = focusTrackerForceSync;

  // 6. Gallery lifecycle - Manages animations, video cleanup, and CSS viewport variables
  useGalleryLifecycle({
    containerEl,
    toolbarWrapperEl,
    isVisible,
    onViewportApplied: (): void => {
      const visible = isVisible();
      if (!visible) {
        traceViewportDecision(() => ({ decision: 'rejected', reason: 'hidden', visible }));
        return;
      }
      const userAt = lastScrollTime();
      const programmaticAt = navigationState.programmaticScrollTimestamp();
      if (userAt > programmaticAt) {
        traceViewportDecision(() => ({
          decision: 'rejected',
          reason: 'user-scroll',
          visible,
          userAt,
          programmaticAt,
        }));
        return;
      }
      const focused = focusedIndex();
      const index = focused ?? currentIndex();
      traceViewportDecision(() => ({
        decision: 'accepted',
        reason: 'eligible',
        visible,
        userAt,
        programmaticAt,
        index,
        currentIndex: currentIndex(),
        focusedIndex: focused,
      }));
      realignToItem(index);
    },
  });

  // 7. Hide toolbar when user scrolls
  createEffect(() => {
    if (isScrolling()) {
      setIsInitialToolbarVisible(false);
    }
  });

  return {
    scroll: {
      suppressItemTransitions,
      lastUserScrollTime: lastScrollTime,
      scrollToItem,
      scrollToCurrentItem,
      claimRedirectedWheel,
    },
    navigation: {
      lastNavigationTrigger: navigationState.lastNavigationTrigger,
      setLastNavigationTrigger: navigationState.setLastNavigationTrigger,
      programmaticScrollTimestamp: navigationState.programmaticScrollTimestamp,
      setProgrammaticScrollTimestamp: navigationState.setProgrammaticScrollTimestamp,
    },
    focus: {
      focusedIndex,
      registerItem: registerFocusItem,
      handleItemFocus,
      forceSync: focusTrackerForceSync,
    },
    toolbar: {
      isInitialToolbarVisible,
      setIsInitialToolbarVisible,
    },
  };
}
