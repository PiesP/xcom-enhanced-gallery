// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { inspectNativeTemplates } from '../../../scripts/check/firefox-native-templates.ts';
import { validateFinalFirefoxZip } from '../../../scripts/release/firefox-final-zip.ts';
import {
  FINAL_FIREFOX_ZIP,
  LINTER_VERSION,
  verifyFinalFirefoxHandoff,
} from '../../../scripts/release/firefox-validation-report.ts';

const { fixtureCorpus } = vi.hoisted(() => ({
  // SHA-256 of the sorted canonical call array containing [["div",[]],false].
  fixtureCorpus: 'a5f9e413cfb5d8b82636fbd027d9bf767f1935eeba2f14fa98f7eec5716ce8db',
}));

vi.mock('../../../scripts/release/firefox-validation-report.ts', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../scripts/release/firefox-validation-report.ts')
  >()),
  NATIVE_TEMPLATE_CORPUS: { directCalls: 1, digest: fixtureCorpus },
}));

// This fixture uses the compiled helper under review. Keep a small independent
// corpus here. The final ZIP verifier checks the production corpus separately.
const helpers = `
function buildGalleryNode(doc, spec) {
  if (typeof spec === "string") return doc.createTextNode(spec);
  const [name, attributes, ...children] = spec;
  if (typeof attributes === "string") return doc.createComment(attributes);
  const element = name.startsWith("svg:") ? doc.createElementNS("http://www.w3.org/2000/svg", name.slice(4)) : doc.createElement(name);
  for (const [key, value, namespace] of attributes) if (namespace) element.setAttributeNS(namespace, key, value);
  else element.setAttribute(key, value);
  const parent = name === "template" ? element.content : element;
  for (const child of children) parent.appendChild(buildGalleryNode(doc, child));
  return element;
  }
function galleryStaticTemplate(spec, importNode) {
  let copy;
  const clone = () => {
  \tif (!copy) {
  \t\tconst node = buildGalleryNode(document.createElement("template").content.ownerDocument, spec);
  \t\tcopy = importNode ? () => untrack(() => document.importNode(node, true)) : node.cloneNode.bind(node, true);
  \t}
  \treturn copy();
  };
  return Object.assign(clone, { cloneNode: clone });
  }
`;
const call = 'const view = galleryStaticTemplate(["div", []], false);';
const iife = (body: string) => `(function () { ${helpers} ${body} })();`;
const sourceSha = 'a'.repeat(40);
const extensionVersion = '2.4.0';
const roots: string[] = [];
const cleanLinterResult = {
  summary: { errors: 0, warnings: 0, notices: 0 },
  metadata: { version: extensionVersion },
  errors: [],
  notices: [],
  warnings: [],
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'xeg-firefox-native-'));
  roots.push(root);
  return root;
}

function packageFixture(entries: Record<string, string>) {
  const root = fixtureRoot();
  const inputDir = join(root, 'input');
  const zip = join(root, 'extension.zip');
  const evidence = join(root, 'evidence');
  const files = {
    'content.js': iife(call),
    'background.js': 'export const ready = true;',
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      version: extensionVersion,
      background: { scripts: ['background.js'], type: 'module' },
      content_scripts: [
        {
          matches: ['https://example.test/*'],
          js: ['content.js'],
          run_at: 'document_end',
        },
      ],
    }),
    ...entries,
  };
  mkdirSync(inputDir);
  for (const [name, source] of Object.entries(files)) {
    const path = join(inputDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  execFileSync('zip', ['-q', zip, ...Object.keys(files)], { cwd: inputDir });
  return { root, zip, evidence };
}

describe('native static template proof', () => {
  it('accepts the reviewed extension and userscript wrappers only in their own distributions', () => {
    const extension = iife(call);
    const userscript = `var XcomEnhancedGallery = ${extension}`;
    const expected = { calls: 1, corpus: fixtureCorpus };

    expect(inspectNativeTemplates(extension)).toEqual(expected);
    expect(inspectNativeTemplates(userscript, 'userscript')).toEqual(expected);
    expect(() => inspectNativeTemplates(userscript)).toThrow('unreviewed scope');
    expect(() => inspectNativeTemplates(extension, 'userscript')).toThrow('unreviewed scope');
    expect(inspectNativeTemplates('void 0;')).toBeUndefined();
  });

  it.each([
    ['changed descriptor', call.replace('"div"', '"label"'), /corpus/],
    ['changed clone mode', call.replace('false', 'true'), /corpus/],
    ['additional call', `${call} ${call.replace('view', 'another')}`, /corpus/],
    ['missing call', '', /corpus/],
    ['dynamic descriptor', call.replace('["div", []]', 'descriptor'), /arguments/],
    ['nested nonliteral', call.replace('"div"', 'nodeName'), /Nonliteral/],
    ['spread descriptor', call.replace('["div", []]', '[...descriptors]'), /Spread/],
    ['dynamic flag', call.replace('false', 'cloneFlag'), /arguments/],
    ['indirect factory binding', `${call} const alias = galleryStaticTemplate;`, /escaped/],
    ['indirect builder binding', `${call} const alias = buildGalleryNode;`, /escaped/],
    ['foreign builder caller', `${call} buildGalleryNode(doc, ["div", []]);`, /builder caller/],
    ['nested factory caller', `function nested() { ${call} } ${call}`, /template call/],
    [
      'unbound factory result',
      `${call} galleryStaticTemplate(["div", []], false);`,
      /template call/,
    ],
    ['HTML property assignment', `${call} node.innerHTML = "text";`, /HTML API/],
    ['computed HTML property assignment', `${call} node["outerHTML"] = "text";`, /HTML API/],
    ['iframe HTML property', `${call} node.srcdoc = "text";`, /HTML API: srcdoc/],
    ['template-literal HTML property', `${call} node[\`srcdoc\`] = "text";`, /HTML API: srcdoc/],
    ['destructured HTML API', `${call} const { insertAdjacentHTML: insert } = node;`, /HTML API/],
    ['HTML attribute', `${call} node.setAttribute("SRCDOC", "text");`, /HTML API: srcdoc/],
    [
      'namespaced attribute method',
      `${call} node.setAttributeNS(null, "srcdoc", "text");`,
      /HTML API: srcdoc/,
    ],
    ['Solid attribute helper', `${call} setAttribute(node, "srcdoc", "text");`, /HTML API: srcdoc/],
    [
      'Solid namespaced attribute helper',
      `${call} setAttributeNS(node, null, "srcdoc", "text");`,
      /HTML API: srcdoc/,
    ],
    ['unsafe element parser', `${call} node.setHTMLUnsafe("text");`, /HTML API/],
    ['unsafe document parser', `${call} Document.parseHTMLUnsafe("text");`, /HTML API/],
    ['unsafe adjacent HTML parser', `${call} node.appendHTMLUnsafe("text");`, /HTML API/],
    ['unsafe streaming HTML parser', `${call} node.streamHTMLUnsafe();`, /HTML API/],
    [
      'additional DOM parser',
      `${call} new DOMParser().parseFromString("text", "text/html");`,
      /HTML API/,
    ],
  ])('rejects %s', (_name, body, message) => {
    expect(() => inspectNativeTemplates(iife(body))).toThrow(message);
  });

  it('allows browser-sanitized APIs and unrelated string arguments', () => {
    const body = `${call}
      node.setHTML("text");
      Document.parseHTML("text");
      node.appendHTML("text");
      node.streamHTML();
      node.setAttribute("title", "srcdoc");
      log("innerHTML");`;
    expect(inspectNativeTemplates(iife(body))).toEqual({ calls: 1, corpus: fixtureCorpus });
  });

  it('rejects changes to the reviewed packaged builder', () => {
    const changed = iife(call).replace(
      'doc.createTextNode(spec)',
      'doc.createTextNode(String(spec))'
    );
    expect(() => inspectNativeTemplates(changed)).toThrow('Unreviewed native template helper');
  });
});

describe('native Firefox ZIP validation', () => {
  it.each([
    [
      'unexpected manifest entrypoint',
      {
        'manifest.json': JSON.stringify({
          version: extensionVersion,
          manifest_version: 3,
          background: { scripts: ['background.js'], type: 'module' },
          content_scripts: [{ js: ['content.js'] }],
          devtools_page: 'extra',
        }),
      },
      /Unreviewed Firefox manifest entrypoint/,
    ],
    ['unexpected JavaScript', { 'nested/extra.mjs': 'export {};' }, /Unreviewed executable member/],
    ['unexpected HTML', { 'panel.html': '<p>Panel</p>' }, /Unreviewed executable member/],
    ['background HTML API', { 'background.js': 'node.innerHTML = "text";' }, /Firefox background/],
    [
      'background HTML attribute',
      { 'background.js': 'node.setAttribute("srcdoc", "text");' },
      /Firefox background: srcdoc/,
    ],
  ])('rejects %s before executing the linter', (_name, entries, message) => {
    const { zip, evidence } = packageFixture(entries);
    expect(() => validateFinalFirefoxZip(zip, sourceSha, extensionVersion, evidence)).toThrow(
      message
    );
  });

  it('writes a source-bound zero-warning report with the exact executable inventory', () => {
    const { root, zip, evidence } = packageFixture({});
    const linter = join(root, 'linter.cjs');
    writeFileSync(
      linter,
      `#!/usr/bin/env node\nconsole.log(process.argv[2] === '--version' ? '${LINTER_VERSION}' : ${JSON.stringify(JSON.stringify(cleanLinterResult))});\n`
    );
    chmodSync(linter, 0o755);

    validateFinalFirefoxZip(zip, sourceSha, extensionVersion, evidence, linter);
    expect(JSON.parse(readFileSync(join(evidence, 'addons-linter.json'), 'utf8'))).toEqual(
      cleanLinterResult
    );
    expect(
      JSON.parse(readFileSync(join(evidence, 'firefox-final-zip.json'), 'utf8'))
    ).toMatchObject({
      accepted: true,
      sourceSha,
      extensionVersion,
      zip: { sha256: createHash('sha256').update(readFileSync(zip)).digest('hex') },
      linter: { version: LINTER_VERSION, result: cleanLinterResult },
      disposition: {
        code: 'NATIVE_STATIC_TEMPLATES',
        file: 'content.js',
        directCalls: 1,
        corpus: fixtureCorpus,
      },
    });
  });

  it('requires the real corpus, byte identity and empty findings at the protected handoff', async () => {
    const actual = await vi.importActual<
      typeof import('../../../scripts/release/firefox-validation-report.ts')
    >('../../../scripts/release/firefox-validation-report.ts');
    const root = fixtureRoot();
    const zip = join(root, FINAL_FIREFOX_ZIP);
    const evidence = join(root, 'release-bundle', 'validation');
    mkdirSync(dirname(zip), { recursive: true });
    mkdirSync(evidence, { recursive: true });
    writeFileSync(zip, 'retained package bytes');
    const disposition = {
      code: 'NATIVE_STATIC_TEMPLATES',
      file: 'content.js',
      directCalls: 48,
      corpus: actual.NATIVE_TEMPLATE_CORPUS.digest,
    };
    const report = {
      schemaVersion: 1,
      accepted: true,
      sourceSha,
      extensionVersion,
      zip: {
        path: FINAL_FIREFOX_ZIP,
        sha256: createHash('sha256').update(readFileSync(zip)).digest('hex'),
      },
      linter: {
        version: LINTER_VERSION,
        command: ['addons-linter', '--output', 'json', FINAL_FIREFOX_ZIP],
        result: cleanLinterResult,
      },
      disposition,
    };
    const write = (
      raw: typeof cleanLinterResult | ReturnType<typeof withUnexpectedWarning>,
      value: unknown
    ) => {
      writeFileSync(join(evidence, 'addons-linter.json'), JSON.stringify(raw));
      writeFileSync(join(evidence, 'firefox-final-zip.json'), JSON.stringify(value));
    };
    function withUnexpectedWarning() {
      return {
        ...cleanLinterResult,
        summary: { ...cleanLinterResult.summary, warnings: 1 },
        warnings: [{ code: 'NEW_WARNING' }],
      };
    }

    write(cleanLinterResult, report);
    expect(() => verifyFinalFirefoxHandoff(root, sourceSha, extensionVersion)).not.toThrow();
    for (const invalid of [
      { corpus: fixtureCorpus },
      { directCalls: 46 },
      { directCalls: 47 },
      { directCalls: 49 },
    ]) {
      write(cleanLinterResult, { ...report, disposition: { ...disposition, ...invalid } });
      expect(() => verifyFinalFirefoxHandoff(root, sourceSha, extensionVersion)).toThrow('proof');
    }
    const warning = withUnexpectedWarning();
    write(warning, { ...report, linter: { ...report.linter, result: warning } });
    expect(() => verifyFinalFirefoxHandoff(root, sourceSha, extensionVersion)).toThrow('warning');
    write(cleanLinterResult, report);
    writeFileSync(zip, 'changed package bytes');
    expect(() => verifyFinalFirefoxHandoff(root, sourceSha, extensionVersion)).toThrow(
      'does not match'
    );
  });
});
