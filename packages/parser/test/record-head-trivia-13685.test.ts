/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13685: the columnar byte readers found a record's argument list at the
// first `(` byte, so a `(` inside a comment in the record head
// (`#8 /* ( */ = IFC...(`) was read as the opener and every attribute after it
// was misread. A comment is trivia anywhere whitespace may go, including
// before and after `=` and between the type keyword and its `(`.

import { describe, expect, it } from 'vitest';
import { StepTokenizer } from '../src/tokenizer.js';
import { ColumnarParser, extractPropertiesOnDemand } from '../src/columnar-parser.js';
import { extractPropertyRelFast, extractRelFast } from '../src/columnar-parser-relationships.js';
import { findQuotedAttrRange, hasAttrValueAt } from '../src/columnar-parser-attributes.js';

const enc = (s: string) => new TextEncoder().encode(s);

// Each head is `#8<a>=<b>TYPE<c>(`, with a comment holding `(`, `)` or both
// placed before `=`, after `=`, or between the keyword and its `(`.
const HEADS: Array<[string, (type: string) => string]> = [
  ['( before =', (t) => `#8 /* ( */ = ${t}(`],
  [') before =', (t) => `#8 /* ) */ = ${t}(`],
  ['() before = with no spaces', (t) => `#8/*()*/=${t}(`],
  ['( after =', (t) => `#8 = /* ( */ ${t}(`],
  ['),( after =', (t) => `#8=/* ),( */${t}(`],
  ['( between type and (', (t) => `#8=${t} /* ( */ (`],
  ['comments everywhere', (t) => `#8 /* (a, */ = /* ) */ ${t} /* ( */ (`],
];

describe('relationship byte readers skip comments in the record head (#13685)', () => {
  it.each(HEADS)('extractPropertyRelFast: %s', (_label, head) => {
    const buf = enc(`${head('IFCRELDEFINESBYPROPERTIES')}'0ccccccccccccccccccccc',$,$,$,(#1),#7);`);
    expect(extractPropertyRelFast(buf, 0, buf.length)).toEqual({ relatedObjects: [1], relatingDefs: [7] });
  });

  it.each(HEADS)('extractRelFast: %s', (_label, head) => {
    const buf = enc(`${head('IFCRELAGGREGATES')}'0ccccccccccccccccccccc',$,$,$,#1,(#2,#3));`);
    expect(extractRelFast(buf, 0, buf.length, 'IFCRELAGGREGATES', 'IFC4')).toEqual({ relatingObject: 1, relatedObjects: [2, 3] });
  });
});

describe('attribute byte readers skip comments in the record head (#13685)', () => {
  it.each(HEADS)('findQuotedAttrRange: %s', (_label, head) => {
    const buf = enc(`${head('IFCWALL')}'gid',$,'Wall A',$,$,$,#6,$);`);
    const read = (i: number) => {
      const r = findQuotedAttrRange(buf, 0, buf.length, i);
      return r && new TextDecoder().decode(buf.subarray(r[0], r[1]));
    };
    expect(read(0)).toBe('gid');
    expect(read(2)).toBe('Wall A');
  });

  it('findQuotedAttrRange does not read a string inside a head comment as the GlobalId', () => {
    const buf = enc(`#8 /* ('decoy' */ = IFCWALL('gid',$,$,$,$,$,$,$);`);
    const r = findQuotedAttrRange(buf, 0, buf.length, 0);
    expect(r && new TextDecoder().decode(buf.subarray(r[0], r[1]))).toBe('gid');
  });

  it.each(HEADS)('hasAttrValueAt: %s', (_label, head) => {
    const present = enc(`${head('IFCWALL')}'gid',$,$,$,$,#5,#6,$);`);
    const absent = enc(`${head('IFCWALL')}'gid',$,$,$,$,#5,$,$);`);
    expect(hasAttrValueAt(present, 0, present.length, 6)).toBe(true);
    expect(hasAttrValueAt(absent, 0, absent.length, 6)).toBe(false);
  });
});

describe('a property set related through a commented head resolves end to end (#13685)', () => {
  it('extractPropertiesOnDemand returns the set the issue repro lost', async () => {
    const source = enc(`#1=IFCWALL('1ccccccccccccccccccccc',$,'W',$,$,$,$,$);
#5=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('v'),$);
#7=IFCPROPERTYSET('2ccccccccccccccccccccc',$,'A',$,(#5));
#8 /* ( */ = IFCRELDEFINESBYPROPERTIES('0ccccccccccccccccccccc',$,$,$,(#1),#7);`);
    const entityRefs = [...new StepTokenizer(source).scanEntitiesFast()].map((ref) => ({
      expressId: ref.expressId,
      type: ref.type,
      byteOffset: ref.offset,
      byteLength: ref.length,
      lineNumber: ref.line,
    }));
    expect(entityRefs.map((r) => r.expressId)).toEqual([1, 5, 7, 8]);
    const store = await new ColumnarParser().parseLite(source.buffer.slice(0) as ArrayBuffer, entityRefs, {});
    expect(extractPropertiesOnDemand(store, 1).map((p) => p.name)).toEqual(['A']);
  });
});
