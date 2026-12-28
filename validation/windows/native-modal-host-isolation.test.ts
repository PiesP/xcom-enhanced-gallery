// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { test } from 'vite-plus/test';
import {
  assertLateHostPanelIsolation,
  assertLoadingReplay,
  assertHostStopped,
  assertStableHost,
} from './install-profile.ts';

test('installed host isolation probe observes native modal accessibility and focus restoration', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main>Host content</main><dialog data-xeg-gallery-container></dialog>');
    await page.evaluate(() => {
      document.querySelector('dialog')?.showModal();
      const panel = document.createElement('aside');
      panel.id = 'late-host-panel';
      panel.setAttribute('aria-hidden', 'false');
      const action = document.createElement('button');
      action.textContent = 'Late host action late-host-panel';
      panel.append(action);
      document.body.append(panel);
    });

    await assertLateHostPanelIsolation(page, 'late-host-panel', 'open');
    await page.evaluate(() => document.querySelector('dialog')?.close());
    await assertLateHostPanelIsolation(page, 'late-host-panel', 'closed');
  } finally {
    await browser.close();
  }
});

test('installed host isolation probe rejects a modeless dialog', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main>Host content</main><dialog data-xeg-gallery-container></dialog>');
    await page.evaluate(() => {
      document.querySelector('dialog')?.show();
      const panel = document.createElement('aside');
      panel.id = 'late-host-panel';
      panel.setAttribute('aria-hidden', 'false');
      const action = document.createElement('button');
      action.textContent = 'Late host action late-host-panel';
      panel.append(action);
      document.body.append(panel);
    });
    await assert.rejects(
      assertLateHostPanelIsolation(page, 'late-host-panel', 'open'),
      /Native gallery modal must be open/u
    );
  } finally {
    await browser.close();
  }
});

test('loading replay probe distinguishes a queued play from an unsuppressed player', async () => {
  const bytes = readFileSync(
    new URL('../../test/e2e/fixtures/installed-quote-one.mp4', import.meta.url)
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<video muted loop src="data:video/mp4;base64,${bytes.toString('base64')}"></video><dialog data-xeg-gallery-container></dialog>`
    );
    const host = page.locator('video');
    await page.evaluate(() => {
      document.querySelector('dialog')?.showModal();
      document.addEventListener(
        'play',
        (event) => {
          if (event.target instanceof HTMLVideoElement) {
            event.target.pause();
          }
        },
        { capture: true, once: true }
      );
    });
    const receipt = await assertLoadingReplay(host);
    assert.equal(receipt.requested.paused, false);
    assert.equal(receipt.paused, true);
    const { first, second, observation } = await assertHostStopped(page, host, 'Controlled replay');
    assert.throws(
      () => assertStableHost(first, second, { ...observation, playing: 1 }, 'Interrupted playback'),
      /unexpected host playing event/u
    );
    for (const [start, end, drift] of [
      [0, 0.05, 0],
      [1, 0, 0],
      [0, 0, 0.1],
    ] as const) {
      assert.throws(
        () =>
          assertStableHost(
            { ...first, currentTime: start },
            { ...second, currentTime: end },
            { ...observation, drift },
            'Time change'
          ),
        /must not progress or rewind/u
      );
    }
    // The one-shot guard is gone. A real playback request must now fail the probe.
    await assert.rejects(assertLoadingReplay(host), /Loading host must pause without playing/u);
  } finally {
    await browser.close();
  }
});
