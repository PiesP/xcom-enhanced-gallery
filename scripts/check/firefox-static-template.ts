import { parse } from 'acorn';
import { fullAncestor } from 'acorn-walk';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type LocatedNode = { node: Node; ancestors: Node[] };

function child(node: Node, key: string): Node {
  const value = node[key];
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    throw new Error(`Unreviewed Solid template shape: missing ${key}`);
  }
  return value as Node;
}

function name(node: Node): string | undefined {
  return node.type === 'Identifier' ? (node.name as string) : undefined;
}

function member(node: Node, property: string): boolean {
  if (node.type !== 'MemberExpression') {
    return false;
  }
  const key = child(node, 'property');
  return node.computed === false
    ? name(key) === property
    : key.type === 'Literal' && key.value === property;
}

function templateElementCall(node: Node, method: string): boolean {
  if (node.type !== 'CallExpression' || !member(child(node, 'callee'), method)) {
    return false;
  }
  const callee = child(node, 'callee');
  if (name(child(callee, 'object')) !== 'document') {
    return false;
  }
  const args = node.arguments;
  if (!Array.isArray(args)) {
    return false;
  }
  const last = args.at(-1) as Node | undefined;
  return last?.type === 'Literal' && last.value === 'template';
}

function isFunction(node: Node): boolean {
  return ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(
    node.type
  );
}

function shadowsFactory(chain: Node[], factory: Node, factoryName: string): boolean {
  // A local binding in an enclosing function wins over the IIFE-level Solid factory.
  for (const scope of chain.filter(isFunction).reverse()) {
    if (scope === factory) {
      continue;
    }
    const params = scope.params;
    if (Array.isArray(params) && params.some((param) => name(param as Node) === factoryName)) {
      return true;
    }
    let local = false;
    fullAncestor(scope, (value, _state, ancestors) => {
      const node = value as Node;
      if (node.type !== 'VariableDeclarator' || name(child(node, 'id')) !== factoryName) {
        return;
      }
      const owner = [...ancestors]
        .slice(0, -1)
        .reverse()
        .find((item) => isFunction(item as Node));
      const declaration = ancestors.at(-2) as Node | undefined;
      const directBlock = ancestors.at(-3) as Node | undefined;
      // Only proven function-body var scope or direct lexical-block bindings
      // may shadow this one factory name. Loop/switch/static-block declarations
      // have other scopes and require review instead of hiding a reference.
      const bindingScope =
        declaration?.kind === 'var'
          ? child(scope, 'body')
          : directBlock?.type === 'BlockStatement' &&
              Array.isArray(directBlock.body) &&
              directBlock.body.includes(declaration)
            ? directBlock
            : undefined;
      const staticBlock = ancestors.some((item) => (item as Node).type === 'StaticBlock');
      if (!staticBlock && owner === scope && bindingScope && chain.includes(bindingScope as Node)) {
        local = true;
      }
    });
    if (local) {
      return true;
    }
  }
  return false;
}

function isSiblingParameterReference(chain: Node[], body: Node, factory: Node): boolean {
  const siblingIndex = chain.indexOf(body) + 1;
  const sibling = chain[siblingIndex];
  const location = chain[siblingIndex + 1];
  if (sibling?.type !== 'FunctionDeclaration' || sibling === factory || !location) {
    return false;
  }
  const params = sibling.params;
  // Simple parameters bind the entire sibling body without exposing the outer
  // policy in a separate parameter initializer scope.
  return (
    Array.isArray(params) &&
    params.every((param: Node) => param.type === 'Identifier') &&
    params.some((param: Node) => name(param) === 'policy') &&
    (params.includes(location) || location === sibling.body)
  );
}

function inactivePolicyInputs(
  conditional: Node,
  factory: Node,
  ancestors: Node[],
  identifiers: LocatedNode[],
  dynamicScopes: Node[][]
): Node[] {
  const [, statement, invocation, wrapper, body, directFactory] = ancestors;
  const test = child(conditional, 'test');
  const consequent = child(conditional, 'consequent');
  const method = consequent.type === 'CallExpression' && child(consequent, 'callee');
  const args = consequent.arguments;
  if (
    name(test) !== 'policy' ||
    !method ||
    method.type !== 'MemberExpression' ||
    method.computed !== false ||
    method.optional !== false ||
    consequent.optional !== false ||
    name(child(method, 'property')) !== 'createHTML' ||
    name(child(method, 'object')) !== 'policy' ||
    !Array.isArray(args) ||
    args.length !== 1 ||
    statement?.type !== 'ExpressionStatement' ||
    invocation?.type !== 'CallExpression' ||
    invocation.optional !== false ||
    !Array.isArray(invocation.arguments) ||
    invocation.arguments.length !== 0 ||
    wrapper?.type !== 'FunctionExpression' ||
    invocation.callee !== wrapper ||
    wrapper.id !== null ||
    wrapper.async !== false ||
    wrapper.generator !== false ||
    !Array.isArray(wrapper.params) ||
    wrapper.params.length !== 0 ||
    body?.type !== 'BlockStatement' ||
    directFactory !== factory
  ) {
    throw new Error('Unreviewed Solid template policy conditional');
  }
  const references = identifiers.filter(
    ({ node, ancestors: chain }) =>
      name(node) === 'policy' &&
      chain.includes(wrapper) &&
      !isSiblingParameterReference(chain, body, factory)
  );
  const binding = references.find(({ node }) => node !== test && node !== child(method, 'object'));
  const declaration = binding?.ancestors.at(-3);
  const declarator = binding?.ancestors.at(-2);
  if (
    references.length !== 3 ||
    !binding ||
    binding.ancestors.at(-4) !== body ||
    declaration?.type !== 'VariableDeclaration' ||
    declaration.kind !== 'var' ||
    !Array.isArray(declaration.declarations) ||
    declaration.declarations.length !== 1 ||
    declarator?.type !== 'VariableDeclarator' ||
    declarator.id !== binding.node ||
    declarator.init !== null ||
    dynamicScopes.some((chain) => chain.includes(wrapper))
  ) {
    throw new Error(
      'Solid template policy must be an uninitialized IIFE-local var without writes or other references'
    );
  }
  return [args[0] as Node, child(conditional, 'alternate')];
}

/** Accept only the reviewed Solid factory and direct, literal HTML inputs. */
export function inspectStaticTemplate(source: string): {
  line: number;
  column: number;
  calls: number;
  assignment: 'direct' | 'inactive-policy';
} {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
  const sinks: LocatedNode[] = [];
  const identifiers: LocatedNode[] = [];
  const dynamicScopes: Node[][] = [];
  fullAncestor(ast, (value, _state, chain) => {
    const node = value as Node;
    const ancestors = [...chain] as Node[];
    if (node.type === 'Identifier') {
      identifiers.push({ node, ancestors });
    }
    if (node.type === 'AssignmentExpression') {
      const left = child(node, 'left');
      if (member(left, 'innerHTML') || member(left, 'outerHTML')) {
        sinks.push({ node, ancestors });
      }
    }
    if (node.type === 'WithStatement') {
      dynamicScopes.push(ancestors);
    }
    if (node.type === 'CallExpression') {
      const callee = child(node, 'callee');
      if (name(callee) === 'eval') {
        dynamicScopes.push(ancestors);
      }
      if (
        member(callee, 'insertAdjacentHTML') ||
        member(callee, 'createContextualFragment') ||
        member(callee, 'setHTMLUnsafe') ||
        member(callee, 'parseHTMLUnsafe') ||
        member(callee, 'parseFromString') ||
        member(callee, 'write') ||
        member(callee, 'writeln')
      ) {
        // A new HTML-writing call requires a fresh review, even if it is unrelated to Solid.
        throw new Error('Unreviewed HTML-writing call in Firefox content.js');
      }
    }
  });
  if (sinks.length !== 1 || !member(child(sinks[0]!.node, 'left'), 'innerHTML')) {
    throw new Error(`Expected exactly one reviewed innerHTML sink; found ${sinks.length}`);
  }
  const { node: sink, ancestors } = sinks[0]!;
  const left = child(sink, 'left');
  const right = child(sink, 'right');
  const factory = [...ancestors].reverse().find((item) => item.type === 'FunctionDeclaration');
  const factoryName = factory && child(factory, 'id');
  const params = factory?.params;
  const creator = [...ancestors].reverse().find((item) => item.type === 'ArrowFunctionExpression');
  if (
    sink.operator !== '=' ||
    name(child(left, 'object')) !== 't' ||
    !factory ||
    !factoryName ||
    !Array.isArray(params) ||
    !params[0] ||
    name(params[0] as Node) !== 'html' ||
    !creator ||
    !Array.isArray(creator.params) ||
    creator.params.length !== 0 ||
    child(creator, 'body').type !== 'BlockStatement'
  ) {
    throw new Error('Unreviewed Solid template sink or parameter binding');
  }
  const declaration = identifiers.find((item) => item.node.start === factoryName.start);
  if (!declaration) {
    throw new Error('Solid template factory declaration is missing');
  }
  const factoryStatements = child(factory, 'body').body;
  const creatorStatements = child(creator, 'body').body;
  if (
    !Array.isArray(factoryStatements) ||
    !Array.isArray(creatorStatements) ||
    !creatorStatements.some(
      (statement) =>
        (statement as Node).type === 'ExpressionStatement' &&
        child(statement as Node, 'expression') === sink
    )
  ) {
    throw new Error('Solid template sink must be a direct statement in the creator');
  }
  const creatorDeclarations = factoryStatements.filter((statement) => {
    const item = statement as Node;
    return (
      item.type === 'VariableDeclaration' &&
      item.kind === 'const' &&
      Array.isArray(item.declarations) &&
      item.declarations.some((declaration) => child(declaration as Node, 'init') === creator)
    );
  });
  if (creatorDeclarations.length !== 1) {
    throw new Error('Solid template creator is not a direct factory const');
  }
  const templateDeclarations = creatorStatements
    .flatMap((statement) => {
      const item = statement as Node;
      return item.type === 'VariableDeclaration' && Array.isArray(item.declarations)
        ? item.declarations.map((declaration) => ({
            statement: item,
            declaration: declaration as Node,
          }))
        : [];
    })
    .filter(({ declaration }) => name(child(declaration, 'id')) === 't');
  const templateDeclaration = templateDeclarations[0];
  if (
    templateDeclarations.length !== 1 ||
    !templateDeclaration ||
    templateDeclaration.statement.kind !== 'const' ||
    templateDeclaration.declaration.start >= sink.start
  ) {
    throw new Error('Solid template sink receiver is not the direct template-element const');
  }
  const init = child(templateDeclaration.declaration, 'init');
  if (
    init.type !== 'ConditionalExpression' ||
    !templateElementCall(child(init, 'consequent'), 'createElementNS') ||
    !templateElementCall(child(init, 'alternate'), 'createElement')
  ) {
    throw new Error('Solid template sink receiver is not a template element');
  }
  const assignment = right.type === 'ConditionalExpression' ? 'inactive-policy' : 'direct';
  const inputs =
    assignment === 'inactive-policy'
      ? inactivePolicyInputs(right, factory, ancestors, identifiers, dynamicScopes)
      : [right];
  if (inputs.some((input) => name(input) !== 'html')) {
    throw new Error('Unreviewed Solid template sink or parameter binding');
  }
  const htmlReferences: number[] = [];
  let extraReceiverBinding = false;
  fullAncestor(factory, (value) => {
    const item = value as Node;
    if (name(item) === 'arguments') {
      throw new Error('Unreviewed arguments alias in Solid template factory');
    }
    if (name(item) === 'html') {
      htmlReferences.push(item.start);
    }
    if (
      item.type === 'VariableDeclarator' &&
      item !== templateDeclaration.declaration &&
      name(child(item, 'id')) === 't'
    ) {
      extraReceiverBinding = true;
    }
    if (item.type === 'AssignmentExpression' && name(child(item, 'left')) === 't') {
      extraReceiverBinding = true;
    }
  });
  if (
    htmlReferences.length !== inputs.length + 1 ||
    !htmlReferences.includes((params[0] as Node).start) ||
    inputs.some((input) => !htmlReferences.includes(input.start)) ||
    extraReceiverBinding
  ) {
    throw new Error('Solid template parameter or receiver binding was shadowed or rebound');
  }

  let calls = 0;
  for (const { node, ancestors: chain } of identifiers) {
    if (
      name(node) !== name(factoryName) ||
      node.start === factoryName.start ||
      shadowsFactory(chain, factory, name(factoryName)!)
    ) {
      continue;
    }
    const parent = chain.at(-2);
    if (
      !parent ||
      parent.type !== 'CallExpression' ||
      child(parent, 'callee').start !== node.start
    ) {
      throw new Error(
        `Solid template factory alias, escape, or shadowed reference requires review at ${node.start} (${parent?.type ?? 'none'})`
      );
    }
    const args = parent.arguments;
    const first = Array.isArray(args) ? (args[0] as Node | undefined) : undefined;
    if (
      !first ||
      (!(first.type === 'Literal' && typeof first.value === 'string') &&
        !(
          first.type === 'TemplateLiteral' &&
          Array.isArray(first.expressions) &&
          first.expressions.length === 0
        ))
    ) {
      throw new Error('Dynamic Solid template HTML input requires review');
    }
    calls++;
  }
  if (calls === 0) {
    throw new Error('Solid template factory has no direct calls');
  }
  const loc = sink.loc as { start: { line: number; column: number } };
  return { line: loc.start.line, column: loc.start.column + 1, calls, assignment };
}
