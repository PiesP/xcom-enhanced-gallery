// SPDX-License-Identifier: MIT
const { chromium } = require(process.cwd() + '/node_modules/playwright'),
  fs = require('node:fs'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  path = require('node:path');
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex');
const url = 'https://x.com/testuser/status/1234567890123456789';
const fixture = fs
  .readFileSync('test/e2e/fixtures/mock-gallery-page.html', 'utf8')
  .replace(
    /<div data-testid="tweetPhoto"[\s\S]*?<\/article>/,
    Array.from(
      { length: 20 },
      (_, i) =>
        '<div data-testid="tweetPhoto" class="tweet-photo"><img src="https://pbs.twimg.com/media/ScrollTestMedia' +
        (100 + i) +
        '.jpg?format=jpg&amp;name=large" width="320" height="180"/></div>'
    ).join('') + '</article>'
  );
const sleep = (t) => new Promise((r) => setTimeout(r, t));
async function run(dir, mode, shape, quick, diagnose) {
  const ext = path.resolve(dir);
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  try {
    const p = await ctx.newPage();
    p.setDefaultTimeout(7000);
    const cd = await ctx.newCDPSession(p);
    const data = await p.evaluate(
      (shape) =>
        Array.from({ length: 4 }, (_, i) => {
          const canvas = document.createElement('canvas');
          canvas.width = shape === 'small' ? 170 : 960;
          canvas.height = shape === 'small' ? 88 : [550, 810, 490, 660][i];
          const c = canvas.getContext('2d');
          for (let x = 0; x < canvas.width; x += 10) {
            c.fillStyle = 'hsl(' + (x + i * 60) + ' 65% 50%)';
            c.fillRect(x, 0, 10, canvas.height);
          }
          return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
        }),
      shape
    );
    await ctx.route('**/*', (r) => {
      const u = new URL(r.request().url());
      if (u.href === url) return r.fulfill({ contentType: 'text/html', body: fixture });
      if (u.hostname === 'pbs.twimg.com')
        return r.fulfill({
          contentType: 'image/jpeg',
          body: Buffer.from(data[+u.pathname.match(/(\d+)\.jpg/)[1] % 4], 'base64'),
        });
      return r.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
    });
    let layers = [];
    await cd.send('LayerTree.enable');
    cd.on('LayerTree.layerTreeDidChange', (e) => {
      if (e.layers) layers = e.layers;
    });
    await cd.send('Performance.enable');
    await p.goto(url);
    await p.locator('html[data-xeg-gallery-ready=true]').waitFor({ state: 'attached' });
    await p.locator('[data-testid=tweetPhoto] img').first().click();
    const box = p.locator('[data-gallery-element=items]');
    await box.waitFor();
    await p.waitForTimeout(750);
    await p.addScriptTag({
      content: 'window.oracle=' + fs.readFileSync(__dirname + '/oracle.txt', 'utf8'),
    });
    const setup = await box.evaluate((el) => {
      const items = [...el.children],
        root = el.parentElement;
      const cs = getComputedStyle(items[0].querySelector('img'));
      return {
        count: items.length,
        height: el.scrollHeight,
        visible: el.clientHeight,
        attr: root.getAttribute('data-xeg-gallery'),
        will: cs.willChange,
        mask: getComputedStyle(el).maskImage,
        loaded: items.filter((t) => t.dataset.mediaLoaded === 'true').length,
      };
    });
    assert.equal(setup.count, 20);
    const pos = await box.boundingBox();
    await p.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
    const deltas =
      shape === 'small'
        ? [90, 130, 160, 140, 125, 130, 140, 110]
        : [290, 330, 380, 350, 290, 320, 390, 340];
    const pathD = [
      ...deltas,
      ...deltas
        .slice()
        .reverse()
        .map((x) => -x),
    ];
    await box.evaluate((el) => {
      window.rows = [];
      window.times = [];
      window.last = 0;
      window.capture = false;
      window.validate = () => {
        const v = el.parentElement.getBoundingClientRect(),
          items = Array.from(el.children, (x) => {
            const r = x.getBoundingClientRect();
            return { index: +x.dataset.index, top: r.top, height: r.height };
          });
        const active = +el.querySelector('[data-media-active=true]').dataset.index;
        const focus = el.querySelector('[data-media-focused=true]');
        return [focus ? +focus.dataset.index : null, oracle(v, items, active).index];
      };
      el.addEventListener('scrollend', () => {
        const t = performance.now();
        requestAnimationFrame(() => {
          const a = performance.now();
          requestAnimationFrame(() => {
            const b = performance.now();
            rows.push({
              ...(window.check ? { top: el.scrollTop } : {}),
              first: a - t,
              next: b - t,
              ...(window.check ? { picks: validate() } : {}),
            });
          });
        });
      });
      const raf = () => {
        if (capture) {
          const t = performance.now();
          if (last) times.push(t - last);
          last = t;
        }
        requestAnimationFrame(raf);
      };
      requestAnimationFrame(raf);
    });
    const move = async (check = false) => {
      await p.evaluate((check) => {
        window.check = check;
        window.rows = [];
        window.times = [];
        window.last = 0;
        window.capture = true;
      }, check);
      for (const [i, d] of pathD.entries()) {
        await p.mouse.wheel(0, d);
        await p.waitForFunction((n) => rows.length > n, i, { timeout: 2500 });
      }
      return p.evaluate(() => {
        window.capture = false;
        return { rows, times };
      });
    };
    const warm = await move(true);
    await sleep(550);
    const stats = async () =>
      Object.fromEntries(
        (await cd.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])
      );
    const samples = [];
    const heap = async () => {
      await cd.send('HeapProfiler.collectGarbage');
      return cd.send('Runtime.getHeapUsage');
    };
    const before = await heap();
    for (let i = 0; i < (quick ? 1 : 4); i++) {
      const start = await stats();
      const result = await move();
      const end = await stats();
      const diff = Object.fromEntries(
        [
          'LayoutDuration',
          'RecalcStyleDuration',
          'ScriptDuration',
          'TaskDuration',
          'LayoutCount',
          'RecalcStyleCount',
        ].map((name) => [name, end[name] - start[name]])
      );
      samples.push({
        ...result,
        diff,
        layers: layers.length,
        painted: layers.filter((x) => x.drawsContent).length,
      });
    }
    const after = await heap();
    const tr = await ctx.browser().newBrowserCDPSession();
    const trace = [];
    tr.on('Tracing.dataCollected', (e) => trace.push(...e.value));
    const done = new Promise((r) => tr.once('Tracing.tracingComplete', r));
    await tr.send('Tracing.start', {
      categories:
        'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.invalidationTracking,disabled-by-default-devtools.timeline.stack,disabled-by-default-devtools.timeline.frame,cc',
      transferMode: 'ReportEvents',
    });
    const traced = await move();
    await sleep(100);
    await tr.send('Tracing.end');
    await done;
    const roots = {},
      forced = {},
      paints = {},
      invalidation = {},
      costs = {};
    const count = (obj, key) => {
      obj[key] = (obj[key] ?? 0) + 1;
    };
    const script = fs.readFileSync(ext + '/content.js', 'utf8').split('\n');
    for (const e of trace) {
      const d = e.args?.data ?? e.args?.beginData;
      if (e.name === 'Layout')
        for (const l of e.args.endData?.layoutRoots ?? [])
          count(roots, l.nodeName.includes('_progressBar_') ? 'progress' : 'other');
      if (e.name === 'Layout' || e.name === 'UpdateLayoutTree') {
        const stack = d?.stackTrace?.[0];
        if (stack?.url?.endsWith('content.js')) {
          const line = script[stack.lineNumber - 1] ?? '';
          count(
            forced,
            e.name +
              ':' +
              (line.includes('container.getBoundingClientRect')
                ? 'viewport'
                : line.includes('getBoundingClientRect')
                  ? 'item'
                  : 'other')
          );
        }
      }
      if (e.name === 'Paint')
        count(paints, d?.nodeName?.includes('_progressBar_') ? 'progress' : 'other');
      if (e.name === 'LayoutInvalidationTracking')
        count(invalidation, d?.nodeName?.includes('_progressFill_') ? 'progress' : d?.reason);
    }

    for (const e of trace) {
      if (e.ph !== 'X' || !e.dur) continue;
      if (
        ![
          'Layout',
          'UpdateLayoutTree',
          'PrePaint',
          'Paint',
          'Layerize',
          'RasterTask',
          'Commit',
          'DrawFrame',
          'HitTest',
          'EventDispatch',
          'FireAnimationFrame',
          'FunctionCall',
        ].includes(e.name)
      )
        continue;
      const item = (costs[e.name] ??= { count: 0, ms: 0 });
      item.count++;
      item.ms += e.dur / 1000;
    }
    const verify = await move(true);
    for (const pass of [warm, verify]) {
      assert.equal(pass.rows.length, 16);
      for (const row of pass.rows) assert.equal(row.picks[0], row.picks[1]);
    }
    const browser = await ctx.browser().newBrowserCDPSession();
    const sample = async () => {
      const ids = async () =>
        (await browser.send('SystemInfo.getProcessInfo')).processInfo
          .map((x) => x.id)
          .sort((a, b) => a - b);
      const pids = await ids();
      assert(pids.length > 0);
      let rss = 0;
      for (const pid of pids) {
        assert(pid > 0 && Number.isSafeInteger(pid));
        rss +=
          Number(
            fs.readFileSync('/proc/' + pid + '/status', 'utf8').match(/^VmRSS:\s+(\d+) kB/m)[1]
          ) * 1024;
      }
      assert.deepEqual(pids, await ids());
      return { pids, rss };
    };
    const mem = [await sample()];
    let busy = true;
    const monitor = async () => {
      while (busy) {
        await sleep(35);
        if (busy) mem.push(await sample());
      }
    };
    await Promise.all([move().finally(() => (busy = false)), monitor()]);
    assert(mem.length > 6);
    for (const v of mem) assert.deepEqual(v.pids, mem[0].pids);
    const layout = await box.evaluate((el) => {
      const bar = document.querySelector('#xeg-toolbar-counter').nextElementSibling;
      const fill = bar.firstElementChild;
      return {
        height: el.scrollHeight,
        overflow: getComputedStyle(bar).overflow,
        transition: getComputedStyle(fill).transitionProperty,
        dir: getComputedStyle(fill).direction,
      };
    });

    return {
      mode,
      shape,
      setup,
      mem,
      roots,
      paints,
      forced,
      invalidation,
      layout,
      samples,
      before,
      after,
      warm,
      verify,
      costs,
      version: ctx.browser().version(),
      digest: digest(fs.readFileSync(ext + '/content.js')),
    };
  } finally {
    await ctx.close();
  }
}
module.exports = run;
