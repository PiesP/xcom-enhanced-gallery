// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { Buffer, isAscii } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

type Box = [kind: string, start: number, size: number];

const COMMAND =
  'node validation/windows/create-metadata-hidden-vp9-fixture.ts <source> <target> <receipt>';
const SOURCE_SHA256 = '5c2d73ce56a49e7ce51ce9edbbc780e3fe35daa3e00bbe5d5adeac871cc4b018';
const TARGET_SHA256 = 'd4ac575d4f6ce11458e61f948fab6becd37ae5530afc66db7141dcdde012e8a2';
const SOURCE_BYTES = 92_715;
const HELD_PREFIX_END = 32_768;
const SOURCE_TOP_BOXES = [
  ['ftyp', 0, 28],
  ['moov', 28, 978],
  ['free', 1006, 8],
  ['mdat', 1014, 91_701],
] satisfies [Box, Box, Box, Box];

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function boxes(data: Buffer, offset: number, end: number): Box[] {
  let start = offset;
  const result: Box[] = [];
  while (start < end) {
    assert(start + 8 <= end, `Truncated MP4 box header at byte ${start}`);
    const size = data.readUInt32BE(start);
    const type = data.subarray(start + 4, start + 8);
    assert(isAscii(type), `Invalid MP4 box type at byte ${start + 4}`);
    assert(size >= 8 && size <= end - start, `Invalid MP4 box size at byte ${start}`);
    result.push([type.toString('ascii'), start, size]);
    start += size;
  }
  assert.equal(start, end, 'MP4 boxes must exactly fill their container');
  return result;
}

function child(data: Buffer, [parent, start, size]: Box, kind: string): Box {
  const found = boxes(data, start + 8, start + size).filter(([type]) => type === kind);
  const [box] = found;
  assert(found.length === 1 && box, `Expected exactly one ${kind} box in ${parent}`);
  return box;
}

function canonicalPath(path: string): string {
  let canonical: string;
  try {
    canonical = realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    canonical = join(realpathSync.native(dirname(path)), basename(path));
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function generate(sourcePath: string, targetPath: string, receiptPath: string): void {
  assert.equal(
    new Set([sourcePath, targetPath, receiptPath].map(canonicalPath)).size,
    3,
    'Source, target, and receipt paths must be distinct'
  );
  for (const path of [targetPath, receiptPath]) {
    assert(!lstatSync(path, { throwIfNoEntry: false }), `Output path already exists: ${path}`);
  }

  const source = readFileSync(sourcePath);
  assert.equal(source.length, SOURCE_BYTES, 'Unexpected source byte length');
  const sourceHash = sha256(source);
  assert.equal(sourceHash, SOURCE_SHA256, 'Unexpected source SHA-256');
  const sourceTop = boxes(source, 0, source.length);
  assert.deepEqual(sourceTop, SOURCE_TOP_BOXES, 'Unexpected source top-level MP4 boxes');
  const [, moov, [, freeStart, freeSize], [, mdatStart, mdatSize]] = SOURCE_TOP_BOXES;
  const trak = child(source, moov, 'trak');
  const mdia = child(source, trak, 'mdia');
  const minf = child(source, mdia, 'minf');
  const stbl = child(source, minf, 'stbl');
  const stsd = child(source, stbl, 'stsd');
  const stss = child(source, stbl, 'stss');
  const stsz = child(source, stbl, 'stsz');
  const stco = child(source, stbl, 'stco');
  assert.deepEqual(
    [stsd, stss, stsz, stco],
    [
      ['stsd', 437, 168],
      ['stss', 629, 20],
      ['stsz', 677, 212],
      ['stco', 889, 20],
    ],
    'Unexpected VP9 sample table boxes'
  );
  assert.equal(source.toString('latin1', stsd[1] + 20, stsd[1] + 24), 'vp09');
  assert.equal(source.readUInt32BE(stss[1] + 12), 1, 'Expected exactly one sync sample');
  assert.equal(
    source.readUInt32BE(stss[1] + 16),
    1,
    'Expected the first sample to be the sync sample'
  );
  assert.equal(source.readUInt32BE(stsz[1] + 12), 0, 'Expected explicit sample sizes');
  const sampleCount = source.readUInt32BE(stsz[1] + 16);
  assert.equal(sampleCount, 48, 'Unexpected VP9 sample count');
  const sizes = Array.from({ length: sampleCount }, (_, i) =>
    source.readUInt32BE(stsz[1] + 20 + 4 * i)
  );
  const [firstKeySize] = sizes;
  assert(firstKeySize === 7172, 'Unexpected first keyframe size');
  assert.equal(
    sizes.reduce((total, size) => total + size, 0),
    91_693,
    'Unexpected sample size total'
  );
  assert.equal(source.readUInt32BE(stco[1] + 8), 0, 'Unexpected stco version or flags');
  assert.equal(source.readUInt32BE(stco[1] + 12), 1, 'Expected a single chunk');
  const chunkOffsetField = stco[1] + 16;
  const chunkOffset = source.readUInt32BE(chunkOffsetField);
  assert.equal(chunkOffset, 1022, 'Unexpected VP9 chunk offset');
  // VP9 section 6.2: marker (2), profile (2), show_existing (1), frame_type (1),
  // show_frame (1), error_resilient_mode (1). Source is a profile-0 shown keyframe.
  assert.equal(source[chunkOffset], 0x82, 'Unexpected first VP9 frame header');

  const padding = HELD_PREFIX_END - (chunkOffset + firstKeySize);
  assert.equal(padding, 24_574, 'Unexpected free box padding');
  const firstKeyStart = chunkOffset + padding;
  const target = Buffer.concat([
    source.subarray(0, mdatStart),
    Buffer.alloc(padding),
    source.subarray(mdatStart),
  ]);
  target.writeUInt32BE(firstKeyStart, chunkOffsetField);
  target.writeUInt32BE(freeSize + padding, freeStart);
  target[firstKeyStart] = 0x80;
  assert.equal(target.length, SOURCE_BYTES + padding, 'Unexpected target byte length');
  const targetTop = boxes(target, 0, target.length);
  assert.deepEqual(
    targetTop,
    [
      SOURCE_TOP_BOXES[0],
      moov,
      ['free', freeStart, freeSize + padding],
      ['mdat', mdatStart + padding, mdatSize],
    ],
    'Unexpected target top-level MP4 boxes'
  );
  assert.equal(firstKeyStart, 25_596, 'Unexpected target first keyframe offset');
  assert.equal(
    firstKeyStart + firstKeySize,
    HELD_PREFIX_END,
    'First keyframe must end at the held prefix'
  );
  assert(
    target.subarray(firstKeyStart + 1).equals(source.subarray(chunkOffset + 1)),
    'Unexpected VP9 payload changes'
  );
  assert(
    target.subarray(moov[1], chunkOffsetField).equals(source.subarray(moov[1], chunkOffsetField)),
    'Unexpected moov changes before the chunk offset'
  );
  assert(
    target
      .subarray(chunkOffsetField + 4, freeStart)
      .equals(source.subarray(chunkOffsetField + 4, freeStart)),
    'Unexpected moov changes after the chunk offset'
  );
  const targetHash = sha256(target);
  assert.equal(targetHash, TARGET_SHA256, 'Unexpected target SHA-256');

  const receipt = {
    command: COMMAND,
    source_sha256: sourceHash,
    source_bytes: source.length,
    target_sha256: targetHash,
    target_bytes: target.length,
    source_top_boxes: sourceTop,
    target_top_boxes: targetTop,
    sample_count: sizes.length,
    first_key_size: firstKeySize,
    first_key_start: firstKeyStart,
    first_key_end_exclusive: HELD_PREFIX_END,
    held_prefix_end_exclusive: HELD_PREFIX_END,
    padding_added_to_free: padding,
    only_payload_change: { sample: 0, byte: 0, old: '82', new: '80', bit: 'show_frame' },
    other_changes: ['free.size', 'stco.chunk_offset', 'free zero padding'],
  };
  writeFileSync(targetPath, target, { flag: 'wx' });
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
}

function main(): void {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    console.error(`Usage: ${COMMAND}\n${(error as Error).message}`);
    process.exitCode = 2;
    return;
  }
  if (args.values.help) {
    console.log(
      `Usage: ${COMMAND}\n\nMake a bounded hidden-first-keyframe VP9 MP4 from one known source.`
    );
    return;
  }
  const [source, target, receipt] = args.positionals;
  if (
    args.positionals.length !== 3 ||
    source === undefined ||
    target === undefined ||
    receipt === undefined
  ) {
    console.error(`Usage: ${COMMAND}\nExpected source, target, and receipt paths.`);
    process.exitCode = 2;
    return;
  }
  generate(source, target, receipt);
}

if (import.meta.main) {
  main();
}
