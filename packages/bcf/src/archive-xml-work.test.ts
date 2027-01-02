/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { parseComponents } from './reader-components.js';
import { writeComponents } from './writer-components.js';
import { escapeXml, extractElement, unescapeXml } from './xml-text.js';

describe('BCF archive XML (#15259)', () => {
  it('round-trips plain component lists without dynamic regexes or replacement passes', () => {
    const exceptions = Array.from({ length: 96 }, (_, i) => ({
      ifcGuid: String(i).padStart(22, '0'),
      authoringToolId: i % 16 === 0 ? `element-${i}` : undefined,
      originatingSystem: undefined,
    }));
    const visibility = { defaultVisibility: false, exceptions, viewSetupHints: { spacesVisible: true } };

    // Count only the synchronous XML work. Restore both built-ins before
    // assertions, which can themselves format strings with replace().
    let constructions = 0;
    let replacements: number;
    let result: ReturnType<typeof parseComponents>;
    const replace = vi.spyOn(String.prototype, 'replace');
    try {
      vi.stubGlobal('RegExp', new Proxy(RegExp, {
        construct(target, args) {
          constructions++;
          return Reflect.construct(target, args);
        },
      }));
      const before = replace.mock.calls.length;
      result = parseComponents(writeComponents({ visibility }, '3.0'), '3.0');
      replacements = replace.mock.calls.length - before;
    } finally {
      replace.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(result?.visibility).toEqual(visibility);
    expect({ constructions, replacements }).toEqual({ constructions: 0, replacements: 0 });
  });

  it('keeps mixed component boundaries, identity precedence and one-pass decoding', () => {
    const guid = '0J$yPqHBD6x8gKzNrV3mAb';
    const parsed = parseComponents(`<Components><Selection>
      <Component IfcGuid="${guid}"/>
      <Component IfcGuid="${guid}" AuthoringToolId="attr" OriginatingSystem="A &amp; B">
        <AuthoringToolId> child &#38;lt; </AuthoringToolId>
        <OriginatingSystem></OriginatingSystem>
        <Child IfcGuid="other"/>
      </Component>
      <Component  IfcGuid="G&amp;1" XAuthoringToolId="ignore" />
      <Component AuthoringToolId="tool&#x2D;id"><Child OriginatingSystem="ignore"/></Component>
      <Component IfcGuid="" OriginatingSystem="no identity"/>
    </Selection></Components>`, '2.1');
    expect(parsed?.selection).toStrictEqual([
      { ifcGuid: guid, authoringToolId: undefined, originatingSystem: undefined },
      { ifcGuid: guid, authoringToolId: ' child &lt; ', originatingSystem: 'A & B' },
      { ifcGuid: 'G&1', authoringToolId: undefined, originatingSystem: undefined },
      { ifcGuid: undefined, authoringToolId: 'tool-id', originatingSystem: undefined },
    ]);
  });

  it('takes the first exact tag pair and preserves whitespace and CDATA boundaries', () => {
    const xml = '</Title><TitleExtra>skip</TitleExtra><Title attr="x">skip</Title>' +
      '<Title> \r\n&amp;<![CDATA[<x>&amp;]]>&#x21; </Title><Title>later</Title>';
    expect(extractElement(xml, 'Title')).toBe(' \r\n&<x>&amp;! ');
    expect(extractElement('<Title></Title><Title>later</Title>', 'Title')).toBe('');
    expect(extractElement('<Title> \t </Title>', 'Title')).toBe(' \t ');
    // The existing helper interprets unusual names as patterns.
    expect(extractElement('<aXb>first</aXb><a.b>second</a.b>', 'a.b')).toBe('first');
  });

  it.each([
    '<Title/>',
    '<title>wrong case</title>',
    '<Title>unclosed',
    '<Title>before<!-- comment -->after</Title>',
    '<Title><![CDATA[unfinished</Title>',
    '<Title><Title>nested</Title></Title><Title>later</Title>',
  ])('rejects non-text or incomplete Title in %s', (xml) => {
    expect(extractElement(xml, 'Title')).toBeUndefined();
  });

  it('preserves legal Unicode and handles special characters and invalid references', () => {
    const escaped = escapeXml(`a\u0000\uD800b\t😀&<>"'`);
    expect(escaped).toBe('ab\t😀&amp;&lt;&gt;&quot;&apos;');
    expect(unescapeXml(escaped)).toBe(`ab\t😀&<>"'`);
    expect(unescapeXml('&amp;lt;&#38;gt;&#x110000;&unknown;')).toBe('&lt;&gt;&#x110000;&unknown;');
  });
});
