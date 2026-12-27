function isRoute(value: string | undefined): boolean {
  return value === 'true' || value === 'false';
}

function hasDigestSuffix(value: string | undefined): boolean {
  return /@sha256:[0-9a-fA-F]{64}$/.test(value ?? '');
}

function safeDiagnostic(value: string | undefined): string {
  // Keep invalid values on one log line and escape workflow-command syntax.
  return (value ?? '').replace(
    /[:[%\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`
  );
}

function validateOsv(env: NodeJS.ProcessEnv): number {
  const {
    CHANGES_RESULT,
    PINS_RESULT,
    OSV_ROUTE,
    OSV_IMAGE,
    EVENT_NAME,
    OSV_PR_RESULT,
    OSV_FULL_RESULT,
  } = env;
  if (
    CHANGES_RESULT !== 'success' ||
    PINS_RESULT !== 'success' ||
    !isRoute(OSV_ROUTE) ||
    !hasDigestSuffix(OSV_IMAGE)
  ) {
    return 1;
  }

  let selected;
  let alternate;
  switch (EVENT_NAME) {
    case 'pull_request':
      selected = OSV_PR_RESULT;
      alternate = OSV_FULL_RESULT;
      break;
    case 'push':
    case 'workflow_dispatch':
    case 'merge_group':
    case 'schedule':
      selected = OSV_FULL_RESULT;
      alternate = OSV_PR_RESULT;
      break;
    default:
      console.error(`Unsupported OSV event: ${safeDiagnostic(EVENT_NAME)}`);
      return 1;
  }
  if (selected !== 'success' || alternate !== 'skipped') {
    return 1;
  }

  console.log(
    OSV_ROUTE === 'false'
      ? 'OSV classification was unaffected; selected scanner completed its explicit no-op.'
      : 'Event-selected OSV scan and prerequisites completed successfully.'
  );
  return 0;
}

function validateSecurity(env: NodeJS.ProcessEnv): number {
  const results = [
    env.CHANGES_RESULT,
    env.PINS_RESULT,
    env.OSV_RESULT,
    env.CODEQL_RESULT,
    env.SEMGREP_RESULT,
  ];
  const routes = [env.OSV_ROUTE, env.SEMGREP_ROUTE, env.ACTIONS_ROUTE, env.JAVASCRIPT_ROUTE];
  if (
    !results.every((result) => result === 'success') ||
    !routes.every(isRoute) ||
    !hasDigestSuffix(env.OSV_IMAGE) ||
    !hasDigestSuffix(env.SEMGREP_IMAGE)
  ) {
    return 1;
  }

  console.log('Required security jobs and reviewed scanner pins completed successfully.');
  console.log(
    'A false route is an explicit no-op, not a fresh scan; CodeQL completion does not assert zero alerts.'
  );
  return 0;
}

export function runDecision(env: NodeJS.ProcessEnv): number {
  switch (env.WORKFLOW_DECISION) {
    case 'osv':
      return validateOsv(env);
    case 'security':
      return validateSecurity(env);
    default:
      console.error(`Unsupported workflow decision: ${safeDiagnostic(env.WORKFLOW_DECISION)}`);
      return 1;
  }
}
