/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { cleanMaterialName, lexicalMatch, matchMaterials, type Matcher, type MaterialQuantity } from '../src/index.js';
import { synthetic } from './helpers.js';

const ds = synthetic();

describe('cleanMaterialName', () => {
  it.each([
    ['_Beton_C30-37_wg', 'Beton C30-37'],
    ['Stahlbeton 2816491304', 'Stahlbeton'],
    ['Holz - generisch 140-100-70', 'Holz - generisch'],
    ['h2_staal_ S235', 'staal S235'],
    ['DD staal Jordahl', 'staal Jordahl'],
    ['Floor:STB 25cm, Beton C30/37 Bodenplatte 2:2515405', 'STB 25cm, Beton C30/37 Bodenplatte'],
    ['   ', '   '],
  ])('%s -> %s', (raw, cleaned) => {
    expect(cleanMaterialName(raw)).toBe(cleaned);
  });
});

function top(name: string, ifcType?: string): string | undefined {
  return lexicalMatch({ name, ifcType }, ds, 3)[0]?.code;
}

describe('lexicalMatch', () => {
  it.each([
    ['Ortbeton - bewehrt', 'IfcSlab', '01.002'],
    ['Concrete - Cast In Situ', 'IfcSlab', '01.002'],
    ['Kalksandstein 268899148', 'IfcWallStandardCase', '02.002'],
    ['Dämmung - weich', 'IfcWall', '10.001'],
    ['_Wärmedaemmung_druckfest_wg', 'IfcSlab', '10.004'],
    ['Steinwolle (Rockwool Fixrock033 VS)', 'IfcWall', '10.008'],
    ['h2_staal_ S235', 'IfcBeam', '06.004'],
    ['Plasterboard', 'IfcWall', '03.006'],
    ['Wood - Sheathing - plywood', 'IfcSlab', '07.012'],
    ['Dachdeckung - Bitumenbahn', 'IfcRoof', '09.003'],
  ])('%s (%s) -> %s', (name, ifcType, code) => {
    expect(top(name, ifcType)).toBe(code);
  });

  it('folds umlauts both ways', () => {
    expect(top('Dichtungsbahn bituminoes')).toBe('09.003');
  });

  it('returns nothing for a name with no usable tokens', () => {
    expect(lexicalMatch({ name: '12 - 3' }, ds)).toEqual([]);
  });

  it('scores stay in 0..1 and come sorted', () => {
    const c = lexicalMatch({ name: 'Beton Betonfertigteil Werk Normalbeton' }, ds, 16);
    expect(c.every((x) => x.score > 0 && x.score <= 1)).toBe(true);
    expect(c.map((x) => x.score)).toEqual([...c.map((x) => x.score)].sort((a, b) => b - a));
  });
});

describe('matchMaterials', () => {
  const shares: MaterialQuantity[] = [
    { elementId: 1, ifcType: 'IfcWall', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 2, ifcType: 'IfcDoor', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 3, ifcType: 'IfcDoor', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 4, materialName: null, quantities: { m3: 1 } },
  ];

  it('asks the matcher once per material, with its most frequent element type', async () => {
    const calls: Array<{ name: string; ifcType?: string }> = [];
    const matcher: Matcher = {
      match: (q) => {
        calls.push(q);
        return Promise.resolve([{ code: '07.003', score: 0.9 }]);
      },
    };
    const { matches, assignments } = await matchMaterials(shares, ds, { matcher });
    expect(calls).toEqual([{ name: 'Holz', ifcType: 'IfcDoor' }]);
    expect(matches).toHaveLength(1);
    expect(assignments.get('Holz')).toEqual({ code: '07.003' });
  });

  it('lists but does not assign a candidate below minScore', async () => {
    const matcher: Matcher = { match: () => Promise.resolve([{ code: '07.003', score: 0.2 }]) };
    const { matches, assignments } = await matchMaterials(shares, ds, { matcher });
    expect(matches[0].candidates).toHaveLength(1);
    expect(assignments.size).toBe(0);
  });
});
