// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Tracks focused gallery item based on scroll position.
 */

import { FocusCoordinator } from '@features/gallery/logic/focus-coordinator';
import {
  gallerySignals,
  navigateToItem,
  setFocusedIndexOnly,
} from '@shared/state/signals/gallery.signals';
import type { MaybeAccessor } from '@shared/utils/solid/accessor-utils';
import { toAccessor } from '@shared/utils/solid/accessor-utils';
import type { Accessor } from 'solid-js';
import { batch, onCleanup } from 'solid-js';

/** Configuration for focus tracking. */
interface UseGalleryFocusTrackerOptions {
  /** Container element for tracking */
  container: MaybeAccessor<HTMLElement | null>;
  /** Whether tracking is enabled */
  isEnabled: MaybeAccessor<boolean>;
  /** Whether user is currently scrolling */
  isScrolling: Accessor<boolean>;
  /** Last navigation trigger */
  lastNavigationTrigger: Accessor<string | null>;
}

/** Return type for useGalleryFocusTracker. */
interface UseGalleryFocusTrackerReturn {
  /** Current focused index (null if none) */
  focusedIndex: Accessor<number | null>;
  /** Register item for tracking */
  registerItem: (index: number, element: HTMLElement | null) => void;
  /** Handle manual focus (user click/interaction) */
  handleItemFocus: (index: number) => void;
  /**
   * Request a focus update on the next animation frame even when tracking is disabled.
   * Repeated calls before that frame share one update.
   */
  forceSync: () => void;
}

export function useGalleryFocusTracker(
  options: UseGalleryFocusTrackerOptions
): UseGalleryFocusTrackerReturn {
  const isEnabled = toAccessor(options.isEnabled);
  const container = toAccessor(options.container);
  const isScrolling = options.isScrolling;
  const lastNavigationTrigger = options.lastNavigationTrigger;

  const shouldTrack = () => {
    return isEnabled() && (isScrolling() || lastNavigationTrigger() === 'scroll');
  };

  const coordinator = new FocusCoordinator({
    isEnabled: shouldTrack,
    container,
    activeIndex: () => gallerySignals.currentIndex,
    sessionRevision: () => gallerySignals.sessionRevision,
    onFocusChange: (index, source) => {
      if (source === 'auto' && index !== null) {
        // Update focused index for UI tracking only — do NOT trigger
        // scroll-to-item via navigateToItem. Auto-scroll-snap on wheel
        // scroll has been removed per user requirement.
        batch(() => {
          setFocusedIndexOnly(index);
        });
      }
    },
  });

  onCleanup(() => coordinator.cleanup());

  const handleItemFocus = (index: number): void => {
    // Treat focus event (e.g. Tab) as keyboard navigation
    navigateToItem(index, 'keyboard');
  };

  return {
    focusedIndex: () => gallerySignals.focusedIndex,
    registerItem: (index, element) => coordinator.registerItem(index, element),
    handleItemFocus,
    forceSync: () => coordinator.updateFocus(true),
  };
}
