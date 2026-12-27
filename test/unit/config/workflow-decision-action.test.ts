import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

const action = resolve(import.meta.dirname, '../../../.github/actions/workflow-decision');
const image = `registry/scanner@sha256:${'aF09'.repeat(16)}`;
const events = ['pull_request', 'push', 'workflow_dispatch', 'merge_group', 'schedule'];
const scanned = 'Event-selected OSV scan and prerequisites completed successfully.\n';
const unaffected =
  'OSV classification was unaffected; selected scanner completed its explicit no-op.\n';
const summary =
  'Required security jobs and reviewed scanner pins completed successfully.\n' +
  'A false route is an explicit no-op, not a fresh scan; CodeQL completion does not assert zero alerts.\n';

function invoke(decision: string | undefined, env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [resolve(action, 'index.mjs')], {
    cwd: tmpdir(),
    encoding: 'utf8',
    env: { WORKFLOW_DECISION: decision, ...env },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function osvInputs(event = 'pull_request') {
  return {
    EVENT_NAME: event,
    CHANGES_RESULT: 'success',
    PINS_RESULT: 'success',
    OSV_ROUTE: 'true',
    OSV_IMAGE: image,
    OSV_PR_RESULT: event === 'pull_request' ? 'success' : 'skipped',
    OSV_FULL_RESULT: event === 'pull_request' ? 'skipped' : 'success',
  };
}

const securityInputs = {
  CHANGES_RESULT: 'success',
  PINS_RESULT: 'success',
  OSV_RESULT: 'success',
  CODEQL_RESULT: 'success',
  SEMGREP_RESULT: 'success',
  OSV_ROUTE: 'false',
  SEMGREP_ROUTE: 'true',
  ACTIONS_ROUTE: 'false',
  JAVASCRIPT_ROUTE: 'true',
  OSV_IMAGE: image,
  SEMGREP_IMAGE: image,
};

describe('Gallery workflow decision action', () => {
  it('declares the native Node 24 entrypoint', () => {
    const metadata = readFileSync(resolve(action, 'action.yaml'), 'utf8');
    expect(metadata).toContain('using: node24');
    expect(metadata).toContain('main: index.mjs');
  });

  it.each(events)('requires the selected scanner and skips the alternate for %s', (event) => {
    const env = osvInputs(event);
    expect(invoke('osv', env)).toEqual({ status: 0, stdout: scanned, stderr: '' });
    expect(invoke('osv', { ...env, OSV_ROUTE: 'false' })).toEqual({
      status: 0,
      stdout: unaffected,
      stderr: '',
    });
    expect(
      invoke('osv', { ...env, OSV_PR_RESULT: 'success', OSV_FULL_RESULT: 'success' }).status
    ).toBe(1);
    expect(
      invoke('osv', { ...env, OSV_PR_RESULT: 'skipped', OSV_FULL_RESULT: 'skipped' }).status
    ).toBe(1);
  });

  it.each([
    ['CHANGES_RESULT', 'Success'],
    ['PINS_RESULT', 'skipped'],
    ['OSV_ROUTE', 'FALSE'],
    ['OSV_ROUTE', ''],
    ['OSV_PR_RESULT', 'cancelled'],
    ['OSV_FULL_RESULT', undefined],
  ] as const)('rejects invalid OSV input %s = %s', (key, value) => {
    expect(invoke('osv', { ...osvInputs(), [key]: value })).toEqual({
      status: 1,
      stdout: '',
      stderr: '',
    });
  });

  it('accepts a security summary with explicit no-op routes and no event input', () => {
    expect(invoke('security', securityInputs)).toEqual({
      status: 0,
      stdout: summary,
      stderr: '',
    });
  });

  it.each(Object.keys(securityInputs))('requires security input %s', (key) => {
    expect(invoke('security', { ...securityInputs, [key]: undefined })).toEqual({
      status: 1,
      stdout: '',
      stderr: '',
    });
  });

  it.each([
    ['OSV_RESULT', 'failure'],
    ['CODEQL_RESULT', 'cancelled'],
    ['SEMGREP_RESULT', 'skipped'],
    ['OSV_ROUTE', ' true'],
    ['SEMGREP_ROUTE', 'TRUE'],
    ['ACTIONS_ROUTE', ''],
    ['JAVASCRIPT_ROUTE', 'false\n'],
  ] as const)('rejects invalid security input %s = %s', (key, value) => {
    expect(invoke('security', { ...securityInputs, [key]: value }).status).toBe(1);
  });

  it.each([
    'scanner:latest',
    image.slice(0, -1),
    `${image}a`,
    `${image}\n`,
    image.replace('@sha256:', '@SHA256:'),
    image.replace(/.$/, 'Ｇ'),
  ])('requires the exact digest suffix in both decisions: %j', (invalid) => {
    expect(invoke('osv', { ...osvInputs(), OSV_IMAGE: invalid }).status).toBe(1);
    expect(invoke('security', { ...securityInputs, OSV_IMAGE: invalid }).status).toBe(1);
    expect(invoke('security', { ...securityInputs, SEMGREP_IMAGE: invalid }).status).toBe(1);
  });

  it('keeps the unsupported event diagnostic and escapes unsafe text', () => {
    expect(invoke('osv', osvInputs('Pull_request'))).toEqual({
      status: 1,
      stdout: '',
      stderr: 'Unsupported OSV event: Pull_request\n',
    });
    expect(invoke('osv', osvInputs('other\r\n::error::##[warning]%0a\u001b')).stderr).toBe(
      'Unsupported OSV event: other\\u{d}\\u{a}\\u{3a}\\u{3a}error\\u{3a}\\u{3a}##\\u{5b}warning]\\u{25}0a\\u{1b}\n'
    );
  });

  it.each([undefined, '', 'Security'])('rejects a missing or unknown decision %s', (mode) => {
    expect(invoke(mode, securityInputs)).toEqual({
      status: 1,
      stdout: '',
      stderr: `Unsupported workflow decision: ${mode ?? ''}\n`,
    });
  });
});
