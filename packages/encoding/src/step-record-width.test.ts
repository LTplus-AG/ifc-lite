/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { stepRecordWidthRefusal } from './index.js';

const refusal = (attributes: string) => stepRecordWidthRefusal(`(${attributes});`, 1);
const attributes = (count: number, value: string) => Array(count).fill(value).join(',');

describe('stepRecordWidthRefusal (#13610)', () => {
  it('allows 256 attributes and refuses 257, whatever they hold', () => {
    // A `,`, `(` or `)` in a literal, comment or nested list is no attribute.
    for (const value of ['$', "'a,(b'", "'\\S\\','", '/* , */ 1', '(1,2)', "IFCLABEL('x')", '']) {
      expect(refusal(attributes(256, value)), value).toBeUndefined();
      expect(refusal(attributes(256, value) + ',$'), value).toMatch(/more than 256 attributes/);
    }
  });

  it('reads the one record it is given, not what follows it', () => {
    expect(stepRecordWidthRefusal(`(1);#2=IFCX(${attributes(300, '1')});`, 1)).toBeUndefined();
  });

  // The counts `tokenizer_budget.rs` pins, scaled to the real bound of 2^24:
  // each list is one value plus one for each value in it.
  it('counts a list as well as its members, at every level', () => {
    const triangles = (2 ** 24 - 4) / 4;
    const faceSet = (count: number) => `$,$,(${attributes(count, '(1,2,3)')}),$`;
    expect(refusal(faceSet(triangles))).toBeUndefined();
    expect(refusal(faceSet(triangles + 1))).toMatch(/more than 16777216 values/);
  });
});
