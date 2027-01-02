/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { calculate, sharesFromVolumes, type Assignment, type ElementVolumesInput, type VolumeShareInput } from '../src/index.js';
import { synthetic } from './helpers.js';

const wall: ElementVolumesInput = {
  entityId: 10,
  elementVolume: 3.5,
  complete: true,
  associations: [
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 2 }, { materialName: 'Daemmung', volume: 1 }, { materialName: 'Beton', volume: 0.5 }] },
    // A second association (e.g. a plain IfcMaterial fallback) must not add volume again.
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 3.5 }] },
  ],
};

describe('sharesFromVolumes', () => {
  it('keeps one share per layer of one association, repeated materials separate', () => {
    const shares = sharesFromVolumes([wall], () => 'IfcWall', (id) => id + 1_000_000);
    expect(shares).toEqual([
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 2 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Daemmung', quantities: { m3: 1 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 0.5 } },
    ]);
  });

  it('takes the most detailed association, in any order, and an unresolved one makes a gap (#13361 review)', () => {
    const reversed = { ...wall, associations: [...wall.associations].reverse() };
    expect(sharesFromVolumes([reversed])).toEqual(sharesFromVolumes([wall]));
    const unresolvedLast = { ...wall, associations: [...wall.associations, { unresolved: true, shares: [] }] };
    expect(sharesFromVolumes([unresolvedLast]).map((s) => s.unquantified)).toEqual(['unresolved']);
  });

  it('names an unresolved association as such even when it makes the element incomplete (Neon r1 on PR4)', () => {
    const gap = (complete: boolean, unresolved: boolean) =>
      sharesFromVolumes([{ entityId: 1, elementVolume: 1, complete, associations: [{ unresolved, shares: [] }] }])[0].unquantified;
    expect(gap(false, true)).toBe('unresolved');
    expect(gap(true, true)).toBe('unresolved');
    expect(gap(false, false)).toBe('incomplete');
  });

  it('turns incomplete stores, unresolved or missing materials and missing volumes into gaps, not zeros', () => {
    const shares = sharesFromVolumes([
      { entityId: 1, elementVolume: 1, complete: false, associations: [] },
      { entityId: 2, elementVolume: 1, complete: true, associations: [{ unresolved: true, shares: [] }] },
      { entityId: 3, elementVolume: null, complete: true, associations: [{ unresolved: false, shares: [{ materialName: 'Beton', volume: null }] }] },
      { entityId: 4, elementVolume: 2, complete: true, associations: [] },
      { entityId: 5, elementVolume: null, complete: true, associations: [] },
      { entityId: 6, elementVolume: 1, complete: true, associations: [{ unresolved: false, shares: [] }] },
    ]);
    // A blank authored name is unnamed, as calculate groups it (#13361 review).
    const blank = sharesFromVolumes([{ entityId: 7, elementVolume: 1, complete: true, associations: [{ unresolved: false, shares: [{ materialName: ' ', volume: 1 }] }] }]);
    expect(blank[0].materialName).toBeNull();
    // The unnamed fallback shares keep the element volume, so assigning them later quantifies them.
    expect(shares.find((s) => s.elementId === 4)?.quantities).toEqual({ m3: 2 });
    expect(shares.find((s) => s.elementId === 6)?.quantities).toEqual({ m3: 1 });
    expect(shares.map((s) => [s.elementId, s.materialName, s.unquantified])).toEqual([
      [1, null, 'incomplete'],
      [2, null, 'unresolved'],
      [3, 'Beton', 'no-quantity'],
      [4, null, undefined],
      [5, null, 'no-quantity'],
      [6, null, undefined],
    ]);

    const result = calculate(shares, synthetic(), new Map<string, Assignment>([['Beton', { code: '01.002' }]]));
    expect(result.rows.map((r) => r.issue)).toEqual(['incomplete', 'unresolved', 'no-quantity', 'unassigned', 'no-quantity', 'unassigned']);
    expect(result.incompleteRows).toBe(6);
    expect(result.totals.gwp.total).toBe(0);
    expect(result.rows.every((r) => r.impacts === null)).toBe(true);
  });
});

describe('material associations for one volume (#16154)', () => {
  const concrete = { materialName: 'Concrete', volume: 1 };
  const steel = { materialName: 'Steel', volume: 1 };
  const half = { ...concrete, volume: 0.5 };
  const rest = { ...steel, volume: 0.5 };
  const assess = (...lists: typeof concrete[][]) => {
    const shares = sharesFromVolumes([{
      entityId: 42, elementVolume: 1, complete: true,
      associations: lists.map(shares => ({ shares, unresolved: false })),
    }]);
    const assignments = new Map([['Concrete', { code: '01.002' }], ['Steel', { code: '01.050' }]]);
    return calculate(shares, synthetic(), assignments);
  };

  it('leaves one gap in either order when the materials or their volumes conflict', () => {
    for (const [a, b] of [
      [[concrete], [steel]],
      [[half, rest], [{ ...concrete, volume: 0.9 }, { ...steel, volume: 0.1 }]],
      [[half, rest], [{ materialName: 'Timber', volume: 1 }]],
    ]) {
      for (const result of [assess(a, b), assess(b, a)]) {
        expect(result.rows).toMatchObject([{ elementId: 42, quantity: null, impacts: null, issue: 'unresolved' }]);
        expect(result.incompleteRows).toBe(1);
        expect(result.totals.gwp.total).toBe(0);
      }
    }
  });

  it('counts duplicate associations once, and keeps a matching plain material fallback', () => {
    expect(assess([concrete], [concrete])).toEqual(assess([concrete]));
    const detailed = assess([half, rest]);
    expect(assess([half, rest], [rest, half])).toEqual(detailed);
    expect(assess([concrete], [half, rest])).toEqual(detailed);
    expect(detailed.totals.gwp.total).toBe(2862.5);
  });
});

describe('agreement between volume assignments (#16154)', () => {
  const split = (shares: [string, number][], fractionSource: VolumeShareInput['fractionSource']) =>
    shares.map(([materialName, volume]) => ({ materialName, volume, fractionSource }));
  const bothOrders = (a: VolumeShareInput[], b: VolumeShareInput[]) => [[a, b], [b, a]].map(pair =>
    sharesFromVolumes([{ entityId: 42, elementVolume: 1, complete: true,
      associations: pair.map(shares => ({ unresolved: false, shares })) }]));

  it('allows roundoff in material totals and rejects a real difference in either order', () => {
    const layers = split([['A', 0.1], ['A', 0.2], ['B', 0.7]], 'thickness');
    for (const rows of bothOrders(layers, split([['A', 0.3], ['B', 0.7]], 'fraction'))) {
      expect(rows.map(s => s.quantities.m3)).toEqual([0.3, 0.7]);
    }
    for (const rows of bothOrders(layers, split([['A', 0.31], ['B', 0.69]], 'fraction'))) {
      expect(rows.map(s => s.unquantified)).toEqual(['unresolved']);
    }
  });

  it('compares the stated fraction even when two other shares are assumed (#16154)', () => {
    const layers = split([['Concrete', 0.1], ['Steel', 0.45], ['Timber', 0.45]], 'thickness');
    const partial = (concrete: number) => [
      ...split([['Concrete', concrete]], 'fraction'),
      ...split([['Steel', (1 - concrete) / 2], ['Timber', (1 - concrete) / 2]], 'equal'),
    ];
    for (const rows of bothOrders(layers, partial(0.8))) {
      expect(rows.map(s => s.unquantified)).toEqual(['unresolved']);
    }
    const measured = split([['Concrete', 0.1], ['Steel', 0.6], ['Timber', 0.3]], 'thickness');
    for (const rows of bothOrders(measured, partial(0.1))) {
      expect(rows.map(s => s.quantities.m3)).toEqual([0.1, 0.6, 0.3]);
    }
  });

  it('prefers measured proportions over equal guesses only for the same materials', () => {
    const layers = split([['A', 0.5], ['B', 0.5]], 'thickness');
    for (const list of [split([['B', 0.5], ['A', 0.5]], 'equal'), split([['A', 1/3], ['A', 1/3], ['B', 1/3]], 'equal')]) {
      for (const rows of bothOrders(layers, list)) {
        expect(rows.map(s => [s.materialName, s.quantities.m3])).toEqual([['A', 0.5], ['B', 0.5]]);
      }
    }
    for (const rows of bothOrders(layers, split([['A', 0.5], ['C', 0.5]], 'equal'))) {
      expect(rows.map(s => s.unquantified)).toEqual(['unresolved']);
    }
  });
});

it('labels a split without proportions and preserves complete totals (#16154)', () => {
  const calculateShares = (sources: ('equal' | 'fraction')[]) => {
    const shares = sources.map((fractionSource, i) => ({
      materialName: i ? 'Steel' : 'Concrete', volume: 1 / sources.length, fractionSource,
    }));
    return calculate(sharesFromVolumes([{
      entityId: 42, elementVolume: 1, complete: true, associations: [{ shares, unresolved: false }],
    }]), synthetic(), new Map([['Concrete', { code: '01.002' }], ['Steel', { code: '01.050' }]]));
  };
  const assumed = calculateShares(['equal', 'equal']);
  const authored = calculateShares(['fraction', 'fraction']);
  expect(assumed.rows.map(r => r.fractionSource)).toEqual(['equal', 'equal']);
  expect(authored.rows.map(r => r.fractionSource)).toEqual(['fraction', 'fraction']);
  expect(assumed.totals).toEqual(authored.totals);
  expect(assumed.incompleteRows).toBe(0);
  expect(calculateShares(['equal']).rows[0].fractionSource).toBe('single');
  expect(calculateShares(['fraction', 'equal']).rows[1].fractionSource).toBe('fraction');
});

it('needs no assumption to allocate a volume to one material named twice (#16154)', () => {
  const shares = sharesFromVolumes([{ entityId: 1, complete: true, elementVolume: 1,
    associations: [{ unresolved: false, shares: [
      { materialName: 'Concrete', volume: 0.5, fractionSource: 'equal' },
      { materialName: 'Concrete', volume: 0.5, fractionSource: 'equal' },
    ] }] }]);
  expect(shares.map(s => s.fractionSource)).toEqual(['single', 'single']);
  expect(shares.reduce((sum, s) => sum + (s.quantities.m3 ?? 0), 0)).toBe(1);
});
