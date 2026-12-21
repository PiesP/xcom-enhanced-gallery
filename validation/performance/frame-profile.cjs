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

    await cd.send('Performance.enable');
    await p.goto(url);
    await p.locator('html[data-xeg-gallery-ready=true]').waitFor({ state: 'attached' });
    await p.locator('[data-testid=tweetPhoto] img').first().click();
    const box = p.locator('[data-gallery-element=items]');
    await box.waitFor();
    await sleep(800);
    await p.addScriptTag({
      content: 'window.oracle=' + fs.readFileSync(__dirname + '/oracle.txt', 'utf8'),
    });
    const pos = await box.boundingBox();
    const x = Math.round(pos.x + pos.width / 2),
      y = Math.round(pos.y + pos.height / 2);
    await p.mouse.move(x, y);
    const setup = await box.evaluate((el) => {
      window.state = { rows: [], ticks: [], events: [] };
      window.track = false;
      const raf = (t) => {
        if (track) state.ticks.push([performance.now(), t]);
        requestAnimationFrame(raf);
      };
      requestAnimationFrame(raf);
      for (const name of ['wheel', 'scroll', 'scrollend'])
        el.addEventListener(
          name,
          (e) => {
            if (!track) return;
            const at = performance.now();
            state.events.push([name, at, e.cancelable, state.ticks.length]);
            if (name === 'scrollend') {
              const row = { at };
              state.rows.push(row);
              requestAnimationFrame(() => {
                row.first = performance.now();
                requestAnimationFrame(() => {
                  row.second = performance.now();
                  if (window.verify) row.check = check();
                });
              });
            }
          },
          { passive: true }
        );
      window.check = () => {
        const view = el.closest('.xeg-vertical-gallery').getBoundingClientRect();
        const items = Array.from(el.children, (x) => {
          const r = x.getBoundingClientRect();
          return { index: +x.dataset.index, top: r.top, height: r.height };
        });
        const active = +el.querySelector('[data-media-active=true]').dataset.index;
        const selected = +el.querySelector('[data-media-focused=true]').dataset.index;
        const counter = document.querySelector('#xeg-toolbar-counter');
        const fill = counter.parentElement.querySelector('[aria-hidden=true] > div');
        return {
          active,
          selected,
          expected: oracle(view, items, active).index,
          top: el.scrollTop,
          visibility: getComputedStyle(
            counter.parentElement.closest('[data-gallery-element=toolbar]').parentElement
          ).visibility,
          animations: document.getAnimations().map((a) => a.transitionProperty || a.animationName),
          counter: +counter.dataset.position,
        };
      };
      return [el.children.length, el.scrollHeight, el.clientHeight];
    });
    assert.equal(setup[0], 20);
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
    const move = async (kind, verify = false) => {
      await p.evaluate((verify) => {
        window.verify = verify;
        window.state = { rows: [], ticks: [], events: [] };
        window.track = true;
      }, verify);
      if (kind === 'step' || kind === 'settled') {
        for (const [i, d] of pathD.entries()) {
          if (kind === 'settled') await sleep(270);
          await p.mouse.wheel(0, d);
          await p.waitForFunction((n) => state.rows[n]?.second, i, { timeout: 3000 });
        }
      } else {
        const distance = shape === 'small' ? 1100 : 2700;
        for (const sign of [-1, 1]) {
          await cd.send('Input.synthesizeScrollGesture', {
            x,
            y,
            yDistance: sign * distance,
            speed: distance,
            gestureSourceType: 'mouse',
            preventFling: true,
          });
          await sleep(140);
        }
      }
      return p.evaluate(() => {
        window.track = false;
        return { ...state, check: check() };
      });
    };
    const warm = await move('step', true);
    await sleep(450);
    const summary = await box.evaluate((el) => {
      const c = document.querySelector('#xeg-toolbar-counter'),
        bar = c.nextElementSibling,
        fill = bar.firstElementChild;
      return {
        duration: getComputedStyle(fill).transitionDuration,
        property: getComputedStyle(fill).transitionProperty,
        hidden: getComputedStyle(c.closest('[data-gallery-element=toolbar]').parentElement)
          .visibility,
        overflow: el.scrollHeight,
        will: getComputedStyle(el).willChange,
        loaded: el.querySelectorAll('[data-media-loaded=true]').length,
      };
    });
    for (const row of warm.rows) {
      assert.equal(row.check.selected, row.check.expected);
      assert.equal(row.check.selected + 1, row.check.counter);
    }
    const tr = await ctx.browser().newBrowserCDPSession();
    const collect = async (kind) => {
      const trace = [];
      const onData = (e) => trace.push(...e.value);
      tr.on('Tracing.dataCollected', onData);
      const done = new Promise((r) => tr.once('Tracing.tracingComplete', r));
      await tr.send('Tracing.start', {
        categories:
          'cc,benchmark,viz,input,devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing',
        transferMode: 'ReportEvents',
      });
      const input = await move(kind);
      await sleep(120);
      await tr.send('Tracing.end');
      await done;
      tr.off('Tracing.dataCollected', onData);
      const names = new Set([
        'ScrollLayer',
        'EventDispatch',
        'Commit',
        'ActivateLayerTree',
        'DrawFrame',
        'PipelineReporter',
        'EventLatency',
        'Display::FrameDisplayed',
        'SubmitCompositorFrameToPresentationCompositorFrame',
        'ScrollJankV4',
      ]);
      const relevant = trace
        .filter((e) => names.has(e.name))
        .map((e) => {
          const a = e.args;
          const args =
            e.name === 'PipelineReporter' && a.frame_reporter
              ? {
                  frame_reporter: {
                    frame_sequence: a.frame_reporter.frame_sequence,
                    layer_tree_host_id: a.frame_reporter.layer_tree_host_id,
                    state: a.frame_reporter.state,
                  },
                }
              : e.name === 'EventDispatch'
                ? { data: { type: a.data?.type } }
                : e.name === 'EventLatency' && a.event_latency
                  ? {
                      event_latency: {
                        event_type: a.event_latency.event_type,
                        display_trace_id:
                          a.event_latency.display_trace_id === undefined ? undefined : true,
                        arrival: a.event_latency.scroll_begin_arrival_us,
                      },
                    }
                  : e.name === 'ScrollJankV4'
                    ? { reason: a.scroll_jank_v4?.damage_type }
                    : a;
          return { name: e.name, pid: e.pid, tid: e.tid, ts: e.ts, id2: e.id2, ph: e.ph, args };
        });
      return { kind, input, trace: relevant };
    };
    const traces = [];
    for (const kind of ['step', 'step', 'step', 'step', 'settled','settled']) {
      const record = await collect(kind);
      assert(record.input.rows.length === 16);
      traces.push(record);
    }
    const verify = await move('step', true);
    for (const row of verify.rows)
      assert(
        row.check.selected === row.check.expected && row.check.selected + 1 === row.check.counter
      );
    console.log(
      mode,
      shape,
      traces.map((x) => x.trace.length)
    );
    return {
      mode,
      shape,
      setup,
      summary,
      warm,
      verify,
      traces,
      version: ctx.browser().version(),
      digest: digest(fs.readFileSync(ext + '/content.js')),
    };
  } finally {
    await ctx.close();
  }
}
module.exports = run;
