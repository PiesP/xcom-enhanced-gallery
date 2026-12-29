// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { build } from 'vite';

export const hash = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
const readGit = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
export const git = (...args: string[]) => readGit(...args).trim();

const writer = 'src/shared/external/zip/streaming-zip-writer.ts';
const focus = 'src/features/gallery/logic/focus-coordinator.ts';
const ranker = 'src/features/gallery/logic/focus-candidate-selection.ts';
const theme = 'src/shared/services/theme-service.ts';
const records = 'src/shared/external/zip/stored-zip-records.ts';

// Compile the selected modules in the same dependency environment. Never
// execute build configuration or package lifecycle scripts from another ref.
export async function bundle(sha: string, target: 'zip' | 'scroll' | 'theme') {
  assert(/^[0-9a-f]{40}$/.test(sha), 'Expected a full commit SHA');
  git('merge-base', '--is-ancestor', sha, 'HEAD');
  const entry = { zip: writer, scroll: focus, theme }[target];
  const paths =
    target === 'theme'
      ? [
          theme,
          'src/shared/dom/theme.ts',
          'src/shared/container/settings-registry.ts',
          'src/shared/services/event-manager.ts',
          'src/shared/services/singleton-base.ts',
          'src/shared/utils/id.ts',
          'src/shared/logging/logger.ts',
          'src/constants/setting-options.ts',
        ]
      : target === 'zip'
        ? [writer, records]
        : [focus, ranker, 'src/constants/media.ts', 'src/constants/performance.ts'];
  const loaded = new Map<string, string>();
  const wasmPath = 'src/shared/external/zip/crc32.wasm';
  let wasm = '';
  if (target === 'zip' && git('ls-tree', '--name-only', sha, '--', wasmPath)) {
    const bytes = execFileSync('git', ['show', sha + ':' + wasmPath]);
    loaded.set(wasmPath, hash(bytes));
    wasm = bytes.toString('base64');
  }
  const result = await build({
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { __DEV__: 'false', __CRC32_WASM__: JSON.stringify(wasm) },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@features': resolve('src/features'),
        '@constants': resolve('src/constants'),
      },
    },
    plugins: [
      {
        name: 'gallery-measurement-source',
        enforce: 'pre',
        load(id) {
          const source = paths.find((path) => resolve(path) === id);
          if (!source) {
            assert(!id.startsWith(resolve('src') + '/'), 'Unpinned application dependency: ' + id);
            return null;
          }
          const code = readGit('show', sha + ':' + source);
          loaded.set(source, hash(code));
          // Expose the actual internal checksum loop only in this test bundle.
          return source === writer ? code + '\nexport {calculateCRC32};' : code;
        },
      },
    ],
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: resolve(entry), formats: ['iife'], name: 'GallerySubject' },
    },
  });
  assert(
    loaded.has(entry) && (target !== 'scroll' || loaded.has(ranker)),
    'Missing historical subject'
  );
  const [artifact] = Array.isArray(result) ? result : [result];
  assert(artifact && 'output' in artifact && artifact.output.length === 1);
  const chunk = artifact.output[0];
  assert(chunk?.type === 'chunk');
  return { code: chunk.code, sha256: hash(chunk.code), sources: Object.fromEntries(loaded) };
}
