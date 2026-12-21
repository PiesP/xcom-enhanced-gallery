// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { bundle, hash, git } from './subject.ts';
import { setTimeout as sleep } from 'node:timers/promises';
const [rep, output] = process.argv.slice(2),
  replica = Number(rep);
const references = JSON.parse(readFileSync('validation/performance/arms.json'));
const arms = Object.keys(references);
const builds = {};
for (const [name, sha] of Object.entries(references)) builds[name] = await bundle(sha, 'scroll');
assert.equal(builds.stock.sha256, builds.twin.sha256);
const report = {
  head: git('rev-parse', 'HEAD'),
  boot: hash(readFileSync('/proc/sys/kernel/random/boot_id')),
  replica,
  run: process.env.GITHUB_RUN_ID,
  cpu: cpus()[0].model,
  references,
  bundles: Object.fromEntries(
    Object.entries(builds).map(([k, { sha256, sources }]) => [k, { sha256, sources }])
  ),
  rounds: [],
  mem: [],
};
async function open(browser, names) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
  });
  await page.route('**/*', (r) =>
    r.request().url() === 'https://gallery.invalid/'
      ? r.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><body></body>',
          headers: {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        })
      : r.abort()
  );
  await page.goto('https://gallery.invalid/');
  assert(await page.evaluate(() => crossOriginIsolated));
  for (const name of names)
    await page.addScriptTag({
      content:
        builds[name].code + ';window.subjects??={};window.subjects.' + name + '=GallerySubject;',
    });
  await page.addScriptTag({ content: 'window.oracle=' + oracle.toString() });
  return page;
}
// Independent lexicographic ranking, retaining insertion order for equal keys.
function oracle(view, items, active) {
  const h = Math.max(1, view.height),
    bottom = view.top + h,
    center = view.top + h / 2;
  const choices = items.map(({ index, top, height }, order) => {
    const end = top + height,
      delta = Math.abs(top - view.top),
      middle = Math.abs(top + height / 2 - center);
    const fraction = height > 0 ? (Math.min(end, bottom) - Math.max(view.top, top)) / height : 0;
    const key =
      index === active && height > 0 && top >= view.top && end <= bottom
        ? [0, 0, 0]
        : fraction > 0.1 && delta <= 50
          ? [1, delta, 0]
          : fraction > 0.1
            ? [2, -fraction, middle]
            : [3, middle, 0];
    return { key, index, order, distance: key[0] === 1 ? delta : key[0] === 3 ? middle : 0 };
  });
  choices.sort(
    (a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.order - b.order
  );
  return choices.length ? { index: choices[0].index, distance: choices[0].distance } : null;
}
async function trial({ arm, count, diagnose = false, smooth = false, slow = false }) {
  const api = subjects[arm],
    box = document.createElement('div');
  box.style.cssText =
    'display:flex;flex-direction:column;width:480px;height:400px;overflow:auto;overflow-anchor:none;contain:layout style';
  document.body.replaceChildren(box);
  const rows = [],
    rects = [],
    tiles = [];
  let active = 0,
    reads = 0,
    resolve,
    rev = 1,
    events = 0,
    marker = 0,
    finish = 0,
    mode = '',
    target = 0;
  const coordinator = new api.FocusCoordinator({
    container: () => box,
    isEnabled: () => false,
    activeIndex: () => active,
    sessionRevision: () => rev,
    onFocusChange(index, source) {
      const now = performance.now();
      if (!resolve || source !== 'auto') throw Error('Unexpected publication');
      const done = resolve;
      resolve = null;
      const row = {
        index,
        active,
        mode,
        events,
        reads: diagnose ? reads : null,
        work: now - marker,
        latency: now - finish,
      };
      rows.push(row);
      requestAnimationFrame(() => {
        row.next = performance.now() - finish;
        done();
      });
    },
  });
  let y = 0;
  for (let i = 0; i < count; i++) {
    const height = [320, 320, 320, 800, 180, 180, 480, 360, 320, 700][i % 10];
    const tile = document.createElement('div');
    tile.style.cssText = 'flex:none;height:' + height + 'px;background:hsl(' + i * 9 + ' 55% 65%)';
    tile.textContent = 'Tile ' + i;
    if (diagnose) {
      const rect = tile.getBoundingClientRect.bind(tile);
      tile.getBoundingClientRect = () => {
        reads++;
        return rect();
      };
    }
    box.append(tile);
    coordinator.registerItem(i, tile);
    rects.push({ index: i, top: y, height });
    tiles.push(tile);
    y += height;
  }
  const spacer = document.createElement('div');
  spacer.style.cssText = 'flex:none;height:500px';
  box.append(spacer);
  box.addEventListener('scroll', () => events++);
  box.addEventListener('scrollend', () => {
    finish = performance.now();
    requestAnimationFrame(() => {
      marker = performance.now();
      if (slow) {
        while (performance.now() - marker < 30) {
          /* positive frame control only */
        }
      }
    });
    coordinator.updateFocus(true);
    coordinator.updateFocus(true);
  });
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  await raf();
  await raf();
  const sequence = smooth
    ? [
        [3, 115, 0, 'smooth'],
        [0, 0, 0, 'back'],
      ]
    : [
        [1, 0, 1, 'visible'],
        [1, 280, 1, 'partial'],
        [3, 0, 3, 'oversize'],
        [3, 175, 3, 'oversize-pan'],
        [4, 0, 5, 'both-fit'],
        [6, 0, 0, 'displaced'],
        [7, 57, 0, 'partial'],
        [9, 100, 9, 'oversize-pan'],
        [count - 2, 0, 2, 'displaced'],
        [count - 3, 40, 2, 'partial'],
        [5, 0, 0, 'displaced'],
        [2, 0, 2, 'visible'],
        [1, 160, 1, 'tie'],
        [0, 0, 0, 'visible'],
      ];
  let tick,
    last = 0,
    wall = 0;
  const frames = [],
    deliveries = [];
  const record = (t) => {
    const now = performance.now();
    if (last) {
      frames.push(t - last);
      deliveries.push(now - wall);
    }
    last = t;
    wall = now;
    tick = requestAnimationFrame(record);
  };
  tick = requestAnimationFrame(record);
  const start = performance.now();
  try {
    for (const [i, offset, nav, kind] of sequence) {
      reads = 0;
      events = 0;
      active = nav;
      mode = kind;
      target = rects[i].top + offset;
      const old = rows.length;
      await new Promise((ok, reject) => {
        const timer = setTimeout(
          () => reject(Error('Missing scrollend or focus ' + arm + ' ' + kind)),
          3500
        );
        resolve = () => {
          clearTimeout(timer);
          ok();
        };
        box.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'instant' });
      });
      if (box.scrollTop !== target || rows.length !== old + 1 || !events)
        throw Error('wrong endpoint ' + arm + ' ' + box.scrollTop + ' ' + target);
      const row = rows.at(-1);
      row.expected = oracle({ top: target, height: 400 }, rects, nav).index;
      if (row.index !== row.expected) throw Error('selection ' + arm + JSON.stringify(row));
    }
    return {
      arm,
      count,
      smooth,
      ms: performance.now() - start,
      frames,
      deliveries,
      rows,
      linear: api.pages?.() ?? 0,
    };
  } finally {
    cancelAnimationFrame(tick);
    coordinator.cleanup();
    box.remove();
  }
}
function rankChecks() {
  let state = 97;
  const rnd = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
  const starts = {},
    checks = {};
  let total = 0;
  for (const api of Object.values(subjects)) {
    if (typeof api.selectBestFocusCandidate !== 'function') throw Error('ranker missing');
  }
  for (let i = 0; i < 3000; i++) {
    const view = { top: (rnd(100) - 50) / 2, height: [0, 1, 100, 400, 800][i % 5] };
    const items = Array.from({ length: i % 41 }, (_, j) => ({
      index: 3 * j + 1,
      top: view.top + [-50, 0, 50, 50.25, 90, -90, rnd(4000) / 2 - 900][rnd(7)],
      height: [0, 10, 100, 400, 1000, 4000, 20.5, rnd(4000) / 2][rnd(8)],
    }));
    const active = i % 7 === 0 ? undefined : 3 * rnd(41) + 1;
    const want = oracle(view, items, active);
    for (const [arm, api] of Object.entries(subjects)) {
      const start = performance.now(),
        got = api.selectBestFocusCandidate(view, items, active);
      if (i === 0) starts[arm] = performance.now() - start;
      if (got?.index !== want?.index || got?.distance !== want?.distance || (!want && got !== null))
        throw Error(JSON.stringify({ i, arm, want, got }));
      total++;
    }
  }
  return { total, starts };
}
function micro({ count, arm }) {
  const view = { top: 0, height: 400 },
    api = subjects[arm === 'stage' ? 'rust' : arm];
  const inputs = Array.from({ length: 64 }, (_, k) =>
    Array.from({ length: count }, (_, i) => ({
      index: i,
      top: 320 * (i - (k % count)) - 90 - (k % 19),
      height: 320,
    }))
  );
  const n = 30000;
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < n; i++) {
    const items = inputs[i & 63];
    sum +=
      arm === 'stage'
        ? api.stage(items).noop(count, 0, 400, -1, 0.1, 50)
        : api.selectBestFocusCandidate(view, items, -1).index;
  }
  return { arm, count, n, ms: performance.now() - start, sum };
}
async function lifecycle() {
  const results = {};
  for (const [name, api] of Object.entries(subjects)) {
    const box = document.createElement('div');
    box.style.cssText = 'position:relative;height:400px';
    document.body.append(box);
    let rev = 0,
      active = 77,
      container = box;
    const picks = [];
    const c = new api.FocusCoordinator({
      container: () => container,
      isEnabled: () => false,
      activeIndex: () => active,
      sessionRevision: () => rev,
      onFocusChange: (index) => picks.push(index),
    });
    function add(i, top, height) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;top:' + top + 'px;height:' + height + 'px';
      box.append(el);
      c.registerItem(i, el);
      return el;
    }
    const update = async (action) => {
      c.updateFocus(true);
      c.updateFocus(true);
      action?.();
      await new Promise(requestAnimationFrame);
    };
    const a = add(29, 0, 4000),
      b = add(11, 0, 240),
      d = add(77, 110, 170);
    add(0, 0, 260);
    await update();
    await update(() => d.remove());
    await update(() => b.remove());
    await update(() => {
      c.registerItem(0, null);
      a.style.height = '3999px';
    });
    await update(() => {
      rev++;
    });
    await update(() => {
      container = null;
    });
    container = box;
    await update(() => {
      add(77, 60, 80);
    });
    await update(() => c.cleanup());
    await update();
    box.remove();
    if (picks.join() !== '77,11,0,29,77') throw Error(name + ' stale frame ' + picks.join());
    results[name] = picks;
  }
  return results;
}
const quick = process.env.LOCAL === '1';
const browser = await chromium.launch();
try {
  report.version = browser.version();
  const page = await open(browser, arms);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  report.checks = await page.evaluate(rankChecks);
  report.lifecycle = await page.evaluate(lifecycle);
  report.diag = [];
  const order = (block, list = arms) => {
    const rot = (block + replica) % list.length;
    const seq = list.slice(rot).concat(list.slice(0, rot));
    return replica === 2 ? seq.reverse() : seq;
  };
  for (const arm of order(0))
    report.diag.push(await page.evaluate(trial, { arm, count: 40, diagnose: true }));
  report.sensitivity = await page.evaluate(trial, { arm: 'stock', count: 40, slow: true });
  report.geometry = await page.evaluate(() => {
    const out = [];
    for (const count of [20, 40]) {
      const box = document.createElement('div');
      box.style.cssText = 'height:400px;overflow:auto';
      document.body.replaceChildren(box);
      for (let i = 0; i < count; i++) {
        const el = document.createElement('div');
        el.style.height = '320px';
        box.append(el);
      }
      const elements = Array.from(box.children);
      let sum = 0;
      for (let block = -1; block < 12; block++) {
        const n = 1000,
          t = performance.now();
        for (let j = 0; j < n; j++)
          for (const el of elements) {
            const r = el.getBoundingClientRect();
            sum += r.top + r.height;
          }
        if (block >= 0) out.push({ block, count, n, ms: performance.now() - t, sum });
      }
      box.remove();
    }
    return out;
  });
  report.micro = [];
  for (let block = -1; block < (quick ? 1 : 12); block++)
    for (const count of [20, 40])
      for (const arm of order(block, [...arms, 'stage'])) {
        const row = await page.evaluate(micro, { arm, count });
        if (block >= 0) report.micro.push({ block, ...row });
      }
  for (let block = 0; block < (quick ? 1 : 8); block++) {
    for (const [count, smooth] of [
      [20, false],
      [40, false],
      [40, true],
    ]) {
      for (const arm of order(block)) {
        const row = await page.evaluate(trial, { arm, count, smooth });
        report.rounds.push({ block, ...row });
      }
    }
    console.log('Finished block', block, 'page errors', errors);
  }
  assert.deepEqual(errors, []);
  await page.close();
} finally {
  await browser.close();
}
for (const arm of quick ? ['rust'] : replica === 2 ? [...arms].reverse() : arms) {
  const b = await chromium.launch();
  try {
    const page = await open(b, [arm]);
    const dev = await page.context().newCDPSession(page),
      cdp = await b.newBrowserCDPSession();
    const ids = async () =>
      (await cdp.send('SystemInfo.getProcessInfo')).processInfo
        .map((p) => p.id)
        .sort((a, b) => a - b);
    const sample = async () => {
      const pids = await ids();
      assert(pids.length > 0);
      let rss = 0;
      for (const pid of pids) {
        assert(Number.isSafeInteger(pid) && pid > 0);
        rss +=
          Number(
            readFileSync('/proc/' + pid + '/status', 'utf8').match(/^VmRSS:\s+(\d+) kB$/m)[1]
          ) * 1024;
      }
      assert.deepEqual(await ids(), pids);
      return { pids, rss, at: performance.now() };
    };
    const heap = async () => {
      await dev.send('HeapProfiler.collectGarbage');
      return dev.send('Runtime.getHeapUsage');
    };
    const before = await heap(),
      samples = [await sample()],
      after = [],
      linear = [];
    for (let i = 0; i < 3; i++) {
      let active = true;
      const monitor = async () => {
        while (active) {
          await sleep(20);
          if (active) samples.push(await sample());
        }
      };
      const [result] = await Promise.all([
        page.evaluate(trial, { arm, count: 40 }).finally(() => {
          active = false;
        }),
        monitor(),
      ]);
      after.push(await heap());
      linear.push(result.linear);
    }
    for (const x of samples) assert.deepEqual(x.pids, samples[0].pids);
    assert(samples.length > 10);
    report.mem.push({ arm, before, after, samples, linear });
  } finally {
    await b.close();
  }
}
writeFileSync(output, JSON.stringify(report), { flag: 'wx' });
