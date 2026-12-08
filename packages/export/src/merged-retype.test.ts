/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { applyRetypes, type Retype } from './merged-retype.js';

// Twin of `rust/export/src/merged/retype_tests.rs`.
const A = "#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6,#7),#9);";
const B = "#51=IFCRELDEFINESBYTYPE('b',$,$,$,(#6),#50);";
const C = "#61=IFCRELDEFINESBYTYPE('c',$,$,$,(#6),#60);";
const retype = (type: number, rel: number, from: number, live = true): Retype => ({ occurrence: 6, type, rel, from, live });

describe('applyRetypes (#12741)', () => {
  it('takes the occurrence out of the earlier relation', () => {
    const lines = [A, B];
    expect(applyRetypes(lines, [retype(50, 51, 10)])).toEqual([[6, 50, 51]]);
    expect(lines).toEqual(["#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#7),#9);", B]);
  });

  it('lets the last edited type win and drops relations left empty', () => {
    const lines = ["#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);", B, C];
    expect(applyRetypes(lines, [retype(50, 51, 10), retype(60, 61, 51)])).toEqual([[6, 60, 61]]);
    expect(lines).toEqual([C]);
  });

  it('leaves the earlier retype standing when the last one is released', () => {
    const lines = [A, B];
    expect(applyRetypes(lines, [retype(50, 51, 10), retype(60, 61, 51, false)])).toEqual([[6, 50, 51]]);
    expect(lines).toEqual(["#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#7),#9);", B]);
  });

  it('changes nothing when every retype is released', () => {
    const lines = [A, B];
    expect(applyRetypes(lines, [retype(50, 51, 10, false)])).toEqual([]);
    expect(lines).toEqual([A, B]);
  });
});
