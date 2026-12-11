/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { IfcDataStore } from '@ifc-lite/parser';
import { InverseClaims, claimInverses } from './merged-inverse-claims.js';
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

describe('claimInverses retypes (#12741)', () => {
  /** Claim one IFCRELDEFINESBYTYPE `[id, members, type]` as its own model; returns whether it is written. */
  const claim = (claims: InverseClaims, [id, members, type]: [number, number[], number], dedupe = true) => {
    const attrs = ["'g'", '$', '$', '$', `(${members.map(m => `#${m}`).join(',')})`, `#${type}`];
    const skipEntityIds = new Set<number>();
    claimInverses({
      dataStore: {} as IfcDataStore, sharedRemap: new Map(), idOffset: 0, skipEntityIds, relMemberStrip: new Map(),
      isEmitted: () => true, isIncluded: () => true, dedupe,
    }, claims, (_, type) => (type === 'IFCRELDEFINESBYTYPE' ? [id] : []), (_, __, index) => attrs[index]);
    return !skipEntityIds.has(id);
  };
  const fresh = () => {
    const claims = new InverseClaims('IFC4');
    claims.separateIds.add(50);
    return claims;
  };

  it('names the owning relation when the later relation is folded into it', () => {
    const claims = fresh();
    claim(claims, [10, [6, 7], 9], false);
    claim(claims, [51, [8], 50]);
    expect(claim(claims, [61, [7], 50])).toBe(false);
    const lines = [A, "#51=IFCRELDEFINESBYTYPE('b',$,$,$,(#8),#50);"];
    expect(applyRetypes(lines, claims.retyped)).toEqual([[7, 50, 51]]);
    expect(lines[0]).toBe("#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);");
  });

  it('takes nothing for a relation that is not written and folds nothing', () => {
    const claims = fresh();
    claim(claims, [10, [6], 9], false);
    claim(claims, [51, [6], 50]);
    claims.releaseOmitted(new Set([51]));
    expect(claim(claims, [61, [6], 50])).toBe(false);
    expect(applyRetypes([], claims.retyped)).toEqual([]);
    expect(claims.membersOf('IsTypedBy').get(6)).toBe(10);
  });
});
