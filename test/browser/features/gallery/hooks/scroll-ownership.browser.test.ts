// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { useGalleryNavigation } from '@features/gallery/components/vertical-gallery-view/hooks/use-gallery-navigation';
import { useGalleryItemScroll } from '@features/gallery/hooks/use-gallery-item-scroll';
import { useGalleryScroll } from '@features/gallery/hooks/use-gallery-scroll';
import {
  disposeGallerySignals,
  gallerySignals,
  navigateToItem,
  openGallery,
} from '@shared/state/signals/gallery.signals';
import type { MediaInfo } from '@shared/types/media.types';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

const items: MediaInfo[] = ['one', 'two'].map((id) => ({
  id,
  type: 'image',
  url: `https://pbs.twimg.com/media/${id}.jpg`,
}));

function row() {
  const item = document.createElement('div');
  item.dataset.galleryElement = 'item';
  const scroll = vi.spyOn(item, 'scrollIntoView').mockImplementation(() => {});
  return { item, scroll };
}

function mount() {
  const shell = document.createElement('div');
  shell.className = 'xeg-gallery-container';
  const port = document.createElement('div');
  port.dataset.galleryElement = 'items';
  shell.append(port);
  document.body.append(shell);
  return { shell, port };
}

function wheel(element: HTMLElement) {
  element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
}

async function publish() {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  disposeGallerySignals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('Gallery scroll ownership', () => {
  it('publishes the first wheel after a scrollport attaches in the same session', () => {
    const { port } = mount();
    openGallery(items);
    const scrolling: boolean[] = [];
    const times: number[] = [];
    const { attach, dispose } = createRoot((dispose) => {
      const [target, attach] = createSignal<HTMLElement | null>(null);
      const tracking = useGalleryScroll({ container: target });
      createEffect(() => {
        scrolling.push(tracking.isScrolling());
      });
      createEffect(() => {
        times.push(tracking.lastScrollTime());
      });
      return { attach, dispose };
    });

    try {
      expect(scrolling).toEqual([false]);
      expect(times).toEqual([0]);
      attach(port);
      wheel(port);
      expect(scrolling.at(-1)).toBe(true);
      expect(times.at(-1)).toBeGreaterThan(0);
    } finally {
      dispose();
    }
  });

  it('preserves wheel ownership when an automatically aligned row appears on the retry frame', async () => {
    const { shell, port } = mount();
    const { item, scroll } = row();
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    openGallery(items);
    const { dispose, tracking } = createRoot((dispose) => {
      const tracking = useGalleryScroll({ container: shell, scrollTarget: port });
      useGalleryItemScroll(() => shell, 0, items.length, {
        isScrolling: tracking.isScrolling,
        onScrollStart: tracking.beginProgrammaticScroll,
      });
      return { dispose, tracking };
    });

    try {
      await publish();
      expect(callbacks).toHaveLength(1);
      wheel(port);
      expect(tracking.isScrolling()).toBe(true);
      port.append(item);
      callbacks[0]?.(performance.now());
      expect(scroll).not.toHaveBeenCalled();
      expect(tracking.isScrolling()).toBe(true);
    } finally {
      dispose();
    }
  });

  it('lets the committed keyboard command supersede active wheel ownership', async () => {
    const { shell, port } = mount();
    const first = row();
    const second = row();
    port.append(first.item, second.item);
    openGallery(items);
    const { dispose, navigation, tracking } = createRoot((dispose) => {
      const tracking = useGalleryScroll({ container: shell, scrollTarget: port });
      const navigation = useGalleryNavigation({
        isVisible: () => gallerySignals.isOpen,
        scrollToItem: (index) => alignment.scrollToItem(index),
      });
      const alignment = useGalleryItemScroll(
        () => shell,
        () => gallerySignals.currentIndex,
        () => items.length,
        {
          enabled: () => navigation.lastNavigationTrigger() !== 'scroll',
          isScrolling: tracking.isScrolling,
          onScrollStart: tracking.beginProgrammaticScroll,
        }
      );
      return { dispose, navigation, tracking };
    });

    try {
      await publish();
      navigation.setLastNavigationTrigger('scroll');
      wheel(port);
      await publish();
      expect(tracking.isScrolling()).toBe(true);
      second.scroll.mockClear();

      navigateToItem(1, 'keyboard');
      expect(second.scroll).toHaveBeenCalledOnce();
      await publish();
      expect(tracking.isScrolling()).toBe(false);
    } finally {
      dispose();
    }
  });

  it('retires an old boundary-wheel timer when a new session reuses the scrollport', async () => {
    vi.useFakeTimers();
    const { shell, port } = mount();
    const onScrollEnd = vi.fn();
    openGallery(items);
    const { dispose, tracking } = createRoot((dispose) => ({
      dispose,
      tracking: useGalleryScroll({ container: shell, scrollTarget: port, onScrollEnd }),
    }));

    try {
      await publish();
      wheel(port);
      await publish();
      expect(tracking.isScrolling()).toBe(true);
      openGallery([...items].reverse());
      await vi.runAllTimersAsync();
      expect(tracking.isScrolling()).toBe(false);
      expect(onScrollEnd).not.toHaveBeenCalled();

      wheel(port);
      await vi.runAllTimersAsync();
      expect(onScrollEnd).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('aligns the current row after a keyed reorder keeps both original rows connected', async () => {
    const { shell, port } = mount();
    const first = row();
    const second = row();
    port.append(first.item, second.item);
    const { dispose, alignment } = createRoot((dispose) => ({
      dispose,
      alignment: useGalleryItemScroll(() => shell, 0, items.length),
    }));
    try {
      await publish();
      alignment.scrollToItem(0);
      expect(first.scroll).toHaveBeenCalled();
      first.scroll.mockClear();

      port.prepend(second.item);
      expect(first.item.isConnected).toBe(true);
      expect(second.item.isConnected).toBe(true);
      alignment.scrollToItem(0);
      expect(second.scroll).toHaveBeenCalledOnce();
      expect(first.scroll).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it('does not deliver an old animation-frame alignment after a newer destination', async () => {
    const { shell, port } = mount();
    const first = row();
    const second = row();
    port.append(first.item);

    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const { dispose, alignment } = createRoot((dispose) => ({
      dispose,
      alignment: useGalleryItemScroll(() => shell, 0, items.length),
    }));
    try {
      await publish();
      alignment.scrollToItem(1);
      expect(callbacks).toHaveLength(1);
      alignment.scrollToItem(0);
      port.append(second.item);
      callbacks[0]?.(performance.now());
      expect(second.scroll).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
