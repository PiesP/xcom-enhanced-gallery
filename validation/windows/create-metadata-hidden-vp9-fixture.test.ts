// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';

const script = fileURLToPath(new URL('./create-metadata-hidden-vp9-fixture.ts', import.meta.url));
const retained = readFileSync(
  new URL('../../test/e2e/fixtures/installed-metadata-readiness.mp4', import.meta.url)
);
const sourceHash = '5c2d73ce56a49e7ce51ce9edbbc780e3fe35daa3e00bbe5d5adeac871cc4b018';
const targetHash = 'd4ac575d4f6ce11458e61f948fab6becd37ae5530afc66db7141dcdde012e8a2';

function baseFixture(): Buffer {
  // Invert the three documented changes to recover the exact FFmpeg source.
  const source = Buffer.concat([retained.subarray(0, 1014), retained.subarray(25_588)]);
  source.writeUInt32BE(8, 1006);
  source.writeUInt32BE(1022, 905);
  source[1022] = 0x82;
  expect(createHash('sha256').update(source).digest('hex')).toBe(sourceHash);
  return source;
}

function withSource(check: (root: string, source: Buffer) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'xeg-vp9-fixture-'));
  try {
    const source = baseFixture();
    writeFileSync(join(root, 'source.mp4'), source);
    check(root, source);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function run(root: string, target = 'target.mp4', receipt = 'receipt.json') {
  return spawnSync(process.execPath, [script, 'source.mp4', target, receipt], {
    cwd: root,
    encoding: 'utf8',
  });
}

test('reproduces the retained VP9 MP4 bytes and the full readiness receipt', () => {
  withSource((root, source) => {
    const result = run(root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, 'source.mp4')).equals(source)).toBe(true);
    expect(readFileSync(join(root, 'target.mp4')).equals(retained)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, 'receipt.json'), 'utf8'))).toEqual({
      command:
        'node validation/windows/create-metadata-hidden-vp9-fixture.ts <source> <target> <receipt>',
      source_sha256: sourceHash,
      source_bytes: 92_715,
      target_sha256: targetHash,
      target_bytes: 117_289,
      source_top_boxes: [
        ['ftyp', 0, 28],
        ['moov', 28, 978],
        ['free', 1006, 8],
        ['mdat', 1014, 91_701],
      ],
      target_top_boxes: [
        ['ftyp', 0, 28],
        ['moov', 28, 978],
        ['free', 1006, 24_582],
        ['mdat', 25_588, 91_701],
      ],
      sample_count: 48,
      first_key_size: 7172,
      first_key_start: 25_596,
      first_key_end_exclusive: 32_768,
      held_prefix_end_exclusive: 32_768,
      padding_added_to_free: 24_574,
      only_payload_change: { sample: 0, byte: 0, old: '82', new: '80', bit: 'show_frame' },
      other_changes: ['free.size', 'stco.chunk_offset', 'free zero padding'],
    });
  });
});

test('rejects truncated and same-length corrupted sources before writing either output', () => {
  withSource((root, source) => {
    const truncated = source.subarray(0, -1);
    const corrupted = Buffer.from(source);
    corrupted[1022] = 0x80;
    for (const [input, diagnostic] of [
      [truncated, 'Unexpected source byte length'],
      [corrupted, 'Unexpected source SHA-256'],
    ] as const) {
      writeFileSync(join(root, 'source.mp4'), input);
      const result = run(root);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(diagnostic);
      expect(readdirSync(root)).toEqual(['source.mp4']);
      expect(readFileSync(join(root, 'source.mp4')).equals(input)).toBe(true);
    }
  });
});

test('rejects aliases of the source or of the other output before writing either output', () => {
  withSource((root, source) => {
    symlinkSync(root, join(root, 'alias'), 'junction');
    for (const [target, receipt] of [
      ['./source.mp4', 'receipt.json'],
      ['target.mp4', './target.mp4'],
      ['target.mp4', 'alias/target.mp4'],
    ] as const) {
      const result = run(root, target, receipt);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('Source, target, and receipt paths must be distinct');
      expect(readdirSync(root).sort()).toEqual(['alias', 'source.mp4']);
      expect(readFileSync(join(root, 'source.mp4')).equals(source)).toBe(true);
    }
  });
});

test.each(['target.mp4', 'receipt.json'])(
  'preserves an existing %s without creating the other output',
  (name) => {
    withSource((root, source) => {
      const path = join(root, name);
      writeFileSync(path, 'keep');
      const result = run(root);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(`Output path already exists: ${name}`);
      expect(readdirSync(root).sort()).toEqual([name, 'source.mp4'].sort());
      expect(readFileSync(path, 'utf8')).toBe('keep');
      expect(readFileSync(join(root, 'source.mp4')).equals(source)).toBe(true);
    });
  }
);

test.skipIf(process.platform === 'win32')('refuses to follow a dangling output link', () => {
  withSource((root) => {
    const receipt = join(root, 'receipt.json');
    symlinkSync('would-be-written', receipt);
    const result = run(root);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('Output path already exists: receipt.json');
    expect(readdirSync(root).sort()).toEqual(['receipt.json', 'source.mp4']);
    expect(lstatSync(receipt).isSymbolicLink()).toBe(true);
    expect(readlinkSync(receipt)).toBe('would-be-written');
  });
});
