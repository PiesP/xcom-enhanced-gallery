// SPDX-License-Identifier: MIT
const run = require('./frame-profile.cjs'),
  fs = require('node:fs'),
  crypto = require('node:crypto'),
  exec = require('node:child_process').execFileSync;
if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.RUNNER_TEMP)
  throw Error('Disposable hosted checkout only');
const [replica, output] = process.argv.slice(2),
  arms = require('./frame-refs.json');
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
const t = 'src/features/gallery/components/vertical-gallery-view/';
(async () => {
  const keys = Object.keys(arms);
  if (replica === '2') keys.reverse();
  if (process.env.INPUT_ORDER === 'second') keys.push(keys.shift());
  for (const mode of keys) {
    const sha = arms[mode];
    exec('git', ['merge-base', '--is-ancestor', sha, 'HEAD']);
    for (const file of [
      t + 'VerticalGalleryView.tsx',
      t + 'hooks/use-vertical-gallery.ts',
      'src/features/gallery/hooks/use-gallery-scroll.ts',
    ]) {
      fs.writeFileSync(file, exec('git', ['show', sha + ':' + file]));
    }
    exec('node_modules/.bin/vp', ['build', '--config', 'vite.extension.cs.config.ts'], {
      stdio: 'inherit',
    });
    for (const shape of replica === '1' ? ['large', 'small'] : ['small', 'large'])
      report.rows.push(await run('dist-extension', mode, shape, false));
  }
  fs.writeFileSync(output, JSON.stringify(report), { flag: 'wx' });
})();
