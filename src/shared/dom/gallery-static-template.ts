// SPDX-License-Identifier: MIT

import { untrack } from 'solid-js';

export type StaticAttribute =
  | [name: string, value: string]
  | [name: string, value: string, namespace: string];
export type StaticNode = string | ['!', string] | [string, StaticAttribute[], ...StaticNode[]];

function buildGalleryNode(doc: Document, spec: StaticNode): Node {
  if (typeof spec === 'string') {
    return doc.createTextNode(spec);
  }
  const [name, attributes, ...children] = spec;
  if (typeof attributes === 'string') {
    return doc.createComment(attributes);
  }
  const element = name.startsWith('svg:')
    ? doc.createElementNS('http://www.w3.org/2000/svg', name.slice(4))
    : doc.createElement(name);
  for (const [key, value, namespace] of attributes) {
    if (namespace) {
      element.setAttributeNS(namespace, key, value);
    } else {
      element.setAttribute(key, value);
    }
  }
  const parent = name === 'template' ? (element as HTMLTemplateElement).content : element;
  for (const child of children) {
    parent.appendChild(buildGalleryNode(doc, child));
  }
  return element;
}

export function galleryStaticTemplate(
  spec: StaticNode,
  importNode: boolean
): (() => Node) & { cloneNode: () => Node } {
  let copy: (() => Node) | undefined;
  const clone = () => {
    if (!copy) {
      const node = buildGalleryNode(document.createElement('template').content.ownerDocument, spec);
      copy = importNode
        ? () => untrack(() => document.importNode(node, true))
        : node.cloneNode.bind(node, true);
    }
    return copy();
  };
  return Object.assign(clone, { cloneNode: clone });
}
