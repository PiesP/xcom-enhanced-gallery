import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { DISTRIBUTION_NOTICE_PATHS } from '../../../tooling/vite/utils/distribution-licenses.ts';
import nodeTestConfig from '../../../tooling/vitest.node.config.ts';

const sourceRoot = resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
const scripts = [
  'scripts/build/clean.ts',
  'scripts/check/extension-build.ts',
  'scripts/check/firefox-manifest.ts',
  'scripts/release/package-extension.ts',
  'scripts/release/prepare.ts',
  'scripts/release/footprint.ts',
  'scripts/release/build-all.ts',
  'scripts/release/artifact-preflight.ts',
  'scripts/release/version.ts',
  'tooling/vite/utils/chrome-worker.ts',
  'tooling/vite/utils/read-regular-file.ts',
  'tooling/vite/utils/distribution-licenses.ts',
  'tooling/vite/utils/extension-icons.ts',
  'tooling/vite/utils/userscript.ts',
  'tooling/vite/browser-support.ts',
] as const;

function releaseHeader(version = '2.3.3', development = false): string {
  const name = `X.com Enhanced Gallery${development ? ' (Dev)' : ''}`;
  const file = development ? 'xcom-enhanced-gallery.dev.user.js' : 'xcom-enhanced-gallery.user.js';
  return [
    '// ==UserScript==',
    `// @name ${name}`,
    '// @namespace https://github.com/PiesP/xcom-enhanced-gallery',
    `// @version ${version}`,
    `// @downloadURL https://github.com/PiesP/xcom-enhanced-gallery/releases/${development ? `download/v${version}` : 'latest/download'}/${file}`,
    '// @updateURL https://github.com/PiesP/xcom-enhanced-gallery/releases/latest/download/xcom-enhanced-gallery.meta.js',
    '// ==/UserScript==',
  ].join('\n');
}

function firefoxManifest(version = '2.3.3'): string {
  return JSON.stringify({
    version,
    browser_specific_settings: {
      gecko: {
        id: 'xcom-enhanced-gallery@piesp.dev',
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['authenticationInfo', 'browsingActivity', 'websiteContent'],
        },
      },
      gecko_android: { strict_min_version: '142.0' },
    },
    icons: { 128: 'icons/icon-128x128.png' },
  });
}

const workerName = `background-${createHash('sha256').update('background').digest('hex')}.js`;
const chromeManifest = JSON.stringify({
  version: '2.3.3',
  icons: { 128: 'icons/icon-128x128.png' },
  background: { service_worker: workerName, type: 'module' },
});

function releaseFixture(root: string, workerBytes = 'background'): { bin: string; calls: string } {
  for (const dir of ['dist', 'dist-extension', 'dist-extension-firefox', 'release-bundle']) {
    mkdirSync(join(root, dir));
  }
  writeFileSync(join(root, 'dist/xcom-enhanced-gallery.user.js'), `${releaseHeader()}\nscript`);
  writeFileSync(join(root, 'dist/xcom-enhanced-gallery.meta.js'), `${releaseHeader()}\n`);
  writeFileSync(join(root, 'dist-extension', workerName), workerBytes);
  for (const dir of ['dist-extension', 'dist-extension-firefox']) {
    writeFileSync(
      join(root, dir, 'manifest.json'),
      dir === 'dist-extension-firefox' ? `${firefoxManifest()}\n` : chromeManifest
    );
  }
  writeFileSync(join(root, 'release-bundle/sentinel'), 'old bundle');
  writeFileSync(join(root, 'CHANGELOG.md'), '## [2.3.3]\n\nRelease fixture notes.\n\n## [2.3.2]\n');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  copyFileSync(join(root, 'dist-extension/manifest.json'), join(bin, 'fixture-manifest'));
  copyFileSync(join(root, 'dist-extension', workerName), join(bin, workerName));
  const git = join(bin, 'git');
  writeFileSync(
    git,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FAKE_CALLS"\ncase "$1" in\n  rev-parse) printf '%s\\n' '${'a'.repeat(40)}' ;;\n  -C) if [ "$3" = rev-parse ]; then printf '%s\\n' '${'a'.repeat(40)}'; fi ;;\n  status) if [ "$FAKE_DIRTY" = 1 ]; then printf '%s\\n' '?? untracked-source.ts'; fi ;;\n  ls-files) if [ "$FAKE_DIRTY" = 1 ]; then printf 'untracked-source.ts\\0'; fi ;;\n  tag) printf '%s\\n' 'v2.3.2' ;;\nesac\n`
  );
  chmodSync(git, 0o755);
  const zip = join(bin, 'zip');
  writeFileSync(zip, '#!/bin/sh\nprintf archive > "$3"\nprintf zip >> "$FAKE_ZIP_CALLS"\n');
  chmodSync(zip, 0o755);
  const vp = join(bin, 'vp');
  writeFileSync(
    vp,
    '#!/bin/sh\nif [ "$1" = "exec" ] && [ "$2" = "pnpm" ] && [ "$3" = "--version" ]; then printf "12.15.0\\n"; exit 0; fi\nexit 91\n'
  );
  chmodSync(vp, 0o755);
  mkdirSync(join(root, 'node_modules/vite'), { recursive: true });
  mkdirSync(join(root, 'node_modules/vite-plus'), { recursive: true });
  writeFileSync(join(root, 'node_modules/vite/package.json'), '{"version":"7.0.0"}');
  writeFileSync(join(root, 'node_modules/vite-plus/package.json'), '{"version":"0.1.0"}');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  mkdirSync(join(root, 'reports'), { recursive: true });
  for (const target of [
    'userscript',
    'chrome-background',
    'chrome-content',
    'firefox-background',
    'firefox-content',
  ]) {
    writeFileSync(
      join(root, 'reports', `modules-${target}.json`),
      JSON.stringify({
        target,
        runId: 'fixture-run',
        buildOptions: {
          mode: 'production',
          minify: false,
          sourcemap: false,
          target: 'fixture',
          formats: ['iife'],
        },
        method: 'fixture',
        categories: { application: { modules: 1, renderedBytesEstimate: 10 } },
      })
    );
  }
  const calls = join(root, 'calls');
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      "import { captureBuildInputs, writeBuildFootprint } from './scripts/release/footprint.ts'; writeBuildFootprint(captureBuildInputs(), 'fixture-run');",
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: releaseEnv(root, bin, calls),
    }
  );
  expect(result.status, result.stderr).toBe(0);
  writeFileSync(calls, '');
  return { bin, calls };
}

function releaseEnv(root: string, bin: string, calls: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    FAKE_CALLS: calls,
    FAKE_ZIP_CALLS: join(root, 'zip-calls'),
    RELEASE_VERSION: '2.3.3',
    RELEASE_SHA: 'a'.repeat(40),
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'X64',
    ImageOS: 'ubuntu24',
    ImageVersion: 'fixture',
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'node script boundary '));
  roots.push(root);
  for (const path of scripts) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(sourceRoot, path), target);
  }
  writeFileSync(join(root, 'package.json'), '{"type":"module","version":"2.3.3"}\n');
  const command = (path: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env) =>
    spawnSync(process.execPath, ['--experimental-strip-types', join(root, path), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
  return { root, command };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('Node script import boundary', () => {
  it('runs every native Windows regression file through the full E2E command', () => {
    const packageJson = JSON.parse(readFileSync(join(sourceRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(packageJson.scripts['test:e2e:native']).toBe(
      'vp test run --config tooling/vitest.node.config.ts --project windows-native'
    );
    const nativeFiles = readdirSync(join(sourceRoot, 'validation/windows'), { recursive: true })
      .map((path) => `validation/windows/${path.toString()}`)
      .filter((path) => path.endsWith('.test.ts'))
      .sort();
    expect(nativeFiles).toHaveLength(37);
    expect(nativeFiles).toContain('validation/windows/create-metadata-hidden-vp9-fixture.test.ts');
    expect(nativeFiles).toContain('validation/windows/installed-chrome-worker.test.ts');
    expect(nativeFiles).toContain('validation/windows/public-request-attribution.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-page-attachment-trace.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-photo-collection.test.ts');
    expect(nativeFiles).toContain('validation/windows/firefox-install.test.ts');
    expect(nativeFiles).toContain('validation/windows/firefox-native-proxy.test.ts');
    expect(nativeFiles).toContain('validation/windows/firefox-native-zip.test.ts');
    expect(nativeFiles).toContain('validation/windows/filename-decision-control.test.ts');
    expect(nativeFiles).toContain('validation/windows/filename-correlation.test.ts');
    expect(nativeFiles).toContain('validation/windows/filename-correlation-evidence.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-filename.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-filename-target.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-original-fetch.test.ts');
    expect(nativeFiles).toContain('validation/windows/userscript-live-output.test.ts');
    expect(nativeFiles).toContain('validation/windows/userscript-live.test.ts');
    expect(nativeFiles).toContain('validation/windows/userscript-frame-trace.test.ts');
    expect(nativeFiles).toContain('validation/windows/qualification-policy.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-acceptance.test.ts');
    expect(nativeFiles).toContain('validation/windows/live-diagnostics-close.test.ts');
    expect(nativeFiles).toContain('validation/windows/media-api-reuse-selector.test.ts');
    expect(nativeFiles).toContain('validation/windows/native-modal-host-isolation.test.ts');
    expect(nativeFiles).toContain('validation/windows/source-image-failure-selector.test.ts');
    expect(nativeFiles).toContain('validation/windows/source-image-trace.test.ts');
    expect(nativeFiles).toContain('validation/windows/late-image-layout.test.ts');
    expect(nativeFiles).toContain('validation/windows/native-file-cleanup.test.ts');
    expect(nativeFiles).toContain('validation/windows/video-save-format-api.test.ts');
    expect(nativeFiles).toContain('validation/windows/ux-result-validation.test.ts');
    const projects = nodeTestConfig.test?.projects as Array<{
      test: { name: string; include: string[]; environment?: string; fileParallelism?: boolean };
    }>;
    const nativeProject = projects.find((project) => project.test.name === 'windows-native');
    expect(nativeProject?.test.include).toEqual(['validation/windows/**/*.test.ts']);
    expect(nativeProject?.test.environment).toBe('node');
    expect(nativeProject?.test.fileParallelism).toBe(false);
    expect(packageJson.scripts['test:e2e:all']).toBe('vp run test:e2e:all:steps');
    expect(packageJson.scripts['verify:full']).toBe('vp run verify:full:steps');
  });

  it('loads the live proof consumer from declared installation assets', () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-windows-assets-'));
    roots.push(root);
    const profile = JSON.parse(
      readFileSync(join(sourceRoot, 'validation/windows/profile.json'), 'utf8')
    ) as {
      installation: { assets: string[] };
    };
    for (const asset of profile.installation.assets.filter((path) => /\.(?:ts|mjs)$/u.test(path))) {
      const target = join(root, asset);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(sourceRoot, asset), target);
    }
    const result = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        "await import('./validation/windows/live-page.ts'); await import('./validation/windows/video-save-format-profile.ts'); await import('./validation/windows/firefox-install.ts');",
      ],
      { cwd: root, encoding: 'utf8' }
    );
    expect(result.status, result.stderr).toBe(0);
  });

  it('checks syntax of every bundled Windows module', () => {
    const moduleRoot = join(sourceRoot, 'validation/windows');
    const modules = readdirSync(moduleRoot, { recursive: true })
      .map((path) => path.toString())
      .filter((path) => path.endsWith('.mjs') || path.endsWith('.ts'))
      .sort();
    expect(modules.length).toBeGreaterThan(0);
    for (const module of modules) {
      const path = join(moduleRoot, module);
      const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
      expect(result.status, `${path}: ${result.stderr}`).toBe(0);
    }
  });

  it('imports every direct CLI with invalid argv and release input without deleting, spawning, or writing', () => {
    const { root } = fixture();
    mkdirSync(join(root, 'dist'));
    mkdirSync(join(root, 'release-bundle'));
    writeFileSync(join(root, 'dist/sentinel'), 'preserve');
    writeFileSync(join(root, 'release-bundle/sentinel'), 'preserve');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const name of ['git', 'zip']) {
      const path = join(bin, name);
      writeFileSync(
        path,
        `#!/bin/sh\nprintf called >> ${JSON.stringify(join(root, 'spawned'))}\nexit 91\n`
      );
      // The accidental invocation would still leave an observable marker.
      chmodSync(path, 0o755);
    }
    for (const path of scripts.filter((candidate) => candidate.startsWith('scripts/'))) {
      const target = join(root, path);
      const code = `process.argv[1] = '/definitely/missing/cli.ts'; await import(${JSON.stringify(target)});`;
      const result = spawnSync(
        process.execPath,
        ['--experimental-strip-types', '--input-type=module', '-e', code],
        {
          cwd: root,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            RELEASE_VERSION: 'invalid',
          },
          encoding: 'utf8',
        }
      );
      expect(result.status, `${path}: ${result.stderr}`).toBe(0);
      expect(result.stdout).toBe('');
    }
    expect(readFileSync(join(root, 'dist/sentinel'), 'utf8')).toBe('preserve');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('preserve');
    expect(existsSync(join(root, 'spawned'))).toBe(false);
  });

  it('keeps clean CLI behavior inside the selected working directory', () => {
    const { root, command } = fixture();
    for (const dir of ['dist', 'dist-extension', 'dist-extension-firefox']) {
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, 'sentinel'), 'remove');
    }
    const result = command('scripts/build/clean.ts');
    expect(result.status, result.stderr).toBe(0);
    for (const dir of ['dist', 'dist-extension', 'dist-extension-firefox']) {
      expect(existsSync(join(root, dir))).toBe(false);
    }
  });

  it('accepts a symlinked direct CLI entry', () => {
    const { root, command } = fixture();
    mkdirSync(join(root, 'dist'));
    symlinkSync(join(root, 'scripts/build/clean.ts'), join(root, 'clean-link.ts'));
    const result = command('clean-link.ts');
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(root, 'dist'))).toBe(false);
  });

  it('checks, rejects unknown commands, and syncs versions through the real CLI', () => {
    const { root, command } = fixture();
    mkdirSync(join(root, 'extension'));
    for (const name of ['manifest.json', 'manifest.firefox.json']) {
      writeFileSync(join(root, 'extension', name), '{"version":"2.3.3"}\n');
    }
    expect(command('scripts/release/version.ts', ['check']).status).toBe(0);
    expect(command('scripts/release/version.ts', ['unknown']).status).not.toBe(0);
    writeFileSync(join(root, 'extension/manifest.firefox.json'), '{"version":"2.3.2"}\n');
    expect(command('scripts/release/version.ts', ['check']).status).not.toBe(0);
    expect(command('scripts/release/version.ts', ['sync']).status).toBe(0);
    expect(readFileSync(join(root, 'extension/manifest.firefox.json'), 'utf8')).toContain('2.3.3');
  });

  it('checks extension artifacts and reports missing output through the real CLI', () => {
    const { root, command } = fixture();
    const dist = join(root, 'dist-extension');
    mkdirSync(join(dist, 'icons'), { recursive: true });
    writeFileSync(join(dist, 'content.js'), '(function() {})();\n');
    writeFileSync(join(dist, workerName), 'background');
    writeFileSync(join(dist, 'manifest.json'), chromeManifest);
    writeFileSync(join(dist, 'icons/icon-128x128.png'), 'icon');
    for (const path of DISTRIBUTION_NOTICE_PATHS) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      mkdirSync(dirname(join(dist, path)), { recursive: true });
      copyFileSync(join(sourceRoot, path), join(root, path));
      copyFileSync(join(sourceRoot, path), join(dist, path));
    }
    expect(command('scripts/check/extension-build.ts', ['dist-extension']).status).toBe(0);
    rmSync(join(dist, 'icons/icon-128x128.png'));
    const result = command('scripts/check/extension-build.ts', ['dist-extension']);
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toContain('was not produced');
  });

  it.each(['dist-extension-firefox', './dist-extension-firefox', 'absolute'])(
    'rejects a Firefox build via %s path when its manifest omits consent',
    (directoryArgument) => {
      const { root, command } = fixture();
      const dist = join(root, 'dist-extension-firefox');
      mkdirSync(join(dist, 'icons'), { recursive: true });
      writeFileSync(join(dist, 'content.js'), '(function() {})();\n');
      writeFileSync(join(dist, 'background.js'), 'background');
      writeFileSync(
        join(dist, 'manifest.json'),
        firefoxManifest().replace(
          'data_collection_permissions',
          'missing_data_collection_permissions'
        )
      );
      writeFileSync(join(dist, 'icons/icon-128x128.png'), 'icon');
      for (const path of DISTRIBUTION_NOTICE_PATHS) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        mkdirSync(dirname(join(dist, path)), { recursive: true });
        copyFileSync(join(sourceRoot, path), join(root, path));
        copyFileSync(join(sourceRoot, path), join(dist, path));
      }
      const directory = directoryArgument === 'absolute' ? dist : directoryArgument;
      const result = command('scripts/check/extension-build.ts', [directory]);
      expect(result.status).not.toBe(0);
      expect(result.stderr + result.stdout).toContain('data_collection_permissions');
    }
  );

  it('preserves early release validation without modifying an existing bundle', () => {
    const { root, command } = fixture();
    mkdirSync(join(root, 'release-bundle'));
    writeFileSync(join(root, 'release-bundle/sentinel'), 'preserve');
    const missing = command('scripts/release/prepare.ts', [], {
      ...process.env,
      RELEASE_VERSION: '',
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('RELEASE_VERSION must be');
    const mismatch = command('scripts/release/prepare.ts', [], {
      ...process.env,
      RELEASE_VERSION: '2.3.2',
    });
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toContain('does not match package.json');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('preserve');
  });

  it('prepares release artifacts with the checked-out source and runtime provenance', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Prepared release-bundle/ for v2.3.3 (4 assets)');
    expect(readFileSync(calls, 'utf8')).toContain('rev-parse HEAD');
    expect(readFileSync(calls, 'utf8')).toContain('tag --list v*');
    expect(existsSync(join(root, 'release-bundle/sentinel'))).toBe(false);
    expect(
      readFileSync(join(root, 'release-bundle/deploy/dist/xcom-enhanced-gallery.user.js'), 'utf8')
    ).toBe(`${releaseHeader()}\nscript`);
    expect(readFileSync(join(root, 'zip-calls'), 'utf8')).toBe('zipzip');
    const release = join(root, 'release-bundle/release');
    const footprint = JSON.parse(
      readFileSync(join(root, 'release-bundle/footprint.json'), 'utf8')
    ) as {
      archiveFootprint: { name: string; bytes: number }[];
      unpackedBytes: { userscript: number };
    };
    expect(footprint.archiveFootprint).toHaveLength(2);
    expect(footprint.archiveFootprint[0]?.bytes).toBe(7);
    expect(footprint.unpackedBytes.userscript).toBeGreaterThan(0);
    expect(readFileSync(join(release, 'checksums.txt'), 'utf8').trim().split('\n')).toHaveLength(4);
    expect(existsSync(join(release, 'xcom-enhanced-gallery-chrome.zip'))).toBe(true);
    expect(existsSync(join(release, 'xcom-enhanced-gallery-firefox.zip'))).toBe(true);
    expect(JSON.parse(readFileSync(join(release, 'metadata.json'), 'utf8'))).toMatchObject({
      version: '2.3.3',
      commit: 'a'.repeat(40),
      node_version: process.versions.node,
      runner_os: 'Linux',
      runner_arch: 'X64',
      runner_image: 'ubuntu24',
      runner_image_version: 'fixture',
    });
    const releaseNotes = readFileSync(join(root, 'release-bundle/RELEASE_NOTES.md'), 'utf8');
    expect(releaseNotes).toContain('/compare/v2.3.2...v2.3.3');
    expect(releaseNotes).toContain('/releases/download/v2.3.3/xcom-enhanced-gallery.user.js');
    expect(releaseNotes).toContain('version-pinned `@downloadURL`');
    expect(releaseNotes).toContain('/releases/latest/download/xcom-enhanced-gallery.user.js');
    expect(releaseNotes).toContain('Confirm there is one X.com Enhanced Gallery entry');
  });

  it('rejects a stale Firefox manifest before replacing a prepared release', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    const manifestPath = join(root, 'dist-extension-firefox/manifest.json');
    writeFileSync(manifestPath, firefoxManifest().replace('140.0', '128.0'));
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('strict_min_version');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
    expect(existsSync(join(root, 'zip-calls'))).toBe(false);
  });

  it('rejects direct packaging before replacing either archive when Firefox consent is missing', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    const chromeArchive = join(root, 'dist/extension-chrome-v2.3.3.zip');
    const firefoxArchive = join(root, 'dist/extension-firefox-v2.3.3.zip');
    writeFileSync(chromeArchive, 'existing Chrome archive');
    writeFileSync(firefoxArchive, 'existing Firefox archive');
    writeFileSync(
      join(root, 'dist-extension-firefox/manifest.json'),
      firefoxManifest().replace(
        'data_collection_permissions',
        'missing_data_collection_permissions'
      )
    );
    const result = command(
      'scripts/release/package-extension.ts',
      [],
      releaseEnv(root, bin, calls)
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('data_collection_permissions');
    expect(readFileSync(chromeArchive, 'utf8')).toBe('existing Chrome archive');
    expect(readFileSync(firefoxArchive, 'utf8')).toBe('existing Firefox archive');
    expect(existsSync(join(root, 'zip-calls'))).toBe(false);
  });

  it('does not allow a standalone footprint script to relabel existing outputs', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    rmSync(join(root, 'reports/production-footprint.json'));
    expect(command('scripts/release/footprint.ts', [], releaseEnv(root, bin, calls)).status).toBe(
      0
    );
    expect(existsSync(join(root, 'reports/production-footprint.json'))).toBe(false);
  });

  it('hashes untracked symlink targets and rejects nonregular source entries', () => {
    const { root } = fixture();
    const { bin, calls } = releaseFixture(root);
    writeFileSync(join(root, 'target-one'), 'same bytes');
    writeFileSync(join(root, 'target-two'), 'same bytes');
    const source = join(root, 'untracked-source.ts');
    const capture = () =>
      spawnSync(
        process.execPath,
        [
          '--experimental-strip-types',
          '--input-type=module',
          '-e',
          "import { captureBuildInputs } from './scripts/release/footprint.ts'; console.log(captureBuildInputs().sourceStateSha256);",
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...releaseEnv(root, bin, calls), FAKE_DIRTY: '1' },
        }
      );
    symlinkSync('target-one', source);
    const first = capture();
    expect(first.status, first.stderr).toBe(0);
    rmSync(source);
    symlinkSync('target-two', source);
    const second = capture();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).not.toBe(first.stdout);
    rmSync(source);
    mkdirSync(source);
    const directory = capture();
    expect(directory.status).not.toBe(0);
    expect(directory.stderr).toContain('Unsupported untracked source entry');
  });

  it('builds stable dirty source without claiming clean release provenance', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    writeFileSync(join(root, 'untracked-source.ts'), 'stable untracked source');
    const vp = join(bin, 'vp');
    writeFileSync(
      vp,
      '#!/bin/sh\nif [ "$1" = "exec" ]; then printf "12.15.0\\n"; exit 0; fi\nif [ "$2" = "build:extension:ci" ]; then mkdir dist-extension; cp bin/fixture-manifest dist-extension/manifest.json; cp bin/background-*.js dist-extension/; fi\nfor file in reports/modules-*.json; do sed -i "s/fixture-run/$XCOM_FOOTPRINT_RUN_ID/g" "$file"; done\n'
    );
    chmodSync(vp, 0o755);
    const result = command('scripts/release/build-all.ts', [], {
      ...releaseEnv(root, bin, calls),
      FAKE_DIRTY: '1',
    });
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(
      readFileSync(join(root, 'reports/production-footprint.json'), 'utf8')
    ) as {
      sourceClean: boolean;
      sourceStateSha256: string;
      pnpmVersion: string;
      buildCommand: string;
    };
    expect(report.sourceClean).toBe(false);
    expect(report.sourceStateSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.pnpmVersion).toBe('12.15.0');
    expect(report.buildCommand).toBe('vp run build:all:ci');
    const release = command('scripts/release/prepare.ts', [], {
      ...releaseEnv(root, bin, calls),
      FAKE_DIRTY: '1',
    });
    expect(release.status).not.toBe(0);
    expect(release.stderr).toContain('built from a dirty source');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
  });

  it('removes stale Chrome output before its producing build and excludes it from release artifacts', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    mkdirSync(join(root, 'dist-extension/legacy'));
    writeFileSync(join(root, 'dist-extension/legacy/stale.js'), 'stale Chrome build');
    writeFileSync(join(root, 'dist/xcom-enhanced-gallery.dev.user.js'), 'dev userscript');
    const vp = join(bin, 'vp');
    writeFileSync(
      vp,
      '#!/bin/sh\nif [ "$1" = "exec" ]; then printf "12.15.0\\n"; exit 0; fi\ncase "$2" in\n  build:ci) test -f dist-extension/legacy/stale.js || exit 11 ;;\n  build:extension:ci) test ! -e dist-extension || exit 12; mkdir dist-extension; cp bin/fixture-manifest dist-extension/manifest.json; cp bin/background-*.js dist-extension/; printf fresh > dist-extension/content.js ;;\nesac\nfor file in reports/modules-*.json; do sed -i "s/fixture-run/$XCOM_FOOTPRINT_RUN_ID/g" "$file"; done\n'
    );
    chmodSync(vp, 0o755);
    writeFileSync(join(bin, 'zip'), '#!/bin/sh\nfind . -type f -print | sort > "$3"\n');

    const build = command('scripts/release/build-all.ts', [], releaseEnv(root, bin, calls));
    expect(build.status, build.stderr).toBe(0);
    expect(existsSync(join(root, 'dist-extension/legacy/stale.js'))).toBe(false);
    expect(readFileSync(join(root, 'dist/xcom-enhanced-gallery.dev.user.js'), 'utf8')).toBe(
      'dev userscript'
    );
    const report = JSON.parse(
      readFileSync(join(root, 'reports/production-footprint.json'), 'utf8')
    ) as { files: { chrome: { path: string }[] } };
    expect(report.files.chrome.map((file) => file.path)).toEqual([
      workerName,
      'content.js',
      'manifest.json',
    ]);

    const prepare = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(prepare.status, prepare.stderr).toBe(0);
    const archive = readFileSync(
      join(root, 'release-bundle/release/xcom-enhanced-gallery-chrome.zip'),
      'utf8'
    );
    expect(archive).toContain('./content.js');
    expect(archive).not.toContain('stale.js');
  });

  it('rejects source changes during a producing build even when dirty status is unchanged', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    writeFileSync(join(root, 'untracked-source.ts'), 'before');
    const vp = join(bin, 'vp');
    writeFileSync(
      vp,
      '#!/bin/sh\nif [ "$1" = "exec" ]; then printf "12.15.0\\n"; exit 0; fi\nif [ "$2" = "build:extension:ci" ]; then mkdir dist-extension; printf "{\\"version\\":\\"2.3.3\\"}\\n" > dist-extension/manifest.json; fi\nprintf after > untracked-source.ts\nfor file in reports/modules-*.json; do sed -i "s/fixture-run/$XCOM_FOOTPRINT_RUN_ID/g" "$file"; done\n'
    );
    chmodSync(vp, 0o755);
    const result = command('scripts/release/build-all.ts', [], {
      ...releaseEnv(root, bin, calls),
      FAKE_DIRTY: '1',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('inputs changed during target builds');
    expect(existsSync(join(root, 'reports/production-footprint.json'))).toBe(false);
  });

  it('preserves and deactivates an older receipt if a new producing build fails', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    const original = readFileSync(join(root, 'reports/production-footprint.json'));
    const vp = join(bin, 'vp');
    writeFileSync(
      vp,
      '#!/bin/sh\nif [ "$1" = "exec" ]; then printf "12.15.0\\n"; exit 0; fi\nexit 17\n'
    );
    chmodSync(vp, 0o755);
    const result = command('scripts/release/build-all.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('check:versions did not complete successfully');
    expect(existsSync(join(root, 'reports/production-footprint.json'))).toBe(false);
    const prior = readdirSync(join(root, 'reports')).find((name) =>
      name.startsWith('production-footprint-before-')
    );
    expect(prior).toBeDefined();
    expect(readFileSync(join(root, 'reports', prior!))).toEqual(original);
    expect(
      command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls)).stderr
    ).toContain('Production footprint is missing');
  });

  it('deactivates an older receipt when a producing build is interrupted', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    const original = readFileSync(join(root, 'reports/production-footprint.json'));
    const vp = join(bin, 'vp');
    writeFileSync(
      vp,
      '#!/bin/sh\nif [ "$1" = "exec" ]; then printf "12.15.0\\n"; exit 0; fi\nkill -TERM $$\n'
    );
    chmodSync(vp, 0o755);

    const result = command('scripts/release/build-all.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('SIGTERM');
    expect(existsSync(join(root, 'reports/production-footprint.json'))).toBe(false);
    const prior = readdirSync(join(root, 'reports')).find((name) =>
      name.startsWith('production-footprint-before-')
    );
    expect(prior).toBeDefined();
    expect(readFileSync(join(root, 'reports', prior!))).toEqual(original);
  });

  it.each([
    ['missing report', (root: string) => rmSync(join(root, 'reports/production-footprint.json'))],
    [
      'changed distribution',
      (root: string) => writeFileSync(join(root, 'dist-extension/content.js'), 'changed content'),
    ],
    [
      'changed lockfile',
      (root: string) => writeFileSync(join(root, 'pnpm-lock.yaml'), 'changed lockfile'),
    ],
    [
      'wrong source',
      (root: string) => {
        const path = join(root, 'reports/production-footprint.json');
        const report = JSON.parse(readFileSync(path, 'utf8')) as { sourceSha: string };
        report.sourceSha = 'b'.repeat(40);
        writeFileSync(path, JSON.stringify(report));
      },
    ],
    [
      'stale module estimate',
      (root: string) => {
        const path = join(root, 'reports/modules-userscript.json');
        const report = JSON.parse(readFileSync(path, 'utf8')) as { runId: string };
        report.runId = 'prior-build';
        writeFileSync(path, JSON.stringify(report));
      },
    ],
  ])('rejects %s before replacing a prepared bundle', (_label, mutate) => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    mutate(root);
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Production footprint|Invalid emitted module estimate/);
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
  });

  it.each([
    [
      'production userscript version',
      'dist/xcom-enhanced-gallery.user.js',
      '2.3.3',
      '2.3.2',
      '@version',
    ],
    [
      'production metadata version',
      'dist/xcom-enhanced-gallery.meta.js',
      '2.3.3',
      '2.3.2',
      '@version',
    ],
    [
      'Chrome extension version',
      'dist-extension/manifest.json',
      '"version":"2.3.3"',
      '"version":"2.3.2"',
      'version',
    ],
    [
      'Firefox extension version',
      'dist-extension-firefox/manifest.json',
      '"version":"2.3.3"',
      '"version":"2.3.2"',
      'version',
    ],
    [
      'development script identity',
      'dist/xcom-enhanced-gallery.user.js',
      'X.com Enhanced Gallery',
      'X.com Enhanced Gallery (Dev)',
      '@name',
    ],
    [
      'development download target',
      'dist/xcom-enhanced-gallery.user.js',
      '/xcom-enhanced-gallery.user.js',
      '/xcom-enhanced-gallery.dev.user.js',
      '@downloadURL',
    ],
    [
      'pinned production download target',
      'dist/xcom-enhanced-gallery.user.js',
      '/releases/latest/download/xcom-enhanced-gallery.user.js',
      '/releases/download/v2.3.3/xcom-enhanced-gallery.user.js',
      '@downloadURL',
    ],
    [
      'pinned metadata download target',
      'dist/xcom-enhanced-gallery.meta.js',
      '/releases/latest/download/xcom-enhanced-gallery.user.js',
      '/releases/download/v2.3.3/xcom-enhanced-gallery.user.js',
      '@downloadURL',
    ],
    [
      'development update target',
      'dist/xcom-enhanced-gallery.meta.js',
      '/xcom-enhanced-gallery.meta.js',
      '/xcom-enhanced-gallery.dev.meta.js',
      '@updateURL',
    ],
    [
      'duplicate version',
      'dist/xcom-enhanced-gallery.meta.js',
      '// @version 2.3.3',
      '// @version 2.3.3\n// @version 2.3.3',
      '@version',
    ],
    [
      'missing version',
      'dist/xcom-enhanced-gallery.meta.js',
      '// @version 2.3.3\n',
      '',
      '@version',
    ],
    [
      'duplicate block',
      'dist/xcom-enhanced-gallery.meta.js',
      '// ==/UserScript==',
      '// ==/UserScript==\n// ==UserScript==\n// ==/UserScript==',
      'metadata block',
    ],
    [
      'missing block',
      'dist/xcom-enhanced-gallery.meta.js',
      '// ==UserScript==',
      '// ==OtherScript==',
      'metadata block',
    ],
    [
      'invalid version',
      'dist/xcom-enhanced-gallery.meta.js',
      '// @version 2.3.3',
      '// @version 2.3.3-dev.test',
      'invalid @version',
    ],
    [
      'invalid Chrome manifest',
      'dist-extension/manifest.json',
      chromeManifest,
      '{',
      'Could not read extension manifest',
    ],
  ])(
    'rejects %s before replacing a bundle or invoking ZIP',
    (_name, artifact, before, after, diagnostic) => {
      const { root, command } = fixture();
      const { bin, calls } = releaseFixture(root);
      const path = join(root, artifact);
      const original = readFileSync(path, 'utf8');
      const altered = original.replace(before, after);
      expect(altered).not.toBe(original);
      writeFileSync(path, altered);
      const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(artifact);
      expect(result.stderr).toContain(diagnostic);
      expect(readFileSync(path, 'utf8')).toBe(altered);
      expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
      expect(existsSync(join(root, 'zip-calls'))).toBe(false);
    }
  );

  it('checks the changelog before replacing an existing bundle', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    writeFileSync(join(root, 'CHANGELOG.md'), '## [2.3.2]\n\nOlder release.\n');
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('CHANGELOG.md has no entry for version 2.3.3');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
    expect(existsSync(join(root, 'zip-calls'))).toBe(false);
  });

  it('rejects a development-only dist with no production metadata', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root);
    rmSync(join(root, 'dist/xcom-enhanced-gallery.meta.js'));
    writeFileSync(
      join(root, 'dist/xcom-enhanced-gallery.dev.user.js'),
      releaseHeader('2.3.3', true)
    );
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('dist/xcom-enhanced-gallery.meta.js');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
    expect(existsSync(join(root, 'zip-calls'))).toBe(false);
  });

  it.each(['changed', 'extra', 'legacy', 'missing', 'traversal'])(
    'rejects %s Chrome worker before replacing an existing ZIP',
    (fault) => {
      const { root, command } = fixture();
      const { bin, calls } = releaseFixture(root);
      const dir = join(root, 'dist-extension');
      const original = join(dir, workerName);
      const zip = join(root, 'dist/extension-chrome-v2.3.3.zip');
      writeFileSync(zip, 'previous archive');
      if (fault === 'changed') {
        writeFileSync(original, 'other');
      }
      if (fault === 'extra') {
        writeFileSync(join(dir, `background-${'a'.repeat(64)}.js`), 'old');
      }
      if (fault === 'missing') {
        rmSync(original);
      }
      if (fault === 'legacy') {
        writeFileSync(join(dir, 'background.js'), 'old');
      }
      if (fault === 'traversal') {
        writeFileSync(
          join(dir, 'manifest.json'),
          chromeManifest.replace(workerName, '../' + workerName)
        );
      }
      const result = command(
        'scripts/release/package-extension.ts',
        [],
        releaseEnv(root, bin, calls)
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Chrome worker');
      expect(readFileSync(zip, 'utf8')).toBe('previous archive');
      expect(existsSync(join(root, 'zip-calls'))).toBe(false);
    }
  );

  it('rejects a recorded worker with a mismatched name before clearing a release bundle', () => {
    const { root, command } = fixture();
    const { bin, calls } = releaseFixture(root, 'different worker bytes');
    const result = command('scripts/release/prepare.ts', [], releaseEnv(root, bin, calls));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Chrome worker digest mismatch');
    expect(readFileSync(join(root, 'release-bundle/sentinel'), 'utf8')).toBe('old bundle');
    expect(existsSync(join(root, 'zip-calls'))).toBe(false);
  });

  it('preserves the package CLI missing-build diagnostic', () => {
    const { command } = fixture();
    const result = command('scripts/release/package-extension.ts');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('dist-extension does not exist. Run build first.');
  });
});
