// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/** @fileoverview Scroll-based focus selection from current item geometry. */

import { FOCUS_VISIBILITY_RATIO_THRESHOLD } from '@constants/media';
import {
  type FocusItemRect,
  isFullyVisibleFocusItem,
  selectBestFocusCandidate,
} from '@features/gallery/logic/focus-candidate-selection';
import type { Accessor } from 'solid-js';

interface FocusCoordinatorOptions {
  readonly isEnabled: Accessor<boolean>;
  readonly container: Accessor<HTMLElement | null>;
  readonly activeIndex: Accessor<number>;
  readonly sessionRevision: Accessor<number>;
  readonly onFocusChange: (index: number | null, source: 'auto' | 'manual') => void;
}

interface TrackedItem {
  readonly element: HTMLElement;
}

interface PendingFocusFrame {
  readonly id: number;
  readonly sessionRevision: number;
}

export class FocusCoordinator {
  private readonly items = new Map<number, TrackedItem>();
  private pendingFrame: PendingFocusFrame | null = null;

  constructor(private readonly options: FocusCoordinatorOptions) {}

  registerItem(index: number, element: HTMLElement | null): void {
    if (!element) {
      this.items.delete(index);
      return;
    }

    this.items.set(index, { element });
  }

  /**
   * Request a focus update for the current gallery session.
   * Requests within one session share a pending animation frame.
   */
  updateFocus(force: boolean = false): void {
    if (!force && !this.options.isEnabled()) {
      return;
    }
    const sessionRevision = this.options.sessionRevision();
    if (this.pendingFrame?.sessionRevision === sessionRevision) {
      return;
    }
    this.cancelPendingFrame();
    const frame: PendingFocusFrame = {
      id: requestAnimationFrame(() => {
        if (this.pendingFrame !== frame) {
          return;
        }
        this.pendingFrame = null;
        if (this.options.sessionRevision() !== sessionRevision) {
          return;
        }
        const container = this.options.container();
        if (!container) {
          return;
        }
        const containerRect = container.getBoundingClientRect();
        const activeIndex = this.options.activeIndex();
        const activeElement = this.items.get(activeIndex)?.element;
        const activeRect = activeElement?.isConnected
          ? activeElement.getBoundingClientRect()
          : undefined;
        if (activeRect && isFullyVisibleFocusItem(activeRect, containerRect)) {
          this.options.onFocusChange(activeIndex, 'auto');
          return;
        }
        const selection = selectBestFocusCandidate(
          containerRect,
          this.collectItemRects(activeIndex, activeElement, activeRect, containerRect),
          activeIndex
        );
        if (!selection) {
          return;
        }
        // currentIndex and focusedIndex intentionally diverge after user scroll.
        // Always publish the measured choice: comparing only with currentIndex
        // leaves a stale focusedIndex unchanged when navigation returns to it.
        this.options.onFocusChange(selection.index, 'auto');
      }),
      sessionRevision,
    };
    this.pendingFrame = frame;
  }

  cleanup(): void {
    this.cancelPendingFrame();
    this.items.clear();
  }

  private cancelPendingFrame(): void {
    if (this.pendingFrame) {
      cancelAnimationFrame(this.pendingFrame.id);
      this.pendingFrame = null;
    }
  }

  /** Batch DOM reads before passing immutable measurements to the pure ranker. */
  private collectItemRects(
    activeIndex: number,
    activeElement: HTMLElement | undefined,
    activeRect: DOMRect | undefined,
    viewport: DOMRect
  ): FocusItemRect[] {
    const itemRects: FocusItemRect[] = [];
    for (const [index, item] of this.items) {
      // Observer entries can lag the final position at scrollend. Measure the
      // connected items directly; the ranker decides which intersect the viewport.
      if (!item.element.isConnected) {
        continue;
      }
      const rect =
        index === activeIndex && item.element === activeElement && activeRect
          ? activeRect
          : item.element.getBoundingClientRect();
      itemRects.push({ index, top: rect.top, height: rect.height });
      // The active tile already failed full visibility. A qualifying zero
      // distance cannot be beaten, even if another tile ties it later.
      if (
        rect.top === viewport.top &&
        rect.height > 0 &&
        (Math.min(rect.top + rect.height, viewport.top + Math.max(1, viewport.height)) -
          viewport.top) /
          rect.height >
          FOCUS_VISIBILITY_RATIO_THRESHOLD
      ) {
        break;
      }
    }
    return itemRects;
  }
}
