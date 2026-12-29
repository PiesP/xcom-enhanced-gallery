// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { describe, expect, it } from 'vite-plus/test';
import { compare, pauses, schedule, type Report } from '../../../validation/performance/analysis';
import { cases, type CaseId } from '../../../validation/performance/workloads';

function fixture(replica: number): Report {
  const sample = {
    ms: 100,
    delayMs: 0,
    sha256: 'f'.repeat(64),
    reads: 960,
    intervals: Array(24).fill(16),
    work: Array(24).fill(0.1),
  };
  const pairs = schedule(replica).map((spec) => ({
    ...spec,
    a: { ...sample },
    b: {
      ...sample,
      ms: spec.control === 'ab' ? 75 : 100 + pauses[spec.control],
      delayMs: pauses[spec.control],
    },
  }));
  return {
    head: 'head',
    memory: [],
    core: 'core',
    baseline: 'a',
    candidate: 'b',
    run: '123',
    attempt: '1',
    node: 'node',
    chromium: 'chromium',
    platform: 'linux',
    arch: 'x64',
    boot: String(replica),
    replica,
    cases: (Object.keys(cases) as CaseId[]).map((id) => ({
      id,
      input: '1'.repeat(64),
      a: 'a'.repeat(64),
      b: 'b'.repeat(64),
      warmup: { a: sample, twin: sample, b: { ...sample, reads: 24 } },
      pairs: structuredClone(pairs),
    })),
  };
}
describe('hosted gallery measurements', () => {
  it('requires two independent replicas with the same fixture, bundles and results', () => {
    const a = fixture(1),
      b = fixture(2);
    expect(compare(a, b).every((r) => r.verdict === 'faster')).toBe(true);
    expect(() => compare(a, { ...b, boot: a.boot })).toThrow(/distinct runners/);
    b.cases[0]!.input = '2'.repeat(64);
    expect(() => compare(a, b)).toThrow(/fixture/);
    const drift = fixture(2);
    drift.cases[0]!.pairs[0]!.b.sha256 = 'wrong';
    expect(() => compare(a, drift)).toThrow(/Output mismatch/);
    drift.cases[0]!.pairs.shift();
    expect(() => compare(a, drift)).toThrow(/Incomplete or reordered/);
  });
  it('distinguishes sub-frame sensitivity from coarse delay detection', () => {
    const a = fixture(1),
      b = fixture(2);
    for (const pair of b.cases[3]!.pairs) {
      if (pair.control === 'short') {
        pair.b.ms = 100;
      }
    }
    const measured = compare(a, b)[3]!.measurements[1]!;
    expect(measured.short.detected).toBe(false);
    expect(measured.long.detected).toBe(true);
    b.cases[3]!.pairs.find((p) => p.control === 'short')!.b.delayMs = 0;
    expect(() => compare(a, b)).toThrow(/misplaced delay/);
  });
  it('withholds claims for noise, missed delay, opposite signs and unchanged frame times', () => {
    const a = fixture(1),
      b = fixture(2);
    for (const p of b.cases[0]!.pairs) {
      if (p.control === 'aa') {
        p.b.ms = 120;
      }
    }
    for (const p of b.cases[1]!.pairs) {
      if (p.control === 'delay') {
        p.b.ms = 650;
      }
    }
    for (const p of b.cases[2]!.pairs) {
      if (p.control === 'ab') {
        p.b.ms = 120;
      }
    }
    for (const r of [a, b]) {
      for (const p of r.cases[3]!.pairs) {
        if (p.control === 'ab') {
          p.b.ms = 100;
        }
      }
      r.cases[4]!.b = r.cases[4]!.a;
    }
    expect(compare(a, b).map((r) => r.verdict)).toEqual([
      'uncalibrated',
      'uncalibrated',
      'not reproduced',
      'inconclusive',
      'identical bundles',
      'faster',
      'faster',
      'faster',
      'faster',
    ]);
    b.cases[3]!.pairs.find((p) => p.control === 'ab')!.a.intervals = [];
    expect(() => compare(a, b)).toThrow(/Invalid frame/);
  });

  it.each([
    [7 - 1e-9, 7 + 1e-9, 'inconclusive'],
    [7 - 1e-9, -7 - 1e-9, 'inconclusive'],
    [7, 7.000001, 'faster'],
    [7, -7.000001, 'slower'],
    [0, 5 + 1e-9, 'inconclusive'],
    [0, 5.000001, 'faster'],
    [15 + 1e-9, 20, 'faster'],
    [15.000001, 20, 'uncalibrated'],
  ] as const)(
    'compares a %s ms noise floor with a %s ms gain at nanosecond precision',
    (noise, gain, verdict) => {
      const left = fixture(1);
      const right = fixture(2);
      for (const report of [left, right]) {
        for (const pair of report.cases[0]!.pairs) {
          if (pair.control === 'aa' || pair.control === 'ab') {
            pair.a.ms = 100;
            pair.b.ms = 100 - (pair.control === 'aa' ? noise : gain);
          }
        }
      }
      expect(compare(left, right)[0]?.verdict).toBe(verdict);
    }
  );

  it('rejects elapsed times outside the safe nanosecond range', () => {
    for (const time of [Number.MIN_VALUE, Number.MAX_SAFE_INTEGER]) {
      const report = fixture(1);
      report.cases[0]!.pairs[0]!.a.ms = time;
      expect(() => compare(report, fixture(2))).toThrow(/elapsed time/);
    }
  });

  it('requires a strict delay signal above the noise floor', () => {
    const left = fixture(1);
    const right = fixture(2);
    for (const report of [left, right]) {
      for (const pair of report.cases[0]!.pairs) {
        if (pair.control === 'aa') {
          pair.b.ms = pair.a.ms - (5 - 1e-9);
        }
      }
    }
    const row = compare(left, right)[0]!;
    expect(row.measurements.every((m) => !m.short.detected && m.long.detected)).toBe(true);
  });

  it('uses the full paired deviation before comparing the gain to measured noise', () => {
    const left = fixture(1);
    const right = fixture(2);
    const controls = [0.6, 4.2, -2.6, 3.3, 3.7, -3.7, -4.4];
    const gains = [17.9, 7.9, 8.8, 8, 10.4, 9.5, 5.3];
    for (const report of [left, right]) {
      for (const { control, a, b, block } of report.cases[0]!.pairs) {
        if (control === 'aa' || control === 'ab') {
          const delta = (control === 'aa' ? controls : gains)[block]!;
          b.ms = a.ms - delta;
        }
      }
    }
    const row = compare(left, right)[0]!;
    expect(row.verdict).toBe('inconclusive');
    for (const metrics of row.measurements) {
      expect(metrics.noise).toBe(7);
      expect(metrics.ab).toMatchObject({ gain: 8.8, mad: 0.9, lower: 7 });
    }
  });

  it('checks the delay tolerance at the same precision as elapsed time', () => {
    const left = fixture(1);
    const right = fixture(2);
    for (const { control, a, b } of right.cases[0]!.pairs) {
      if (control === 'delay') {
        b.ms = a.ms + 375 + 1e-9;
      }
    }
    expect(compare(left, right)[0]!.measurements[1]!.sensitive).toBe(true);
    for (const { control, b } of right.cases[0]!.pairs) {
      if (control === 'delay') {
        b.ms += 0.000001;
      }
    }
    expect(compare(left, right)[0]!.verdict).toBe('uncalibrated');
  });
});
