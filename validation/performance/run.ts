// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus, release, totalmem, tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { chromium, type Page } from 'playwright';
import { verifyStoredZip } from '../windows/download-memory.ts';
import { memoryProfile, runArchive } from './memory.ts';
import { analyze, pauses, schedule, type Pair, type Sample, type Observation } from './analysis.ts';
import { git, hash, bundle } from './subject.ts';
import { cases, members, scroll, type Arm, type CaseId } from './workloads.ts';

type Bundle = Awaited<ReturnType<typeof bundle>>;

async function prepare(page: Page, id: CaseId, bundles: Partial<Record<Arm, Bundle>>) {
  const spec = cases[id];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = 'https://gallery.invalid/';
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html><body></body></html>',
          headers: {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        })
      : route.abort()
  );
  await page.goto(url);
  assert(await page.evaluate(() => crossOriginIsolated));
  for (const [arm, subject] of Object.entries(bundles)) {
    await page.addScriptTag({
      content:
        subject.code +
        ';window.gallerySubjects??={};window.gallerySubjects.' +
        arm +
        '=GallerySubject;',
    });
  }
  const expected =
    'size' in spec
      ? members(spec).map((m) => ({ filename: m.filename, bytes: Buffer.from(m.bytes.buffer) }))
      : [];
  const fileBacked = id === 'zip-large' || id === 'zip-video';
  const input = hash(
    JSON.stringify([
      spec,
      fileBacked ? 'file-slice' : 'generated',
      ...expected.map((m) => [m.filename, hash(m.bytes)]),
    ])
  );
  const crc = expected.map((m) => crc32(m.bytes));
  if (fileBacked) {
    // Native in-memory Blob streams occasionally stall before their first
    // BYOB read on CI. File slices keep the same writer and reader path.
    const paths = expected.map(({ bytes }, index) => {
      const path = join(directory, id + '-' + index);
      if (!prepared.has(path)) {
        writeFileSync(path, bytes, { flag: 'wx' });
        prepared.add(path);
      }
      return path;
    });
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      document.body.append(input);
    });
    await page.locator('input').setInputFiles(paths);
    await page.evaluate(
      (names) => {
        const files = document.querySelector('input')?.files;
        if (!files || files.length !== names.length) {
          throw new Error('Missing ZIP inputs');
        }
        window.members = Array.from(files, (file, i) => ({
          filename: names[i]!,
          blob: file.slice(),
          bytes: new Uint8Array(0),
        }));
      },
      expected.map((m) => m.filename)
    );
  } else if ('size' in spec) {
    await page.evaluate(
      'window.members=(' +
        members.toString() +
        ')(' +
        JSON.stringify(spec) +
        ').map(m=>({...m,blob:new Blob([m.bytes])}));void 0'
    );
  }
  return { input, crc, expected, errors };
}
async function measure(page: Page, id: CaseId, a: Bundle, b: Bundle) {
  const spec = cases[id];
  const { input, crc, expected, errors } = await prepare(page, id, { a, twin: a, b });
  const observe = async (arm: Arm, pause: number, diagnose = false): Promise<Sample> => {
    if ('offset' in spec) {
      const result = await page.evaluate(scroll, { arm, ...spec, delay: pause, diagnose });
      const expectedFocus = Array.from(
        { length: 24 },
        (_, i) => Math.min(i + 1, 23 - i) + (spec.offset ? 1 : 0)
      );
      assert.deepEqual(result.selection, expectedFocus, 'Incorrect focus order');
      return { ...result, sha256: hash(JSON.stringify(result.selection)) };
    }
    const save = diagnose && id.startsWith('zip-');
    const [download, result] = await Promise.all([
      save ? page.waitForEvent('download') : null,
      runArchive(page, { arm, id, delay: pause, save }),
    ]);
    if (id.startsWith('crc')) {
      assert.deepEqual(result.checksums, crc, 'Unexpected CRC32');
    }
    if (download) {
      const bytes = readFileSync(await download.path());
      assert.equal(hash(bytes), result.hash, 'Download differs from Blob');
      verifyStoredZip(bytes, expected);
      await download.delete();
      await page.evaluate((url) => URL.revokeObjectURL(url), result.url);
    }
    return {
      ms: result.ms,
      delayMs: result.delayMs,
      sha256: result.hash,
      bytes: result.bytes,
      checksums: result.checksums,
    };
  };
  const warmup = {
    a: await observe('a', 0, true),
    twin: await observe('twin', 0, true),
    b: await observe('b', 0, true),
  };
  assert.equal(warmup.a.sha256, warmup.b.sha256, 'Warmup output mismatch');
  assert.equal(warmup.a.sha256, warmup.twin.sha256, 'A/A output mismatch');
  const pairs: Pair[] = [];
  for (const pair of schedule(replica)) {
    const left = () => observe('a', 0);
    const right = () => observe(pair.control === 'ab' ? 'b' : 'twin', pauses[pair.control]);
    const [first, second] =
      pair.order === 'ab' ? [await left(), await right()] : [await right(), await left()];
    pairs.push({
      ...pair,
      a: pair.order === 'ab' ? first : second,
      b: pair.order === 'ab' ? second : first,
    });
  }
  assert.deepEqual(errors, []);
  const metrics = analyze(pairs, replica, warmup.a);
  console.log(id, metrics);
  return { id, input, a: a.sha256, b: b.sha256, warmup, pairs, metrics };
}

const [baseline, candidate, replicaId, output] = process.argv.slice(2);
assert(baseline && candidate && output);
const replica = Number(replicaId);
assert(replica === 1 || replica === 2);
const head = git('rev-parse', 'HEAD');
const core = git('rev-parse', 'HEAD:packages/core');
assert.equal(git('-C', 'packages/core', 'rev-parse', 'HEAD'), core);
const subjects = {
  zip: { a: await bundle(baseline, 'zip'), b: await bundle(candidate, 'zip') },
  scroll: { a: await bundle(baseline, 'scroll'), b: await bundle(candidate, 'scroll') },
};
const prepared = new Set<string>();
const directory = mkdtempSync(join(tmpdir(), 'gallery-zip-'));
const browser = await chromium.launch();
try {
  const observations: Observation[] = [];
  for (const id of Object.keys(cases).filter(key=>!key.startsWith('scroll')) as CaseId[]) {
    const { a, b } = id.startsWith('scroll') ? subjects.scroll : subjects.zip;
    const page = await browser.newPage({
      serviceWorkers: 'block',
      acceptDownloads: true,
      viewport: { width: 1280, height: 800 },
    });
    try {
      observations.push(await measure(page, id, a, b));
    } finally {
      await page.close();
    }
  }
  const video = observations.find((row) => row.id === 'zip-video');
  assert(video);
  const memory = [];
  for (const arm of (replica === 1 ? ['a', 'b'] : ['b', 'a']) as Arm[]) {
    const subject = arm === 'a' ? subjects.zip.a : subjects.zip.b;
    const profile = await memoryProfile(
      async (page) => {
        const { input, errors } = await prepare(page, 'zip-video', { [arm]: subject });
        assert.equal(input, video.input);
        return errors;
      },
      arm,
      video.warmup.a.sha256
    );
    memory.push(profile);
  }
  const report = {
    memory,
    head,
    core,
    baseline,
    candidate,
    replica,
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    boot: hash(readFileSync('/proc/sys/kernel/random/boot_id')),
    platform: process.platform,
    arch: process.arch,
    os: release(),
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    ram: totalmem(),
    node: process.version,
    chromium: browser.version(),
    image: process.env.ImageVersion,
    sources: {
      zip: [subjects.zip.a.sources, subjects.zip.b.sources],
      scroll: [subjects.scroll.a.sources, subjects.scroll.b.sources],
    },
    cases: observations,
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
} finally {
  try {
    await browser.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
