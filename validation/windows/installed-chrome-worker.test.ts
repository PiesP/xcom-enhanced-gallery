// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from '@playwright/test';
import { expect, it } from 'vitest';
import { bindInstalledChromeWorker, installedChromeWorker } from './installed-chrome-worker.ts';

it('binds the current artifact and ignores a previous Gallery worker on the same ID', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xeg-installed-worker-'));
  const extensionId = 'a'.repeat(32);
  const foreignId = 'b'.repeat(32);
  const source = 'export {};';
  const hashedPath = `background-${createHash('sha256').update(source).digest('hex')}.js`;
  const worker = (id: string, fileName: string) => ({
    url: () => `chrome-extension://${id}/${fileName}`,
  });
  const previous = worker(extensionId, 'background.js');
  const current = worker(extensionId, hashedPath);
  const activeWorkers = [previous, worker(foreignId, hashedPath)];
  const context = { serviceWorkers: () => activeWorkers } as unknown as BrowserContext;
  function artifact(name: string, fileName: string) {
    const path = join(directory, name);
    mkdirSync(path);
    writeFileSync(join(path, fileName), source);
    writeFileSync(
      join(path, 'manifest.json'),
      JSON.stringify({ background: { type: 'module', service_worker: fileName } })
    );
    return path;
  }
  try {
    const previousDirectory = artifact('previous', 'background.js');
    const candidateDirectory = artifact('candidate', hashedPath);
    expect(() => bindInstalledChromeWorker(context, extensionId, previousDirectory)).toThrow(
      'Invalid Chrome worker path'
    );
    bindInstalledChromeWorker(context, extensionId, previousDirectory, true);
    expect(installedChromeWorker(context, extensionId)).toBe(previous);
    expect(() => bindInstalledChromeWorker(context, foreignId, candidateDirectory)).toThrow(
      'Cannot change the installed Gallery extension identity'
    );
    bindInstalledChromeWorker(context, extensionId, candidateDirectory);
    expect(installedChromeWorker(context, extensionId)).toBeUndefined();
    activeWorkers.push(current);
    expect(installedChromeWorker(context, extensionId)).toBe(current);
    // The live pass loads the same ID in a new context after closing the fixture.
    const live = { serviceWorkers: () => [current] } as unknown as BrowserContext;
    expect(() => installedChromeWorker(live, extensionId)).toThrow('not bound');
    bindInstalledChromeWorker(live, extensionId, candidateDirectory);
    expect(installedChromeWorker(live, extensionId)).toBe(current);
    activeWorkers.push(worker(extensionId, hashedPath));
    expect(() => installedChromeWorker(context, extensionId)).toThrow('identity is ambiguous');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('copies worker binding modules and their file reader into the installation bundle', () => {
  const profile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
  expect(profile.installation.assets).toEqual(
    expect.arrayContaining([
      'validation/windows/installed-chrome-worker.ts',
      'tooling/vite/utils/chrome-worker.ts',
      'tooling/vite/utils/read-regular-file.ts',
    ])
  );
});
