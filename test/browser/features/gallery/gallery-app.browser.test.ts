// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { clearSettings, registerSettings } from '@shared/container/settings-registry';
import type { MediaExtractionResult } from '@shared/types/media.types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

type MediaClickHandler = (element: HTMLElement, event: MouseEvent) => Promise<void>;

const state = vi.hoisted(() => ({
  cancelPending: vi.fn(),
  error: vi.fn(),
  extract: vi.fn(),
  handlers: null as { onMediaClick: MediaClickHandler; onGalleryClose: () => void } | null,
  notify: vi.fn(),
  openGallery: vi.fn(),
  warn: vi.fn(),
  setSetting: vi.fn(async () => undefined),
}));

vi.mock('@shared/utils/events/lifecycle/gallery-lifecycle', () => ({
  createGalleryLifecycle: () => ({
    initialize: vi.fn((handlers: typeof state.handlers) => {
      state.handlers = handlers;
      return vi.fn();
    }),
    cleanup: vi.fn(),
  }),
}));

vi.mock('@shared/services/media-service', () => ({
  getGalleryMediaActions: () => ({
    cancelPendingMediaRequests: state.cancelPending,
    extractFromClickedElement: state.extract,
  }),
}));

vi.mock('@platform/index', () => ({
  getNotificationAdapter: () => ({}),
  notifySafely: state.notify,
}));

vi.mock('@shared/services/language-service', () => ({
  getLanguageService: () => ({ translate: (key: string) => key }),
}));
vi.mock('@shared/services/theme-service', () => ({
  getThemeService: () => ({ getEffectiveTheme: () => 'light' }),
}));

vi.mock('@shared/error/app-error-reporter', () => ({
  galleryErrorReporter: { critical: vi.fn(), error: vi.fn() },
  mediaErrorReporter: { error: state.error, warn: state.warn },
  normalizeErrorMessage: (error: unknown) => String(error),
}));

vi.mock('@shared/state/signals/gallery.signals', () => ({
  closeGallery: vi.fn(),
  disposeGallerySignals: vi.fn(),
  gallerySignals: { isOpen: false },
  openGallery: state.openGallery,
}));

vi.mock('@shared/utils/events/handlers/keyboard', () => ({ disposeKeyboardDebouncer: vi.fn() }));
vi.mock('@shared/utils/media/ambient-video-coordinator', () => ({
  pauseAmbientVideosForGallery: vi.fn(),
  startAmbientVideoGuard: () => vi.fn(),
}));

import { GalleryApp } from '@features/gallery/gallery-app';

interface DeferredResult {
  readonly promise: Promise<MediaExtractionResult>;
  readonly reject: (reason: unknown) => void;
  readonly resolve: (result: MediaExtractionResult) => void;
}

function deferredResult(): DeferredResult {
  let resolve!: DeferredResult['resolve'];
  let reject!: DeferredResult['reject'];
  const promise = new Promise<MediaExtractionResult>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function success(id: string): MediaExtractionResult {
  return {
    success: true,
    clickedIndex: 0,
    mediaItems: [{ id, type: 'image', url: `https://pbs.twimg.com/media/${id}.jpg` }],
  };
}

describe('GalleryApp media-click currentness', () => {
  afterEach(() => {
    clearSettings();
    vi.useRealTimers();
    document.querySelectorAll('[data-xeg-opening]').forEach((element) => element.remove());
  });
  beforeEach(() => {
    state.setSetting.mockClear();
    registerSettings({ get: () => undefined, set: state.setSetting });
    state.cancelPending.mockClear();
    state.error.mockClear();
    state.extract.mockReset();
    state.handlers = null;
    state.notify.mockClear();
    state.openGallery.mockClear();
    state.warn.mockClear();
    document.documentElement.removeAttribute('data-xeg-gallery-ready');
  });

  it('aborts the previous click and ignores its late success', async () => {
    const first = deferredResult();
    const second = deferredResult();
    const signals: AbortSignal[] = [];
    state.extract.mockImplementation((_element: HTMLElement, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return signals.length === 1 ? first.promise : second.promise;
    });
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    expect(document.documentElement.getAttribute('data-xeg-gallery-ready')).toBe('true');

    const firstClick = state.handlers?.onMediaClick(
      document.createElement('img'),
      new MouseEvent('click')
    );
    const secondClick = state.handlers?.onMediaClick(
      document.createElement('img'),
      new MouseEvent('click')
    );

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    second.resolve(success('current'));
    await secondClick;
    first.resolve(success('stale'));
    await firstClick;

    expect(state.openGallery).toHaveBeenCalledTimes(1);
    expect(state.openGallery).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'current' })]),
      0
    );
    await app.cleanup();
    expect(document.documentElement.hasAttribute('data-xeg-gallery-ready')).toBe(false);
  });

  it('does not flash opening feedback for a fast extraction', async () => {
    vi.useFakeTimers();
    state.extract.mockResolvedValue(success('fast'));
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    const target = document.createElement('img');
    document.body.append(target);
    try {
      await app.initialize();
      await state.handlers?.onMediaClick(target, new MouseEvent('click'));
      await vi.advanceTimersByTimeAsync(600);
      expect(document.querySelector('[data-xeg-opening]')).toBeNull();
    } finally {
      target.remove();
      await app.cleanup();
    }
  });

  it.each(['success', 'failure'] as const)(
    'shows feedback only after 500 ms and removes it on %s',
    async (outcome) => {
      vi.useFakeTimers();
      const pending = deferredResult();
      state.extract.mockReturnValue(pending.promise);
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      const target = document.createElement('button');
      document.body.append(target);
      try {
        await app.initialize();
        target.focus();
        const click = state.handlers?.onMediaClick(target, new MouseEvent('click'));
        await vi.advanceTimersByTimeAsync(499);
        expect(document.querySelector('[data-xeg-opening]')).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        const status = document.querySelector<HTMLElement>('[data-xeg-opening]');
        expect(status?.textContent).toBe('msg.gal.opening');
        expect(status?.getAttribute('role')).toBe('status');
        expect(status?.getAttribute('aria-live')).toBe('polite');
        expect(document.activeElement).toBe(target);
        if (outcome === 'success') {
          pending.resolve(success('slow'));
        } else {
          pending.reject(new Error('failed'));
        }
        await click;
        expect(document.querySelector('[data-xeg-opening]')).toBeNull();
        await vi.advanceTimersByTimeAsync(600);
        expect(document.querySelector('[data-xeg-opening]')).toBeNull();
      } finally {
        target.remove();
        await app.cleanup();
      }
    }
  );

  it('retires an old status immediately and never lets a late result remove the new one', async () => {
    vi.useFakeTimers();
    const first = deferredResult();
    const second = deferredResult();
    state.extract.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    const targets = [document.createElement('img'), document.createElement('img')];
    document.body.append(...targets);
    try {
      await app.initialize();
      const firstClick = state.handlers?.onMediaClick(targets[0]!, new MouseEvent('click'));
      await vi.advanceTimersByTimeAsync(500);
      const retired = document.querySelector('[data-xeg-opening]');
      expect(retired).not.toBeNull();
      const secondClick = state.handlers?.onMediaClick(targets[1]!, new MouseEvent('click'));
      expect(document.querySelector('[data-xeg-opening]')).toBeNull();
      await vi.advanceTimersByTimeAsync(500);
      const current = document.querySelector('[data-xeg-opening]');
      expect(current).not.toBeNull();
      expect(current).not.toBe(retired);
      first.resolve(success('stale'));
      await firstClick;
      expect(document.querySelector('[data-xeg-opening]')).toBe(current);
      app.close();
      expect(document.querySelector('[data-xeg-opening]')).toBeNull();
      second.resolve(success('retired'));
      await secondClick;
      await vi.advanceTimersByTimeAsync(600);
      expect(document.querySelector('[data-xeg-opening]')).toBeNull();
    } finally {
      targets.forEach((target) => target.remove());
      await app.cleanup();
    }
  });

  it.each(['navigation', 'cleanup'] as const)(
    'removes visible feedback after %s before the held response settles',
    async (reason) => {
      vi.useFakeTimers();
      const priorUrl = location.href;
      const pending = deferredResult();
      state.extract.mockReturnValue(pending.promise);
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      const target = document.createElement('img');
      document.body.append(target);
      try {
        await app.initialize();
        const click = state.handlers?.onMediaClick(target, new MouseEvent('click'));
        await vi.advanceTimersByTimeAsync(500);
        expect(document.querySelector('[data-xeg-opening]')).not.toBeNull();
        if (reason === 'navigation') {
          history.pushState({}, '', '/other/status/999');
          await vi.advanceTimersByTimeAsync(250);
        } else {
          await app.cleanup();
        }
        expect(document.querySelector('[data-xeg-opening]')).toBeNull();
        pending.resolve(success('retired'));
        await click;
      } finally {
        history.replaceState({}, '', priorUrl);
        target.remove();
        await app.cleanup();
      }
    }
  );

  it('ignores stale errors without reporting or notifying', async () => {
    const first = deferredResult();
    const second = deferredResult();
    state.extract.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();

    const firstClick = state.handlers?.onMediaClick(
      document.createElement('img'),
      new MouseEvent('click')
    );
    const secondClick = state.handlers?.onMediaClick(
      document.createElement('img'),
      new MouseEvent('click')
    );
    first.reject(new Error('stale failure'));
    second.resolve(success('current'));
    await Promise.all([firstClick, secondClick]);

    expect(state.error).not.toHaveBeenCalled();
    expect(state.notify).not.toHaveBeenCalled();
    await app.cleanup();
  });

  it.each(['success', 'failure'] as const)(
    'keeps the latest click current when reusing its first target after a late %s',
    async (lateOutcome) => {
      const firstA = deferredResult();
      const middleB = deferredResult();
      const finalA = deferredResult();
      const signals: AbortSignal[] = [];
      const pending = [firstA, middleB, finalA];
      state.extract.mockImplementation(
        (_element: HTMLElement, options: { signal: AbortSignal }) => {
          signals.push(options.signal);
          return pending[signals.length - 1]!.promise;
        }
      );
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      await app.initialize();
      const target = document.createElement('img');

      try {
        const firstClick = state.handlers?.onMediaClick(target, new MouseEvent('click'));
        const middleClick = state.handlers?.onMediaClick(
          document.createElement('img'),
          new MouseEvent('click')
        );
        const finalClick = state.handlers?.onMediaClick(target, new MouseEvent('click'));
        expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false]);

        finalA.resolve(success('final-A'));
        await finalClick;
        middleB.resolve(success('stale-B'));
        if (lateOutcome === 'success') {
          firstA.resolve(success('stale-A'));
        } else {
          firstA.reject(new Error('stale first-A failure'));
        }
        await Promise.all([firstClick, middleClick]);

        expect(state.openGallery).toHaveBeenCalledExactlyOnceWith(
          expect.arrayContaining([expect.objectContaining({ id: 'final-A' })]),
          0
        );
        expect(state.error).not.toHaveBeenCalled();
        expect(state.warn).not.toHaveBeenCalled();
        expect(state.notify).not.toHaveBeenCalled();
      } finally {
        await app.cleanup();
      }
    }
  );

  it.each(['visible-tile', 'visible-article'] as const)(
    'discloses %s recovery and opens only observed items',
    async (scope) => {
      const result = { ...success('tile'), metadata: { recoveryScope: scope } };
      state.extract.mockResolvedValue(result);
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      await app.initialize();
      await state.handlers?.onMediaClick(document.createElement('img'), new MouseEvent('click'));
      expect(state.openGallery).toHaveBeenCalledWith(result.mediaItems, 0, scope);
      expect(state.notify).toHaveBeenCalledWith(
        {},
        'msg.gal.partialRecovery.title',
        'msg.gal.partialRecovery.body'
      );
      await app.cleanup();
    }
  );

  it('discloses a known supported API subset without a raw post total', async () => {
    const result = {
      ...success('supported'),
      metadata: { sourceType: 'twitter-api', apiMediaCount: 2 },
    };
    state.extract.mockResolvedValue(result);
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    await state.handlers?.onMediaClick(document.createElement('img'), new MouseEvent('click'));
    expect(state.openGallery).toHaveBeenCalledWith(result.mediaItems, 0, 'api-supported-subset');
    expect(state.notify).toHaveBeenCalledWith(
      {},
      'msg.gal.knownSubset.title',
      'msg.gal.knownSubset.body'
    );
    await app.cleanup();
  });

  it.each(['button', 'img'] as const)(
    'keeps entry failure from a %s visible beyond notification expiry and restores focus on dismissal',
    async (tag) => {
      vi.useFakeTimers();
      state.extract.mockResolvedValue({ success: false, mediaItems: [], failureKind: 'denied' });
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      const source = document.createElement(tag);
      source.style.width = '100px';
      source.style.height = '80px';
      document.body.append(source);
      try {
        await app.initialize();
        const focusedBefore = document.activeElement;
        await state.handlers?.onMediaClick(source, new MouseEvent('click'));
        await vi.advanceTimersByTimeAsync(6_000);
        const notice = document.querySelector<HTMLElement>('[data-xeg-entry-failure]');
        expect(notice?.textContent).toContain('msg.err.loadMedia.denied');
        expect(notice?.textContent).toContain('msg.gal.entryFailureNext');
        expect(document.activeElement).toBe(focusedBefore);
        const dismiss = notice?.querySelector('button');
        dismiss?.focus();
        dismiss?.click();
        expect(document.querySelector('[data-xeg-entry-failure]')).toBeNull();
        expect(document.activeElement).toBe(source);
        source.blur();
        expect(source.hasAttribute('tabindex')).toBe(false);
        expect(state.openGallery).not.toHaveBeenCalled();
      } finally {
        await app.cleanup();
        source.remove();
      }
    }
  );

  it.each(['new-click', 'navigation', 'source-removed', 'cleanup'] as const)(
    'invalidates a terminal entry notice on %s',
    async (reason) => {
      vi.useFakeTimers();
      const priorUrl = location.href;
      state.extract
        .mockResolvedValueOnce({ success: false, mediaItems: [], failureKind: 'unreadable' })
        .mockResolvedValueOnce(success('later'));
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      const source = document.createElement('button');
      document.body.append(source);
      try {
        await app.initialize();
        await state.handlers?.onMediaClick(source, new MouseEvent('click'));
        expect(document.querySelector('[data-xeg-entry-failure]')).not.toBeNull();
        if (reason === 'new-click') {
          await state.handlers?.onMediaClick(source, new MouseEvent('click'));
        } else if (reason === 'navigation') {
          history.pushState({}, '', '/other/status/999');
        } else if (reason === 'source-removed') {
          source.remove();
        } else {
          await app.cleanup();
        }
        await vi.advanceTimersByTimeAsync(250);
        expect(document.querySelector('[data-xeg-entry-failure]')).toBeNull();
      } finally {
        history.replaceState({}, '', priorUrl);
        source.remove();
        await app.cleanup();
      }
    }
  );

  it.each([
    ['denied', 'msg.err.loadMedia.denied'],
    ['rate-limited', 'msg.err.loadMedia.rateLimited'],
    ['owner-unconfirmed', 'msg.err.loadMedia.ownerUnconfirmed'],
    ['no-media', 'msg.err.loadMedia.noMedia'],
  ] as const)('shows the safe %s extraction diagnosis', async (failureKind, message) => {
    state.extract.mockResolvedValue({ success: false, mediaItems: [], failureKind });
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    await state.handlers?.onMediaClick(document.createElement('img'), new MouseEvent('click'));
    expect(state.notify).toHaveBeenCalledWith({}, 'msg.err.loadMedia.title', message);
    await app.cleanup();
  });

  it('exports safe failure details even when console metadata is collapsed', async () => {
    state.extract.mockResolvedValue({
      success: false,
      mediaItems: [],
      failureKind: 'denied',
      apiHttpStatus: 403,
      tweetInfo: { tweetId: '123456789' },
      metadata: {
        strategy: 'api-extraction-failed',
        domRecovery: 'dom-clicked-media-unavailable',
        error: 'private',
      },
    });
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    try {
      await app.initialize();
      await state.handlers?.onMediaClick(document.createElement('video'), new MouseEvent('click'));
      expect(state.warn.mock.calls[0]?.[0].message).toBe(
        'Media extraction returned no items {"failure":"denied","strategy":"api-extraction-failed","dom":"dom-clicked-media-unavailable","http":403,"post":true,"type":"video","identity":false}'
      );
    } finally {
      await app.cleanup();
    }
  });

  it.each([
    ['denied', 'msg.err.loadMedia.denied'],
    ['unreadable', 'msg.err.loadMedia.unreadable'],
    ['unsupported-source', 'msg.err.loadMedia.unsupported'],
    ['mismatch', 'msg.err.loadMedia.mismatch'],
    ['transport', 'msg.err.loadMedia.transport'],
  ] as const)(
    'keeps %s diagnosis and offers native-player recovery for a video click',
    async (failureKind, diagnosis) => {
      state.extract.mockResolvedValue({ success: false, mediaItems: [], failureKind });
      const app = new GalleryApp({ destroy: vi.fn() } as never);
      const video = document.createElement('video');
      try {
        await app.initialize();
        document.body.append(video);
        await state.handlers?.onMediaClick(video, new MouseEvent('click'));
        expect(state.openGallery).not.toHaveBeenCalled();
        expect(state.notify).toHaveBeenCalledExactlyOnceWith(
          {},
          'msg.err.loadMedia.title',
          `${diagnosis} msg.err.loadMedia.nativeVideoRecovery`
        );
      } finally {
        video.remove();
        await app.cleanup();
      }
    }
  );

  describe.each(['close', 'beforeunload', 'url-change', 'cleanup'] as const)(
    'held extraction invalidated by %s',
    (invalidation) => {
      it.each(['success', 'failure'] as const)(
        'retires a late %s and accepts a fresh action',
        async (lateOutcome) => {
          const priorUrl = location.href;
          const pending = deferredResult();
          state.extract
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValueOnce(success('fresh'));
          const add = vi.spyOn(window, 'addEventListener');
          const remove = vi.spyOn(window, 'removeEventListener');
          let app = new GalleryApp({ destroy: vi.fn() } as never);
          try {
            await app.initialize();
            const click = state.handlers?.onMediaClick(
              document.createElement('video'),
              new MouseEvent('click')
            );
            const signal = state.extract.mock.calls[0]?.[1]?.signal as AbortSignal;
            const navigationListener = add.mock.calls.find(
              ([type]) => type === 'beforeunload'
            )?.[1];
            expect(navigationListener).toBeTypeOf('function');
            if (invalidation === 'close') {
              app.close();
            } else if (invalidation === 'beforeunload') {
              window.dispatchEvent(new Event('beforeunload'));
            } else if (invalidation === 'url-change') {
              history.pushState({}, '', '/other/status/999');
            } else {
              await app.cleanup();
            }
            expect(signal.aborted).toBe(invalidation !== 'url-change');
            if (lateOutcome === 'success') {
              pending.resolve(success('stale'));
            } else {
              pending.reject(new Error('Retired extraction failed'));
            }
            await click;
            expect(state.openGallery).not.toHaveBeenCalled();
            expect(state.notify).not.toHaveBeenCalled();
            expect(state.warn).not.toHaveBeenCalled();
            expect(state.error).not.toHaveBeenCalled();
            expect(remove).toHaveBeenCalledWith('beforeunload', navigationListener);

            if (invalidation === 'cleanup') {
              app = new GalleryApp({ destroy: vi.fn() } as never);
              await app.initialize();
            }
            await state.handlers?.onMediaClick(
              document.createElement('img'),
              new MouseEvent('click')
            );
            expect(state.extract).toHaveBeenCalledTimes(2);
            expect(state.openGallery).toHaveBeenCalledExactlyOnceWith(
              expect.arrayContaining([expect.objectContaining({ id: 'fresh' })]),
              0
            );
            expect(document.documentElement.getAttribute('data-xeg-gallery-ready')).toBe('true');
            const freshSignal = state.extract.mock.calls[1]?.[1]?.signal as AbortSignal;
            expect(freshSignal.aborted).toBe(false);
            window.dispatchEvent(new Event('beforeunload'));
            expect(freshSignal.aborted).toBe(false);
            expect(signal.aborted).toBe(invalidation !== 'url-change');
            expect(state.notify).not.toHaveBeenCalled();
            expect(state.error).not.toHaveBeenCalled();
          } finally {
            history.replaceState({}, '', priorUrl);
            await app.cleanup();
            add.mockRestore();
            remove.mockRestore();
          }
        }
      );
    }
  );

  it('removes navigation cancellation after extraction settles', async () => {
    state.extract.mockResolvedValue(success('settled'));
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    try {
      await state.handlers?.onMediaClick(document.createElement('img'), new MouseEvent('click'));
      window.dispatchEvent(new Event('beforeunload'));
      expect(state.extract.mock.calls[0]?.[1]?.signal.aborted).toBe(false);
    } finally {
      await app.cleanup();
    }
  });

  it('offers recovery for a bounded unmarked native-video button too', async () => {
    state.extract.mockResolvedValue({
      success: false,
      mediaItems: [],
      failureKind: 'owner-unconfirmed',
    });
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    const frame = document.createElement('div');
    frame.innerHTML =
      '<video poster="https://pbs.twimg.com/amplify_video_thumb/333/img/poster.jpg"></video><button type="button">Play</button>';
    document.body.append(frame);
    const button = frame.querySelector('button');
    if (!button) {
      throw new Error('Missing fixture button');
    }
    await state.handlers?.onMediaClick(button, new MouseEvent('click'));
    expect(state.notify.mock.calls[0]?.[2]).toBe(
      'msg.err.loadMedia.ownerUnconfirmed msg.err.loadMedia.nativeVideoRecovery'
    );
    frame.remove();
    await app.cleanup();
  });

  it('never changes the mode automatically or after synthetic recovery input', async () => {
    state.extract.mockResolvedValue({ success: false, mediaItems: [], failureKind: 'denied' });
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    await app.initialize();
    const video = document.createElement('video');
    document.body.append(video);
    await state.handlers?.onMediaClick(video, new MouseEvent('click'));
    expect(state.setSetting).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyV', altKey: true, shiftKey: true })
    );
    expect(state.setSetting).not.toHaveBeenCalled();
    const remove = vi.spyOn(document, 'removeEventListener');
    await app.cleanup();
    expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function), true);
    video.remove();
  });

  it('retires a failed video recovery listener when a fresh photo action opens', async () => {
    state.extract
      .mockResolvedValueOnce({ success: false, mediaItems: [], failureKind: 'denied' })
      .mockResolvedValueOnce(success('fresh-photo'));
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const app = new GalleryApp({ destroy: vi.fn() } as never);
    const video = document.createElement('video');
    const photo = document.createElement('img');
    document.body.append(video, photo);
    try {
      await app.initialize();
      await state.handlers?.onMediaClick(video, new MouseEvent('click'));
      const recoveryListener = add.mock.calls.find(([type]) => type === 'keydown')?.[1];
      expect(recoveryListener).toBeTypeOf('function');
      expect(state.notify.mock.calls[0]?.[2]).toContain('msg.err.loadMedia.nativeVideoRecovery');

      await state.handlers?.onMediaClick(photo, new MouseEvent('click'));
      expect(remove).toHaveBeenCalledWith('keydown', recoveryListener, true);
      expect(state.openGallery).toHaveBeenCalledExactlyOnceWith(
        expect.arrayContaining([expect.objectContaining({ id: 'fresh-photo' })]),
        0
      );
      expect(state.setSetting).not.toHaveBeenCalled();
    } finally {
      video.remove();
      photo.remove();
      await app.cleanup();
      add.mockRestore();
      remove.mockRestore();
    }
  });
});
