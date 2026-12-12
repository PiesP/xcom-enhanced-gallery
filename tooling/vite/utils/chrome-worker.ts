// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function workerName(bytes: Buffer): string {
  return `background-${createHash('sha256').update(bytes).digest('hex')}.js`;
}

function readManifest(path: string) {
  if (!lstatSync(path).isFile()) {
    throw new Error('Expected a regular Chrome manifest');
  }
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    background?: { service_worker?: unknown; type?: unknown };
  };
  if (
    manifest?.background?.type !== 'module' ||
    typeof manifest.background.service_worker !== 'string'
  ) {
    throw new Error('Expected a Chrome worker module');
  }
  return { manifest, path: manifest.background.service_worker };
}

// Use final emitted bytes. An unpacked restart can serve a new script while
// still executing the previous registration at an unchanged script URL.
export function emitChromeWorker(directory: string, template: string): void {
  const { manifest, path } = readManifest(template);
  if (path !== 'background.js') {
    throw new Error('Unexpected Chrome worker template');
  }
  const source = join(directory, path);
  const name = workerName(readFileSync(source));
  renameSync(source, join(directory, name));
  const output = { ...manifest, background: { ...manifest.background, service_worker: name } };
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(output, null, 2) + '\n');
}

/** Only previously admitted historical artifacts may use the fixed name. */
export function readChromeWorkerPath(directory: string, allowLegacy = false): string {
  const { path } = readManifest(join(directory, 'manifest.json'));
  const legacy = allowLegacy && path === 'background.js';
  if (!legacy && !/^background-[0-9a-f]{64}\.js$/u.test(path)) {
    throw new Error('Invalid Chrome worker path');
  }
  const workers = readdirSync(directory, { withFileTypes: true }).filter((entry) =>
    /^background(?:-.*)?\.js$/iu.test(entry.name)
  );
  if (workers.length !== 1 || workers[0]?.name !== path || !workers[0].isFile()) {
    throw new Error('Missing or ambiguous Chrome worker');
  }
  const bytes = readFileSync(join(directory, path));
  if (bytes.length === 0 || (!legacy && workerName(bytes) !== path)) {
    throw new Error('Chrome worker digest mismatch');
  }
  return path;
}
