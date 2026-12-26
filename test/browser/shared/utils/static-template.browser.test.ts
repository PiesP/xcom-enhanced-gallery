// SPDX-License-Identifier: MIT
import { galleryStaticTemplate } from '@shared/dom/gallery-static-template';
import { describe, expect, it } from 'vite-plus/test';
import { describeGalleryTemplate } from '../../../../tooling/vite/plugins/gallery-static-template';

function structure(node: Node): unknown {
  const element = node as Element;
  const children =
    element.localName === 'template' ? (element as HTMLTemplateElement).content : node;
  return [
    node.nodeType,
    node.nodeValue,
    element.localName,
    element.namespaceURI,
    Array.from(element.attributes ?? [], (a) => [a.name, a.namespaceURI, a.value]),
    Array.from(children.childNodes, structure),
  ];
}

describe('compiled static templates', () => {
  it.each([
    '<table><tr><td>first<td>next',
    '<select><option>A<option>B',
    '<template><p>first &amp; second<!--boundary--></p></template>',
    '<div dir="auto"><bdi dir="ltr">https://example.com/</bdi> مرحبًا</div>',
    '<svg><foreignObject><div xml:lang="en">nested</div></foreignObject></svg>',
    '<svg><g xml:lang="ja"><path></path></g></svg>',
  ])('matches the native fragment parser on first and repeated clones of %s', (markup) => {
    const stock = document.createElement('template');
    stock.innerHTML = markup;
    const expected = stock.content.firstChild!;
    const spec = describeGalleryTemplate(markup, false);
    for (const imported of [true, false]) {
      const factory = galleryStaticTemplate(spec, imported);
      const first = factory();
      const repeat = factory.cloneNode();
      expect(structure(first)).toEqual(structure(expected));
      expect(structure(repeat)).toEqual(structure(expected));
      expect(first).not.toBe(repeat);
      expect(first.ownerDocument).toBe(imported ? document : expected.ownerDocument);
    }
  });

  it('unwraps a compiler SVG path without losing its namespace', () => {
    const factory = galleryStaticTemplate(
      describeGalleryTemplate('<svg><path/></svg>', true),
      false
    );
    expect((factory() as Element).namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect((factory() as Element).localName).toBe('path');
  });

  it('requires review for unfamiliar elements, attributes, roots and SVG modes', () => {
    for (const markup of [
      '<custom-example></custom-example>',
      '<p title="unreviewed">',
      '<p></p><p></p>',
    ]) {
      expect(() => describeGalleryTemplate(markup, false)).toThrow();
    }
    expect(() => describeGalleryTemplate('<div><span></span></div>', true)).toThrow();
  });
});
