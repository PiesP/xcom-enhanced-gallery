// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { compare, type Report } from './analysis.ts';

const directory = process.argv[2];
assert(directory);
const read = (replica: number): Report => {
  const report = JSON.parse(
    readFileSync(join(directory, 'replica-' + replica + '.json'), 'utf8')
  ) as Report;
  assert.equal(report.head, process.env.GITHUB_SHA);
  assert.equal(report.run, process.env.GITHUB_RUN_ID);
  assert.equal(report.attempt, process.env.GITHUB_RUN_ATTEMPT);
  return report;
};
const first = read(1);
const second = read(2);
const results = compare(first, second);
console.log('## Paired gallery measurements');
for (const sha of [first.baseline, first.candidate]) {
  assert(/^[0-9a-f]{40}$/.test(sha));
}
console.log('A `' + first.baseline + '` → B `' + first.candidate + '`\n');
console.log(
  'Positive A/B values favor B. All intervals are in milliseconds. Sensitivity uses 5 and 300 ms delays.\n'
);
console.log(
  '| Workload | Runner | A | B | Paired gain | A/A gain ± 2 MAD | Observed 5 / 300 | Controls | Both runners |'
);
console.log('|---|---|---:|---:|---:|---:|---:|---|---|');
for (const { id, measurements, verdict } of results) {
  for (const [index, { aa, ab, short, long, quiet, sensitive }] of measurements.entries()) {
    console.log(
      [
        '',
        id,
        index + 1,
        ab.a.toFixed(2),
        ab.b.toFixed(2),
        ab.percent.toFixed(1) + '%',
        aa.gain.toFixed(2) + ' ± ' + (2 * aa.mad).toFixed(2),
        [short, long].map((p) => (-p.gain).toFixed(2) + (p.detected ? ' ✓' : ' ✗')).join(' / '),
        [quiet ? 'A/A OK' : 'noisy', sensitive ? 'delay OK' : 'delay missed'].join(', '),
        verdict,
        '',
      ].join('|')
    );
  }
}
console.log('\n### Scroll diagnostics\n');
console.log(
  '| Workload | Runner | Tile reads A → B | Frame interval P95 A → B (ms) | Total focus work A → B (ms) |'
);
console.log('|---|---|---:|---:|---:|');
for (const { id, measurements } of results) {
  for (const [index, { scroll }] of measurements.entries()) {
    if (scroll) {
      const { a, b } = scroll;
      console.log(
        [
          '',
          id,
          index + 1,
          a.reads + ' → ' + b.reads,
          a.frameP95.toFixed(2) + ' → ' + b.frameP95.toFixed(2),
          a.focusMs.toFixed(3) + ' → ' + b.focusMs.toFixed(3),
          '',
        ].join('|')
      );
    }
  }
}
console.log(
  '\nTile reads are counted only during warmup. Fewer reads alone do not establish smoother scrolling. ZIP ends at Blob creation. CRC excludes scheduler yields. Reports are advisory.'
);

console.log('\n### Large ZIP memory diagnostics (MiB)\n');
console.log('| Runner | Arm | Sampled RSS maximum | Largest post-GC backing store |');
console.log('|---|---|---:|---:|');
for (const report of [first, second]) {
  const video = report.cases.find((row) => row.id === 'zip-video');
  assert(video);
  assert.deepEqual(report.memory.map((m) => m.arm).sort(), ['a', 'b']);
  for (const { arm, rows } of report.memory) {
    assert.deepEqual(
      rows.map((row) => row.phase),
      ['first', 'repeat', 'last']
    );
    for (const row of rows) {
      assert.equal(row.hash, video.warmup.a.sha256);
      assert(row.samples.length > 1 && row.peak === Math.max(...row.samples.map((p) => p.rss)));
    }
    const mb = (values: number[]) => (Math.max(...values) / 1048576).toFixed(2);
    console.log(
      [
        '',
        report.replica,
        arm,
        mb(rows.map((row) => row.peak)),
        mb(rows.map((row) => row.heapAfter.backingStorageSize)),
        '',
      ].join('|')
    );
  }
}
console.log(
  '\nRSS sums can double-count shared pages and miss brief peaks. Diagnostics run separately from timing.'
);
