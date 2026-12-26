// SPDX-License-Identifier: MIT

import type { PluginObj, types as Babel } from '@babel/core';
import { parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type {
  StaticAttribute,
  StaticNode,
} from '../../../src/shared/dom/gallery-static-template.ts';

const html = 'http://www.w3.org/1999/xhtml';
const svg = 'http://www.w3.org/2000/svg';
const htmlNames = new Set(
  'a bdi button details dialog div fieldset h2 img label legend li option optgroup p section select span strong summary ul video table tbody tr td th thead tfoot colgroup col caption template'.split(
    ' '
  )
);
const svgNames = new Set('circle foreignObject g path svg'.split(' '));
const attributeNames = new Set(
  'autocomplete class controls decoding dir fill id popover rel required role stroke stroke-linecap stroke-linejoin stroke-width tabindex target type viewBox xmlns xml:lang'.split(
    ' '
  )
);

function describe(node: Tree.ChildNode): StaticNode {
  if ('value' in node) {
    return node.value;
  }
  if ('data' in node) {
    return ['!', node.data];
  }
  if (!('tagName' in node)) {
    throw new Error('Unexpected Solid template node');
  }
  const isSvg = node.namespaceURI === svg;
  if ((!isSvg && node.namespaceURI !== html) || !(isSvg ? svgNames : htmlNames).has(node.tagName)) {
    throw new Error('Unreviewed Solid template element: ' + node.tagName);
  }
  const attributes: StaticAttribute[] = node.attrs.map((attr) => {
    const name = attr.prefix ? attr.prefix + ':' + attr.name : attr.name;
    if (!attributeNames.has(name) && !/^(?:aria|data)-[a-z0-9-]+$/.test(name)) {
      throw new Error('Unreviewed Solid template attribute: ' + name);
    }
    return attr.namespace ? [name, attr.value, attr.namespace] : [name, attr.value];
  });
  const children = 'content' in node ? (node as Tree.Template).content.childNodes : node.childNodes;
  return [isSvg ? 'svg:' + node.tagName : node.tagName, attributes, ...children.map(describe)];
}

/** Match the HTML template parsing context and Solid's SVG-wrapper extraction. */
export function describeGalleryTemplate(markup: string, wrappedSvg: boolean): StaticNode {
  const fragment = parseFragment(markup);
  const root = fragment.childNodes[0];
  if (!root || fragment.childNodes.length !== 1) {
    throw new Error('Expected one compiled Solid template root');
  }
  if (!wrappedSvg) {
    return describe(root);
  }
  if (
    !('tagName' in root) ||
    root.tagName !== 'svg' ||
    root.namespaceURI !== svg ||
    root.attrs.length ||
    root.childNodes.length !== 1
  ) {
    throw new Error('Unexpected Solid SVG template wrapper');
  }
  return describe(root.childNodes[0]!);
}

export function galleryTemplateCompiler({ types: t }: { types: typeof Babel }): PluginObj {
  return {
    name: 'gallery-static-template',
    visitor: {},
    post(file) {
      file.path.scope.crawl();
      for (const statement of file.path.get('body')) {
        if (!statement.isImportDeclaration() || statement.node.source.value !== 'solid-js/web') {
          continue;
        }
        for (const specifier of statement.get('specifiers')) {
          if (
            !specifier.isImportSpecifier() ||
            !t.isIdentifier(specifier.node.imported, { name: 'template' })
          ) {
            continue;
          }
          const local = specifier.node.local;
          const binding = file.path.scope.getBinding(local.name);
          if (
            binding?.identifier !== local ||
            binding.constantViolations.length ||
            !binding.referencePaths.length
          ) {
            throw new Error('Unbound or reassigned Solid template');
          }
          for (const ref of binding.referencePaths) {
            const call = ref.parentPath;
            if (!call?.isCallExpression() || call.node.callee !== ref.node) {
              throw new Error('Unexpected Solid template reference');
            }
            const [input, ...flags] = call.node.arguments;
            const markup = t.isStringLiteral(input)
              ? input.value
              : t.isTemplateLiteral(input) && input.expressions.length === 0
                ? input.quasis[0]?.value.cooked
                : undefined;
            if (
              markup == null ||
              flags.length > 3 ||
              !flags.every((flag) => t.isBooleanLiteral(flag)) ||
              flags[2]?.value
            ) {
              throw new Error('Unreviewed Solid template arguments');
            }
            const descriptor = describeGalleryTemplate(markup, flags[1]?.value === true);
            call.node.arguments = [
              t.valueToNode(descriptor),
              t.booleanLiteral(flags[0]?.value === true),
            ];
          }
          if (statement.node.specifiers.length === 1) {
            statement.remove();
          } else {
            specifier.remove();
          }
          file.path.unshiftContainer(
            'body',
            t.importDeclaration(
              [t.importSpecifier(t.cloneNode(local), t.identifier('galleryStaticTemplate'))],
              t.stringLiteral('@shared/dom/gallery-static-template')
            )
          );
        }
      }
    },
  };
}
