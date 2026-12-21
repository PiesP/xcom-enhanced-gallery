// SPDX-License-Identifier: MIT
const run = require('./render-profile.cjs'),
  fs = require('node:fs'),
  crypto = require('node:crypto'),
  exec = require('node:child_process').execFileSync;
if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.RUNNER_TEMP)
  throw Error('Disposable hosted checkout only');
const [replica, output] = process.argv.slice(2),
  arms = require('./render-arms.json');
const report = {
  replica,
  arms,
  run: process.env.GITHUB_RUN_ID,
  head: process.env.GITHUB_SHA,
  boot: crypto
    .createHash('sha256')
    .update(fs.readFileSync('/proc/sys/kernel/random/boot_id'))
    .digest('hex'),
  rows: [],
};
const d = 'src/features/gallery/components/vertical-gallery-view/',
  t = 'src/shared/components/ui/Toolbar/';
(async () => {
  const keys = Object.keys(arms);
  if (replica === '2') keys.reverse();
  for (const mode of keys) {
    const sha = arms[mode];
    exec('git', ['merge-base', '--is-ancestor', sha, 'HEAD']);
    for (const file of [
      d + 'VerticalGalleryView.module.css',
      d + 'VerticalGalleryView.tsx',
      d + 'hooks/use-vertical-gallery.ts',
      t + 'ToolbarView.tsx',
      t + 'Toolbar.module.css',
    ]) {
      fs.writeFileSync(file, exec('git', ['show', sha + ':' + file]));
    }
    exec('node_modules/.bin/vp', ['build', '--config', 'vite.extension.cs.config.ts'], {
      stdio: 'inherit',
    });
    for (const shape of replica === '1' ? ['small', 'large'] : ['large', 'small']) {
      const r = await run('dist-extension', mode, shape, false, true);
      console.log(
        mode,
        shape,
        r.setup,
        r.roots,
        r.invalidation,
        r.forced,
        r.samples.map((x) => x.diff.LayoutCount)
      );
      report.rows.push(r);
    }
  }
  fs.writeFileSync(output, JSON.stringify(report), { flag: 'wx' });
})();
