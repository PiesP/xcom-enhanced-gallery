// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import type { ToolbarProps } from '@shared/components/ui/Toolbar/Toolbar.types';
import type { MediaInfo } from '@shared/types/media.types';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const preloadSetting = vi.hoisted(() => ({ count: 1 }));

vi.mock('@features/gallery/components/vertical-gallery-view/hooks/use-gallery-fit-mode', () => ({
  useGalleryFitMode: () => ({
    imageFitMode: () => 'fitWidth',
    handleFitOriginal: vi.fn(),
    handleFitWidth: vi.fn(),
    handleFitHeight: vi.fn(),
    handleFitContainer: vi.fn(),
  }),
}));

vi.mock(
  '@features/gallery/components/vertical-gallery-view/hooks/use-gallery-navigation-handlers',
  () => ({
    useGalleryNavigationHandlers: () => ({
      handlePrevious: vi.fn(),
      handleNext: vi.fn(),
      handleBackgroundClick: vi.fn(),
      handleMediaItemClick: vi.fn(),
    }),
  })
);

vi.mock(
  '@features/gallery/components/vertical-gallery-view/hooks/use-gallery-scroll-correction',
  () => ({
    useGalleryScrollCorrection: () => ({ debouncedScrollCorrection: vi.fn() }),
  })
);

vi.mock(
  '@features/gallery/components/vertical-gallery-view/hooks/use-gallery-wheel-redirect',
  () => ({
    useGalleryWheelRedirect: vi.fn(),
  })
);

vi.mock('@features/gallery/components/vertical-gallery-view/hooks/use-vertical-gallery', () => ({
  useVerticalGallery: () => ({
    scroll: {
      suppressItemTransitions: () => false,
      lastUserScrollTime: () => 0,
      scrollToItem: vi.fn(),
      scrollToCurrentItem: vi.fn(),
    },
    navigation: {
      lastNavigationTrigger: () => 'programmatic',
      setLastNavigationTrigger: vi.fn(),
      programmaticScrollTimestamp: () => 0,
      setProgrammaticScrollTimestamp: vi.fn(),
    },
    focus: {
      focusedIndex: () => gallerySignals.focusedIndex,
      registerItem: vi.fn(),
      handleItemFocus: vi.fn(),
      forceSync: vi.fn(),
    },
    toolbar: {
      isInitialToolbarVisible: () => false,
      setIsInitialToolbarVisible: vi.fn(),
    },
  }),
}));

vi.mock('@features/gallery/components/vertical-gallery-view/hooks/use-video-visibility', () => ({
  useVideoVisibility: vi.fn(),
}));

vi.mock(
  '@features/gallery/components/vertical-gallery-view/hooks/use-video-volume-persistence',
  () => ({
    useVideoVolumePersistence: () => ({
      applyMutedProgrammatically: vi.fn(),
      applyVolumeProgrammatically: vi.fn(),
      handleVolumeChange: vi.fn(),
    }),
  })
);

vi.mock('@shared/components/ui/Toolbar/Toolbar', () => ({
  Toolbar: (props: ToolbarProps) => (
    <div data-toolbar-text={props.tweetText?.()} data-toolbar-url={props.tweetUrl?.()} />
  ),
}));
vi.mock('@shared/container/settings-registry', () => ({
  getTypedSettingOr: (key: string, fallback: unknown) =>
    key === 'gallery.preloadCount' ? preloadSetting.count : fallback,
}));
vi.mock('@shared/hooks/use-translation', () => ({
  useTranslation: () => (key: string) => key,
}));

import { useVideoVisibility } from '@features/gallery/components/vertical-gallery-view/hooks/use-video-visibility';
import { VerticalGalleryView } from '@features/gallery/components/vertical-gallery-view/VerticalGalleryView';
import {
  closeGallery,
  disposeGallerySignals,
  gallerySignals,
  getDisplayedMediaIndex,
  navigateToItem,
  openGallery,
  setError,
  setFocusedIndexOnly,
} from '@shared/state/signals/gallery.signals';
import {
  setBulkDownloadOutcome,
  setDownloadStatus,
} from '@shared/state/signals/gallery-download-signals';

function media(id: string): MediaInfo {
  return {
    id,
    type: 'image',
    url: `https://pbs.twimg.com/media/${id}.jpg`,
    width: 100,
    height: 100,
  };
}

function video(id: string): MediaInfo {
  return {
    id,
    type: 'video',
    url: `https://video.twimg.com/ext_tw_video/222/pu/vid/${id}.mp4`,
    width: 640,
    height: 360,
  };
}

function image(container: HTMLElement, id: string): HTMLImageElement {
  const element = container.querySelector<HTMLImageElement>(
    `img[src="https://pbs.twimg.com/media/${id}.jpg"]`
  );
  if (!element) {
    throw new Error(`Missing image ${id}`);
  }
  return element;
}

async function flushEffects(): Promise<void> {
  await Promise.resolve();
}

describe('VerticalGalleryView preload reactivity', () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    preloadSetting.count = 1;
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    disposeGallerySignals();
    container.remove();
    vi.mocked(useVideoVisibility).mockReset();
    vi.unstubAllGlobals();
  });

  it('keeps the non-interactive fade inside the scrollport when a notice appears', async () => {
    openGallery(['a', 'b', 'c'].map(media));
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();
    const list = container.querySelector<HTMLElement>('[data-gallery-element="items"]');
    const frame = list?.parentElement;
    if (!list || !frame) {
      throw new Error('Missing gallery scrollport');
    }
    frame.style.setProperty('--xeg-gallery-bg', '#111');
    const check = () => {
      const rect = list.getBoundingClientRect();
      const fade = getComputedStyle(frame, '::after');
      expect(rect.height).toBeGreaterThan(0);
      expect(frame.getBoundingClientRect().bottom).toBeCloseTo(rect.bottom, 1);
      expect(getComputedStyle(list).maskImage).toBe('none');
      expect(fade.backgroundImage).toContain('linear-gradient');
      expect(fade.pointerEvents).toBe('none');
      expect(Math.abs(parseFloat(fade.height) - rect.height * 0.05)).toBeLessThan(0.1);
      expect(list.children).toHaveLength(3);
      return rect.height;
    };
    const height = check();
    setError('The preferred source is unavailable.');
    await flushEffects();
    expect(check()).toBeLessThan(height);
    list.scrollTop = 64;
    expect(list.scrollTop).toBeGreaterThan(0);
    check();
  });

  it('moves eager loading and fetch priority with the active index', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(media);
    openGallery(items, 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    expect(image(container, 'a').getAttribute('loading')).toBe('eager');
    expect(image(container, 'b').getAttribute('loading')).toBe('eager');
    expect(image(container, 'c').getAttribute('loading')).toBe('lazy');

    navigateToItem(3, 'programmatic');
    await flushEffects();

    expect(image(container, 'a').getAttribute('loading')).toBe('lazy');
    expect(image(container, 'b').getAttribute('loading')).toBe('lazy');
    expect(image(container, 'c').getAttribute('loading')).toBe('eager');
    expect(image(container, 'd').getAttribute('loading')).toBe('eager');
    expect(image(container, 'e').getAttribute('loading')).toBe('eager');
    expect(image(container, 'c').getAttribute('fetchpriority')).toBe('high');
    expect(image(container, 'b').getAttribute('fetchpriority')).toBe('low');
  });

  it.each(['handedOff', 'error'] as const)(
    'offers a missing-items action for eligible %s outcomes',
    async (status) => {
      const onRecoverFailed = vi.fn();
      const onDismissBulkOutcome = vi.fn();
      openGallery([media('a'), media('b')]);
      dispose = render(
        () => createComponent(VerticalGalleryView, { onRecoverFailed, onDismissBulkOutcome }),
        container
      );
      setDownloadStatus(status);
      setBulkDownloadOutcome({
        total: 2,
        included: status === 'error' ? 0 : 1,
        omitted: status === 'error' ? 2 : 1,
        handedOff: status !== 'error',
        reason: 'other',
        sourceUnavailable: false,
        recoverableCount: 1,
      });
      await flushEffects();
      const recover = [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('recoverMissing')
      );
      expect(recover).toBeDefined();
      recover?.click();
      expect(onRecoverFailed).not.toHaveBeenCalled();
      if (!recover) {
        throw new Error('Missing recovery button');
      }
      if (status === 'error') {
        recover.focus();
        await userEvent.keyboard('{Enter}');
      } else {
        await userEvent.click(recover);
      }
      expect(onRecoverFailed).toHaveBeenCalledOnce();

      setDownloadStatus('working');
      expect(recover?.disabled).toBe(true);
      setDownloadStatus('handedOff');
      setBulkDownloadOutcome(null);
      await flushEffects();
      expect(container.textContent).not.toContain('recoverMissing');
      expect(onDismissBulkOutcome).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    'waits for a confirmed supplementary handoff before giving save advice (%s)',
    async (handedOff) => {
      openGallery([media('a'), media('b')]);
      dispose = render(() => createComponent(VerticalGalleryView, {}), container);
      setBulkDownloadOutcome({
        total: 2,
        included: 0,
        omitted: 0,
        handedOff: false,
        supplementary: true,
        reason: 'zipSaveUnconfirmed',
        sourceUnavailable: false,
      });
      await flushEffects();
      const text = () =>
        container.querySelector('[data-gallery-element="bulk-download-outcome"]')?.textContent;
      expect(text()).toContain('msg.dl.bulkOutcome.zipSaveUnconfirmed');
      expect(text()).not.toContain('msg.dl.bulkOutcome.nextActionSupplementary');
      expect(text()).not.toContain('msg.dl.bulkOutcome.counts');
      setBulkDownloadOutcome({
        total: 2,
        included: handedOff ? 1 : 0,
        omitted: handedOff ? 1 : 2,
        handedOff,
        supplementary: true,
        reason: handedOff ? 'sourceUnavailable' : 'zipSaveFailed',
        sourceUnavailable: true,
      });
      await flushEffects();
      expect(text()).toContain('msg.dl.bulkOutcome.sourceUnavailable');
      expect(text()).toContain(
        handedOff ? 'msg.dl.bulkOutcome.browserHandoff' : 'msg.dl.bulkOutcome.noZip'
      );
      expect(text()?.includes('msg.dl.bulkOutcome.nextActionSupplementary')).toBe(handedOff);
    }
  );

  it.each([
    { handedOff: false, recoverableCount: 0 },
    { handedOff: false, recoverableCount: 1 },
    { handedOff: true, recoverableCount: 0 },
    { handedOff: true, recoverableCount: 1 },
  ])(
    'reports supplementary handoff=$handedOff with $recoverableCount eligible retry entries',
    async ({ handedOff, recoverableCount }) => {
      openGallery([media('a'), media('b')]);
      dispose = render(
        () => createComponent(VerticalGalleryView, { onRecoverFailed: vi.fn() }),
        container
      );
      setDownloadStatus(handedOff ? 'handedOff' : 'error');
      setBulkDownloadOutcome({
        total: 2,
        included: handedOff ? 1 : 0,
        omitted: handedOff ? 1 : 2,
        handedOff,
        reason: 'sourceFetchFailed',
        sourceUnavailable: false,
        sourceFetchStatuses: [503],
        recoverableCount,
        supplementary: true,
      });
      await flushEffects();

      const result = container.querySelector('[data-gallery-element="bulk-download-outcome"]');
      expect(result?.getAttribute('role')).toBe('status');
      expect(result?.getAttribute('aria-live')).toBe('polite');
      expect(result?.getAttribute('aria-atomic')).toBe('true');
      const title = result?.querySelector('strong')?.textContent;
      expect(title).toBe(
        handedOff ? 'msg.dl.bulkOutcome.titleHandedOff' : 'msg.dl.bulkOutcome.titleFailed'
      );
      const paragraphs = [...(result?.querySelectorAll('p') ?? [])].map((p) => p.textContent);
      expect(paragraphs).toContain('msg.dl.bulkOutcome.counts');
      expect(paragraphs).toContain('msg.dl.bulkOutcome.scopeSupplementary');
      expect(paragraphs).toContain('msg.dl.bulkOutcome.sourceFetchFailed');
      expect(paragraphs).not.toContain('msg.dl.bulkOutcome.nextAction');
      if (handedOff) {
        expect(paragraphs).toContain('msg.dl.bulkOutcome.browserHandoff');
        expect(paragraphs).toContain('msg.dl.bulkOutcome.nextActionSupplementary');
        expect(paragraphs).not.toContain('msg.dl.bulkOutcome.noZip');
      } else {
        expect(paragraphs).toContain('msg.dl.bulkOutcome.noZip');
        expect(paragraphs).not.toContain('msg.dl.bulkOutcome.browserHandoff');
        expect(paragraphs).not.toContain('msg.dl.bulkOutcome.nextActionSupplementary');
      }
      const buttons = [...(result?.querySelectorAll('button') ?? [])];
      expect(buttons.some((button) => button.textContent === 'msg.dl.bulkOutcome.dismiss')).toBe(
        true
      );
      const recover = buttons.find(
        (button) => button.textContent === 'msg.dl.bulkOutcome.recoverMissing'
      );
      expect(recover?.disabled).toBe(recoverableCount > 0 ? false : undefined);
    }
  );

  it('describes active recovery cancellation without suggesting a new ordinary ZIP', async () => {
    openGallery([media('a'), media('b')]);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    setBulkDownloadOutcome({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'other',
      sourceUnavailable: false,
      recoverableCount: 0,
    });
    setDownloadStatus('working');
    await flushEffects();
    const result = container.querySelector('[data-gallery-element="bulk-download-outcome"]');
    expect(result?.textContent).toContain('msg.dl.bulkOutcome.cancelRecoveryAndDismiss');
    expect(result?.textContent).not.toContain('msg.dl.bulkOutcome.nextAction');
    setDownloadStatus('error');
    await flushEffects();
    expect(result?.textContent).toContain('msg.dl.bulkOutcome.nextAction');
    expect(result?.textContent).not.toContain('msg.dl.bulkOutcome.cancelRecoveryAndDismiss');
  });

  it('keeps failure and ZIP-result wheel events in their scrollports', async () => {
    const onRecoverFailed = vi.fn();
    const onDismissBulkOutcome = vi.fn();
    openGallery([media('a'), media('b')]);
    dispose = render(
      () => createComponent(VerticalGalleryView, { onRecoverFailed, onDismissBulkOutcome }),
      container
    );
    setError('The preferred source is unavailable. '.repeat(20));
    setBulkDownloadOutcome({
      total: 2,
      included: 1,
      omitted: 1,
      handedOff: true,
      reason: 'other',
      sourceUnavailable: false,
      recoverableCount: 1,
    });
    setDownloadStatus('handedOff');
    await flushEffects();

    const gallery = container.firstElementChild;
    const items = container.querySelector<HTMLElement>('[data-gallery-element="items"]');
    const failure = container.querySelector<HTMLElement>(
      '[data-gallery-element="gallery-failure-notice"]'
    );
    const result = container.querySelector<HTMLElement>(
      '[data-gallery-element="bulk-download-outcome"]'
    );
    expect(gallery).not.toBeNull();
    expect(items).not.toBeNull();
    expect(failure).not.toBeNull();
    expect(result).not.toBeNull();
    if (!gallery || !items || !failure || !result) {
      throw new Error('Expected gallery items and result panels');
    }

    result.querySelector('details')!.open = true;
    items.style.height = '48px';
    items.style.flex = 'none';
    expect(items.scrollHeight).toBeGreaterThan(items.clientHeight);
    items.scrollTop = 10;
    const mediaScrollTop = items.scrollTop;
    const displayedIndex = getDisplayedMediaIndex();
    let redirected = 0;
    gallery.addEventListener('wheel', () => {
      redirected += 1;
      items.scrollTop += 100;
    });

    for (const [panel, descendant] of [
      [failure, failure.querySelector('p')],
      [result, result.querySelector('summary')],
    ] as const) {
      if (!descendant) {
        throw new Error('Expected text or summary inside a result panel');
      }
      panel.style.height = '48px';
      panel.style.maxHeight = '48px';
      expect(getComputedStyle(panel).overflowY).toBe('auto');
      expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight);

      const button = panel.querySelector('button');
      button?.focus();
      const focus = document.activeElement;
      panel.scrollTop = 0;
      const interior = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 30 });
      descendant.dispatchEvent(interior);
      expect(interior.defaultPrevented).toBe(false);
      expect(redirected).toBe(0);
      const buttonInterior = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 30,
      });
      button?.dispatchEvent(buttonInterior);
      expect(buttonInterior.defaultPrevented).toBe(false);

      const upper = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -30 });
      button?.dispatchEvent(upper);
      expect(upper.defaultPrevented).toBe(true);
      panel.scrollTop = panel.scrollHeight;
      const lower = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 30 });
      descendant.dispatchEvent(lower);
      expect(lower.defaultPrevented).toBe(true);
      expect(redirected).toBe(0);
      expect(items.scrollTop).toBe(mediaScrollTop);
      expect(getDisplayedMediaIndex()).toBe(displayedIndex);
      expect(document.activeElement).toBe(focus);
    }

    Object.defineProperties(failure, {
      scrollHeight: { configurable: true, value: 48 },
      clientHeight: { configurable: true, value: 48 },
    });
    Object.defineProperties(items, {
      scrollHeight: { configurable: true, value: 48 },
      clientHeight: { configurable: true, value: 48 },
    });
    const noOverflow = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 30 });
    failure.querySelector('button')!.dispatchEvent(noOverflow);
    expect(noOverflow.defaultPrevented).toBe(true);
    expect(redirected).toBe(0);
    expect(gallerySignals.error).toContain('preferred source');
    expect(onRecoverFailed).not.toHaveBeenCalled();
    expect(onDismissBulkOutcome).not.toHaveBeenCalled();
  });

  it('updates item indices and preload state when keyed items reorder', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(media);
    openGallery(items, 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    openGallery([items[4]!, items[0]!, items[1]!, items[2]!, items[3]!], 1);
    await flushEffects();

    const renderedItems = [
      ...container.querySelectorAll<HTMLElement>('[data-gallery-element="item"]'),
    ];
    expect(renderedItems.map((item) => item.dataset.index)).toEqual(['0', '1', '2', '3', '4']);
    expect(image(container, 'e').getAttribute('loading')).toBe('eager');
    expect(image(container, 'e').getAttribute('fetchpriority')).toBe('high');
    expect(image(container, 'd').getAttribute('loading')).toBe('lazy');

    const selected = (active: string, focused: string | null): void => {
      const ids = (rows: HTMLElement[]) => rows.map((row) => row.dataset.mediaId);
      const expectedFocus = focused === null ? [] : [focused];
      expect(ids(renderedItems.filter((row) => row.dataset.mediaActive === 'true'))).toEqual([
        active,
      ]);
      expect(ids(renderedItems.filter((row) => row.dataset.mediaFocused === 'true'))).toEqual(
        expectedFocus
      );
      expect(
        ids(renderedItems.filter((row) => row.querySelector('button')?.tabIndex === 0))
      ).toEqual(expectedFocus);
    };
    selected('a', 'a');
    setFocusedIndexOnly(3);
    await flushEffects();
    selected('a', 'c');
    setFocusedIndexOnly(null);
    await flushEffects();
    selected('a', null);
    navigateToItem(0, 'keyboard');
    await flushEffects();
    selected('e', 'e');
  });

  it('reads scroll focus independently of the number of mounted tiles', async () => {
    const reads = vi.spyOn(gallerySignals, 'focusedIndex', 'get');
    try {
      const measure = async (size: number) => {
        openGallery(
          Array.from({ length: size }, (_, i) => media(String(i))),
          0
        );
        dispose ??= render(() => createComponent(VerticalGalleryView, {}), container);
        await flushEffects();
        reads.mockClear();
        setFocusedIndexOnly(1);
        await flushEffects();
        const count = reads.mock.calls.length;
        expect(container.querySelectorAll('[data-gallery-element="item"]')).toHaveLength(size);
        expect(
          container.querySelector('[data-media-focused="true"]')?.getAttribute('data-media-id')
        ).toBe('1');
        expect(count).toBeGreaterThan(0);
        return count;
      };
      const small = await measure(4);
      expect(await measure(40)).toBe(small);
    } finally {
      reads.mockRestore();
    }
  });

  it('disposes removed For rows across replacement, close, and remount', async () => {
    const first = ['a', 'b', 'c'].map(media);
    openGallery(first);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    const initialRows = [...container.querySelectorAll('[data-gallery-element="item"]')];
    expect(initialRows).toHaveLength(3);

    openGallery([first[1]!, media('d')]);
    await flushEffects();
    const replacedRows = [...container.querySelectorAll('[data-gallery-element="item"]')];
    expect(replacedRows).toHaveLength(2);
    expect(replacedRows[0]).toBe(initialRows[1]);
    expect(initialRows[0]?.isConnected).toBe(false);
    expect(initialRows[2]?.isConnected).toBe(false);

    closeGallery();
    await flushEffects();
    expect(container.querySelectorAll('[data-gallery-element="item"]')).toHaveLength(0);
    expect(replacedRows.every((row) => !row.isConnected)).toBe(true);

    openGallery([first[0]!, media('d')]);
    await flushEffects();
    expect([...container.querySelectorAll('[data-gallery-element="item"]')]).toHaveLength(2);
    expect(image(container, 'a').isConnected).toBe(true);
    expect(image(container, 'd').isConnected).toBe(true);
    expect(initialRows.every((row) => !row.isConnected)).toBe(true);
  });

  it('keeps a keyed video element, fallback readiness, and attempt budget when reordered', async () => {
    vi.mocked(useVideoVisibility).mockReturnValue({
      isVisible: () => true,
      hasObservation: () => false,
      isAutoPaused: () => false,
      recoveryMuted: (element) => element.muted,
      noteUserVolumeChange: () => {},
      pauseIfHidden: () => {},
    });
    const target = {
      ...video('best'),
      videoVariants: ['best', 'middle', 'low', 'fourth'].map((name) => ({
        url: video(name).url,
        contentType: 'video/mp4' as const,
      })),
    };
    const sibling = video('other');
    openGallery([target, sibling], 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    const element = container.querySelector('video')!;
    const row = element.closest<HTMLElement>('[data-gallery-element="item"]')!;
    let errorCode: number | null = null;
    Object.defineProperty(element, 'error', {
      configurable: true,
      get: () => (errorCode === null ? null : { code: errorCode }),
    });
    Object.defineProperty(element, 'readyState', { configurable: true, get: () => 2 });
    vi.spyOn(element, 'play').mockResolvedValue(undefined);
    element.dispatchEvent(new Event('loadstart'));
    element.dispatchEvent(new Event('play'));
    errorCode = 3;
    element.dispatchEvent(new Event('error'));
    expect(element.getAttribute('src')).toBe(video('middle').url);
    errorCode = null;
    element.dispatchEvent(new Event('loadstart'));
    element.dispatchEvent(new Event('loadedmetadata'));
    expect(row.dataset.mediaLoaded).toBe('true');
    expect(row.dataset.videoFirstFrame).toBe('true');

    openGallery([sibling, target], 1);
    await flushEffects();
    const rows = [...container.querySelectorAll<HTMLElement>('[data-gallery-element="item"]')];
    expect(rows[1]).toBe(row);
    expect(row.querySelector('video')).toBe(element);
    expect(row.dataset.index).toBe('1');
    expect(row.dataset.videoAdmitted).toBe('true');
    expect(row.dataset.mediaLoaded).toBe('true');
    expect(row.dataset.videoFirstFrame).toBe('true');
    expect(element.getAttribute('src')).toBe(video('middle').url);

    errorCode = 3;
    element.dispatchEvent(new Event('error'));
    expect(element.getAttribute('src')).toBe(video('low').url);
    element.dispatchEvent(new Event('loadstart'));
    element.dispatchEvent(new Event('error'));
    expect(element.getAttribute('src')).toBe(video('low').url);
    expect(row.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('does not attach all video sources when image preloadCount is high', async () => {
    preloadSetting.count = 20;
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map(video);
    openGallery(items, 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    const rows = [...container.querySelectorAll<HTMLElement>('[data-gallery-element="item"]')];
    expect(rows).toHaveLength(items.length);
    expect(rows[0]!.querySelector('video')?.getAttribute('src')).toBe(items[0]!.url);
    for (const row of rows.slice(1)) {
      expect(row.dataset.videoAdmitted).toBe('false');
      expect(row.querySelector('video')?.hasAttribute('src')).toBe(false);
    }

    navigateToItem(5, 'programmatic');
    await flushEffects();
    expect(rows[5]!.querySelector('video')?.getAttribute('src')).toBe(items[5]!.url);
    expect(rows[1]!.querySelector('video')?.hasAttribute('src')).toBe(false);
  });

  it('measures the one shared gallery scrollport for every video on resize', async () => {
    vi.mocked(useVideoVisibility).mockClear();
    const instances: Array<{
      readonly observe: ReturnType<typeof vi.fn>;
      readonly disconnect: ReturnType<typeof vi.fn>;
      readonly fire: () => void;
    }> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
        constructor(private readonly callback: ResizeObserverCallback) {
          instances.push({
            observe: this.observe,
            disconnect: this.disconnect,
            fire: () => {
              this.callback([], this as unknown as ResizeObserver);
            },
          });
        }
      }
    );
    const items = ['a', 'b', 'c'].map(video);
    openGallery(items, 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();
    const root = container.querySelector<HTMLElement>('[data-gallery-element="items"]')!;
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => 620 });
    expect(instances).toHaveLength(1);
    expect(instances[0]?.observe).toHaveBeenCalledWith(root);
    instances[0]?.fire();
    const calls = vi.mocked(useVideoVisibility).mock.calls;
    expect(calls).toHaveLength(3);
    for (const [options] of calls) {
      expect(options.scrollRoot()).toBe(root);
      expect(options.scrollRootHeight()).toBe(620);
    }
    dispose();
    dispose = undefined;
    expect(instances[0]?.disconnect).toHaveBeenCalledOnce();
  });

  it('keeps toolbar attribution on the displayed download item after scroll changes focus', async () => {
    const items = ['a', 'b'].map((id) => ({
      ...media(id),
      tweetText: `Post ${id}`,
      tweetUrl: `https://x.com/author/status/${id === 'a' ? '111' : '222'}`,
    }));
    openGallery(items, 0);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();
    const toolbar = container.querySelector('[data-toolbar-url]')!;
    expect(toolbar.getAttribute('data-toolbar-url')).toBe(items[0]!.tweetUrl);

    setFocusedIndexOnly(1);
    await flushEffects();
    expect(gallerySignals.currentIndex).toBe(0);
    expect(getDisplayedMediaIndex()).toBe(1);
    expect(toolbar.getAttribute('data-toolbar-text')).toBe('Post b');
    expect(toolbar.getAttribute('data-toolbar-url')).toBe(items[1]!.tweetUrl);

    setFocusedIndexOnly(null);
    await flushEffects();
    expect(toolbar.getAttribute('data-toolbar-url')).toBe(items[0]!.tweetUrl);
  });

  it('publishes only the displayed video as the keyboard control target after scrolling', async () => {
    openGallery([media('image'), video('first'), video('second')]);
    dispose = render(() => createComponent(VerticalGalleryView, {}), container);
    await flushEffects();

    const videos = [...container.querySelectorAll('video')];
    expect(videos).toHaveLength(2);
    expect(gallerySignals.currentVideoElement).toBeNull();

    setFocusedIndexOnly(1);
    await flushEffects();
    expect(gallerySignals.currentIndex).toBe(0);
    expect(gallerySignals.currentVideoElement).toBe(videos[0]);

    setFocusedIndexOnly(2);
    await flushEffects();
    expect(gallerySignals.currentVideoElement).toBe(videos[1]);

    setFocusedIndexOnly(0);
    await flushEffects();
    expect(gallerySignals.currentVideoElement).toBeNull();
  });
});
