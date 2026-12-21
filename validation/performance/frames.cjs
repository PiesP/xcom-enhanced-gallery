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
const t = 'src/shared/components/ui/Toolbar/';
(async () => {
  const keys = Object.keys(arms);
  if (replica === '2') keys.reverse();
  for (const mode of keys) {
    const sha = arms[mode];
    exec('git', ['merge-base', '--is-ancestor', sha, 'HEAD']);
    for (const file of [
      'src/features/gallery/components/vertical-gallery-view/VerticalGalleryView.module.css',
      t + 'ToolbarView.tsx',
      t + 'Toolbar.module.css',
    ]) {
      fs.writeFileSync(file, exec('git', ['show', sha + ':' + file]));
    }
    if (mode === 'still' || mode === 'oldStill')
      fs.appendFileSync(
        t + 'Toolbar.module.css',
        '\n.progressFill:dir(ltr), .progressFill:dir(rtl){transition:none}\n'
      );
    exec('node_modules/.bin/vp', ['build', '--config', 'vite.extension.cs.config.ts'], {
      stdio: 'inherit',
    });
    report.rows.push(await run('dist-extension', mode, 'large', false));
  }
  fs.writeFileSync(output, JSON.stringify(report), { flag: 'wx' });
})();
