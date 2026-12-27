import { createHash } from 'node:crypto';
import { parse, type AnyNode, type Expression } from 'acorn';
import { fullAncestor } from 'acorn-walk';
import { NATIVE_TEMPLATE_CORPUS } from '../release/firefox-validation-report.ts';

// Digests cover the reviewed emitted functions, including parameters and all
// references, but ignore source positions, quoting and whitespace.
const functions = new Map([
  ['buildGalleryNode', '79e15cb81a0d95b9234bfcf2889e73815f1c6a3aa630418470988ec8520f927d'],
  ['galleryStaticTemplate', 'e670f57a9ca7a976226b2f374752302c86741eb1ef4e2ef4e8d85c268295091f'],
]);
const htmlApis = new Set([
  'innerHTML',
  'outerHTML',
  'srcdoc',
  'insertAdjacentHTML',
  'createContextualFragment',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
  'appendHTMLUnsafe',
  'prependHTMLUnsafe',
  'beforeHTMLUnsafe',
  'afterHTMLUnsafe',
  'replaceWithHTMLUnsafe',
  'streamHTMLUnsafe',
  'streamAppendHTMLUnsafe',
  'streamPrependHTMLUnsafe',
  'streamBeforeHTMLUnsafe',
  'streamAfterHTMLUnsafe',
  'streamReplaceWithHTMLUnsafe',
  'parseFromString',
  'write',
  'writeln',
]);

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function staticValue(node: Expression | null): unknown {
  if (
    node?.type === 'Literal' &&
    (typeof node.value === 'boolean' || typeof node.value === 'string')
  ) {
    return node.value;
  }
  if (node?.type === 'ArrayExpression') {
    return node.elements.map((value) => {
      if (value?.type === 'SpreadElement') {
        throw new Error('Spread in native template descriptor');
      }
      return staticValue(value);
    });
  }
  throw new Error('Nonliteral native template descriptor');
}

function staticName(node: AnyNode | undefined, computed: boolean): string | undefined {
  if (node?.type === 'Identifier' && !computed) {
    return node.name;
  }
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

function htmlUse(node: AnyNode): string | undefined {
  if (node.type === 'CallExpression') {
    const callee = node.callee;
    // The compiled Solid helpers take the target as their first argument.
    const member = callee.type === 'MemberExpression';
    const name = member ? staticName(callee.property, callee.computed) : staticName(callee, false);
    const offset = member ? 0 : 1;
    const key =
      name === 'setAttribute'
        ? node.arguments[offset]
        : name === 'setAttributeNS'
          ? node.arguments[offset + 1]
          : undefined;
    return staticName(key, true)?.toLowerCase() === 'srcdoc' ? 'srcdoc' : undefined;
  }
  if (node.type === 'ObjectPattern') {
    for (const property of node.properties) {
      if (property.type !== 'Property') {
        continue;
      }
      const key = staticName(property.key, property.computed);
      if (key && htmlApis.has(key)) {
        return key;
      }
    }
  }
  const key = node.type === 'MemberExpression' && staticName(node.property, node.computed);
  return key && htmlApis.has(key) ? key : undefined;
}

export function inspectBackgroundScript(source: string): void {
  fullAncestor(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }), (node) => {
    const api = htmlUse(node);
    if (api) {
      throw new Error('Unexpected HTML API in Firefox background: ' + api);
    }
  });
}

/** Return undefined only for a distribution with neither new helper. The caller then applies the legacy AST gate. */
export function inspectNativeTemplates(
  source: string,
  distribution: 'extension' | 'userscript' = 'extension'
): { calls: number; corpus: string } | undefined {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const reviewed = new Map<string, AnyNode>();
  const uses: { name: string; chain: AnyNode[] }[] = [];
  const writers: string[] = [];
  let body: AnyNode | undefined;
  fullAncestor(ast, (node, _state, ancestors) => {
    const api = htmlUse(node);
    if (api) {
      writers.push(api);
    }
    if (node.type === 'Identifier' && functions.has(node.name)) {
      uses.push({ name: node.name, chain: [...ancestors] });
    }
    if (node.type !== 'FunctionDeclaration' || !node.id || !functions.has(node.id.name)) {
      return;
    }
    const [program, statement, declaration] = ancestors;
    const [call, closure, block] = ancestors.slice(-4, -1);
    const wrapperMatches =
      distribution === 'extension'
        ? ancestors.length === 6 &&
          statement?.type === 'ExpressionStatement' &&
          statement.expression === call
        : ancestors.length === 7 &&
          statement?.type === 'VariableDeclaration' &&
          statement.declarations.length === 1 &&
          declaration?.type === 'VariableDeclarator' &&
          declaration.id.type === 'Identifier' &&
          declaration.id.name === 'XcomEnhancedGallery' &&
          declaration.init === call;
    if (
      !wrapperMatches ||
      program?.type !== 'Program' ||
      call?.type !== 'CallExpression' ||
      closure?.type !== 'FunctionExpression' ||
      call.callee !== closure ||
      block !== closure.body ||
      (body && block !== body)
    ) {
      throw new Error('Native template helper has an unreviewed scope');
    }
    body = block;
    const normalized = JSON.stringify(node, (key, value) =>
      ['start', 'end', 'raw', 'loc'].includes(key) ? undefined : value
    );
    if (reviewed.has(node.id.name) || digest(normalized) !== functions.get(node.id.name)) {
      throw new Error('Unreviewed native template helper');
    }
    reviewed.set(node.id.name, node);
  });
  if (!uses.length && !reviewed.size) {
    return undefined;
  }
  if (reviewed.size !== functions.size || writers.length) {
    throw new Error('Unexpected native template helper or HTML API: ' + writers.join(', '));
  }
  const descriptors: string[] = [];
  for (const { name, chain } of uses) {
    const ref = chain.at(-1),
      parent = chain.at(-2);
    if (
      parent?.type === 'FunctionDeclaration' &&
      parent === reviewed.get(name) &&
      parent.id === ref
    ) {
      continue;
    }
    if (parent?.type !== 'CallExpression' || parent.callee !== ref) {
      throw new Error('Native template helper escaped its binding');
    }
    if (name === 'buildGalleryNode') {
      if (
        !chain.some(
          (item) =>
            item === reviewed.get('buildGalleryNode') ||
            item === reviewed.get('galleryStaticTemplate')
        )
      ) {
        throw new Error('Unreviewed native builder caller');
      }
      continue;
    }
    const declaration = chain.at(-3);
    if (
      declaration?.type !== 'VariableDeclarator' ||
      declaration.init !== parent ||
      chain.at(-5) !== body ||
      parent.arguments.length !== 2
    ) {
      throw new Error('Unreviewed native template call');
    }
    const [spec, flag] = parent.arguments;
    if (
      spec?.type !== 'ArrayExpression' ||
      flag?.type !== 'Literal' ||
      typeof flag.value !== 'boolean'
    ) {
      throw new Error('Unexpected native template arguments');
    }
    descriptors.push(JSON.stringify([staticValue(spec), flag.value]));
  }
  const corpus = digest(JSON.stringify(descriptors.sort()));
  if (
    descriptors.length !== NATIVE_TEMPLATE_CORPUS.directCalls ||
    corpus !== NATIVE_TEMPLATE_CORPUS.digest
  ) {
    throw new Error('Native template corpus requires independent DOM equivalence review');
  }
  return { calls: descriptors.length, corpus };
}
