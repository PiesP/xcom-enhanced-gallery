// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import type { BrowserContext } from '@playwright/test';
import { readChromeWorkerPath } from '../../tooling/vite/utils/chrome-worker.ts';

const installedWorkers = new WeakMap<BrowserContext, { extensionId: string; scriptPath: string }>();

export function bindInstalledChromeWorker(
  context: BrowserContext,
  extensionId: string,
  extensionDirectory: string,
  allowLegacy = false
): string {
  const previous = installedWorkers.get(context);
  assert(
    !previous || previous.extensionId === extensionId,
    'Cannot change the installed Gallery extension identity'
  );
  const scriptPath = readChromeWorkerPath(extensionDirectory, allowLegacy);
  installedWorkers.set(context, { extensionId, scriptPath });
  return scriptPath;
}

export function installedChromeWorkerUrl(context: BrowserContext, extensionId: string): string {
  const installed = installedWorkers.get(context);
  assert(
    installed?.extensionId === extensionId,
    'Gallery worker was not bound to this installation'
  );
  return `chrome-extension://${extensionId}/${installed.scriptPath}`;
}

export function installedChromeWorker(context: BrowserContext, extensionId: string) {
  const url = installedChromeWorkerUrl(context, extensionId);
  const workers = context.serviceWorkers().filter((worker) => worker.url() === url);
  assert(workers.length <= 1, 'Installed Gallery worker identity is ambiguous');
  return workers[0];
}
