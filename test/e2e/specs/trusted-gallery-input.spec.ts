// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';
import { basePreset } from '../../../tooling/vite/presets/base';
import { MOCK_GALLERY_HTML, MOCK_IMAGE } from '../fixtures/artifacts';
import type { observeEarlyClicks } from '../fixtures/early-click-replay';
import { installGMMock } from '../fixtures/gm-mock';
import { injectDevUserscript, waitForGalleryApp } from '../fixtures/userscript-harness';

interface RenderFault {
  remaining: number;
  throws: number;
  autoResetTimers: number;
}

declare global {
  interface Window {
    __xegTrustedInputFault?: RenderFault;
    __xegEarlyInputFixture: { observeEarlyClicks: typeof observeEarlyClicks };
    __xegEarlyInputObserver?: ReturnType<typeof observeEarlyClicks>;
  }
}

let earlyInputBundle = '';
test.beforeAll(async () => {
  const result = await build({
    ...basePreset({ isDev: false, version: 'test' }),
    configFile: false,
    build: {
      write: false,
      lib: {
        entry: resolve(import.meta.dirname, '../fixtures/early-click-replay.ts'),
        name: '__xegEarlyInputFixture',
        formats: ['iife'],
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const output of outputs) {
    if (!('output' in output)) {
      continue;
    }
    const chunk = output.output.find((item) => item.type === 'chunk');
    if (chunk?.type === 'chunk') {
      earlyInputBundle = chunk.code;
    }
  }
  if (!earlyInputBundle) {
    throw new Error('Readiness browser fixture build produced no code');
  }
});

for (const phase of ['extension startup', 'userscript'] as const) {
  for (const input of ['click', 'Enter'] as const) {
    test(`preserves quote navigation beside a video on ${input} during ${phase}`, async ({
      page,
    }) => {
      await page.route('https://x.com/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<article data-testid="tweet">
          <div data-testid="videoPlayer"><video src="blob:https://x.com/playing"></video></div>
          <a href="/author/status/333/quotes"><span>View quotes</span></a>
        </article>`,
        })
      );
      await page.goto('https://x.com/author/status/333');
      if (phase === 'extension startup') {
        await page.addScriptTag({ content: earlyInputBundle });
        await page.evaluate(() => {
          window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
        });
      } else {
        await installGMMock(page);
        await injectDevUserscript(page);
        await waitForGalleryApp(page);
      }
      if (input === 'click') {
        await page.locator('a span').click();
      } else {
        await page.locator('a').press('Enter');
      }

      await expect(page).toHaveURL('https://x.com/author/status/333/quotes');
    });
  }
}

test('leaves video without a request post native during extension startup', async ({ page }) => {
  await page.setContent(
    '<article><a href="/author/status/333"><time>Post</time></a><video id="first"></video></article><article><video id="player"></video></article>'
  );
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
    document.querySelector<HTMLVideoElement>('#player')!.onclick = (event) => {
      document.body.dataset.nativeClick = String(!event.defaultPrevented);
    };
  });
  await page.locator('#first').click();
  await page.locator('#player').click();
  await expect(page.locator('body')).toHaveAttribute('data-native-click', 'true');
  expect(
    await page.evaluate(async () => {
      const observer = window.__xegEarlyInputObserver!;
      await observer.complete();
      return observer.observations();
    })
  ).toEqual([]);
});

test('retains the latest genuine early media click and rejects stale targets', async ({ page }) => {
  await page.route('https://x.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: MOCK_GALLERY_HTML,
    })
  );
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: MOCK_IMAGE,
    })
  );
  await page.goto('https://x.com/testuser/status/1234567890123456789');
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    document.querySelectorAll('[data-testid="tweetPhoto"] img').forEach((image, index) => {
      image.id = `early-${index}`;
    });
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
    document.querySelector<HTMLElement>('#early-0')?.click();
  });
  await page.evaluate(() => window.__xegEarlyInputObserver?.complete());
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);
  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-0').click();
  await page.locator('#early-1').click();
  await page.evaluate(async () => {
    await window.__xegEarlyInputObserver?.complete();
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([
    { trusted: true, target: 'early-1', mediaTarget: 'early-1' },
  ]);
  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-0').click();
  await page.evaluate(async () => {
    const image = document.querySelector('#early-0');
    const parent = image?.parentElement;
    image?.remove();
    await window.__xegEarlyInputObserver?.complete();
    if (image && parent) {
      parent.append(image);
    }
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);

  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-0').click();
  await page.evaluate(async () => {
    const image = document.querySelector('#early-0');
    document.querySelectorAll('[data-testid="tweetPhoto"]')[1]?.append(image!);
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);

  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-0').click();
  await page.evaluate(async () => {
    document
      .querySelector('#early-0')
      ?.setAttribute('src', 'https://pbs.twimg.com/media/recycled-photo.jpg?format=jpg&name=large');
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);

  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-1').click();
  await page.evaluate(async () => {
    document
      .querySelector('article a[href*="/status/"]')
      ?.setAttribute('href', '/testuser/status/9876543210123456789');
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);
  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-1').click();
  await page.evaluate(async () => {
    history.pushState(null, '', '/testuser/status/5555555555555555555');
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);
});

test('leaves unsupported trusted previews native during bootstrap and retains an owned click', async ({
  page,
}) => {
  const fixtureUrl = 'https://x.com/fixture/status/101';
  const imageOrigin = 'https://pbs.twimg.com';
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === fixtureUrl) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><body>
          <article data-testid="tweet">
            <a href="/fixture/status/101"><time>First</time></a>
            <div data-testid="tweetPhoto">
              <img src="${imageOrigin}/media/owned-first.png" width="32" height="32" alt="">
            </div>
            <div data-testid="tweetPhoto">
              <img id="owned-second" src="${imageOrigin}/media/owned-second.png"
                width="32" height="32" alt="">
            </div>
          </article>
          <div data-testid="tweetPhoto">
            <img id="ownerless" src="${imageOrigin}/media/ownerless.png"
              width="32" height="32" alt="">
          </div>
          <article data-testid="tweet">
            <a href="/outer/status/104/photo/1">
              <article><div data-testid="tweetPhoto">
                <img id="wrapped" src="${imageOrigin}/media/wrapped.png" width="32" height="32" alt="">
              </div></article>
            </a>
          </article>
          <article data-testid="tweet">
            <a href="/first/status/102"><time>First candidate</time></a>
            <a href="/second/status/103"><time>Second candidate</time></a>
            <div data-testid="tweetPhoto">
              <img id="ambiguous" src="${imageOrigin}/media/ambiguous.png"
                width="32" height="32" alt="">
            </div>
          </article>
        </body></html>`,
      });
    }
    if (url.startsWith(`${imageOrigin}/media/`)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: MOCK_IMAGE });
    }
    return route.abort();
  });
  await page.goto(fixtureUrl);
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    for (const target of document.querySelectorAll<HTMLImageElement>(
      '#ownerless, #owned-second, #ambiguous, #wrapped'
    )) {
      let clicks = 0;
      target.addEventListener('click', (event) => {
        target.dataset.nativeClicks = `${++clicks} ${event.isTrusted} ${event.defaultPrevented}`;
        // Observe native delivery before suppressing navigation in this fixture.
        if (target.id === 'wrapped') {
          event.preventDefault();
        }
      });
    }
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });

  const ownerless = page.locator('#ownerless');
  await ownerless.click();
  await page.evaluate(() => window.__xegEarlyInputObserver?.complete());
  expect.soft(await ownerless.getAttribute('data-native-clicks')).toBe('1 true false');
  expect
    .soft(await page.evaluate(() => window.__xegEarlyInputObserver?.observations()))
    .toEqual([]);

  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  const owned = page.locator('#owned-second');
  const ambiguous = page.locator('#ambiguous');
  await owned.click();
  await ambiguous.click();
  const wrapped = page.locator('#wrapped');
  await wrapped.click();
  expect.soft(await wrapped.getAttribute('data-native-clicks')).toBe('1 true false');
  await page.evaluate(() => window.__xegEarlyInputObserver?.complete());
  expect(await owned.getAttribute('data-native-clicks')).toBeNull();
  expect.soft(await ambiguous.getAttribute('data-native-clicks')).toBe('1 true false');
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([
    { trusted: true, target: 'owned-second', mediaTarget: 'owned-second' },
  ]);
});

test('resumes the original trusted SVG path click through its bounded media link', async ({
  page,
}) => {
  await page.route('https://x.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: MOCK_GALLERY_HTML,
    })
  );
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: MOCK_IMAGE,
    })
  );
  await page.goto('https://x.com/testuser/status/1234567890123456789');
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.id = 'early-svg-link';
    link.href = '/testuser/status/1234567890123456789/photo/1';
    link.innerHTML = `<img src="https://pbs.twimg.com/media/GkE1234ABCDEF.jpg" width="24" height="24">
      <svg width="24" height="24" viewBox="0 0 24 24">
        <path id="early-svg-path" d="M0 0h24v24H0z" fill="white"></path>
      </svg>`;
    document.querySelector('[data-testid="tweetPhoto"]')?.append(link);
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-svg-path').click();
  await page.evaluate(() => window.__xegEarlyInputObserver?.complete());
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([
    { trusted: true, target: 'early-svg-path', mediaTarget: 'early-svg-link' },
  ]);
});

test('replays the first GIF click when its loading poster disappears during startup', async ({
  page,
}) => {
  const poster = 'https://pbs.twimg.com/tweet_video_thumb/Asset_1?format=webp&name=large';
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({ contentType: 'image/png', body: MOCK_IMAGE })
  );
  await page.route('https://video.twimg.com/**', (route) => route.abort());
  await page.setContent(`<article><a href="/author/status/333"><time>Post</time></a>
    <div><video preload="none" src="https://video.twimg.com/tweet_video/Asset_1.mp4" poster="${poster}"></video>
      <div data-slot="xds-context-menu-trigger" data-press-control>
        <button id="gif-surface" type="button" aria-hidden="true" tabindex="-1"></button>
        <div><img src="${poster}"></div>
      </div>
    </div></article>`);
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#gif-surface').click();
  expect(
    await page.evaluate(async () => {
      document.querySelector('img')!.remove();
      const observer = window.__xegEarlyInputObserver!;
      await observer.complete();
      return observer.observations();
    })
  ).toEqual([{ trusted: true, target: 'gif-surface', mediaTarget: 'gif-surface' }]);
});

test('revalidates the video click mode before replaying a pending native control', async ({
  page,
}) => {
  await page.route('https://x.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: MOCK_GALLERY_HTML,
    })
  );
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: MOCK_IMAGE,
    })
  );
  await page.goto('https://x.com/testuser/status/1234567890123456789');
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    const frame = document.createElement('div');
    frame.innerHTML = `<video poster="https://pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg"></video>
      <button id="early-mode-control" type="button">Play</button>`;
    document.querySelector('article')?.append(frame);
    const observer = window.__xegEarlyInputFixture.observeEarlyClicks();
    observer.setMode('allow-all');
    window.__xegEarlyInputObserver = observer;
  });
  await page.locator('#early-mode-control').click();
  await page.evaluate(async () => {
    window.__xegEarlyInputObserver?.setMode('block-all');
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);
  await page.evaluate(() => window.__xegEarlyInputObserver?.dispose());
});

test('rejects a pending playing-video click when its raw blob source changes', async ({ page }) => {
  await page.route('https://x.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: MOCK_GALLERY_HTML,
    })
  );
  await page.goto('https://x.com/testuser/status/1234567890123456789');
  await page.addScriptTag({ content: earlyInputBundle });
  await page.evaluate(() => {
    const video = document.createElement('video');
    video.id = 'early-video';
    video.src = 'blob:https://x.com/first';
    document.querySelector('article')?.append(video);
    window.__xegEarlyInputObserver = window.__xegEarlyInputFixture.observeEarlyClicks();
  });
  await page.locator('#early-video').click();
  await page.evaluate(async () => {
    document.querySelector('#early-video')?.setAttribute('src', 'blob:https://x.com/second');
    await window.__xegEarlyInputObserver?.complete();
  });
  expect(await page.evaluate(() => window.__xegEarlyInputObserver?.observations())).toEqual([]);
});

async function setup(page: Page): Promise<void> {
  await page.route('https://x.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: MOCK_GALLERY_HTML,
    })
  );
  await page.route('https://pbs.twimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: MOCK_IMAGE,
    })
  );
  await page.goto('https://x.com/testuser/status/1234567890123456789');
  await installGMMock(page);
  await page.evaluate(() => {
    const downloadRequest = window.GM_xmlhttpRequest;
    window.GM_xmlhttpRequest = (details) => {
      if (details.responseType === 'blob') {
        return downloadRequest(details);
      }
      queueMicrotask(() =>
        details.onload?.({
          finalUrl: details.url,
          readyState: 4,
          status: 403,
          statusText: 'Forbidden',
          responseHeaders: 'content-type: application/json',
          response: {},
          responseText: '{}',
          context: details.context,
        })
      );
      return { abort: () => undefined };
    };
  });
  await injectDevUserscript(page);
  await waitForGalleryApp(page);
}

/** Bounded test-only render fault through the production gallery DOM adapter. */
async function installRenderFault(page: Page, failures: number): Promise<void> {
  await page.evaluate((remaining) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      CSSStyleDeclaration.prototype,
      'setProperty'
    );
    if (!descriptor || typeof descriptor.value !== 'function') {
      throw new Error('Missing CSS API');
    }
    const original = descriptor.value;
    const state: RenderFault = { remaining, throws: 0, autoResetTimers: 0 };
    window.__xegTrustedInputFault = state;
    Object.defineProperty(CSSStyleDeclaration.prototype, 'setProperty', {
      ...descriptor,
      value(this: CSSStyleDeclaration, property: string, value: string, priority?: string) {
        if (property === '--xeg-viewport-w' && state.remaining > 0) {
          state.remaining -= 1;
          state.throws += 1;
          throw new Error(`Bounded gallery render failure ${state.throws}`);
        }
        return Reflect.apply(original, this, [property, value, priority]);
      },
    });
    const originalTimeout = window.setTimeout;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 30_000) {
        state.autoResetTimers += 1;
      }
      return originalTimeout(handler, delay, ...args);
    }) as typeof window.setTimeout;
  }, failures);
}

const action = (page: Page, name: string) => page.locator(`[data-xeg-error-action="${name}"]`);
const notifications = (page: Page) => page.locator('[data-gm-notification="true"]');

test('synthetic gallery input has no effect while real keyboard and button input still work', async ({
  page,
}) => {
  await setup(page);
  const trigger = page.locator('[data-testid="tweetPhoto"] img').first();
  await trigger.evaluate((element) => (element as HTMLElement).click());
  await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
  await trigger.click();
  const gallery = page.locator('[data-xeg-gallery-container]');
  await expect(gallery).toBeVisible();
  const before = await notifications(page).count();
  await page.evaluate(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    document.body.click();
    document.querySelector<HTMLElement>('[data-gallery-element="items"]')?.click();
    document.querySelector<HTMLElement>('[aria-label="Close"]')?.click();
    document.querySelector<HTMLElement>('[aria-label="Download"]')?.click();
  });
  await expect(gallery).toBeVisible();
  await expect(notifications(page)).toHaveCount(before);
  await page.getByRole('button', { name: 'Close', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(gallery).toHaveCount(0);
  await trigger.click();
  await expect(gallery).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(gallery).toHaveCount(0);
});

test('trusted recovery retries remain bounded and a successful third retry has no stale reset', async ({
  page,
}) => {
  await page.clock.install();
  await setup(page);
  await installRenderFault(page, 3);
  await page.locator('[data-testid="tweetPhoto"] img').first().click();
  await expect(action(page, 'retry')).toBeVisible();
  const before = await notifications(page).count();
  await action(page, 'retry').evaluate((element) => (element as HTMLElement).click());
  await action(page, 'close').evaluate((element) => (element as HTMLElement).click());
  expect(await page.evaluate(() => window.__xegTrustedInputFault?.throws)).toBe(1);
  await expect(notifications(page)).toHaveCount(before);
  await expect(action(page, 'retry')).toBeVisible();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await action(page, 'retry').focus();
    await page.keyboard.press('Enter');
    if (attempt < 2) {
      await expect
        .poll(() => page.evaluate(() => window.__xegTrustedInputFault?.throws))
        .toBe(attempt + 2);
    }
  }
  await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
  expect(await page.evaluate(() => window.__xegTrustedInputFault?.autoResetTimers)).toBe(0);
  await page.clock.fastForward(30_000);
  await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
  expect(await page.evaluate(() => window.__xegTrustedInputFault?.throws)).toBe(3);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
});

test('trusted reset and close preserve recovery and host cleanup', async ({ page }) => {
  await setup(page);
  await installRenderFault(page, 4);
  await page.locator('[data-testid="tweetPhoto"] img').first().click();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await action(page, 'retry').click();
    await expect
      .poll(() => page.evaluate(() => window.__xegTrustedInputFault?.throws))
      .toBe(attempt + 2);
  }
  await expect(action(page, 'retry')).toBeDisabled();
  await expect(action(page, 'reset')).toBeVisible();
  const before = await notifications(page).count();
  await action(page, 'reset').evaluate((element) => (element as HTMLElement).click());
  await expect(action(page, 'retry')).toBeDisabled();
  await expect(notifications(page)).toHaveCount(before);
  await action(page, 'reset').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-xeg-gallery-container]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
  await installRenderFault(page, 1);
  await page.locator('[data-testid="tweetPhoto"] img').first().click();
  await expect(action(page, 'close')).toBeVisible();
  await action(page, 'close').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-xeg-error-boundary]')).toHaveCount(0);
  await expect(page.locator('[data-xeg-gallery-container]')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.position)).not.toBe('fixed');
  await expect(page.locator('#outside-button')).toBeEnabled();
});
