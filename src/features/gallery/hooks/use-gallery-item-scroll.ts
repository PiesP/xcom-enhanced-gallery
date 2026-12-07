// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Scrolls gallery item into view using Solid.js reactivity and scrollIntoView.
 */

import { gallerySignals } from '@shared/state/signals/gallery.signals';
import type { MaybeAccessor } from '@shared/utils/solid/accessor-utils';
import { toAccessor } from '@shared/utils/solid/accessor-utils';
import type { Accessor } from 'solid-js';
import { createEffect, onCleanup, untrack } from 'solid-js';
import { traceItemAlignment } from './gallery-scroll-diagnostic';

/** Configuration for item scroll behavior. */
interface UseGalleryItemScrollOptions {
  readonly enabled?: MaybeAccessor<boolean>;
  readonly behavior?: MaybeAccessor<ScrollBehavior>;
  readonly block?: MaybeAccessor<ScrollLogicalPosition>;
  readonly alignToCenter?: MaybeAccessor<boolean>;
  readonly isScrolling?: MaybeAccessor<boolean>;
  readonly onScrollStart?: () => void;
}

/** Return type for useGalleryItemScroll. */
interface UseGalleryItemScrollReturn {
  readonly scrollToItem: (index: number) => void;
  readonly scrollToCurrentItem: () => void;
  readonly realignToItem: (index: number) => void;
}

/**
 * Hook for programmatic scrolling to a specific gallery item.
 *
 * Brings the target item into view with the requested browser scroll behavior
 * and alignment. Marks programmatic scrolls so tracking can distinguish them
 * from user input.
 *
 * @param containerRef - Container element ref or accessor
 * @param currentIndex - Reactive current index
 * @param totalItems - Reactive total item count
 * @param options - Scroll behavior configuration
 * @returns Scroll control functions
 */
export function useGalleryItemScroll(
  containerRef: { current: HTMLElement | null } | Accessor<HTMLElement | null>,
  currentIndex: MaybeAccessor<number>,
  totalItems: MaybeAccessor<number>,
  options: UseGalleryItemScrollOptions = {}
): UseGalleryItemScrollReturn {
  const containerAccessor =
    typeof containerRef === 'function' ? containerRef : () => containerRef.current;
  const enabled = toAccessor(options.enabled ?? true);
  const behavior = toAccessor(options.behavior ?? 'auto');
  const block = toAccessor(options.block ?? 'start');
  const alignToCenter = toAccessor(options.alignToCenter ?? false);
  const isScrolling = toAccessor(options.isScrolling ?? false);
  const currentIndexAccessor = toAccessor(currentIndex);
  const totalItemsAccessor = toAccessor(totalItems);

  let pendingFrame: number | null = null;
  const cancelPendingAlignment = (): void => {
    if (pendingFrame !== null) {
      cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
    }
  };
  onCleanup(cancelPendingAlignment);

  const itemsRoot = () => containerAccessor()?.querySelector('[data-gallery-element="items"]');

  const alignItem = (index: number, eligible: () => boolean): void => {
    const root = itemsRoot();
    if (!root || !eligible() || index < 0 || index >= totalItemsAccessor()) {
      return;
    }

    cancelPendingAlignment();
    const findItem = () => {
      // The gallery renders one direct element per keyed row. Reading the
      // current child order also covers rows that move without disconnecting.
      const item = root.children.item(index);
      return item instanceof HTMLElement && item.matches('[data-gallery-element="item"]')
        ? item
        : null;
    };
    const scroll = (target: HTMLElement): void => {
      options.onScrollStart?.();
      target.scrollIntoView({
        behavior: behavior(),
        block: alignToCenter() ? 'center' : block(),
        inline: 'nearest',
      });
      traceItemAlignment(index);
    };
    const target = findItem();
    if (target) {
      scroll(target);
      return;
    }

    const session = gallerySignals.sessionRevision;
    const frame = requestAnimationFrame(() => {
      if (pendingFrame !== frame) {
        return;
      }
      pendingFrame = null;
      if (
        session !== gallerySignals.sessionRevision ||
        root !== itemsRoot() ||
        !root.isConnected ||
        !eligible() ||
        index >= totalItemsAccessor()
      ) {
        return;
      }
      const retryTarget = findItem();
      if (retryTarget) {
        scroll(retryTarget);
      }
    });
    pendingFrame = frame;
  };

  const scrollToItem = (index: number): void => alignItem(index, enabled);

  // Layout changes may align after scroll navigation. Active user scrolling
  // still owns its position, including during a deferred retry.
  const realignToItem = (index: number): void => alignItem(index, () => !isScrolling());

  // Recheck user ownership if the requested row appears on the retry frame.
  const autoAlignmentEligible = () => enabled() && !untrack(isScrolling);
  createEffect(() => {
    const index = currentIndexAccessor();
    const container = containerAccessor();
    const total = totalItemsAccessor();

    if (!container || total <= 0) {
      return;
    }

    if (untrack(autoAlignmentEligible)) {
      alignItem(index, autoAlignmentEligible);
    }
  });

  return {
    scrollToItem,
    scrollToCurrentItem: () => scrollToItem(currentIndexAccessor()),
    realignToItem,
  };
}
