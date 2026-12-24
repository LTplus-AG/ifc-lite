/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it, expect } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';

// #9928: selective decoding must preserve the full reader's value semantics.
describe('selective STEP attribute decoding (#9928)', () => {
  for (const params of [
    "'a,()''b',#42,(#1,(#2,#3)),IFCLABEL('typed'),$,.T.",
    "/* comma, paren) */ #2,('nested',IFCREAL(3.5)),5/* split */6,*,()",
    "'PAGE \\S\\\' text',#12,('Unicode \\X2\\00E4\\X0\\')",
    '$,,$,',
  ]) {
    it(`matches full decoding for ${params}`, () => {
      const bytes = new TextEncoder().encode(`#1=IFCWALL /* trivia */ (${params});`);
      const ref = { expressId: 1, type: 'IFCWALL', byteOffset: 0, byteLength: bytes.length, lineNumber: 1 };
      const extractor = new EntityExtractor(bytes);
      const full = extractor.extractEntity(ref)!;
      for (let index = 0; index <= full.attributes.length; index++) {
        expect(extractor.extractAttribute(ref, index)).toEqual(full.attributes[index]);
      }
      expect(extractor.extractAttribute(ref, -1)).toBeUndefined();
    });
  }

  it('tells a reference from the number that both decode to (#14664)', () => {
    const bytes = new TextEncoder().encode("#1=IFCWALL(#12,12,/* #1 */ 12,/* 1 */ #12,IFCREAL(#12),IFCREAL ( IFCREAL(#12)),IFCREAL(12.),(#12),'#12',$);");
    const ref = { expressId: 1, type: 'IFCWALL', byteOffset: 0, byteLength: bytes.length, lineNumber: 1 };
    const extractor = new EntityExtractor(bytes);
    expect(extractor.extractEntity(ref)!.attributes.slice(0, 4)).toEqual([12, 12, 12, 12]);
    expect(Array.from({ length: 11 }, (_, index) => extractor.isReference(ref, index)))
      .toEqual([true, false, false, true, true, true, false, false, false, false, false]);
    expect(extractor.isReference(ref, -1)).toBe(false);
  });

  it('gives the entities that a list names without the numbers in it (#14664)', () => {
    const bytes = new TextEncoder().encode("#1=IFCWALL((3,#4,/* #5 */ 5, #6 ,(#7),IFCREAL(#8),'#9',$),(),#10,$);");
    const ref = { expressId: 1, type: 'IFCWALL', byteOffset: 0, byteLength: bytes.length, lineNumber: 1 };
    const extractor = new EntityExtractor(bytes);
    expect(Array.from({ length: 5 }, (_, index) => extractor.referencesInList(ref, index))).toEqual([[4, 6], [], [], [], []]);
  });
});
