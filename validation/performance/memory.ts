// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, type Page } from '@playwright/test';
import { archive, type Arm } from './workloads.ts';

// Playwright does not put an upper bound on page.evaluate. Do not replace a
// stalled read with a faster route or silently drop the affected observation.
export async function runArchive(page: Page, options: Parameters<typeof archive>[0]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      page.evaluate(archive, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Archive timed out: ' + options.id + ' ' + options.arm)),
          20000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// A fresh browser per arm keeps old downloads and other candidates out of
// the process set. Sum RSS as a diagnostic only. Shared pages can count twice.
export async function memoryProfile(
  prepare: (page: Page) => Promise<string[]>,
  arm: Arm,
  expected: string
) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const errors = await prepare(page);
    const cdp = await browser.newBrowserCDPSession();
    const renderer = await page.context().newCDPSession(page);
    const pids = async () =>
      (await cdp.send('SystemInfo.getProcessInfo')).processInfo
        .map((p) => p.id)
        .sort((a, b) => a - b);
    const sample = async () => {
      const ids = await pids();
      assert(ids.length > 0);
      let rss = 0;
      for (const id of ids) {
        assert(Number.isSafeInteger(id) && id > 0);
        const status = readFileSync('/proc/' + id + '/status', 'utf8');
        const match = /^VmRSS:\s+(\d+) kB$/m.exec(status);
        assert(match, 'Missing Chromium RSS');
        rss += Number(match[1]) * 1024;
      }
      assert.deepEqual(await pids(), ids, 'Chromium process set changed during sample');
      return { at: performance.now(), rss, ids };
    };
    const rows = [];
    let ready = false;
    await page.exposeFunction('onZipReady', () => {
      ready = true;
    });
    for (const phase of ['first', 'repeat', 'last']) {
      await renderer.send('HeapProfiler.collectGarbage');
      const heapBefore = await renderer.send('Runtime.getHeapUsage');
      const before = await sample();
      const samples = [before];
      ready = false;
      const measure = async () => {
        while (!ready) {
          await sleep(10);
          if (!ready) {
            const next = await sample();
            if (!ready) {
              samples.push(next);
            }
          }
        }
      };
      const [result] = await Promise.all([
        runArchive(page, { arm, id: 'zip-video', delay: 0, save: false }).finally(() => {
          ready = true;
        }),
        measure(),
      ]);
      assert.equal(result.hash, expected, 'Memory trial archive mismatch');
      assert(samples.length > 1, 'Missing in-flight samples');
      for (const point of samples) {
        assert.deepEqual(point.ids, before.ids);
      }
      await renderer.send('HeapProfiler.collectGarbage');
      const heapAfter = await renderer.send('Runtime.getHeapUsage');
      rows.push({
        phase,
        samples,
        heapBefore,
        heapAfter,
        peak: Math.max(...samples.map((p) => p.rss)),
        hash: result.hash,
      });
    }
    assert.deepEqual(errors, []);
    return { arm, rows };
  } finally {
    await browser.close();
  }
}
