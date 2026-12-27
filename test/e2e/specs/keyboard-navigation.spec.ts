// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview E2E tests for keyboard navigation in X.com Enhanced Gallery.
 *
 * Tests verify:
 * 1. ArrowRight navigates to next item
 * 2. ArrowLeft navigates to previous item (via ArrowRight then ArrowLeft)
 * 3. ArrowDown navigates to next item
 * 4. ArrowUp navigates to previous item (via ArrowDown then ArrowUp)
 * 5. Escape closes the gallery
 * 6. ArrowLeft at first item is a no-op
 * 7. ArrowRight at last item is a no-op
 * 8. Escape does not close gallery when editing form fields
 *
 * Environment: Playwright + Chromium (headless)
 * Test page: Mock HTML served under https://x.com via page.route()
 */

import { existsSync } from 'node:fs';
import { expect, type Page, type Route, test } from '@playwright/test';
import { isOperable44CssPxControl } from '../../../validation/windows/control-geometry';
import { DEV_USERSCRIPT_PATH, MOCK_GALLERY_HTML } from '../fixtures/artifacts';
import { installGMMock } from '../fixtures/gm-mock';
import { injectDevUserscript, waitForGalleryApp } from '../fixtures/userscript-harness';

interface DeferredActiveImage {
  readonly requested: Promise<void>;
  readonly fulfill: () => Promise<void>;
}

interface GalleryDimensions {
  readonly width: number;
  readonly height: number;
}

async function deferGalleryImages(page: Page): Promise<DeferredActiveImage> {
  let activeImageRoute: Route | null = null;
  let resolveRequest = (): void => {};
  const requested = new Promise<void>((resolvePromise) => {
    resolveRequest = resolvePromise;
  });

  await page.route('https://pbs.twimg.com/**', async (route) => {
    if (!activeImageRoute && route.request().url().includes('/E1.jpg')) {
      activeImageRoute = route;
      resolveRequest();
      return;
    }

    await route.abort();
  });

  return {
    requested,
    fulfill: async (): Promise<void> => {
      await requested;
      const route = activeImageRoute;
      if (!route) {
        throw new Error('Active gallery image request was not intercepted');
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" />',
      });
    },
  };
}

async function useStableGalleryImages(page: Page): Promise<void> {
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" />',
    })
  );
}

async function setupGalleryPage(page: Page): Promise<void> {
  await page.route('**/*.x.com/**', async (route) => {
    const url = route.request().url();
    if (
      url.includes('.css') ||
      url.includes('.js') ||
      url.includes('.jpg') ||
      url.includes('.png') ||
      url.includes('.svg') ||
      url.includes('.webp') ||
      url.includes('.gif')
    ) {
      await route.abort();
    } else {
      await route.fulfill({ status: 200, contentType: 'text/html', body: MOCK_GALLERY_HTML });
    }
  });
  await page.route('https://x.com/', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/html', body: MOCK_GALLERY_HTML });
  });
  await page.route('https://x.com', async (route) => {
    await route.fulfill({ status: 200, contentType: 'text/html', body: MOCK_GALLERY_HTML });
  });

  await page.goto('https://x.com', { waitUntil: 'domcontentloaded', timeout: 15_000 });

  await installGMMock(page);
  await injectDevUserscript(page);
  await waitForGalleryApp(page);
}

async function openGallery(
  page: Page,
  itemCount = 3,
  dimensions: GalleryDimensions = { width: 800, height: 600 }
): Promise<void> {
  await openGalleryWithDimensions(
    page,
    Array.from({ length: itemCount }, () => dimensions)
  );
}

async function openGalleryWithDimensions(
  page: Page,
  dimensionsByItem: readonly GalleryDimensions[]
): Promise<void> {
  await page.evaluate((dimensionsByItem) => {
    const g = globalThis as typeof globalThis & {
      __XEG__: {
        main: { galleryApp: { openGallery(items: unknown[], startIndex?: number): void } };
      };
    };
    const items = dimensionsByItem.map((dimensions, index) => {
      const number = index + 1;
      const url = `https://pbs.twimg.com/media/E${number}.jpg?format=jpg&name=large`;
      return {
        id: `img_${number}`,
        url,
        type: 'image',
        filename: `E${number}.jpg`,
        tweetUsername: 'u',
        tweetId: '1',
        tweetUrl: 'https://x.com/u/1',
        originalUrl: url,
        thumbnailUrl: `https://pbs.twimg.com/media/E${number}.jpg?format=jpg&name=thumb`,
        alt: String.fromCharCode(65 + index),
        width: dimensions.width,
        height: dimensions.height,
        metadata: {},
      };
    });
    g.__XEG__.main.galleryApp.openGallery(items, 0);
  }, dimensionsByItem);
  await page.waitForSelector('[data-xeg-gallery-container]', { timeout: 10_000 });
}

async function getIndex(page: Page): Promise<number> {
  const v = await page.locator('#xeg-toolbar-counter').getAttribute('data-position');
  return v ? parseInt(v, 10) - 1 : -1;
}

async function scrollToObservedItem(page: Page, index: number): Promise<void> {
  const itemsContainer = page.locator('[data-gallery-element="items"]');
  await itemsContainer.hover();
  const item = page.locator(`[data-gallery-element="item"][data-index="${index}"]`);
  const delta = await item.evaluate((target) => {
    const root = target.closest('[data-gallery-element="items"]');
    if (!root) {
      throw new Error('Missing gallery scrollport');
    }
    const rootRect = root.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const clearance = parseFloat(getComputedStyle(root).scrollPaddingBlockStart);
    const visibleCenter = rootRect.top + (clearance + rootRect.height) / 2;
    return Math.round(targetRect.top + targetRect.height / 2 - visibleCenter);
  });
  await page.mouse.wheel(0, delta);
  await expect(page.locator('[data-gallery-element="toolbar"]')).toHaveAttribute(
    'data-focused-index',
    String(index)
  );
}

function getPreviousButton(page: Page) {
  return page.getByRole('button', { name: 'Previous' });
}

function getNextButton(page: Page) {
  return page.getByRole('button', { name: 'Next' });
}

const RESPONSIVE_VIEWPORT_WIDTHS = [320, 375, 414, 640, 768, 1024, 1280] as const;

test.describe('X.com Enhanced Gallery Keyboard Navigation', () => {
  test.beforeAll(() => {
    if (!existsSync(DEV_USERSCRIPT_PATH)) {
      throw new Error(`Build dev bundle first: ${DEV_USERSCRIPT_PATH}`);
    }
  });

  test('ArrowRight navigates to next item', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    expect(await getIndex(page)).toBe(0);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(1);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(2);
  });

  test('ArrowLeft navigates to previous item', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    expect(await getIndex(page)).toBe(0);
    // Go forward first, then back
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(1);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => getIndex(page)).toBe(0);
  });

  test('ArrowDown navigates to next item', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    expect(await getIndex(page)).toBe(0);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => getIndex(page)).toBe(1);
  });

  test('ArrowUp navigates to previous item', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    // Go forward first, then up
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => getIndex(page)).toBe(1);
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => getIndex(page)).toBe(0);
  });

  test('Escape closes the gallery', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-xeg-gallery-container]', {
      state: 'detached',
      timeout: 10_000,
    });
    expect(await page.evaluate(() => !document.querySelector('[data-xeg-gallery-container]'))).toBe(
      true
    );
  });

  test('ArrowLeft at first item is a no-op', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    expect(await getIndex(page)).toBe(0);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#xeg-toolbar-counter')).toHaveAttribute('data-position', '1');
  });

  test('ArrowRight at last item is a no-op', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(2);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#xeg-toolbar-counter')).toHaveAttribute('data-position', '3');
  });

  test('toolbar previous/next buttons navigate and expose correct boundary state', async ({
    page,
  }) => {
    await setupGalleryPage(page);
    await openGallery(page);

    const previousButton = getPreviousButton(page);
    const nextButton = getNextButton(page);

    await expect(previousButton).toBeDisabled();
    await expect(nextButton).toBeEnabled();
    expect(await getIndex(page)).toBe(0);

    await nextButton.click();
    await expect.poll(() => getIndex(page)).toBe(1);
    await expect(previousButton).toBeEnabled();
    await expect(nextButton).toBeEnabled();

    await nextButton.click();
    await expect.poll(() => getIndex(page)).toBe(2);
    await expect(previousButton).toBeEnabled();
    await expect(nextButton).toBeDisabled();

    await previousButton.click();
    await expect.poll(() => getIndex(page)).toBe(1);
  });

  test('focused toolbar buttons keep native Space and Enter activation', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);

    const next = getNextButton(page);
    await next.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => getIndex(page)).toBe(1);

    await getPreviousButton(page).focus();
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => getIndex(page)).toBe(2);

    const settings = page.locator('#settings-button');
    await settings.focus();
    await page.keyboard.press('Space');
    await expect(
      page.locator('[data-gallery-element="settings-panel"] select').first()
    ).toBeFocused();
    await settings.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-gallery-element="settings-panel"] select')).toHaveCount(0);

    await settings.focus();
    await page.keyboard.press('Space');
    const firstSetting = page.locator('[data-gallery-element="settings-panel"] select').first();
    await expect(firstSetting).toBeVisible();
    await firstSetting.focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-gallery-element="settings-panel"] select')).toHaveCount(0);
    await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();

    const close = page.getByRole('button', { name: 'Close', exact: true });
    await close.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
  });

  test('gallery arrows navigate after a focused fit button is clicked', async ({ page }) => {
    await page.setViewportSize({ width: 401, height: 592 });
    await setupGalleryPage(page);
    await openGallery(page);

    const originalFit = page.getByRole('button', { name: 'Original', exact: true });
    await originalFit.click();
    await expect(originalFit).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(1);

    await expect(originalFit).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => getIndex(page)).toBe(0);
  });

  test('a visible tooltip leaves each wrapped toolbar action operable', async ({ page }) => {
    await page.setViewportSize({ width: 401, height: 592 });
    await useStableGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page, 3, { width: 300, height: 900 });

    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    for (const name of ['Fit Width', 'Fit Height', 'Fit Window']) {
      const fit = toolbar.getByRole('button', { name, exact: true });
      await fit.click();
      await expect(fit).toHaveAttribute('aria-pressed', 'true');
      await expect(toolbar.getByRole('tooltip', { name, exact: true })).toBeVisible();

      const controls = await toolbar.locator('button:enabled').evaluateAll((buttons) =>
        buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2
          );
          return {
            label: button.getAttribute('aria-label'),
            rect: rect.toJSON(),
            hit: Boolean(hit && button.contains(hit)),
            withinViewport:
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= innerWidth &&
              rect.bottom <= innerHeight,
          };
        })
      );
      expect(controls.filter((control) => !isOperable44CssPxControl(control))).toEqual([]);
    }
  });

  // Debug slow motion would pause longer than the tooltip hide timer between moves.
  const pointerTest = test.extend({
    launchOptions: async ({ launchOptions }, use) => {
      await use({ ...launchOptions, slowMo: 0 });
    },
  });
  pointerTest(
    'the pointer can cross a wrapped toolbar row to reach the fit tooltip',
    async ({ page, launchOptions }) => {
      expect(launchOptions.slowMo).toBe(0);
      await page.setViewportSize({ width: 401, height: 592 });
      await useStableGalleryImages(page);
      await setupGalleryPage(page);
      await openGallery(page, 3, { width: 300, height: 900 });
      const toolbar = page.locator('[data-gallery-element="toolbar"]');
      const fit = toolbar.getByRole('button', { name: 'Fit Width', exact: true });
      const tip = toolbar.getByRole('tooltip', { name: 'Fit Width', exact: true });
      await fit.hover();
      await expect(tip).toBeVisible();
      const from = (await fit.boundingBox())!;
      const to = (await tip.boundingBox())!;
      const x = from.x + from.width / 2;
      const y = from.y + from.height / 2;
      // Cross the next row slowly enough for its own hover delay to elapse.
      const distance = to.y + 3 - y;
      const steps = Math.ceil(distance / 4);
      for (let step = 1; step <= steps; step++) {
        await page.mouse.move(x, y + (distance * step) / steps);
        await page.waitForTimeout(30);
      }
      await expect(tip).toBeVisible();
      expect(await tip.evaluate((node) => node.matches(':hover'))).toBe(true);
      await page.mouse.move(10, 500);
      await expect(tip).toBeHidden();
    }
  );

  test('navigation commands return to the displayed item after manual scrolling', async ({
    page,
  }) => {
    await useStableGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page, 8);

    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    await scrollToObservedItem(page, 1);
    await expect(toolbar).toHaveAttribute('data-current-index', '0');
    await getPreviousButton(page).click();
    await expect(toolbar).toHaveAttribute('data-focused-index', '0');
    await expect(toolbar).toHaveAttribute('data-current-index', '0');

    await scrollToObservedItem(page, 1);
    await page.keyboard.press('Home');
    await expect(toolbar).toHaveAttribute('data-focused-index', '0');
    await expect(toolbar).toHaveAttribute('data-current-index', '0');

    await scrollToObservedItem(page, 7);
    await expect(toolbar).toHaveAttribute('data-current-index', '0');
    await page.keyboard.press('PageUp');
    await expect(toolbar).toHaveAttribute('data-focused-index', '2');
    await expect(toolbar).toHaveAttribute('data-current-index', '2');

    await page.keyboard.press('PageDown');
    await expect(toolbar).toHaveAttribute('data-focused-index', '7');
    await expect(toolbar).toHaveAttribute('data-current-index', '7');
    await scrollToObservedItem(page, 6);
    await getNextButton(page).click();
    await expect(toolbar).toHaveAttribute('data-focused-index', '7');
    await expect(toolbar).toHaveAttribute('data-current-index', '7');

    await scrollToObservedItem(page, 5);
    await page.keyboard.press('End');
    await expect(toolbar).toHaveAttribute('data-focused-index', '7');
  });

  test('toolbar controls remain fully operable across supported viewport widths', async ({
    page,
  }) => {
    await setupGalleryPage(page);
    await openGallery(page);

    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    await toolbar.locator('#settings-button').click();
    await page.locator('[data-gallery-element="settings-panel"] select').nth(1).selectOption('es');
    await toolbar.locator('#settings-button').click();
    await expect(toolbar.locator('[data-gallery-element="fit-mode-label"]')).toContainText(
      'Ajuste: Ajustar ancho'
    );

    for (const width of RESPONSIVE_VIEWPORT_WIDTHS) {
      await test.step(`${width}px viewport`, async () => {
        await page.setViewportSize({ width, height: 800 });

        const clippedControls = await toolbar.evaluate((element) => {
          const toolbarRect = element.getBoundingClientRect();
          const controls = [
            ...element.querySelectorAll<HTMLButtonElement>('button'),
            element.querySelector<HTMLElement>('#xeg-toolbar-counter'),
            element.querySelector<HTMLElement>('[data-gallery-element="fit-mode-label"]'),
          ].filter((control): control is HTMLElement => control !== null);

          return controls.flatMap((control) => {
            const rect = control.getBoundingClientRect();
            const isContained =
              rect.left >= toolbarRect.left &&
              rect.right <= toolbarRect.right &&
              rect.top >= toolbarRect.top &&
              rect.bottom <= toolbarRect.bottom &&
              rect.left >= 0 &&
              rect.right <= window.innerWidth &&
              rect.top >= 0 &&
              rect.bottom <= window.innerHeight;

            if (isContained) {
              return [];
            }

            return [
              control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName,
            ];
          });
        });

        expect(clippedControls).toEqual([]);

        const splitGroups = await toolbar.getByRole('group').evaluateAll((groups) =>
          groups.flatMap((group) => {
            const buttons = [...group.querySelectorAll('button')];
            // Layout offsets exclude the 1px hover lift applied to the last clicked button.
            const rowTops = new Set(buttons.map((button) => button.offsetTop));
            if (rowTops.size <= 1) {
              return [];
            }
            return [group.querySelector('legend')?.textContent?.trim() ?? 'unnamed group'];
          })
        );
        expect(splitGroups).toEqual([]);
      });
    }
  });

  test('viewport resize preserves the selected mixed-aspect item in view', async ({ page }) => {
    const dimensions = [
      { width: 480, height: 720 },
      { width: 1200, height: 360 },
      { width: 640, height: 480 },
    ] as const;
    await page.route('https://pbs.twimg.com/**', async (route) => {
      const match = /\/E(\d+)\.jpg/.exec(route.request().url());
      const index = Number(match?.[1] ?? 1) - 1;
      const size = dimensions[index] ?? dimensions[0];
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" />`,
      });
    });
    await setupGalleryPage(page);
    await openGalleryWithDimensions(page, dimensions);

    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getIndex(page)).toBe(1);

    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    const selectedItem = page.locator('[data-gallery-element="item"][data-index="1"]');
    const selectedTopOffset = () =>
      selectedItem.evaluate((item) => {
        const items = item.closest('[data-gallery-element="items"]');
        if (!items) {
          throw new Error('Missing gallery items container');
        }
        return Math.abs(
          Math.round(
            item.getBoundingClientRect().top -
              items.getBoundingClientRect().top -
              parseFloat(getComputedStyle(items).scrollPaddingBlockStart)
          )
        );
      });
    await expect.poll(selectedTopOffset).toBe(0);

    await page.setViewportSize({ width: 401, height: 592 });
    await page.waitForFunction(() => {
      const gallery = document
        .querySelector<HTMLElement>('[data-gallery-element="items"]')
        ?.closest<HTMLElement>('.xeg-vertical-gallery');
      return gallery?.style.getPropertyValue('--xeg-viewport-w') === '401px';
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );

    await expect(page.locator('#xeg-toolbar-counter')).toHaveAttribute('data-position', '2');
    await expect(toolbar).toHaveAttribute('data-current-index', '1');
    await expect(toolbar).toHaveAttribute('data-focused-index', '1');
    await expect.poll(selectedTopOffset).toBe(0);
  });

  test('selected fit state survives hover, focus, disabled, and forced colors', async ({
    page,
  }) => {
    await setupGalleryPage(page);
    await openGallery(page);

    await page.locator('[data-gallery-element="toolbar"] button[aria-label="Fit Window"]').click();
    const selected = page.locator(
      '[data-gallery-element="toolbar"] [aria-label="Fit Window"][aria-pressed="true"]'
    );
    await expect(selected).toBeEnabled();
    await expect(page.locator('[data-gallery-element="fit-mode-label"]')).toHaveText(
      'Fit: Fit Window'
    );

    const selectedStyle = async () =>
      selected.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
        const style = getComputedStyle(element);
        return {
          backgroundColor: style.backgroundColor,
          color: style.color,
          borderStyle: style.borderStyle,
          borderWidth: style.borderWidth,
          boxShadow: style.boxShadow,
          focusVisible: element.matches(':focus-visible'),
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
        };
      });

    const forcedColorReference = async () =>
      page.evaluate(() => {
        const reference = document.createElement('span');
        reference.style.forcedColorAdjust = 'none';
        reference.style.color = 'HighlightText';
        reference.style.backgroundColor = 'Highlight';
        document.body.append(reference);
        const style = getComputedStyle(reference);
        const colors = {
          backgroundColor: style.backgroundColor,
          color: style.color,
        };
        reference.remove();
        return colors;
      });

    const resting = await selectedStyle();
    expect(resting.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(resting.boxShadow).not.toBe('none');

    await selected.hover();
    const hovered = await selectedStyle();
    expect(hovered.backgroundColor).toBe(resting.backgroundColor);
    expect(hovered.boxShadow).toBe(resting.boxShadow);

    await page.keyboard.press('Tab');
    await selected.focus();
    const focused = await selectedStyle();
    expect(focused.backgroundColor).toBe(resting.backgroundColor);
    expect(focused.boxShadow).toBe(resting.boxShadow);
    expect(focused.focusVisible).toBe(true);
    expect(focused.outlineStyle).not.toBe('none');
    expect(Number.parseFloat(focused.outlineWidth)).toBeGreaterThanOrEqual(2);

    await page.emulateMedia({ forcedColors: 'active' });
    await selected.evaluate((element) => element.blur());
    await selected.hover();
    const systemHighlight = await forcedColorReference();
    const forcedHovered = await selectedStyle();
    expect(forcedHovered.backgroundColor).toBe(systemHighlight.backgroundColor);
    expect(forcedHovered.color).toBe(systemHighlight.color);

    await page.keyboard.press('Tab');
    await selected.focus();
    const forced = await selectedStyle();
    expect(forced.backgroundColor).toBe(systemHighlight.backgroundColor);
    expect(forced.color).toBe(systemHighlight.color);
    expect(forced.focusVisible).toBe(true);
    expect(forced.borderStyle).toBe('solid');
    expect(Number.parseFloat(forced.borderWidth)).toBeGreaterThanOrEqual(2);
    expect(forced.outlineStyle).not.toBe('none');
    expect(Number.parseFloat(forced.outlineWidth)).toBeGreaterThanOrEqual(2);

    await page.emulateMedia({ forcedColors: 'none' });
    await page
      .locator('[data-gallery-element="toolbar"]')
      .evaluate((element) => element.setAttribute('disabled', ''));
    await expect(selected).toBeDisabled();
    const disabled = await selectedStyle();
    expect(disabled.backgroundColor).toBe(resting.backgroundColor);
    expect(disabled.boxShadow).toBe(resting.boxShadow);
  });

  test('settings panel stays reachable in a short narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 240 });
    await setupGalleryPage(page);
    await openGallery(page);

    await page.locator('#settings-button').click();
    const panel = page.locator('[data-gallery-element="settings-panel"]');
    await expect(panel).toBeVisible();

    const layout = await panel.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        viewportHeight: window.innerHeight,
        overflowY: getComputedStyle(element).overflowY,
      };
    });

    expect(layout.bottom).toBeLessThanOrEqual(layout.viewportHeight);
    expect(layout.overflowY).toBe('auto');

    await panel.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(panel.locator('select').last()).toBeInViewport();
    const videoMode = panel.getByLabel('Video clicks');
    await videoMode.focus();
    await page.keyboard.press('Home');
    await expect(videoMode).toHaveValue('block-all');
    await expect(videoMode).toBeEnabled();
    await page.keyboard.press('ArrowDown');
    await expect(videoMode).toHaveValue('block-controls-only');
    await expect(videoMode).toBeEnabled();
    await page.keyboard.press('End');
    await expect(videoMode).toHaveValue('allow-all');
  });

  test('keeps the gallery tile transform stable across hover without moving the list', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await useStableGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page);

    const list = page.locator('[data-gallery-element="items"]');
    const tile = list.locator('[data-index="0"]');
    await expect(tile).toHaveAttribute('data-media-loaded', 'true');
    const offset = () =>
      tile.evaluate((el) => {
        const value = getComputedStyle(el).transform;
        return value === 'none' ? null : new DOMMatrixReadOnly(value).m42;
      });
    await page.mouse.move(4, 340);
    await expect.poll(offset).toBe(0);
    const height = await list.evaluate((el) => el.scrollHeight);
    await tile.hover();
    await expect.poll(offset).toBeLessThan(0);
    await page.mouse.move(4, 340);
    await expect.poll(offset).toBe(0);
    expect(await list.evaluate((el) => el.scrollHeight)).toBe(height);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await tile.hover();
    await expect.poll(offset).toBeNull();
  });

  test('preserves transitions for a wheel step and suppresses them during continuous scrolling', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await useStableGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page);

    const list = page.locator('[data-gallery-element="items"]');
    const tile = list.locator('[data-index="1"]');
    await list.hover();
    const duration = () => tile.evaluate((el) => getComputedStyle(el).transitionDuration);
    const before = await duration();
    expect(before).not.toBe('0s');
    await list.evaluate((el) => {
      const item = el.querySelector('[data-index="1"]');
      if (!item) {
        throw new Error('Missing gallery tile');
      }
      el.addEventListener('scroll', () => {
        const current = getComputedStyle(item).transitionDuration;
        if (!el.hasAttribute('data-first-duration')) {
          el.setAttribute('data-first-duration', current);
        }
        if (current === '0s') {
          el.setAttribute('data-suppressed', 'true');
        }
      });
      el.addEventListener('scrollend', () => el.setAttribute('data-ended', 'true'));
    });
    await page.mouse.wheel(0, 150);
    await expect(list).toHaveAttribute('data-ended', 'true');
    await expect(list).toHaveAttribute('data-first-duration', before);
    await expect(list).not.toHaveAttribute('data-suppressed', 'true');
    await list.evaluate((el) => el.removeAttribute('data-ended'));
    const box = await list.boundingBox();
    if (!box) {
      throw new Error('Missing scroll surface');
    }
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.synthesizeScrollGesture', {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + box.height / 2),
        yDistance: -320,
        speed: 640,
        gestureSourceType: 'mouse',
        preventFling: true,
      });
    } finally {
      await session.detach();
    }
    await expect(list).toHaveAttribute('data-suppressed', 'true');
    await expect(list).toHaveAttribute('data-ended', 'true');
    await expect.poll(duration).toBe(before);
  });

  test('toolbar boundaries follow the item currently focused by scrolling', async ({ page }) => {
    await useStableGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page);

    const itemsContainer = page.locator('[data-gallery-element="items"]');
    await itemsContainer.hover();

    // Aim the manual wheel at the last item's center from the initial layout.
    // A second wheel issued before the first one settles can overshoot into
    // the trailing spacer, so measure only once before scrolling.
    const lastItem = page.locator('[data-gallery-element="item"][data-index="2"]');
    const scrollDistance = await lastItem.evaluate((item) => {
      const items = item.closest('[data-gallery-element="items"]');
      if (!items) {
        throw new Error('Missing gallery items container');
      }
      const containerRect = items.getBoundingClientRect();
      const itemRect = item.getBoundingClientRect();
      const clearance = parseFloat(getComputedStyle(items).scrollPaddingBlockStart);
      const visibleCenter = containerRect.top + (clearance + containerRect.height) / 2;
      return Math.max(0, Math.ceil(itemRect.top + itemRect.height / 2 - visibleCenter));
    });
    await page.mouse.wheel(0, scrollDistance);
    await expect
      .poll(() =>
        lastItem.evaluate((item) => {
          const items = item.closest('[data-gallery-element="items"]');
          if (!items) {
            throw new Error('Missing gallery items container');
          }
          const containerRect = items.getBoundingClientRect();
          const itemRect = item.getBoundingClientRect();
          const clearance = parseFloat(getComputedStyle(items).scrollPaddingBlockStart);
          const visibleTop = Math.max(itemRect.top, containerRect.top + clearance);
          const visibleBottom = Math.min(itemRect.bottom, containerRect.bottom);
          return (
            visibleBottom - visibleTop >=
            Math.min(itemRect.height, containerRect.height - clearance) / 2
          );
        })
      )
      .toBe(true);

    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    await expect(toolbar).toHaveAttribute('data-focused-index', '2');
    await expect(toolbar).toHaveAttribute('data-current-index', '0');
    await expect(toolbar.locator('#xeg-toolbar-counter')).toHaveAttribute('data-position', '3');
    await expect(getPreviousButton(page)).toBeEnabled();
    await expect(getNextButton(page)).toBeDisabled();

    await toolbar.getByRole('button', { name: 'Download', exact: true }).click();
    const download = page.locator('[data-gm-download="true"]');
    await expect(download).toHaveCount(1);
    await expect(download).toHaveAttribute(
      'data-gm-download-url',
      'https://pbs.twimg.com/media/E3.jpg?format=jpg&name=large'
    );
    await expect(download).toHaveAttribute('data-gm-download-name', 'E3.jpg');
    await expect(page.locator('[data-gm-xhr-download="true"]')).toHaveCount(0);

    await getPreviousButton(page).click();
    await expect.poll(() => getIndex(page)).toBe(1);
  });

  test('delayed media load does not override the user scroll position', async ({ page }) => {
    const activeImage = await deferGalleryImages(page);
    await setupGalleryPage(page);
    await openGallery(page);
    await activeImage.requested;

    const itemsContainer = page.locator('[data-gallery-element="items"]');
    await itemsContainer.hover();
    await itemsContainer.evaluate((element) => {
      element.addEventListener('scrollend', () => {
        if (element.scrollTop === 500) {
          element.setAttribute('data-wheel-settled', 'true');
        }
      });
    });
    await page.mouse.wheel(0, 500);
    await expect(itemsContainer).toHaveAttribute('data-wheel-settled', 'true');
    await expect.poll(() => itemsContainer.evaluate((element) => element.scrollTop)).toBe(500);

    const settledScrollTop = await itemsContainer.evaluate((element) => element.scrollTop);
    const toolbar = page.locator('[data-gallery-element="toolbar"]');
    const settledFocusedIndex = await toolbar.getAttribute('data-focused-index');

    await activeImage.fulfill();
    await expect(page.locator('[data-gallery-element="item"][data-index="0"]')).toHaveAttribute(
      'data-media-loaded',
      'true'
    );
    await page.waitForTimeout(300);

    expect(await itemsContainer.evaluate((element) => element.scrollTop)).toBe(settledScrollTop);
    await expect(toolbar).toHaveAttribute('data-focused-index', settledFocusedIndex ?? '');
  });

  test('continuous downward scrolling preserves item geometry near the final image', async ({
    page,
  }) => {
    await page.route('https://pbs.twimg.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" />',
      });
    });
    await setupGalleryPage(page);
    await openGallery(page, 6, { width: 1200, height: 800 });

    const itemsContainer = page.locator('[data-gallery-element="items"]');
    await itemsContainer.hover();

    let previousScrollTop = await itemsContainer.evaluate((element) => element.scrollTop);
    for (let step = 0; step < 35; step += 1) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(100);
      const currentScrollTop = await itemsContainer.evaluate((element) => element.scrollTop);
      expect(
        currentScrollTop,
        `downward wheel scrolling moved backward at step ${step + 1}`
      ).toBeGreaterThanOrEqual(previousScrollTop);
      previousScrollTop = currentScrollTop;
    }

    const itemGeometry = await page.locator('[data-gallery-element="item"]').evaluateAll((items) =>
      items.map((item) => {
        const intrinsicSize = getComputedStyle(item).getPropertyValue('--xeg-cis-override').trim();
        return {
          height: item.getBoundingClientRect().height,
          intrinsicSizeSupported: CSS.supports('contain-intrinsic-size', intrinsicSize),
        };
      })
    );
    expect(Math.min(...itemGeometry.map(({ height }) => height))).toBeGreaterThan(100);
    expect(itemGeometry.every(({ intrinsicSizeSupported }) => intrinsicSizeSupported)).toBe(true);
  });

  test('Escape does not close gallery when editing form fields', async ({ page }) => {
    await setupGalleryPage(page);
    await openGallery(page);
    await page.evaluate(() => {
      const ta = document.createElement('textarea');
      ta.id = 'test-textarea';
      document.querySelector('[data-xeg-gallery-container]')?.appendChild(ta);
    });
    await page.locator('#test-textarea').focus();
    expect(
      await page.evaluate(() => document.activeElement === document.getElementById('test-textarea'))
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
  });
});
