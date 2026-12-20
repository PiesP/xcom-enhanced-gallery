// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { useGalleryNavigationHandlers } from '@features/gallery/components/vertical-gallery-view/hooks/use-gallery-navigation-handlers';
import {
  closeGallery,
  disposeGallerySignals,
  galleryIndexEvents,
  gallerySignals,
  navigateNext,
  navigatePrevious,
  navigateToItem,
  openGallery,
  setFocusedIndexOnly,
} from '@shared/state/signals/gallery.signals';
import type { MediaInfo } from '@shared/types/media.types';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const items: MediaInfo[] = ['one', 'two', 'three', 'four'].map((id) => ({
  id,
  type: 'image',
  url: `https://example.test/${id}.jpg`,
}));

function snapshot(index: number) {
  return [index, gallerySignals.currentIndex, gallerySignals.focusedIndex];
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeGallerySignals();
});

it('publishes the matching committed snapshot for both same-turn requests', () => {
  openGallery(items);
  const observed: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => observed.push(snapshot(index)));

  navigateNext('keyboard');
  navigateNext('keyboard');

  expect(observed).toEqual([
    [1, 1, 1],
    [2, 2, 2],
  ]);
});

it('drains a listener’s commands after peer observers see the same commit', () => {
  openGallery(items);
  const trace: [string, ReturnType<typeof snapshot>][] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => {
    trace.push(['first', snapshot(index)]);
    if (index === 1) {
      setFocusedIndexOnly(2);
      navigateNext('keyboard');
      navigatePrevious('button');
    }
  });
  galleryIndexEvents.on('navigate:complete', ({ index }) =>
    trace.push(['second', snapshot(index)])
  );

  navigateNext('keyboard');

  expect(trace).toEqual([
    ['first', [1, 1, 1]],
    ['second', [1, 1, 1]],
    ['first', [3, 3, 3]],
    ['second', [3, 3, 3]],
    ['first', [2, 2, 2]],
    ['second', [2, 2, 2]],
  ]);
});

it('discards queued work and later listener delivery when a gallery is replaced', () => {
  openGallery(items);
  const initialRevision = gallerySignals.sessionRevision;
  const trace: [number, ReturnType<typeof snapshot>][] = [];
  galleryIndexEvents.on('navigate:complete', () => {
    if (gallerySignals.sessionRevision === initialRevision) {
      navigateToItem(3, 'programmatic');
      closeGallery();
      openGallery(items, 2);
      navigatePrevious('keyboard');
    }
  });
  galleryIndexEvents.on('navigate:complete', ({ index }) =>
    trace.push([gallerySignals.sessionRevision, snapshot(index)])
  );

  navigateNext('keyboard');

  expect(gallerySignals.sessionRevision).toBe(initialRevision + 2);
  expect(trace).toEqual([[initialRevision + 2, [1, 1, 1]]]);
});

it('retains boundary and scroll-focus behavior across close and remount', () => {
  const observed: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => observed.push(snapshot(index)));
  openGallery(items, 0);
  navigatePrevious('button');
  setFocusedIndexOnly(2);
  navigateNext('keyboard');
  navigateNext('keyboard');
  closeGallery();
  navigatePrevious('keyboard');
  openGallery(items, 3);
  navigateNext('keyboard');
  navigateToItem(-10, 'programmatic');

  expect(observed).toEqual([
    [3, 3, 3],
    [0, 0, 0],
  ]);
});

it('rejects a view-transition callback that belongs to the prior gallery session', async () => {
  openGallery(items);
  const observed: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => observed.push(snapshot(index)));
  const transition = vi.spyOn(document, 'startViewTransition');
  const { handleNext } = useGalleryNavigationHandlers({
    mediaItems: () => gallerySignals.mediaItems,
    onClose: () => undefined,
  });

  handleNext();
  expect(transition).toHaveBeenCalledOnce();
  const started = transition.mock.results[0]?.value;
  closeGallery();
  openGallery(items, 2);
  await started.updateCallbackDone;

  expect(gallerySignals.currentIndex).toBe(2);
  expect(observed).toEqual([]);
});

it('keeps keyboard input in order with an earlier view-transition button command', async () => {
  openGallery(items);
  const trace: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => trace.push(snapshot(index)));
  const transition = vi.spyOn(document, 'startViewTransition');
  const { handleNext } = useGalleryNavigationHandlers({
    mediaItems: () => gallerySignals.mediaItems,
    onClose: () => undefined,
  });

  handleNext();
  navigatePrevious('keyboard');
  expect(trace).toEqual([]);
  await transition.mock.results[0]?.value.updateCallbackDone;
  expect(trace).toEqual([
    [1, 1, 1],
    [0, 0, 0],
  ]);
});

it('keeps asynchronous commands in request order when callbacks arrive out of order', () => {
  openGallery(items);
  const trace: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => trace.push(snapshot(index)));
  const callbacks: VoidFunction[] = [];

  navigateNext('button', (commit) => callbacks.push(commit));
  navigateNext('button', (commit) => callbacks.push(commit));
  callbacks[1]?.();
  expect(trace).toEqual([]);
  callbacks[0]?.();
  callbacks[1]?.();

  expect(trace).toEqual([
    [1, 1, 1],
    [2, 2, 2],
  ]);
});

it('commits both button commands when a second transition skips the first animation', async () => {
  openGallery(items);
  const trace: ReturnType<typeof snapshot>[] = [];
  galleryIndexEvents.on('navigate:complete', ({ index }) => trace.push(snapshot(index)));
  const transition = vi.spyOn(document, 'startViewTransition');
  const { handleNext } = useGalleryNavigationHandlers({
    mediaItems: () => gallerySignals.mediaItems,
    onClose: () => undefined,
  });

  handleNext();
  handleNext();
  expect(transition).toHaveBeenCalledTimes(2);
  await Promise.all(transition.mock.results.map(({ value }) => value.updateCallbackDone));

  expect(trace).toEqual([
    [1, 1, 1],
    [2, 2, 2],
  ]);
});
