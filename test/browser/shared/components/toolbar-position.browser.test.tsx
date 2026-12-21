// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { ToolbarView } from '@shared/components/ui/Toolbar/ToolbarView';
import type { ImageFitMode } from '@shared/types/settings.types';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

vi.mock('@shared/hooks/use-translation', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) => {
    if (key === 'tb.mediaPosition') {
      return `Media ${params?.index} of ${params?.total}`;
    }
    if (key === 'tb.noMedia') {
      return 'No media';
    }
    if (key === 'tb.currentFit') {
      return `Fit: ${params?.mode}`;
    }
    return key;
  },
}));

vi.mock('@shared/services/event-manager', () => ({
  getEventManager: () => ({ addEventListener: vi.fn(), removeByContext: vi.fn() }),
}));

const fitModeLabels = {
  original: { label: 'Original', title: 'Original' },
  fitWidth: { label: 'Fit Width', title: 'Fit Width' },
  fitHeight: { label: 'Fit Height', title: 'Fit Height' },
  fitContainer: { label: 'Fit Window', title: 'Fit Window' },
};

const settingsController = {
  assignToolbarRef: vi.fn(),
  assignSettingsPanelRef: vi.fn(),
  assignSettingsButtonRef: vi.fn(),
  isSettingsExpanded: () => false,
  currentTheme: () => 'auto' as const,
  currentLanguage: () => 'en' as const,
  handleSettingsClick: vi.fn(),
  handleSettingsMouseDown: vi.fn(),
  handleToolbarKeyDown: vi.fn(),
  handlePanelMouseDown: vi.fn(),
  handlePanelClick: vi.fn(),
  handleThemeChange: vi.fn(),
  handleLanguageChange: vi.fn(),
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

describe('toolbar collection position and effective fitMode', () => {
  it('describes empty, single, first, and last positions without progress semantics or live updates', () => {
    const [total, setTotal] = createSignal(0);
    const [index, setIndex] = createSignal<number | null>(null);
    const [fitMode, setFit] = createSignal<ImageFitMode>('fitWidth');
    const root = document.createElement('div');
    document.body.append(root);
    dispose = render(
      () => (
        <ToolbarView
          currentIndex={0}
          totalCount={total()}
          disabled={false}
          currentFitMode={fitMode()}
          downloadStatus="idle"
          tweetText={null}
          tweetTextContent={null}
          tweetUrl={null}
          toolbarClass={() => 'test-toolbar'}
          toolbarDataState={() => 'idle'}
          navState={() => ({
            prevDisabled: index() === null || index() === 0,
            nextDisabled: index() === null || index() === total() - 1,
            canDownloadAll: total() > 1,
            downloadDisabled: index() === null,
            anyActionDisabled: false,
          })}
          displayedIndex={index}
          progressWidth={() => (index() === null ? '0%' : `${((index()! + 1) / total()) * 100}%`)}
          fitModeOrder={[
            { mode: 'original', iconName: 'maximize-2' },
            { mode: 'fitWidth', iconName: 'move-horizontal' },
            { mode: 'fitHeight', iconName: 'move-vertical' },
            { mode: 'fitContainer', iconName: 'minimize-2' },
          ]}
          fitModeLabels={fitModeLabels}
          handleFitModeClick={() => vi.fn()}
          isFitDisabled={() => false}
          onPreviousClick={vi.fn()}
          onNextClick={vi.fn()}
          onDownloadCurrent={vi.fn()}
          onDownloadAll={vi.fn()}
          onCloseClick={vi.fn()}
          settingsController={settingsController}
          showSettingsButton={false}
          isTweetPanelExpanded={() => false}
          toggleTweetPanelExpanded={vi.fn()}
        />
      ),
      root
    );

    const counter = root.querySelector('#xeg-toolbar-counter');
    const track = counter?.nextElementSibling;
    const fill = track?.firstElementChild;
    if (!(track instanceof HTMLElement) || !(fill instanceof HTMLElement)) {
      throw new Error('Missing counter track');
    }
    expect(track.getAttribute('aria-hidden')).toBe('true');
    fill.style.transition = 'none';
    const checkFill = (fraction: number) => {
      const bar = track.getBoundingClientRect();
      const part = fill.getBoundingClientRect();
      expect(bar.width).toBeGreaterThan(0);
      expect(part.width).toBeCloseTo(bar.width, 2);
      const visible = Math.min(bar.right, part.right) - Math.max(bar.left, part.left);
      expect(visible / bar.width).toBeCloseTo(fraction, 3);
      if (root.dir === 'rtl') {
        expect(part.right).toBeGreaterThanOrEqual(bar.right);
      } else {
        expect(part.left).toBeLessThanOrEqual(bar.left);
      }
    };
    checkFill(0);
    const toolbar = root.querySelector('[data-gallery-element="toolbar"]');
    expect(counter?.textContent).toContain('No media');
    expect(counter?.textContent).not.toContain('/0');
    expect(counter?.getAttribute('data-position')).toBe('0');
    expect(counter?.hasAttribute('aria-live')).toBe(false);
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
    expect(root.querySelector('button[aria-label="tb.dl"]')?.hasAttribute('disabled')).toBe(true);

    setTotal(1);
    setIndex(0);
    checkFill(1);
    expect(counter?.textContent).toContain('Media 1 of 1');
    expect(counter?.getAttribute('data-position')).toBe('1');
    expect(root.querySelector('button[aria-label="tb.prev"]')?.hasAttribute('disabled')).toBe(true);
    expect(root.querySelector('button[aria-label="tb.next"]')?.hasAttribute('disabled')).toBe(true);

    setTotal(4);
    checkFill(0.25);
    // Changing language must not animate through a full bar at fixed progress.
    fill.style.setProperty('--xeg-transition-width-normal', 'width 200ms linear');
    fill.style.removeProperty('transition');
    expect(getComputedStyle(fill).transitionProperty).toBe('transform');
    root.dir = 'rtl';
    expect(fill.getAnimations()).toHaveLength(0);
    fill.style.transition = 'none';
    checkFill(0.25);
    setIndex(1);
    checkFill(0.5);
    root.dir = 'ltr';
    setIndex(0);
    expect(counter?.textContent).toContain('Media 1 of 4');
    setIndex(3);
    checkFill(1);
    expect(counter?.textContent).toContain('Media 4 of 4');
    expect(root.querySelector('button[aria-label="tb.next"]')?.hasAttribute('disabled')).toBe(true);
    expect(toolbar?.textContent).toContain('Fit: Fit Width');
    setFit('fitContainer');
    expect(toolbar?.textContent).toContain('Fit: Fit Window');
    expect(
      root.querySelector('button[aria-label="Fit Window"]')?.getAttribute('aria-pressed')
    ).toBe('true');
  });
});
