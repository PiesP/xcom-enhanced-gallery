// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import { readChromeWorkerPath } from '../../../tooling/vite/utils/chrome-worker.ts';
import { STATUS_TILE_DOM } from '../../fixtures/issue-217-dom';
import {
  CHROME_EXTENSION_DIR,
  FIREFOX_EXTENSION_DIR,
  MOCK_GALLERY_HTML,
  MOCK_IMAGE,
} from '../fixtures/artifacts';
import {
  NATIVE_ORIGINAL_URL,
  startNativeDownloadLoopback,
} from '../fixtures/native-download-loopback';

const INSTALLED_GALLERY_HTML = readFileSync(
  resolve(import.meta.dirname, '../fixtures/installed-gallery-page.html'),
  'utf8'
);
// Project-generated JPEG; the native original's URL, MIME and bytes describe the same format.
const NATIVE_ORIGINAL_IMAGE = readFileSync(
  resolve(import.meta.dirname, '../fixtures/native-original.jpg')
);
const PUBLIC_FIXTURE_URL = 'https://x.com/public_user/status/9876543210987654321';

function isExpectedFixtureApiConsoleError(record: { location: string; text: string }): boolean {
  try {
    return (
      new URL(record.location).pathname.endsWith('/TweetResultByRestId') &&
      /\b403\b/u.test(record.text)
    );
  } catch {
    return false;
  }
}

// Test observers use additional installed-browser APIs beyond the app's subset.
declare module '../../../src/platform/chrome' {
  interface ChromeRuntimeCore {
    getManifest(): { name: string };
  }
  interface ChromeDownloadQuery {
    readonly orderBy?: string[];
    readonly limit?: number;
  }
  interface ChromeDownloadItem {
    readonly mime: string;
  }
  interface ChromeNotificationsModule {
    getAll(): Promise<Record<string, boolean>>;
  }
}

test.beforeAll(() => {
  for (const directory of [CHROME_EXTENSION_DIR, FIREFOX_EXTENSION_DIR]) {
    if (!existsSync(resolve(directory, 'manifest.json'))) {
      throw new Error(`Extension build missing at ${directory}`);
    }
  }
});

test('loads the Chrome extension, completes a privileged download, and restores host state', async ({
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chrome extension loading requires Chromium');
  const userDataDir = mkdtempSync(join(tmpdir(), 'xeg-extension-'));
  const downloadDirectory = resolve(userDataDir, 'downloads');
  let nativeLoopback: Awaited<ReturnType<typeof startNativeDownloadLoopback>> | undefined;
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    mkdirSync(join(userDataDir, 'Default'));
    mkdirSync(downloadDirectory);
    writeFileSync(
      join(userDataDir, 'Default', 'Preferences'),
      JSON.stringify({
        download: {
          default_directory: downloadDirectory,
          prompt_for_download: false,
          directory_upgrade: true,
        },
      })
    );
    nativeLoopback = await startNativeDownloadLoopback(NATIVE_ORIGINAL_IMAGE);
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      acceptDownloads: true,
      downloadsPath: downloadDirectory,
      args: [
        `--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
        `--load-extension=${CHROME_EXTENSION_DIR}`,
        `--host-resolver-rules=MAP pbs.twimg.com:443 127.0.0.1:${nativeLoopback.port}`,
        `--ignore-certificate-errors-spki-list=${nativeLoopback.spkiSha256}`,
      ],
    });
    const browser = context.browser();
    expect(browser).not.toBeNull();
    const browserCdp = await browser!.newBrowserCDPSession();
    try {
      // Playwright's allowAndName substitutes a GUID; exercise the native filename decision.
      await browserCdp.send('Browser.setDownloadBehavior', {
        behavior: 'default',
        eventsEnabled: true,
      });
    } finally {
      await browserCdp.detach();
    }
    let routedOriginalRequests = 0;
    await context.route('https://x.com/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/TweetResultByRestId')) {
        await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
        return;
      }
      const publicRoute = url.pathname === new URL(PUBLIC_FIXTURE_URL).pathname;
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: publicRoute
          ? INSTALLED_GALLERY_HTML.replace(
              '<body data-fixture-route="classic">',
              '<body data-fixture-route="public">'
            )
          : MOCK_GALLERY_HTML,
      });
    });
    await context.route('https://pbs.twimg.com/**', async (route) => {
      if (route.request().url() === NATIVE_ORIGINAL_URL) {
        routedOriginalRequests += 1;
        await route.abort();
        return;
      }
      await route.fulfill({ status: 200, contentType: 'image/png', body: MOCK_IMAGE });
    });

    const background =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 10_000 }));

    expect(background.url()).toMatch(/^chrome-extension:\/\//);
    const runtime = await background.evaluate(() => {
      return {
        id: chrome.runtime.id,
        name: chrome.runtime.getManifest().name,
      };
    });
    expect(runtime.id).toBeTruthy();
    expect(background.url()).toBe(
      `chrome-extension://${runtime.id}/${readChromeWorkerPath(CHROME_EXTENSION_DIR)}`
    );
    expect(runtime.name).toBe('X.com Enhanced Gallery');

    const extensionPage = await context.newPage();
    await extensionPage.goto(`chrome-extension://${runtime.id}/manifest.json`);
    const malformedResponse = await extensionPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'NOT_A_REAL_MESSAGE' })
    );
    expect(malformedResponse).toEqual({ success: false, error: 'Unknown message type' });
    await extensionPage.close();

    const pageErrors: string[] = [];
    const consoleErrors: Array<{ location: string; text: string }> = [];
    const apiResponses: Array<{ status: number; url: string }> = [];
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({ location: message.location().url, text: message.text() });
      }
    });
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.endsWith('/TweetResultByRestId')) {
        apiResponses.push({ status: response.status(), url: response.url() });
      }
    });
    await page.goto('https://x.com/testuser/status/1234567890123456789');

    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.id = 'host-layout-spacer';
      spacer.style.height = '1200px';
      document.body.prepend(spacer);

      const trigger = document.querySelector<HTMLElement>('[data-testid="tweetPhoto"] img');
      if (!trigger) {
        throw new Error('Gallery trigger missing');
      }
      trigger.tabIndex = 0;
      trigger.addEventListener(
        'pointerdown',
        () => {
          Object.assign(globalThis, {
            __xegOpeningBoundary: {
              scrollY: window.scrollY,
              triggerFocused: document.activeElement === trigger,
            },
          });
        },
        { once: true, capture: true }
      );
    });

    const firstPhoto = page.locator('[data-testid="tweetPhoto"] img').first();
    await expect(firstPhoto).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
    await firstPhoto.focus();
    await expect(firstPhoto).toBeFocused();
    await firstPhoto.click();
    await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
    await expect(page.locator('[data-xeg-gallery-container] img').first()).toBeVisible();

    const openingBoundary = await page.evaluate(() => {
      const boundary = (
        globalThis as typeof globalThis & {
          __xegOpeningBoundary?: { scrollY: number; triggerFocused: boolean };
        }
      ).__xegOpeningBoundary;
      if (!boundary) {
        throw new Error('Gallery opening boundary was not observed');
      }
      return boundary;
    });
    expect(openingBoundary).toMatchObject({ triggerFocused: true });
    expect(openingBoundary.scrollY).toBeGreaterThan(0);

    const downloadButton = page.locator(
      '[data-gallery-element="toolbar"] button[aria-label="Download"]'
    );
    await downloadButton.click();
    await expect
      .poll(
        () =>
          background.evaluate(async () => {
            const [download] = await chrome.downloads.search({
              orderBy: ['-startTime'],
              limit: 1,
            });
            return download
              ? { filename: download.filename, state: download.state }
              : { filename: '', state: 'missing' };
          }),
        { timeout: 15_000 }
      )
      .toMatchObject({ state: 'complete' });
    const [completedDownload] = await background.evaluate(() =>
      chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 })
    );
    expect(completedDownload?.url).toBe(NATIVE_ORIGINAL_URL);
    expect(completedDownload?.mime).toBe('image/jpeg');
    expect(completedDownload?.filename?.startsWith(downloadDirectory)).toBe(true);
    // The fixture has no /photo/N hint; the first owned CDN path has this stable source key.
    expect(basename(completedDownload?.filename ?? '')).toBe(
      'testuser_1234567890123456789_source-b44cfa31f709d13f.jpg'
    );
    expect(readFileSync(completedDownload?.filename ?? '')).toEqual(NATIVE_ORIGINAL_IMAGE);
    const nativeTransfer = nativeLoopback.snapshot();
    expect(nativeTransfer).toMatchObject({
      servedGets: 1,
      servedBytes: NATIVE_ORIGINAL_IMAGE.length,
      previewRequests: 0,
      unexpected: 0,
      overflow: false,
      serverError: false,
    });
    expect(routedOriginalRequests).toBe(0);

    await page.evaluate(() => {
      const spacer = document.querySelector<HTMLElement>('#host-layout-spacer');
      if (!spacer) {
        throw new Error('Host layout spacer missing');
      }
      spacer.style.height = '3200px';
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(openingBoundary.scrollY);
    await expect
      .poll(() => firstPhoto.evaluate((element) => document.activeElement === element))
      .toBe(true);

    await page.goto(PUBLIC_FIXTURE_URL);
    await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
    const publicTrigger = page
      .locator('article:not([data-testid]) .public-media a[aria-label="View media"]')
      .nth(1);
    await publicTrigger.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -120));
    await publicTrigger.focus();
    await expect(publicTrigger).toBeFocused();
    const publicBefore = await page.evaluate(() => {
      const style = document.body.style;
      return {
        bodyStyle: {
          left: style.left,
          overflow: style.overflow,
          position: style.position,
          right: style.right,
          top: style.top,
        },
        scrollRestoration: history.scrollRestoration,
        scrollY: window.scrollY,
      };
    });
    expect(publicBefore.scrollY).toBeGreaterThan(0);

    const publicApiResponsesBefore = apiResponses.length;
    await publicTrigger.click();
    const publicGallery = page.locator('[data-xeg-gallery-container]');
    await expect(publicGallery).toBeVisible();
    expect(
      await publicGallery.evaluate(
        (element) => element instanceof HTMLDialogElement && element.matches(':modal')
      )
    ).toBe(true);
    await expect(publicGallery.locator('#xeg-toolbar-counter')).toHaveAttribute(
      'data-position',
      '2'
    );
    await expect(publicGallery.locator('[data-gallery-element="item"] img')).toHaveCount(2);
    const selectedPublicImage = publicGallery.locator(
      '[data-gallery-element="item"][data-index="1"] img[src*="GkE5678"]'
    );
    await expect(selectedPublicImage).toHaveCount(1);
    await expect
      .poll(() =>
        selectedPublicImage.evaluate(
          (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
        )
      )
      .toBe(true);
    await expect.poll(() => apiResponses.length).toBeGreaterThan(publicApiResponsesBefore);
    expect(apiResponses.slice(publicApiResponsesBefore)).toEqual([
      expect.objectContaining({ status: 403 }),
    ]);

    await page.keyboard.press('Escape');
    await expect(publicGallery).toHaveCount(0);
    await expect(publicTrigger).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(publicBefore.scrollY);
    expect(
      await page.evaluate(() => {
        const style = document.body.style;
        return {
          bodyStyle: {
            left: style.left,
            overflow: style.overflow,
            position: style.position,
            right: style.right,
            top: style.top,
          },
          scrollRestoration: history.scrollRestoration,
        };
      })
    ).toEqual({
      bodyStyle: publicBefore.bodyStyle,
      scrollRestoration: publicBefore.scrollRestoration,
    });
    expect(pageErrors).toEqual([]);
    expect(consoleErrors.filter((record) => !isExpectedFixtureApiConsoleError(record))).toEqual([]);
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await nativeLoopback?.close();
      } finally {
        rmSync(userDataDir, { recursive: true, force: true });
      }
    }
  }
});

test('Firefox build artifact contains its declared runtime scripts', ({ browserName }) => {
  test.skip(browserName !== 'firefox', 'Firefox artifact validation runs in the Firefox project');
  const manifest = JSON.parse(
    readFileSync(resolve(FIREFOX_EXTENSION_DIR, 'manifest.json'), 'utf8')
  ) as {
    background?: { scripts?: string[] };
    content_scripts?: Array<{ js?: string[] }>;
  };
  const runtimeScripts = [
    ...(manifest.background?.scripts ?? []),
    ...(manifest.content_scripts?.flatMap((entry) => entry.js ?? []) ?? []),
  ];

  expect(runtimeScripts).toContain('background.js');
  expect(runtimeScripts).toContain('content.js');
  for (const script of runtimeScripts) {
    expect(existsSync(resolve(FIREFOX_EXTENSION_DIR, script))).toBe(true);
  }
});

/**
 * Playwright does not support temporary WebExtension installation in Firefox.
 * Execute the exact built background module in the Firefox engine with the
 * WebExtension namespace mocked, which verifies Firefox parsing, startup, and
 * listener registration. The separate Selenium runner performs the full
 * temporary-install content/background runtime test.
 */
test('executes the Firefox background module and registers its runtime listeners', async ({
  browserName,
  page,
}) => {
  test.skip(browserName !== 'firefox', 'Firefox runtime validation requires Firefox');

  await page.goto('about:blank');
  await page.evaluate(() => {
    const registrations = {
      installed: 0,
      message: 0,
      startup: 0,
      suspend: 0,
    };
    const createEvent = (key: keyof typeof registrations) => ({
      addListener: () => {
        registrations[key] += 1;
      },
      removeListener: () => undefined,
    });
    const downloadChanged = {
      addListener: () => undefined,
      removeListener: () => undefined,
    };
    const downloads: Array<{ filename?: string; saveAs?: boolean; url: string }> = [];
    const storage = new Map<string, unknown>();

    Object.assign(globalThis, {
      __xegFirefoxRegistrations: registrations,
      __xegFirefoxDownloads: downloads,
      browser: {
        runtime: {
          id: 'xcom-enhanced-gallery@piesp.dev',
          onMessage: {
            addListener: (listener: unknown) => {
              registrations.message += 1;
              Object.assign(globalThis, { __xegFirefoxMessageListener: listener });
            },
            removeListener: () => undefined,
          },
          onInstalled: createEvent('installed'),
          onStartup: createEvent('startup'),
          onSuspend: createEvent('suspend'),
        },
        downloads: {
          download: async (options: { filename?: string; saveAs?: boolean; url: string }) => {
            downloads.push(options);
            return 41;
          },
          cancel: async () => undefined,
          search: async () => [{ id: 41, state: 'complete' }],
          onChanged: downloadChanged,
        },
        storage: {
          local: {
            get: async (keys: string | string[] | null) => {
              if (keys === null) {
                return Object.fromEntries(storage.entries());
              }
              const requested = Array.isArray(keys) ? keys : [keys];
              return Object.fromEntries(
                requested.filter((key) => storage.has(key)).map((key) => [key, storage.get(key)])
              );
            },
            set: async (items: Record<string, unknown>) => {
              for (const [key, value] of Object.entries(items)) {
                storage.set(key, value);
              }
            },
            remove: async (keys: string | string[]) => {
              for (const key of Array.isArray(keys) ? keys : [keys]) {
                storage.delete(key);
              }
            },
          },
        },
        notifications: {
          create: async () => 'notification-id',
        },
      },
    });
  });

  await page.addScriptTag({
    path: resolve(FIREFOX_EXTENSION_DIR, 'background.js'),
    type: 'module',
  });

  await expect
    .poll(() =>
      page.evaluate(() => {
        return (
          globalThis as typeof globalThis & {
            __xegFirefoxRegistrations?: Record<string, number>;
          }
        ).__xegFirefoxRegistrations;
      })
    )
    .toEqual({ installed: 1, message: 1, startup: 1, suspend: 1 });

  const downloadContract = await page.evaluate(
    () =>
      new Promise<unknown>((resolve, reject) => {
        const globals = globalThis as typeof globalThis & {
          __xegFirefoxDownloads?: Array<{ filename?: string; saveAs?: boolean; url: string }>;
          __xegFirefoxMessageListener?: (
            message: unknown,
            sender: { id: string },
            sendResponse: (response: unknown) => void
          ) => boolean;
        };
        const listener = globals.__xegFirefoxMessageListener;
        if (!listener) {
          reject(new Error('Firefox message listener was not registered'));
          return;
        }
        const keepsChannelOpen = listener(
          {
            type: 'DOWNLOAD_REQUEST',
            payload: {
              url: 'https://pbs.twimg.com/media/runtime-smoke.png',
              filename: 'runtime-smoke.png',
              requestId: 'firefox-runtime-smoke',
            },
          },
          { id: 'xcom-enhanced-gallery@piesp.dev' },
          (response) =>
            resolve({
              downloads: globals.__xegFirefoxDownloads,
              keepsChannelOpen,
              response,
            })
        );
      })
  );
  expect(downloadContract).toEqual({
    downloads: [
      {
        filename: 'runtime-smoke.png',
        saveAs: false,
        url: 'https://pbs.twimg.com/media/runtime-smoke.png',
      },
    ],
    keepsChannelOpen: true,
    response: { success: true },
  });
});

test('loads the Chrome extension and scopes article-less tile recovery with teardown', async ({
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chrome extension loading requires Chromium');
  const userDataDir = mkdtempSync(join(tmpdir(), 'xeg-tile-extension-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
      `--load-extension=${CHROME_EXTENSION_DIR}`,
    ],
  });
  try {
    const owners: string[] = [];
    await context.route('https://x.com/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/TweetResultByRestId')) {
        owners.push(JSON.parse(url.searchParams.get('variables') ?? '{}').tweetId);
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      } else {
        await route.fulfill({ status: 200, contentType: 'text/html', body: MOCK_GALLERY_HTML });
      }
    });
    await context.route('https://pbs.twimg.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: MOCK_IMAGE })
    );
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('https://x.com/author/status/222');
    await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
    await page.evaluate((markup) => {
      document.querySelector('main')!.innerHTML = markup;
    }, STATUS_TILE_DOM);
    for (let cycle = 0; cycle < 4; cycle++) {
      await page.locator('#tile-target').click();
      const gallery = page.locator('[data-xeg-gallery-container]');
      await expect(gallery).toBeVisible();
      await expect(gallery.locator('[data-gallery-element="item"]')).toHaveCount(1);
      await expect(gallery.locator('img')).toHaveAttribute('src', /tile-photo/);
      await page.keyboard.press('Escape');
      await expect(gallery).toHaveCount(0);
      await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
    }
    expect(owners).toEqual(['222', '222', '222']);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('loads the Chrome extension and pans the active clipped image with a mouse', async ({
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'Chrome extension loading requires Chromium');
  const userDataDir = mkdtempSync(join(tmpdir(), 'xeg-pan-extension-'));
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      viewport: { width: 900, height: 600 },
      deviceScaleFactor: 1.25,
      args: [
        `--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
        `--load-extension=${CHROME_EXTENSION_DIR}`,
      ],
    });
    await context.route('https://x.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: INSTALLED_GALLERY_HTML })
    );
    await context.route('https://pbs.twimg.com/**', (route) => {
      const wide = route.request().url().includes('GkE1234ABCDEF');
      const width = wide ? 1500 : 520;
      const height = wide ? 1000 : 1200;
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
          <rect width="100%" height="100%" fill="#315986"/>
          <rect x="8" y="8" width="${width - 16}" height="${height - 16}" fill="#c98042"/>
        </svg>`,
      });
    });

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    await page.goto('https://x.com/testuser/status/1234567890123456789');
    await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
    await page.locator('[data-testid="tweetPhoto"] img').first().click();

    const gallery = page.locator('[data-xeg-gallery-container]');
    const items = gallery.locator('[data-gallery-element="items"]');
    const first = items.locator('[data-index="0"]');
    const firstImage = first.locator('img');
    const setMode = async (name: string, mode: string): Promise<void> => {
      const button = gallery.getByRole('button', { name, exact: true });
      await button.click();
      await expect(first).toHaveAttribute('data-fit-mode', mode);
    };
    const position = () => items.evaluate((root) => ({ x: root.scrollLeft, y: root.scrollTop }));
    const edges = () =>
      firstImage.evaluate((image) => {
        const root = image.closest<HTMLElement>('[data-gallery-element="items"]')!;
        const frame = root.getBoundingClientRect();
        const media = image.getBoundingClientRect();
        const left = frame.left + root.clientLeft;
        const top = frame.top + root.clientTop;
        return {
          left: media.left - left,
          top: media.top - top,
          right: media.right - left - root.clientWidth,
          bottom: media.bottom - top - root.clientHeight,
          width: media.width,
          height: media.height,
        };
      });
    const drag = async (from: [number, number], to: [number, number]): Promise<void> => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(...to, { steps: 8 });
      await page.mouse.up();
    };
    await expect(first).toHaveAttribute('data-media-loaded', 'true');
    await setMode('Original', 'original');
    await expect.poll(edges).toMatchObject({ width: 1500, height: 1000 });
    const initial = await edges();
    expect(initial.left).toBeGreaterThanOrEqual(-1);
    expect(initial.top).toBeGreaterThanOrEqual(-1);

    const firstAction = firstImage.locator('..');
    await firstAction.evaluate((button) => {
      button.addEventListener('click', (event) => {
        button.dataset.clickDetail = String((event as MouseEvent).detail);
      });
    });
    await firstImage.evaluate((image: HTMLImageElement) => {
      image.addEventListener('gotpointercapture', (event) => {
        image.dataset.capturedPointer = String(event.pointerId);
      });
      image.addEventListener('lostpointercapture', () => delete image.dataset.capturedPointer);
    });

    await drag([800, 515], [50, 100]);
    await expect.poll(async () => (await edges()).right).toBeLessThanOrEqual(1);
    await drag([450, 520], [450, 140]);
    await expect.poll(async () => (await edges()).bottom).toBeLessThanOrEqual(1);
    expect((await position()).x).toBeGreaterThan(500);
    expect((await position()).y).toBeGreaterThan(300);
    await expect(firstAction).not.toHaveAttribute('data-click-detail', /./u);
    await expect(first).toHaveAttribute('data-media-active', 'true');
    await testInfo.attach('original-image-far-edges', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await drag([100, 190], [850, 690]);
    await expect.poll(async () => (await edges()).left).toBeGreaterThanOrEqual(-1);
    await expect.poll(async () => (await edges()).top).toBeGreaterThanOrEqual(-1);
    await expect(firstAction).not.toHaveAttribute('data-click-detail', /./u);
    await expect(gallery).toBeVisible();

    // Sub-threshold jitter and keyboard activation still produce native clicks.
    await drag([240, 325], [242, 326]);
    await expect(firstAction).toHaveAttribute('data-click-detail', '1');
    await expect(firstAction).toBeFocused();
    // Each activation starts a view transition that can temporarily intercept the next input.
    await page.evaluate(() => document.activeViewTransition?.finished);
    await page.keyboard.press('Enter');
    await expect(firstAction).toHaveAttribute('data-click-detail', '0');

    await page.evaluate(() => document.activeViewTransition?.finished);
    await page.setViewportSize({ width: 980, height: 700 });
    await expect(items).toHaveCSS('--xeg-viewport-w', '980px');
    await expect
      .poll(() => firstImage.evaluate((image) => document.elementFromPoint(790, 520) === image))
      .toBe(true);
    await page.mouse.move(790, 520);
    await page.mouse.down();
    await page.mouse.move(570, 380, { steps: 4 });
    await expect(firstImage).toHaveAttribute('data-captured-pointer', /^\d+$/u);
    const captured = await position();
    expect(captured.x).toBeGreaterThan(150);
    await firstImage.evaluate((image) =>
      image.releasePointerCapture(Number(image.dataset.capturedPointer))
    );
    await page.mouse.move(390, 320);
    await expect(firstImage).not.toHaveAttribute('data-captured-pointer', /./u);
    expect(await position()).toEqual(captured);
    await page.mouse.up();
    await expect(firstAction).toHaveAttribute('data-click-detail', '0');

    await page.mouse.move(790, 520);
    await page.mouse.down();
    await page.mouse.move(410, 250, { steps: 4 });
    await expect(firstImage).toHaveAttribute('data-captured-pointer', /^\d+$/u);
    await page.keyboard.press('ArrowRight');
    const second = items.locator('[data-index="1"]');
    await expect(second).toHaveAttribute('data-media-active', 'true');
    await page.mouse.move(290, 190);
    await page.mouse.up();
    await expect(second).toHaveAttribute('data-media-active', 'true');
    await expect(firstImage).not.toHaveAttribute('data-captured-pointer', /./u);
    await expect(gallery).toBeVisible();

    // The next image fits horizontally, even though item zero still widens the scrollport.
    await expect(second).toHaveAttribute('data-media-loaded', 'true');
    await expect
      .poll(() =>
        second.locator('img').evaluate((image) => document.elementFromPoint(450, 570) === image)
      )
      .toBe(true);
    const tallAnchor = await position();
    await drag([450, 570], [270, 300]);
    await expect.poll(async () => (await position()).y).toBeGreaterThan(tallAnchor.y + 200);
    expect((await position()).x).toBe(tallAnchor.x);

    await page.mouse.move(490, 10);
    await setMode('Fit Width', 'fitWidth');
    await page.keyboard.press('ArrowLeft');
    await expect(first).toHaveAttribute('data-media-active', 'true');
    await expect.poll(async () => (await position()).y).toBeLessThanOrEqual(1);
    // The row offset clips the bottom of this Fit Width image even though its own height fits.
    await expect.poll(async () => (await edges()).bottom).toBeGreaterThan(1);
    await firstAction.evaluate((button) => delete button.dataset.clickDetail);
    await drag([750, 490], [310, 300]);
    await expect.poll(async () => Math.abs((await edges()).bottom)).toBeLessThanOrEqual(1);
    expect((await edges()).top).toBeGreaterThanOrEqual(-1);
    await expect(firstAction).not.toHaveAttribute('data-click-detail', /./u);

    const fitted = await position();
    await drag([240, 325], [242, 326]);
    await expect(firstAction).toHaveAttribute('data-click-detail', '1');
    expect(await position()).toEqual(fitted);
    await page.evaluate(() => document.activeViewTransition?.finished);

    await page.keyboard.press('Escape');
    await expect(gallery).toHaveCount(0);
    await page.locator('[data-testid="tweetPhoto"] img').first().click();
    await expect(first).toHaveAttribute('data-media-loaded', 'true');
    await setMode('Original', 'original');
    await expect.poll(edges).toMatchObject({ width: 1500, height: 1000 });
    const reopened = await position();
    await drag([750, 520], [310, 300]);
    await expect.poll(async () => (await position()).x).toBeGreaterThan(reopened.x + 300);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('loads the Chrome extension and routes playing and paused inline video clicks', async ({
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chrome extension loading requires Chromium');
  const fixture = resolve(import.meta.dirname, '../fixtures');
  const html = readFileSync(join(fixture, 'installed-inline-video-click-page.html'), 'utf8');
  const videoBytes = readFileSync(join(fixture, 'installed-native-controls-av.mp4'));
  const owner = '8888888888888888882';
  const postUrl = `https://x.com/video_clicks/status/${owner}`;
  const source = `https://video.twimg.com/ext_tw_video/${owner}/pu/vid/320x180/inline.mp4`;
  const owners: string[] = [];
  const routePost = async (target: BrowserContext) => {
    await target.route('https://x.com/**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/TweetResultByRestId')) {
        owners.push(JSON.parse(url.searchParams.get('variables') ?? '{}').tweetId);
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      }
      return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    });
    await target.route(source, (route) =>
      route.fulfill({ status: 200, contentType: 'video/mp4', body: videoBytes })
    );
  };
  const unmarkInlineControls = (page: Page) =>
    page.locator('#play').evaluate((element) => {
      element.closest('[data-testid="videoPlayer"]')?.removeAttribute('data-testid');
      element.removeAttribute('data-testid');
    });
  const expectNativeFullscreen = async (page: Page) => {
    const button = page.getByRole('button', { name: 'Full screen', exact: true });
    const fullscreenVideo = page.locator('#surface:fullscreen');
    for (const target of ['fullscreen-icon', 'fullscreen']) {
      if (target === 'fullscreen-icon') {
        await button.locator('#fullscreen-icon').click();
      } else {
        await button.click({ position: { x: 2, y: 2 } });
      }
      await expect(page.locator('body')).toHaveAttribute('data-trusted-target', target);
      await expect(fullscreenVideo).toHaveCount(1);
      await page.evaluate(() => document.exitFullscreen());
      await expect(fullscreenVideo).toHaveCount(0);
    }
  };
  await test.step('enters native fullscreen without the extension', async () => {
    const browser = await chromium.launch({ channel: 'chromium', headless: true });
    try {
      const control = await browser.newContext();
      await routePost(control);
      const page = await control.newPage();
      await page.goto(postUrl);
      await expect(page.locator('#surface')).toHaveJSProperty('videoWidth', 320);
      await unmarkInlineControls(page);
      await expectNativeFullscreen(page);
    } finally {
      await browser.close();
    }
  });

  const userDataDir = mkdtempSync(join(tmpdir(), 'xeg-inline-video-extension-'));
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
        `--load-extension=${CHROME_EXTENSION_DIR}`,
      ],
    });
    await routePost(context);

    const background = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const gallery = page.locator('[data-xeg-gallery-container]');
    const surface = page.locator('#surface');
    const mediaState = () =>
      surface.evaluate((element: HTMLVideoElement) => ({
        paused: element.paused,
        currentTime: element.currentTime,
        width: element.videoWidth,
      }));
    const expectTrustedTarget = (id: string) =>
      expect(page.locator('body')).toHaveAttribute('data-trusted-target', id);
    const openPost = async (scenario: string, playing: boolean) => {
      const url = `${postUrl}?test=${scenario}`;
      await page.goto(url);
      await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
      await expect.poll(mediaState).toMatchObject({ paused: true, width: 320 });
      if (playing) {
        await surface.evaluate((element: HTMLVideoElement) => element.play());
        await expect.poll(async () => (await mediaState()).currentTime).toBeGreaterThan(0.1);
      }
      await expect(surface).toHaveJSProperty('paused', !playing);
      return url;
    };
    const expectGallerySelection = async (before: number) => {
      const selected = gallery.locator('video');
      await expect(gallery).toBeVisible();
      await expect(selected).toHaveAttribute('src', source);
      await expect(selected).toHaveJSProperty('paused', true);
      await expect(selected).toHaveJSProperty('currentTime', 0);
      await expect(surface).toHaveJSProperty('paused', true);
      expect(owners.slice(before)).toEqual([owner]);
      await page.keyboard.press('Escape');
      await expect(gallery).toHaveCount(0);
      await expect(surface).toHaveJSProperty('paused', true);
    };

    for (const mode of ['block-controls-only', 'block-all', 'allow-all'] as const) {
      // The first pass uses the real default in the fresh profile.
      if (mode !== 'block-controls-only') {
        await background.evaluate(
          (value) =>
            chrome.storage.local.set({
              'xeg-app-settings:field:gallery.videoClickMode': {
                __xegStorageEnvelope: 1,
                updatedAt: Date.now(),
                value,
              },
            }),
          mode
        );
      }
      for (const playing of [false, true]) {
        await test.step(`${mode}, ${playing ? 'playing' : 'paused'}`, async () => {
          const before = owners.length;
          const url = await openPost(`${mode}-${playing ? 'playing' : 'paused'}`, playing);

          await page.locator('#mute-icon').click();
          await expectTrustedTarget('mute-icon');
          await expect(surface).toHaveJSProperty('muted', false);
          const seek = page.locator('#seek');
          await seek.click({ position: { x: 97, y: 6 } });
          await expectTrustedTarget('seek');
          await expect(seek).toHaveValue('2');
          await expect(surface).toHaveAttribute('data-native-seeked', 'true');
          await expect(surface).toHaveJSProperty('paused', !playing);
          await page.locator('#share').click();
          await expectTrustedTarget('share');
          await expect(page.locator('#share')).toHaveAttribute('aria-expanded', 'true');
          await page.locator('#details').click();
          await expectTrustedTarget('details');
          await expect(page).toHaveURL(`${url}#post-details`);
          const play = page.locator('#play');
          await play.click();
          await expectTrustedTarget('play');
          await expect(surface).toHaveJSProperty('paused', playing);
          await play.click();
          await expect(surface).toHaveJSProperty('paused', !playing);
          await expect(gallery).toHaveCount(0);
          expect(owners).toHaveLength(before);

          await surface.click();
          await expectTrustedTarget('surface');
          if (mode === 'block-all') {
            await expect(surface).toHaveAttribute('data-native-surface', 'true');
            await expect(surface).toHaveJSProperty('paused', playing);
            await expect(gallery).toHaveCount(0);
            expect(owners).toHaveLength(before);
            return;
          }

          await expect(surface).not.toHaveAttribute('data-native-surface');
          await expectGallerySelection(before);
        });
      }
      for (const playing of [false, true]) {
        const state = playing ? 'playing' : 'paused';
        await test.step(`${mode}, ${state} with unmarked controls`, async () => {
          const before = owners.length;
          await openPost(`${mode}-${state}-unmarked`, playing);
          const play = page.locator('#play');
          await unmarkInlineControls(page);
          await page.locator('#mute-icon').click();
          await expectTrustedTarget('mute-icon');
          await expect(surface).toHaveJSProperty('muted', false);
          await expect(surface).toHaveJSProperty('paused', !playing);
          await expect(gallery).toHaveCount(0);
          expect(owners).toHaveLength(before);

          if (mode === 'allow-all') {
            await test.step('preserves the unmarked Full screen control in allow-all', async () => {
              await expectNativeFullscreen(page);
              await expect(gallery).toHaveCount(0);
              await expect(surface).toHaveJSProperty('paused', !playing);
              expect(owners).toHaveLength(before);
            });
          }

          if (playing) {
            await play.evaluate((element) => element.setAttribute('aria-label', 'Pause'));
            await play.click();
            await expectTrustedTarget('play');
            await expect(surface).toHaveJSProperty('paused', true);
            await expect(gallery).toHaveCount(0);
            expect(owners).toHaveLength(before);
            await play.evaluate((element) => {
              element.removeAttribute('aria-label');
              element.removeAttribute('data-host-clicks');
            });
            await surface.evaluate((element: HTMLVideoElement) => element.play());
            await expect(surface).toHaveJSProperty('paused', false);
          }

          await play.click();
          await expectTrustedTarget('play');
          if (mode === 'allow-all') {
            await expectGallerySelection(before);
            await expect(play).not.toHaveAttribute('data-host-clicks');
          } else {
            await expect(play).toHaveAttribute('data-host-clicks', '1');
            await expect(surface).toHaveJSProperty('paused', playing);
            await expect(gallery).toHaveCount(0);
            expect(owners).toHaveLength(before);
          }
        });
      }
    }
    await test.step('returns a failed unmarked Play action to X through the notice', async () => {
      const before = owners.length;
      const poster = `https://pbs.twimg.com/ext_tw_video_thumb/${owner}/pu/img/inline.jpg`;
      await page
        .context()
        .route(poster, (route) =>
          route.fulfill({ status: 200, contentType: 'image/jpeg', body: NATIVE_ORIGINAL_IMAGE })
        );
      await openPost('allow-all-unmarked-blob-failure', false);
      const play = page.locator('#play');
      await play.evaluate((element) => {
        element.closest('[data-testid="videoPlayer"]')?.removeAttribute('data-testid');
        element.removeAttribute('data-testid');
        element.setAttribute('aria-label', 'Play');
      });
      await surface.evaluate(
        (video: HTMLVideoElement, { mp4, poster }) => {
          video.poster = poster;
          video.src = URL.createObjectURL(
            new Blob([Uint8Array.from(atob(mp4), (byte) => byte.charCodeAt(0))], {
              type: 'video/mp4',
            })
          );
        },
        {
          mp4: videoBytes.toString('base64'),
          poster,
        }
      );
      await expect.poll(mediaState).toMatchObject({ paused: true, width: 320 });
      await play.click();
      await expectTrustedTarget('play');
      const notice = page.locator('[data-xeg-entry-failure]');
      await expect(notice).toBeVisible();
      await expect(surface).toHaveJSProperty('paused', true);
      await expect(play).not.toHaveAttribute('data-host-clicks');
      await expect(gallery).toHaveCount(0);
      const recovery = notice.getByRole('button', { name: 'Keep video clicks in X' });
      await recovery.evaluate((button: HTMLButtonElement) => button.click());
      await expect(notice).toBeVisible();
      await recovery.click();
      await expect(notice).toHaveCount(0);
      await expect(play).toBeFocused();
      await expect(surface).toHaveJSProperty('paused', true);
      await play.click();
      await expect(play).toHaveAttribute('data-host-clicks', '1');
      await expect(surface).toHaveJSProperty('paused', false);
      await expect(gallery).toHaveCount(0);
      expect(owners.slice(before)).toEqual([owner]);
    });
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

for (const replaceSource of [false, true]) {
  test(`loads the Chrome extension and preserves image identity after delayed HTTP failure: replaced=${replaceSource}`, async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Chrome extension loading requires Chromium');
    const userDataDir = mkdtempSync(join(tmpdir(), 'xeg-identity-extension-'));
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
        `--load-extension=${CHROME_EXTENSION_DIR}`,
      ],
    });
    let releaseApi: (() => void) | undefined;
    const apiGate = new Promise<void>((resolve) => {
      releaseApi = resolve;
    });
    try {
      const owners: string[] = [];
      await context.route('https://x.com/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/TweetResultByRestId')) {
          owners.push(JSON.parse(url.searchParams.get('variables') ?? '{}').tweetId);
          await apiGate;
          await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
        } else {
          await route.fulfill({ status: 200, contentType: 'text/html', body: MOCK_GALLERY_HTML });
        }
      });
      await context.route('https://pbs.twimg.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', body: MOCK_IMAGE })
      );
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const background =
        context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await page.goto('https://x.com/author/status/222');
      await expect(page.locator('html')).toHaveAttribute('data-xeg-gallery-ready', 'true');
      await page.evaluate(() => {
        document.querySelector('main')!.innerHTML = `<article data-testid="tweet">
          <a role="link" href="/author/status/222"><time>Fixture permalink</time></a>
          <div data-testid="tweetPhoto" style="background-image:url(https://pbs.twimg.com/media/identity-A.jpg)">
            <img id="identity-target" src="https://pbs.twimg.com/media/identity-A.jpg" width="320" height="200">
          </div>
        </article>`;
        Object.defineProperty(document.querySelector('#identity-target'), 'currentSrc', {
          get: () => '',
        });
      });
      await page.locator('#identity-target').click();
      await expect.poll(() => owners).toEqual(['222']);
      if (replaceSource) {
        await page.locator('#identity-target').evaluate((element) => {
          element.setAttribute('src', 'https://pbs.twimg.com/media/identity-B.jpg');
        });
      }
      releaseApi?.();
      const gallery = page.locator('[data-xeg-gallery-container]');
      if (replaceSource) {
        // The real notification transport provides a completion signal for failed extraction.
        await expect
          .poll(() =>
            background.evaluate(async () => Object.keys(await chrome.notifications.getAll()).length)
          )
          .toBe(1);
        await expect(gallery).toHaveCount(0);
        expect(await background.evaluate(() => chrome.downloads.search({}))).toEqual([]);
      } else {
        await expect(gallery).toBeVisible();
        await expect(gallery.locator('img')).toHaveAttribute('src', /identity-A/);
        await page.keyboard.press('Escape');
        await expect(gallery).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    } finally {
      releaseApi?.();
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
}
