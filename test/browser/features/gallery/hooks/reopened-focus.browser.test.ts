// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { useGalleryFocusTracker } from '@features/gallery/hooks/use-gallery-focus-tracker';
import { useGalleryScroll } from '@features/gallery/hooks/use-gallery-scroll';
import {
  disposeGallerySignals,
  gallerySignals,
  openGallery,
} from '@shared/state/signals/gallery.signals';
import type { MediaInfo } from '@shared/types/media.types';
import { createRoot } from 'solid-js';
import { expect, it, vi } from 'vite-plus/test';

const items: MediaInfo[] = ['one', 'two'].map((id) => ({
  id,
  type: 'image',
  url: `https://pbs.twimg.com/media/${id}.jpg`,
}));

it.each(['before', 'after'] as const)(
  'ignores the retired scrollend frame %s the reopened gallery requests focus',
  (oldFrameOrder) => {
    const shell = document.createElement('div');
    shell.className = 'xeg-gallery-container';
    const port = document.createElement('div');
    port.dataset.galleryElement = 'items';
    const visibleRow = document.createElement('div');
    port.append(visibleRow);
    shell.append(port);
    document.body.append(shell);
    vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
    vi.spyOn(visibleRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => {
      frames.push(frame);
      return frames.length;
    });
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    openGallery(items);
    const dispose = createRoot((dispose) => {
      const tracking = useGalleryScroll({
        container: shell,
        scrollTarget: port,
        onScrollEnd: () => focus.forceSync(),
      });
      const focus = useGalleryFocusTracker({
        container: shell,
        isEnabled: () => gallerySignals.isOpen,
        isScrolling: tracking.isScrolling,
        lastNavigationTrigger: () => 'scroll',
      });
      focus.registerItem(1, visibleRow);
      return dispose;
    });

    const completeScroll = () => {
      port.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
      port.dispatchEvent(new Event('scroll'));
      port.dispatchEvent(new Event('scrollend'));
    };

    try {
      completeScroll();
      expect(frames).toHaveLength(1);
      openGallery([...items].reverse());
      if (oldFrameOrder === 'after') {
        completeScroll();
        expect(frames).toHaveLength(2);
        expect(cancelFrame).toHaveBeenCalledWith(1);
      }
      frames[0]?.(performance.now());
      expect(gallerySignals.focusedIndex).toBe(0);

      completeScroll();
      expect(frames).toHaveLength(2);
      frames[1]?.(performance.now());
      expect(gallerySignals.focusedIndex).toBe(1);
      expect(gallerySignals.currentIndex).toBe(0);
    } finally {
      dispose();
      disposeGallerySignals();
      vi.restoreAllMocks();
      shell.remove();
    }
  }
);
