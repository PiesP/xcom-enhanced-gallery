import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import manifest from '../../../tooling/firefox-release/package.json' with { type: 'json' };
import { inspectStaticTemplate } from '../../../scripts/check/firefox-static-template.ts';
import { validateFinalFirefoxZip } from '../../../scripts/release/firefox-final-zip.ts';
import {
  assessLinterResult,
  FINAL_FIREFOX_ZIP,
  LINTER_VERSION,
  verifyFinalFirefoxHandoff,
} from '../../../scripts/release/firefox-validation-report.ts';

const source = `(function(){
function template(html, isImportNode, isSVG, isMathML) {
  const create = () => {
    const t = isMathML ? document.createElementNS('ns', 'template') : document.createElement('template');
    t.innerHTML = html;
    return t.content.firstChild;
  };
  return create;
}
const a = template('<p>');
const b = template(\`<span>\`);
})();`;
const guardedAssignment = 't.innerHTML = policy ? policy.createHTML(html) : html;';
const guardedSource = source
  .replace('function template(', 'var policy;\nfunction template(')
  .replace('t.innerHTML = html;', guardedAssignment);
const sha = 'a'.repeat(40);
const version = '2.3.10';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function linter(line: number, column: number) {
  return {
    summary: { errors: 0, warnings: 1, notices: 0 },
    metadata: { version },
    errors: [],
    notices: [],
    warnings: [
      {
        code: 'UNSAFE_VAR_ASSIGNMENT',
        message: 'Unsafe assignment to innerHTML',
        file: 'content.js',
        line,
        column,
      },
    ],
  };
}

describe('final Firefox ZIP static HTML disposition', () => {
  it('requires the exact addons-linter version pinned by the project', () => {
    expect(LINTER_VERSION).toBe(manifest.devDependencies['addons-linter']);
  });

  it('accepts direct static factory calls after benign relocation and factory rename', () => {
    expect(inspectStaticTemplate(source).calls).toBe(2);
    expect(
      inspectStaticTemplate(
        `\n\n${source.replaceAll('template(html', 'markup(html').replaceAll('= template(', '= markup(')}`
      ).calls
    ).toBe(2);
  });

  it('accepts an inactive policy and an unrelated sibling URL helper parameter', () => {
    const withUrlHelper = guardedSource.replace(
      'const a =',
      'function urlAllowed(url, policy) { return policy.allowed.has(url); } const a ='
    );
    expect(inspectStaticTemplate(withUrlHelper)).toEqual({
      line: 6,
      column: 5,
      calls: 2,
      assignment: 'inactive-policy',
    });
  });

  it.each([
    ['initialized policy', guardedSource.replace('var policy;', 'var policy = undefined;')],
    [
      'global policy',
      guardedSource
        .replace('var policy;\n', '')
        .replace('(function(){', 'var policy; (function(){'),
    ],
    [
      'factory-local policy',
      guardedSource
        .replace('var policy;\n', '')
        .replace('  const create', '  var policy; const create'),
    ],
    ['parameter on bundle wrapper', guardedSource.replace('(function(){', '(function(policy){')],
    ['invoked with arguments', guardedSource.replace('})();', '})(undefined);')],
    ['policy redeclaration', guardedSource.replace('const a =', 'var policy; const a =')],
    [
      'sibling function name sharing its own parameter',
      guardedSource.replace('const a =', 'function policy(policy) {} const a ='),
    ],
    ['policy write', guardedSource.replace('const a =', 'policy = external; const a =')],
    ['destructuring write', guardedSource.replace('const a =', '({policy} = external); const a =')],
    [
      'iteration write',
      guardedSource.replace('const a =', 'for (policy of external) {} const a ='),
    ],
    ['policy escape', guardedSource.replace('const a =', 'use(policy); const a =')],
    [
      'sibling closure with outer policy access',
      guardedSource.replace('const a =', 'function update(){ policy = external; } const a ='),
    ],
    [
      'shadowed policy',
      guardedSource.replace(guardedAssignment, 'const {policy} = external; ' + guardedAssignment),
    ],
    ['direct eval', guardedSource.replace('const a =', 'eval(program); const a =')],
    ['with scope', guardedSource.replace('const a =', 'with (external) {} const a =')],
    [
      'optional method call',
      guardedSource.replace('policy.createHTML(html)', 'policy.createHTML?.(html)'),
    ],
    [
      'optional receiver',
      guardedSource.replace('policy.createHTML(html)', 'policy?.createHTML(html)'),
    ],
    [
      'computed method',
      guardedSource.replace('policy.createHTML(html)', "policy['createHTML'](html)"),
    ],
    [
      'extra argument',
      guardedSource.replace('policy.createHTML(html)', 'policy.createHTML(html, external)'),
    ],
    [
      'different call input',
      guardedSource.replace('policy.createHTML(html)', 'policy.createHTML(external)'),
    ],
    ['different alternate input', guardedSource.replace(': html;', ': external;')],
    [
      'HTML parameter rebound',
      guardedSource.replace(guardedAssignment, '({html} = external); ' + guardedAssignment),
    ],
    [
      'unrelated dynamic factory call',
      guardedSource.replace("template('<p>')", 'template(external)'),
    ],
  ])('rejects an unreviewed conditional sink with %s', (_case, changed) => {
    expect(() => inspectStaticTemplate(changed)).toThrow();
  });

  it.each([
    ['dynamic input', source.replace("template('<p>')", 'template(userHtml)')],
    [
      'implicit sloppy-mode parameter alias',
      source.replace('  const create =', '  arguments[0] = userHtml; const create ='),
    ],
    ['alias', source.replace('const a =', 'const alias = template; const a =')],
    ['escape', source.replace('const a =', 'consume(template); const a =')],
    [
      'escape outside an unrelated shadow block',
      source.replace(
        'const a =',
        'function f(){ {const template = 1;} consume(template); } const a ='
      ),
    ],
    [
      'escape after an unrelated loop binding',
      source.replace(
        'const a =',
        'function f(){for(const template of [1]){} consume(template);} const a ='
      ),
    ],
    [
      'escape from a default parameter before a body var shadow',
      source.replace(
        'const a =',
        'function f(value = consume(template)){var template = 1;} const a ='
      ),
    ],
    [
      'unmodeled switch binding and after-switch escape',
      source.replace(
        'const a =',
        'function f(){switch(value){case 1: const template = 1;} consume(template);} const a ='
      ),
    ],
    ['extra sink', source.replace('const a =', "other.outerHTML = '<p>'; const a =")],
    ['computed sink', source.replace('const a =', "other['innerHTML'] = '<p>'; const a =")],
    [
      'rebound HTML parameter',
      source.replace('t.innerHTML = html;', 'html = userHtml; t.innerHTML = html;'),
    ],
    [
      'shadowed HTML parameter',
      source.replace('t.innerHTML = html;', 'const html = externalInput; t.innerHTML = html;'),
    ],
    ['creator HTML parameter', source.replace('const create = () =>', 'const create = (html) =>')],
    [
      'creator returned without a direct const binding',
      source
        .replace('const create = () => {', 'return (() => {')
        .replace('  return create;', '  });'),
    ],
    [
      'factory escape after an unrelated shadow',
      source.replace(
        'const a =',
        'function f(){const template = 1;} const alias = template; const a ='
      ),
    ],
    [
      'destructured HTML binding',
      source.replace('t.innerHTML = html;', 'const { html } = externalInput; t.innerHTML = html;'),
    ],
    [
      'compound HTML write',
      source.replace('t.innerHTML = html;', 'html ||= externalInput; t.innerHTML = html;'),
    ],
    [
      'misbound template receiver',
      source
        .replace('const t = isMathML', 'const other = externalInput; { const t = isMathML')
        .replace('t.innerHTML = html;', '} const t = other; t.innerHTML = html;'),
    ],
    [
      'extra HTML call',
      source.replace('const a =', "other.insertAdjacentHTML('beforeend', '<p>'); const a ="),
    ],
    [
      'extra HTML fragment parser',
      source.replace('const a =', "range.createContextualFragment('<p>'); const a ="),
    ],
    [
      'computed HTML fragment parser',
      source.replace('const a =', "range['createContextualFragment']('<p>'); const a ="),
    ],
  ])('rejects %s', (_case, changed) => {
    expect(() => inspectStaticTemplate(changed)).toThrow();
  });

  it.each([
    "shadowRoot.setHTMLUnsafe('<p>fixture</p>')",
    "Document['parseHTMLUnsafe']('<p>fixture</p>')",
    "new DOMParser().parseFromString('<p>fixture</p>', 'text/html')",
  ])('requires review of the additional parser call %s', (call) => {
    expect(() => inspectStaticTemplate(source + call)).toThrow('Unreviewed HTML-writing call');
  });

  it('rejects shadowed HTML and receiver bindings for the expected structural reason', () => {
    expect(() =>
      inspectStaticTemplate(
        source.replace('t.innerHTML = html;', 'const html = externalInput; t.innerHTML = html;')
      )
    ).toThrow('parameter or receiver binding was shadowed');
    expect(() =>
      inspectStaticTemplate(
        source
          .replace('const t = isMathML', 'const other = externalInput; { const t = isMathML')
          .replace('t.innerHTML = html;', '} const t = other; t.innerHTML = html;')
      )
    ).toThrow('receiver is not a template element');
  });

  it('rejects a new linter error, warning or notice and accepts only the reviewed sink', () => {
    const sink = inspectStaticTemplate(source);
    const accepted = linter(sink.line, sink.column);
    expect(() => assessLinterResult(accepted, version, sink)).not.toThrow();
    expect(() =>
      assessLinterResult(
        {
          ...accepted,
          errors: [{ code: 'NEW_ERROR' }],
          summary: { errors: 1, warnings: 1, notices: 0 },
        },
        version,
        sink
      )
    ).toThrow('errors');
    expect(() =>
      assessLinterResult(
        {
          ...accepted,
          warnings: [...accepted.warnings, { code: 'NEW_WARNING' }],
          summary: { errors: 0, warnings: 2, notices: 0 },
        },
        version,
        sink
      )
    ).toThrow('warning');
    expect(() =>
      assessLinterResult(
        {
          ...accepted,
          notices: [{ code: 'NEW_NOTICE' }],
          summary: { errors: 0, warnings: 1, notices: 1 },
        },
        version,
        sink
      )
    ).toThrow('notice');
    expect(() => assessLinterResult(linter(sink.line + 1, sink.column), version, sink)).toThrow(
      'warning'
    );
  });

  it('refuses changed ZIP bytes or an unrelated passing report at publication handoff', () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-firefox-handoff-'));
    roots.push(root);
    const zip = join(root, FINAL_FIREFOX_ZIP);
    const evidence = join(root, 'release-bundle/validation');
    mkdirSync(join(root, 'release-bundle/release'), { recursive: true });
    mkdirSync(evidence, { recursive: true });
    writeFileSync(zip, 'original ZIP bytes');
    const sink = inspectStaticTemplate(source);
    const result = linter(sink.line, sink.column);
    const report = {
      schemaVersion: 1,
      accepted: true,
      sourceSha: sha,
      extensionVersion: version,
      zip: {
        path: FINAL_FIREFOX_ZIP,
        sha256: createHash('sha256').update('original ZIP bytes').digest('hex'),
      },
      linter: {
        version: LINTER_VERSION,
        command: ['addons-linter', '--output', 'json', FINAL_FIREFOX_ZIP],
        result,
      },
      disposition: {
        code: 'UNSAFE_VAR_ASSIGNMENT',
        file: 'content.js',
        sink: 'Solid template factory: template.innerHTML = html',
        dataFlow:
          'Every direct factory HTML input is a static string or interpolation-free template literal; aliases and escapes are rejected.',
        line: sink.line,
        column: sink.column,
        directCalls: 2,
      },
    };
    writeFileSync(join(evidence, 'addons-linter.json'), JSON.stringify(result));
    writeFileSync(join(evidence, 'firefox-final-zip.json'), JSON.stringify(report));
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).not.toThrow();
    const inactiveDisposition = {
      ...report.disposition,
      sink: 'Solid template factory: template.innerHTML = policy ? policy.createHTML(html) : html',
      dataFlow:
        report.disposition.dataFlow +
        ' The uninitialized IIFE-local policy has no writes or other references, so only the HTML parameter reaches the sink.',
    };
    writeFileSync(
      join(evidence, 'firefox-final-zip.json'),
      JSON.stringify({ ...report, disposition: inactiveDisposition })
    );
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).not.toThrow();
    writeFileSync(
      join(evidence, 'firefox-final-zip.json'),
      JSON.stringify({
        ...report,
        disposition: { ...inactiveDisposition, dataFlow: report.disposition.dataFlow },
      })
    );
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).toThrow('warning disposition');

    writeFileSync(
      join(evidence, 'firefox-final-zip.json'),
      JSON.stringify({ ...report, linter: { ...report.linter, version: '0.0.0' } })
    );
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).toThrow('does not match');
    writeFileSync(join(evidence, 'firefox-final-zip.json'), JSON.stringify(report));
    expect(() => verifyFinalFirefoxHandoff(root, 'b'.repeat(40), version)).toThrow(
      'does not match'
    );
    const unreviewed = {
      ...result,
      notices: [{ code: 'NEW_NOTICE' }],
      summary: { errors: 0, warnings: 1, notices: 1 },
    };
    writeFileSync(join(evidence, 'addons-linter.json'), JSON.stringify(unreviewed));
    writeFileSync(
      join(evidence, 'firefox-final-zip.json'),
      JSON.stringify({ ...report, linter: { ...report.linter, result: unreviewed } })
    );
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).toThrow('notice');
    writeFileSync(join(evidence, 'addons-linter.json'), JSON.stringify(result));
    writeFileSync(join(evidence, 'firefox-final-zip.json'), JSON.stringify(report));
    writeFileSync(zip, 'changed ZIP bytes');
    expect(() => verifyFinalFirefoxHandoff(root, sha, version)).toThrow('does not match');
  });

  it('refuses a ZIP modified by the linter during validation', () => {
    const root = mkdtempSync(join(tmpdir(), 'xeg-firefox-race-'));
    roots.push(root);
    const input = join(root, 'input');
    const evidence = join(root, 'evidence');
    mkdirSync(input);
    writeFileSync(join(input, 'content.js'), source);
    writeFileSync(join(input, 'manifest.json'), JSON.stringify({ version }));
    const zip = join(root, 'addon.zip');
    execFileSync('zip', ['-q', zip, 'content.js', 'manifest.json'], { cwd: input });
    const sink = inspectStaticTemplate(source);
    const fakeLinter = join(root, 'linter.cjs');
    writeFileSync(
      fakeLinter,
      `#!/usr/bin/env node\nconst fs = require('node:fs');\nif (process.argv[2] === '--version') { console.log('${LINTER_VERSION}'); process.exit(0); }\nfs.appendFileSync(process.argv[4], 'x');\nprocess.stdout.write(${JSON.stringify(JSON.stringify(linter(sink.line, sink.column)))});\n`
    );
    chmodSync(fakeLinter, 0o755);
    expect(() => validateFinalFirefoxZip(zip, sha, version, evidence, fakeLinter)).toThrow(
      'changed during validation'
    );
    expect(existsSync(join(evidence, 'addons-linter.json'))).toBe(true);
    expect(existsSync(join(evidence, 'firefox-final-zip.json'))).toBe(false);
  });
});
