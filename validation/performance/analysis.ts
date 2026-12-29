// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { cases, type CaseId } from './workloads.ts';
export const rounds = 7;
export const pauses = { aa: 0, ab: 0, short: 5, delay: 300 } as const;
export const controls = ['aa', 'ab', 'short', 'delay'] as const;
export type Control = (typeof controls)[number];
export type Sample = {
  ms: number;
  delayMs: number;
  reads?: number | null;
  bytes?: number;
  checksums?: number[];
  intervals?: number[];
  work?: number[];
  sha256: string;
};
export type Pair = { block: number; control: Control; order: string; a: Sample; b: Sample };

export function median(values: number[]) {
  assert(values.length && values.every(Number.isFinite), 'Invalid sample');
  const sorted = [...values].sort((a, b) => a - b);
  return (
    (sorted[Math.floor((values.length - 1) / 2)]! + sorted[Math.floor(values.length / 2)]!) / 2
  );
}

export function schedule(replica: number) {
  const pairs = [];
  for (let block = 0; block < rounds; block++) {
    for (let i = 0; i < controls.length; i++) {
      const control = controls[(block + i + replica - 1) % controls.length]!;
      const order = (block + replica) % 2 ? 'ab' : 'ba';
      pairs.push({ block, control, order });
    }
  }
  return pairs;
}

const NS_PER_MS = 1_000_000;

// Subtracting browser timestamps can leave a sub-nanosecond residue at a tie.
// Keep enough integer headroom for differences, medians and twice the MAD.
function nanoseconds(ms: number) {
  const ns = Math.round(ms * NS_PER_MS);
  assert(
    Number.isFinite(ms) && ns > 0 && ns <= Number.MAX_SAFE_INTEGER / 8,
    'Invalid elapsed time'
  );
  return ns;
}

export function analyze(pairs: Pair[], replica: number, expected: Sample) {
  assert.deepEqual(
    pairs.map(({ block, control, order }) => ({ block, control, order })),
    schedule(replica),
    'Incomplete or reordered cohort'
  );
  for (const { a, b, control } of pairs) {
    for (const sample of [a, b]) {
      assert(Number.isFinite(sample.ms) && sample.ms > 0, 'Invalid elapsed time');
      assert(sample.sha256 === expected.sha256, 'Output mismatch');
    }
    const pause = pauses[control];
    assert(
      a.delayMs === 0 && (pause ? b.delayMs >= pause - 2 && b.delayMs <= b.ms : b.delayMs === 0),
      'Missing or misplaced delay'
    );
  }
  function stats(control: Control) {
    const rows = pairs
      .filter((p) => p.control === control)
      .map(({ a, b }) => ({ a: nanoseconds(a.ms), b: nanoseconds(b.ms) }));
    const a = rows.map((p) => p.a);
    const b = rows.map((p) => p.b);
    const diff = rows.map((p) => p.a - p.b);
    const gain = median(diff),
      mad = median(diff.map((d) => Math.abs(d - gain)));
    return {
      a: median(a),
      b: median(b),
      p95A: p95(a),
      p95B: p95(b),
      gain,
      mad,
      lower: gain - 2 * mad,
      upper: gain + 2 * mad,
    };
  }
  function p95(values: number[]) {
    const value = values.sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];
    assert(value !== undefined);
    return value;
  }
  function report(s: ReturnType<typeof stats>) {
    return {
      a: s.a / NS_PER_MS,
      b: s.b / NS_PER_MS,
      p95A: s.p95A / NS_PER_MS,
      p95B: s.p95B / NS_PER_MS,
      gain: s.gain / NS_PER_MS,
      mad: s.mad / NS_PER_MS,
      lower: s.lower / NS_PER_MS,
      upper: s.upper / NS_PER_MS,
      percent: (100 * s.gain) / s.a,
    };
  }
  const aa = stats('aa'),
    ab = stats('ab');
  const noise = Math.abs(aa.gain) + 2 * aa.mad;
  const quiet = noise <= Math.max(NS_PER_MS, (3 * aa.a) / 20);
  function probe(control: 'short' | 'delay') {
    const observed = stats(control);
    const injected = median(
      pairs.filter((p) => p.control === control).map((p) => nanoseconds(p.b.delayMs))
    );
    const expectedNs = pauses[control] * NS_PER_MS;
    const tolerance = expectedNs / 4;
    const detected =
      Math.abs(injected - expectedNs) <= tolerance &&
      -observed.upper > noise &&
      Math.abs(-observed.gain - injected) <= tolerance;
    return { ...report(observed), injected: injected / NS_PER_MS, detected };
  }
  const short = probe('short'),
    long = probe('delay');
  const sensitive = long.detected;
  const threshold = Math.max(noise, ab.a / 20, short.detected ? 0 : pauses.short * NS_PER_MS);
  const verdict =
    !quiet || !sensitive
      ? 'uncalibrated'
      : ab.lower > threshold
        ? 'faster'
        : ab.upper < -threshold
          ? 'slower'
          : 'inconclusive';
  return {
    aa: report(aa),
    ab: report(ab),
    short,
    long,
    noise: noise / NS_PER_MS,
    threshold: threshold / NS_PER_MS,
    quiet,
    sensitive,
    verdict,
  };
}

export type Observation = {
  id: CaseId;
  input: string;
  a: string;
  b: string;
  warmup: { a: Sample; twin: Sample; b: Sample };
  pairs: Pair[];
};
import type { memoryProfile } from './memory.ts';
export type Report = {
  memory: Awaited<ReturnType<typeof memoryProfile>>[];
  head: string;
  core: string;
  baseline: string;
  candidate: string;
  boot: string;
  run: string;
  attempt: string;
  replica: number;
  node: string;
  chromium: string;
  platform: string;
  arch: string;
  cases: Observation[];
};

function check(row: Observation, replica: number) {
  const expected = row.warmup.a;
  assert(/^[0-9a-f]{64}$/.test(expected.sha256), 'Missing output identity');
  for (const sample of Object.values(row.warmup)) {
    assert.equal(sample.sha256, expected.sha256, 'Warmup output mismatch');
    if (row.id.startsWith('scroll')) {
      assert(
        Number.isSafeInteger(sample.reads) && Number(sample.reads) >= 24,
        'Missing geometry reads'
      );
    }
  }
  const metrics = analyze(row.pairs, replica, expected);
  if (!row.id.startsWith('scroll')) {
    return { ...metrics, scroll: null };
  }
  const normal = row.pairs.filter((p) => p.control === 'ab');
  const scrollStats = (arm: 'a' | 'b') => {
    const samples = normal.map((pair) => pair[arm]);
    const frames = samples
      .flatMap((sample) => {
        assert(
          sample.intervals?.length === 24 &&
            sample.intervals.every((t) => Number.isFinite(t) && t > 0),
          'Invalid frame intervals'
        );
        return sample.intervals.slice(1);
      })
      .sort((a, b) => a - b);
    const work = samples.map((sample) => {
      assert(
        sample.work?.length === 24 && sample.work.every((t) => Number.isFinite(t) && t >= 0),
        'Invalid focus timing'
      );
      return sample.work.reduce((sum, n) => sum + n, 0);
    });
    return {
      frameP95: frames[Math.ceil(frames.length * 0.95) - 1]!,
      focusMs: median(work),
      reads: row.warmup[arm].reads,
    };
  };
  return { ...metrics, scroll: { a: scrollStats('a'), b: scrollStats('b') } };
}
export function compare(first: Report, second: Report) {
  assert(
    first.replica === 1 &&
      second.replica === 2 &&
      first.boot &&
      second.boot &&
      first.boot !== second.boot,
    'Expected distinct runners'
  );
  for (const key of [
    'head',
    'core',
    'baseline',
    'candidate',
    'run',
    'attempt',
    'node',
    'chromium',
    'platform',
    'arch',
  ] as const) {
    assert(first[key] && first[key] === second[key], 'Runner mismatch: ' + key);
  }
  for (const report of [first, second]) {
    assert.deepEqual(
      report.cases.map((row) => row.id),
      Object.keys(cases),
      'Incomplete cases'
    );
  }
  return first.cases.map((left, i) => {
    const right = second.cases[i]!;
    for (const key of ['input', 'a', 'b'] as const) {
      assert(
        /^[0-9a-f]{64}$/.test(left[key]) && right[key] === left[key],
        'Runner fixture or bundle mismatch'
      );
    }
    assert.equal(left.warmup.a.sha256, right.warmup.a.sha256, 'Runner output mismatch');
    const a = check(left, 1),
      b = check(right, 2);
    const verdict =
      !a.sensitive || !b.sensitive || !a.quiet || !b.quiet
        ? 'uncalibrated'
        : left.a === left.b
          ? 'identical bundles'
          : a.verdict === b.verdict
            ? a.verdict
            : 'not reproduced';
    return { id: left.id, measurements: [a, b], verdict };
  });
}
