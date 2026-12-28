import { match, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

const root = resolve(import.meta.dirname, '../../..');
const workflow = readFileSync(resolve(root, '.github/workflows/security.yaml'), 'utf8');
const settings = readFileSync(resolve(root, '.github/settings.yml'), 'utf8');
const image = `scanner@sha256:${'a'.repeat(64)}`;
const decisionPath = '.github/actions/workflow-decision';
const decisionSha = 'f8de756477bc717b599642a048565a851cd5fccc';
const trustPrimer =
  'PiesP/browser-core/automation/actions/prepare-node-trust@381b4ca733494cf069212cd0d16458389a83c623';
const decisionFiles = {
  'action.yaml': '0b520c5b9248561c4adbe9f80c64cacb87fac86b67da284aa57fe2933b7665a4',
  'index.mjs': '7abb1642d251442f38ad92788260d34a31f2d4abafb7e8d5102b30e80fc881a5',
  'decision.ts': '0303bd05f3106d21ee7660440f9b1869a8319605460e2b1c7de70dfe7cf5dd56',
};
const sharedEnv = {
  CHANGES_RESULT: '${{ needs.changes.result }}',
  PINS_RESULT: "${{ needs['pin-metadata'].result }}",
  OSV_ROUTE: '${{ needs.changes.outputs.osv }}',
  OSV_IMAGE: "${{ needs['pin-metadata'].outputs.OSV_SCANNER_IMAGE }}",
};
const decisionJobs = {
  'osv-decision': {
    name: 'pr-gate/osv / osv-scan',
    needs: '[changes, pin-metadata, osv-scan-pr, osv-scan-dispatch]',
    cancellation: 'Reject cancelled OSV workflow',
    step: 'Enforce selected OSV result',
    mode: 'osv',
    env: {
      ...sharedEnv,
      EVENT_NAME: '${{ github.event_name }}',
      OSV_PR_RESULT: "${{ needs['osv-scan-pr'].result }}",
      OSV_FULL_RESULT: "${{ needs['osv-scan-dispatch'].result }}",
    },
  },
  'security-summary': {
    name: 'Security scan summary',
    needs: '[changes, pin-metadata, osv-decision, codeql, semgrep]',
    cancellation: 'Reject cancelled security workflow',
    step: 'Enforce selected security analyses',
    mode: 'security',
    env: {
      ...sharedEnv,
      OSV_RESULT: "${{ needs['osv-decision'].result }}",
      CODEQL_RESULT: '${{ needs.codeql.result }}',
      SEMGREP_RESULT: '${{ needs.semgrep.result }}',
      SEMGREP_IMAGE: "${{ needs['pin-metadata'].outputs.SEMGREP_IMAGE }}",
      SEMGREP_ROUTE: '${{ needs.changes.outputs.semgrep }}',
      ACTIONS_ROUTE: '${{ needs.changes.outputs.codeql_actions }}',
      JAVASCRIPT_ROUTE: '${{ needs.changes.outputs.codeql_javascript }}',
    },
  },
};
let directory: string;

function job(name: string): string {
  return (
    workflow.match(new RegExp(`^  ${name}:\\n(?:(?!^  [a-z][a-z-]*:\\n)[\\s\\S])*`, 'm'))?.[0] ?? ''
  );
}

function evaluate(
  jobName: keyof typeof decisionJobs,
  environment: Record<string, string>
): {
  status: number | null;
  stdout: string;
} {
  const mode = job(jobName).match(/^ {10}WORKFLOW_DECISION: (osv|security)$/m)?.[1];
  expect(mode).toBe(decisionJobs[jobName].mode);
  const result = spawnSync(process.execPath, [join(directory, 'index.mjs')], {
    cwd: join(directory, 'workspace'),
    encoding: 'utf8',
    env: { ...environment, WORKFLOW_DECISION: mode },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, stdout: result.stdout };
}

const osv = {
  EVENT_NAME: 'pull_request',
  CHANGES_RESULT: 'success',
  PINS_RESULT: 'success',
  OSV_ROUTE: 'true',
  OSV_IMAGE: image,
  OSV_PR_RESULT: 'success',
  OSV_FULL_RESULT: 'skipped',
};
const summary = {
  CHANGES_RESULT: 'success',
  PINS_RESULT: 'success',
  OSV_RESULT: 'success',
  CODEQL_RESULT: 'success',
  SEMGREP_RESULT: 'success',
  OSV_IMAGE: image,
  SEMGREP_IMAGE: image,
  OSV_ROUTE: 'true',
  SEMGREP_ROUTE: 'true',
  ACTIONS_ROUTE: 'true',
  JAVASCRIPT_ROUTE: 'true',
};

describe('security workflow decisions', () => {
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'gallery-reviewed-decision-'));
    mkdirSync(join(directory, 'workspace'));
    for (const [file, digest] of Object.entries(decisionFiles)) {
      const bytes = readFileSync(resolve(root, decisionPath, file));
      strictEqual(createHash('sha256').update(bytes).digest('hex'), digest, file);
      writeFileSync(join(directory, file), bytes);
    }
    match(
      readFileSync(join(directory, 'action.yaml'), 'utf8'),
      /\nruns:\n  using: node24\n  main: index\.mjs\n$/
    );
  });

  afterAll(() => {
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('preserves both required checks and binds their independent inputs to the reviewed Action', () => {
    expect(workflow.split('\njobs:\n')[0]).not.toContain('WORKFLOW_DECISION');
    expect(workflow.match(/^ +['"]?WORKFLOW_DECISION['"]?:.*$/gm)).toEqual([
      '          WORKFLOW_DECISION: osv',
      '          WORKFLOW_DECISION: security',
    ]);
    for (const [id, contract] of Object.entries(decisionJobs)) {
      const body = job(id);
      expect(workflow.split(`\n    name: ${contract.name}\n`)).toHaveLength(2);
      expect(settings).toContain(`- context: "${contract.name}"\n            app_id: 15368`);
      expect(body.match(/^    name:.*$/gm)).toEqual([`    name: ${contract.name}`]);
      expect(body.match(/^    needs:.*$/gm)).toEqual([`    needs: ${contract.needs}`]);
      expect(body.match(/^    if:.*$/gm)).toEqual(['    if: ${{ always() }}']);
      expect(body.match(/^    permissions:.*$/gm)).toEqual(['    permissions: {}']);
      expect(body).toContain('    runs-on: ubuntu-24.04\n    timeout-minutes: 2\n');
      expect(body).not.toMatch(
        /^    (container|continue-on-error|defaults|outputs|secrets|uses):/m
      );

      const env = body.match(/^    env:\n([\s\S]*?)^    steps:\n/m)?.[1] ?? '';
      const bindings = [...env.matchAll(/^ {6}([A-Z_]+): (.+)$/gm)].map(([, name, value]) => [
        name,
        value,
      ]);
      expect(env.trimEnd().split('\n')).toHaveLength(bindings.length);
      expect(bindings).toHaveLength(Object.keys(contract.env).length);
      expect(Object.fromEntries(bindings)).toEqual(contract.env);

      const steps = body
        .split(/^ {6}- /m)
        .slice(1)
        .map((step) => step.trimEnd());
      expect(steps).toEqual([
        `uses: ${trustPrimer}\n        id: node_trust`,
        `name: ${contract.cancellation}\n` + '        if: ${{ cancelled() }}\n        run: exit 1',
        [
          `name: ${contract.step}`,
          `        uses: PiesP/xcom-enhanced-gallery/${decisionPath}@${decisionSha}`,
          '        env:',
          `          WORKFLOW_DECISION: ${contract.mode}`,
        ].join('\n'),
      ]);
    }
  });

  it('selects the PR diff scan and full scan for their actual events', () => {
    expect(evaluate('osv-decision', osv).status).toBe(0);
    for (const EVENT_NAME of ['push', 'workflow_dispatch', 'merge_group', 'schedule']) {
      expect(
        evaluate('osv-decision', {
          ...osv,
          EVENT_NAME,
          OSV_PR_RESULT: 'skipped',
          OSV_FULL_RESULT: 'success',
        }).status
      ).toBe(0);
    }
    expect(evaluate('osv-decision', { ...osv, OSV_ROUTE: 'false' }).stdout).toContain(
      'explicit no-op'
    );
    expect(evaluate('security-summary', summary).status).toBe(0);
    expect(
      evaluate('security-summary', {
        ...summary,
        OSV_ROUTE: 'false',
        SEMGREP_ROUTE: 'false',
        ACTIONS_ROUTE: 'false',
        JAVASCRIPT_ROUTE: 'false',
      }).status
    ).toBe(0);
  });

  it('rejects failed prerequisites, cancelled work, missing routing, and the wrong OSV lane', () => {
    const failures = [
      { CHANGES_RESULT: 'failure' },
      { PINS_RESULT: 'failure' },
      { OSV_ROUTE: '' },
      { OSV_ROUTE: 'maybe' },
      { OSV_IMAGE: '' },
      { OSV_IMAGE: 'mutable-tag' },
      { OSV_PR_RESULT: 'failure' },
      { OSV_PR_RESULT: 'cancelled' },
      { OSV_PR_RESULT: 'skipped' },
      { OSV_FULL_RESULT: 'success' },
      { EVENT_NAME: 'repository_dispatch' },
    ];
    for (const change of failures) {
      expect(
        evaluate('osv-decision', { ...osv, ...change }).status,
        JSON.stringify(change)
      ).not.toBe(0);
    }
    expect(
      evaluate('osv-decision', {
        ...osv,
        EVENT_NAME: 'merge_group',
        OSV_PR_RESULT: 'success',
        OSV_FULL_RESULT: 'skipped',
      }).status
    ).not.toBe(0);
  });

  it('rejects failed, cancelled, missing or skipped CodeQL, Semgrep and OSV results', () => {
    for (const resultName of ['OSV_RESULT', 'CODEQL_RESULT', 'SEMGREP_RESULT'] as const) {
      for (const result of ['failure', 'cancelled', 'skipped', '']) {
        expect(
          evaluate('security-summary', { ...summary, [resultName]: result }).status,
          `${resultName}: ${result}`
        ).not.toBe(0);
      }
    }
    for (const change of [
      { CHANGES_RESULT: 'failure' },
      { PINS_RESULT: 'skipped' },
      { OSV_IMAGE: '' },
      { SEMGREP_IMAGE: 'mutable-tag' },
      { OSV_ROUTE: '' },
      { SEMGREP_ROUTE: 'unknown' },
      { ACTIONS_ROUTE: '' },
      { JAVASCRIPT_ROUTE: 'unknown' },
    ]) {
      expect(
        evaluate('security-summary', { ...summary, ...change }).status,
        JSON.stringify(change)
      ).not.toBe(0);
    }
  });
});
