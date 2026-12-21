// SPDX-License-Identifier: MIT
if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.RUNNER_TEMP)
  throw Error('Disposable hosted checkout only');
const { chromium } = require(process.cwd() + '/node_modules/playwright'),
  fs = require('node:fs'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const path = require('node:path'),
  exec = require('node:child_process').execFileSync;
const [replica, output] = process.argv.slice(2);
const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
const references = JSON.parse(fs.readFileSync('validation/performance/arms.json'));
const report = {
  replica,
  head: exec('git', ['rev-parse', 'HEAD']).toString().trim(),
  boot: hash(fs.readFileSync('/proc/sys/kernel/random/boot_id')),
  run: process.env.GITHUB_RUN_ID,
  arms: [],
};
const ext = process.cwd() + '/dist-extension';
const url = 'https://x.com/testuser/status/1234567890123456789',
  data = fs.readFileSync('test/e2e/fixtures/native-original.jpg');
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
(async () => {
  const arms = Object.keys(references);
  for (const arm of replica === '1' ? arms : arms.reverse()) {
    const sha = references[arm];
    for (const file of ['focus-coordinator.ts', 'focus-candidate-selection.ts']) {
      const p = 'src/features/gallery/logic/' + file;
      let content = exec('git', ['show', sha + ':' + p]).toString();
      if (arm === 'rust' && file === 'focus-candidate-selection.ts')
        content = content.replace(
          'atob(__FOCUS_BYTES__)',
          "atob('" + fs.readFileSync('validation/performance/rank.wasm').toString('base64') + "')"
        );
      fs.writeFileSync(p, content);
    }
    exec('node_modules/.bin/vp', ['build', '--config', 'vite.extension.cs.config.ts'], {
      stdio: 'inherit',
    });
    const digest = hash(fs.readFileSync(ext + '/content.js'));
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [
        '--disable-extensions-except=' + ext,
        '--load-extension=' + ext,
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    });
    try {
      await ctx.route('**/*', (r) => {
        let u = new URL(r.request().url());
        if (u.href === url) return r.fulfill({ contentType: 'text/html', body: fixture });
        if (u.hostname === 'pbs.twimg.com')
          return r.fulfill({ contentType: 'image/jpeg', body: data });
        return r.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(6000);
      const cd = await ctx.newCDPSession(p);
      await cd.send('Profiler.enable');
      await cd.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
      await p.goto(url);
      await p.locator('html[data-xeg-gallery-ready=true]').waitFor({ state: 'attached' });
      await p.locator('[data-testid=tweetPhoto] img').first().click();
      const box = p.locator('[data-gallery-element=items]');
      await box.waitFor();
      await p.waitForTimeout(600);
      await p.addScriptTag({
        content: 'window.oracle=' + fs.readFileSync(__dirname + '/oracle.txt', 'utf8'),
      });
      const setup = await box.evaluate((el) => {
        window.ports = [];
        let last = 0;
        let tick = 0;
        window.frames = [];
        const measure = (t) => {
          if (tick) window.frames.push(t - tick);
          tick = t;
          requestAnimationFrame(measure);
        };
        requestAnimationFrame(measure);
        el.addEventListener('scroll', () => last++);
        el.addEventListener('scrollend', () => {
          const end = performance.now();
          const events = last;
          last = 0;
          requestAnimationFrame(() => {
            const first = performance.now() - end;
            requestAnimationFrame(() => {
              const next = performance.now() - end;
              const v = el.getBoundingClientRect();
              const items = Array.from(el.querySelectorAll('[data-gallery-element=item]'), (x) => {
                const r = x.getBoundingClientRect();
                return { index: +x.dataset.index, top: r.top, height: r.height };
              });
              const active = +el.querySelector('[data-media-active=true]').dataset.index;
              const focus = el.querySelector('[data-media-focused=true]');
              const selected = focus ? +focus.dataset.index : null;
              const expected = oracle(v, items, active).index;
              window.ports.push({
                first,
                next,
                events,
                active,
                selected,
                expected,
                scrollTop: el.scrollTop,
              });
            });
          });
        });
        return [el.childElementCount, el.scrollHeight, el.clientHeight];
      });
      console.log('setup', setup);
      const pos = await box.boundingBox();
      await p.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
      for (let round = 0; round < 4; round++)
        for (const delta of [80, 130, 175, 130, -130, -175, -130, -80]) {
          const before = await p.evaluate(() => ports.length);
          await p.mouse.wheel(0, delta);
          await p.waitForFunction((n) => ports.length > n, before, { timeout: 3500 });
        }
      const rows = await p.evaluate(() => ports);
      const funcs = (await cd.send('Profiler.takePreciseCoverage')).result
        .filter((x) => x.url.endsWith('/content.js'))
        .flatMap((x) =>
          x.functions
            .filter((f) =>
              /selectBestFocusCandidate|collectItemRects|updateFocus|isFullyVisibleFocusItem/.test(
                f.functionName
              )
            )
            .map((f) => [f.functionName, f.ranges[0].count])
        );
      console.log('coverage', funcs);
      const frames = await p.evaluate(() => window.frames);
      report.arms.push({ arm, sha, digest, setup, rows, funcs, frames });
      console.log(arm, rows.length, digest);
      assert.equal(rows.length, 32);
      assert.equal(setup[0], 20);
      assert(rows.every((x) => x.selected === x.expected));
    } finally {
      await ctx.close();
    }
  }
  fs.writeFileSync(output, JSON.stringify(report));
})();
