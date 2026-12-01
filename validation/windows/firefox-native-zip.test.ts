// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { readBoundInput } from './firefox-native-zip.ts';

describe('private Firefox native ZIP fixture input', () => {
  let root: string;
  let folder: string;
  const input = Buffer.from('owned fixture bytes');
  const digest = createHash('sha256').update(input).digest('hex');

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'gallery-native-zip-'));
    folder = join(root, 'validation/windows/inputs/native-zip-fixture');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'owned.bin'), input);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('reads exact bytes within the limit', async () => {
    await expect(readBoundInput(root, 'owned.bin', input.length, digest)).resolves.toEqual(input);
  });

  it('refuses excess size and unexpected contents independently', async () => {
    await expect(readBoundInput(root, 'owned.bin', input.length - 1, digest)).rejects.toThrow(
      'not a bounded regular file'
    );
    await expect(readBoundInput(root, 'owned.bin', input.length, '0'.repeat(64))).rejects.toThrow(
      'input digest differs'
    );
  });

  it.skipIf(process.platform === 'win32')(
    'refuses an input path that is a symbolic link',
    async () => {
      await symlink(join(folder, 'owned.bin'), join(folder, 'link.bin'));
      await expect(readBoundInput(root, 'link.bin', input.length, digest)).rejects.toThrow();
    }
  );
});
