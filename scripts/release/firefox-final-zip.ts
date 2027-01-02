import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  inspectBackgroundScript,
  inspectNativeTemplates,
} from '../check/firefox-native-templates.ts';
import { inspectStaticTemplate } from '../check/firefox-static-template.ts';
import {
  assessLinterResult,
  FINAL_FIREFOX_ZIP,
  LINTER_VERSION,
  STATIC_TEMPLATE_DISPOSITIONS,
  type LinterResult,
} from './firefox-validation-report.ts';

function zipMember(zip: string, member: string): string {
  const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
  if (entries.filter((entry) => entry === member).length !== 1) {
    throw new Error(`Firefox ZIP must contain exactly one ${member}`);
  }
  return execFileSync('unzip', ['-p', zip, member], { encoding: 'utf8', maxBuffer: 20_000_000 });
}

export function validateFinalFirefoxZip(
  zipPath: string,
  sourceSha: string,
  version: string,
  evidenceDir: string,
  linterPath = resolve(
    import.meta.dirname,
    '../../tooling/firefox-release/node_modules/.bin/addons-linter'
  )
): void {
  if (!/^[0-9a-f]{40}$/.test(sourceSha) || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Final Firefox validation requires a source SHA and extension version');
  }
  mkdirSync(evidenceDir, { recursive: true });
  const zipSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
  const manifest = JSON.parse(zipMember(zipPath, 'manifest.json')) as { version?: string };
  if (manifest.version !== version) {
    throw new Error('Firefox ZIP manifest version mismatch');
  }
  const content = zipMember(zipPath, 'content.js');
  const native = inspectNativeTemplates(content);
  if (native) {
    const nativeManifest = manifest as {
      manifest_version?: number;
      background?: { scripts?: string[]; type?: string };
      content_scripts?: { js?: string[] }[];
    };
    const manifestFields = new Set([
      'manifest_version',
      'name',
      'version',
      'description',
      'browser_specific_settings',
      'permissions',
      'host_permissions',
      'background',
      'content_scripts',
      'content_security_policy',
      'icons',
    ]);
    if (
      Object.keys(manifest).some((key) => !manifestFields.has(key)) ||
      nativeManifest.manifest_version !== 3 ||
      nativeManifest.background?.type !== 'module' ||
      Object.keys(nativeManifest.background).some((key) => !['type', 'scripts'].includes(key)) ||
      JSON.stringify(nativeManifest.background.scripts) !== '["background.js"]' ||
      nativeManifest.content_scripts?.length !== 1 ||
      JSON.stringify(nativeManifest.content_scripts[0]?.js) !== '["content.js"]'
    ) {
      throw new Error('Unreviewed Firefox manifest entrypoint');
    }
    const scripts = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .filter((entry) => /\.(?:[cm]?js|html?)$/i.test(entry))
      .sort();
    if (JSON.stringify(scripts) !== JSON.stringify(['background.js', 'content.js'])) {
      throw new Error('Unreviewed executable member in the native Firefox ZIP');
    }
    inspectBackgroundScript(zipMember(zipPath, 'background.js'));
  }
  const staticTemplate = native ? null : inspectStaticTemplate(content);
  const root = resolve(import.meta.dirname, '../..');
  const commandZip = zipPath === resolve(root, FINAL_FIREFOX_ZIP) ? FINAL_FIREFOX_ZIP : zipPath;
  const linterVersion = spawnSync(linterPath, ['--version'], { encoding: 'utf8' });
  if (linterVersion.status !== 0 || linterVersion.stdout.trim() !== LINTER_VERSION) {
    throw new Error('Pinned addons-linter version is unavailable or changed');
  }
  const command = ['addons-linter', '--output', 'json', commandZip];
  const run = spawnSync(linterPath, ['--output', 'json', commandZip], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 20_000_000,
  });
  writeFileSync(join(evidenceDir, 'addons-linter.json'), run.stdout ?? '');
  if (run.status !== 0) {
    throw new Error(`addons-linter failed: ${run.stderr || run.status}`);
  }
  const result = JSON.parse(run.stdout) as LinterResult;
  assessLinterResult(result, version, staticTemplate);
  const afterLinterSha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
  if (afterLinterSha256 !== zipSha256) {
    throw new Error('Final Firefox ZIP bytes changed during validation');
  }
  const report = {
    schemaVersion: 1,
    accepted: true,
    sourceSha,
    extensionVersion: version,
    zip: { path: commandZip, sha256: zipSha256 },
    contentSha256: createHash('sha256').update(content).digest('hex'),
    linter: { version: LINTER_VERSION, command, result },
    disposition: native
      ? {
          code: 'NATIVE_STATIC_TEMPLATES',
          file: 'content.js',
          directCalls: native.calls,
          corpus: native.corpus,
        }
      : staticTemplate && {
          code: 'UNSAFE_VAR_ASSIGNMENT',
          file: 'content.js',
          ...STATIC_TEMPLATE_DISPOSITIONS[staticTemplate.assignment],
          line: staticTemplate.line,
          column: staticTemplate.column,
          directCalls: staticTemplate.calls,
        },
  };
  writeFileSync(
    join(evidenceDir, 'firefox-final-zip.json'),
    `${JSON.stringify(report, null, 2)}\n`
  );
}

if (import.meta.main) {
  // Exercise the patched HTML selector graph before using the linter on the ZIP.
  const requireFromRelease = createRequire(
    new URL('../../tooling/firefox-release/package.json', import.meta.url)
  );
  const requireFromLinter = createRequire(requireFromRelease.resolve('addons-linter/package.json'));
  const { load } = requireFromLinter('cheerio') as {
    load(html: string): (selector: string) => { attr(name: string): string | undefined };
  };
  if (
    load('<main><script src="entry.js"></script></main>')('main script[src]').attr('src') !==
    'entry.js'
  ) {
    throw new Error('Firefox linter HTML selector check failed');
  }
  const root = resolve(import.meta.dirname, '../..');
  const zip = process.argv[2] ?? FINAL_FIREFOX_ZIP;
  validateFinalFirefoxZip(
    resolve(root, zip),
    process.env.RELEASE_SHA ?? '',
    process.env.RELEASE_VERSION ?? '',
    resolve(root, process.argv[3] ?? 'release-bundle/validation')
  );
}
