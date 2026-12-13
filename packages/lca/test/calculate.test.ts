/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { applyOverrides, calculate, type Assignment, type MaterialQuantity } from '../src/index.js';
import { toDeclaredUnit } from '../src/calculate.js';
import { material, synthetic } from './helpers.js';

const ds = synthetic();
const concrete = material(ds, '01.002'); // kg, 2300 kg/m3
const brick = material(ds, '02.001'); // kg, 1100..1400 kg/m3
const glazing = material(ds, '05.001'); // m2, no mass basis
const bitumen = material(ds, '09.003'); // kg, 4.2 kg/m2
const timber = material(ds, '07.003'); // kg, 470 kg/m3

describe('toDeclaredUnit', () => {
  it('uses a quantity already in the declared unit', () => {
    expect(toDeclaredUnit({ m2: 12, m3: 1 }, glazing)).toBe(12);
  });

  it('converts volume to mass through kg/m3 and mass back to volume', () => {
    expect(toDeclaredUnit({ m3: 2 }, concrete)).toBe(4600);
    const perM3 = { ...concrete, unit: 'm3' as const };
    expect(toDeclaredUnit({ kg: 4600 }, perM3)).toBe(2);
  });
  it('converts area to mass only through a kg/m2 basis', () => {
    expect(toDeclaredUnit({ m2: 10 }, bitumen)).toBeCloseTo(42);
    expect(toDeclaredUnit({ m2: 10 }, concrete)).toBe('unit-mismatch');
  });
  it('reports a range until the caller picks how to read it', () => {
    expect(toDeclaredUnit({ m3: 1 }, brick)).toBe('mass-range');
    expect(toDeclaredUnit({ m3: 1 }, brick, { massRange: 'mean' })).toBe(1250);
    expect(toDeclaredUnit({ m3: 1 }, brick, { massRange: 'min' })).toBe(1100);
  });
  it('never invents a thickness to turn volume into area', () => {
    expect(toDeclaredUnit({ m3: 1 }, glazing)).toBe('unit-mismatch');
  });
});

const shares: MaterialQuantity[] = [
  { elementId: 1, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 2 } },
  { elementId: 2, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 1 } },
  { elementId: 2, ifcType: 'IfcWall', materialName: 'Daemmung', quantities: {}, unquantified: 'no-quantity' },
  { elementId: 3, ifcType: 'IfcSlab', materialName: 'Beton', quantities: {}, unquantified: 'unresolved' },
  { elementId: 4, ifcType: 'IfcWindow', materialName: 'Glas', quantities: { m3: 0.05 } },
  { elementId: 5, materialName: 'Unbekannt', quantities: { m3: 1 } },
];
const assignments = new Map<string, Assignment>([
  ['Beton', { code: '01.002' }],
  ['Daemmung', { code: '10.001' }],
  ['Glas', { code: '05.001' }],
]);

describe('calculate', () => {
  const result = calculate(shares, ds, assignments);

  it('multiplies by the published total once: disposal is not added again', () => {
    const r = result.rows[0];
    expect(r.quantity).toEqual({ value: 4600, unit: 'kg' });
    expect(r.impacts?.gwp.total).toBeCloseTo(4600 * concrete.impacts.gwp.total);
    expect(r.impacts?.gwp.production).toBeCloseTo(4600 * concrete.impacts.gwp.production);
  });

  it('reports every share it cannot calculate and never counts it as zero', () => {
    expect(result.rows.map((r) => r.issue)).toEqual([undefined, undefined, 'no-quantity', 'unresolved', 'unit-mismatch', 'unassigned']);
    expect(result.incompleteRows).toBe(4);
    const beton = result.byMaterial.find((m) => m.materialName === 'Beton');
    expect(beton?.issueCount).toBe(1);
    expect(beton?.quantity?.value).toBe(6900);
    expect(beton?.elementIds).toEqual([1, 2, 3]);
  });

  it('totals are the sum of calculated rows', () => {
    const sum = result.rows.reduce((a, r) => a + (r.impacts?.gwp.total ?? 0), 0);
    expect(result.totals.gwp.total).toBeCloseTo(sum);
    expect(result.totals.gwp.total).toBeCloseTo(6900 * concrete.impacts.gwp.total);
    expect(result.datasetVersion).toBe('synthetic-test-1');
  });

  it('reports a negative or non-finite quantity instead of poisoning the totals', () => {
    const bad: MaterialQuantity[] = [
      { elementId: 1, materialName: 'Beton', quantities: { m3: Number.NaN } },
      { elementId: 2, materialName: 'Beton', quantities: { m3: -1 } },
      { elementId: 3, materialName: 'Beton', quantities: { m3: 1 } },
    ];
    const r = calculate(bad, ds, assignments);
    expect(r.rows.map((x) => x.issue)).toEqual(['invalid-quantity', 'invalid-quantity', undefined]);
    expect(r.totals.gwp.total).toBeCloseTo(2300 * concrete.impacts.gwp.total);
    const inf = calculate([bad[2]], ds, new Map([['Beton', { code: '01.002', quantityFactor: Number.POSITIVE_INFINITY }]]));
    expect(inf.rows[0].issue).toBe('invalid-quantity');
    // A 0 factor must not launder -1 into -0 (#13356).
    const zeroed = calculate([bad[1]], ds, new Map([['Beton', { code: '01.002', quantityFactor: 0 }]]));
    expect(zeroed.rows[0].issue).toBe('invalid-quantity');
    // Nor a negative factor on a 0 quantity, from a map built without applyOverrides (#13356).
    const none: MaterialQuantity = { elementId: 9, materialName: 'Beton', quantities: { m3: 0 } };
    expect(calculate([none], ds, new Map([['Beton', { code: '01.002', quantityFactor: -1 }]])).rows[0].issue).toBe('invalid-quantity');
  });

  it('labels a material group by its key, whatever spelling came first (#13361 review)', () => {
    const share = (materialName: string | null, elementId: number): MaterialQuantity => ({ elementId, materialName, quantities: { m3: 1 } });
    expect(calculate([share('  ', 1), share(null, 2)], ds, new Map()).byMaterial[0].materialName).toBeNull();
    expect(calculate([share(' Beton ', 1)], ds, new Map()).byMaterial[0].materialName).toBe('Beton');
  });

  it('orders materials by GWP, largest first', () => {
    // Smaller total first in the input, so only the sort can put Beton first (CodeRabbit on #13361).
    const two: MaterialQuantity[] = [
      { elementId: 1, materialName: 'Holz', quantities: { m3: 1 } },
      { elementId: 2, materialName: 'Beton', quantities: { m3: 10 } },
    ];
    const r = calculate(two, ds, new Map([['Holz', { code: timber.code }], ['Beton', { code: concrete.code }]]));
    expect(r.byMaterial.map((m) => m.materialName)).toEqual(['Beton', 'Holz']);
    expect(r.byMaterial[1].impacts.gwp.total).toBeGreaterThan(0);
  });
});

describe('what-if overrides', () => {
  it('swapping concrete for timber at 1.5x volume changes the total by exactly the factor difference', () => {
    const base = calculate(shares, ds, assignments);
    const what = calculate(shares, ds, applyOverrides(assignments, [{ materialName: 'Beton', code: '07.003', quantityFactor: 1.5 }]));
    const expected = 3 * 470 * 1.5 * timber.impacts.gwp.total;
    expect(what.totals.gwp.total).toBeCloseTo(expected);
    expect(base.totals.gwp.total).not.toBeCloseTo(what.totals.gwp.total);
    // The base map is not mutated.
    expect(assignments.get('Beton')).toEqual({ code: '01.002' });
  });

  const steel = (quantities: MaterialQuantity['quantities']): MaterialQuantity[] => [{ elementId: 1, materialName: 'Stahl', quantities }];
  const matched = new Map([['Stahl', { code: '06.004' }]]);
  const swapped = applyOverrides(matched, [{ materialName: 'Stahl', code: '07.003', quantityFactor: 1.4 }]);
  const replacesOf = (a: ReadonlyMap<string, Assignment>) => a.get('Stahl')?.replaces;

  it("a swap drops the old material's supplied kg; a scaled or base-corrected one keeps it (#13356)", () => {
    expect(replacesOf(swapped)).toBe('06.004');
    expect(calculate(steel({ m3: 1, kg: 7850 }), ds, swapped).rows[0].quantity?.value).toBeCloseTo(658);
    expect(calculate(steel({ kg: 7850 }), ds, swapped).rows[0].issue).toBe('unit-mismatch');
    const scaled = applyOverrides(matched, [{ materialName: 'Stahl', code: '06.004', quantityFactor: 2 }]);
    expect(replacesOf(scaled)).toBeUndefined();
    expect(calculate(steel({ m3: 1, kg: 7000 }), ds, scaled).rows[0].quantity?.value).toBe(14000);
    // Fixing a wrong match edits the base map: the measured kg describes the new
    // code, also with what-ifs layered on top that keep that code.
    const corrected = applyOverrides(new Map([['Stahl', { code: '07.003' }]]), [{ materialName: 'Stahl', code: '07.003', quantityFactor: 1 }]);
    expect(replacesOf(corrected)).toBeUndefined();
    expect(calculate(steel({ kg: 500 }), ds, corrected).rows[0].quantity?.value).toBe(500);
    // A hand-edited entry whose stale `replaces` equals its code is no swap.
    expect(calculate(steel({ kg: 7850 }), ds, new Map([['Stahl', { code: '06.004', replaces: '06.004' }]])).rows[0].quantity?.value).toBe(7850);
    // An override on an unassigned material is its first assignment.
    const first = applyOverrides(new Map(), [{ materialName: 'Stahl', code: '07.003' }]);
    expect(replacesOf(first)).toBeUndefined();
    // Stacked in one call, it equals the last override alone (#13361 review).
    const stacked = applyOverrides(new Map(), [{ materialName: 'Stahl', code: '06.004' }, { materialName: 'Stahl', code: '07.003' }]);
    expect(stacked).toEqual(first);
    // A blank name would land on the key every unnamed share groups under (#13361 review).
    expect(() => applyOverrides(new Map(), [{ materialName: ' ', code: '01.002' }])).toThrow(RangeError);
  });

  it('layered overrides keep the original match; returning to it clears `replaces` (#13356)', () => {
    expect(replacesOf(applyOverrides(swapped, [{ materialName: 'Stahl', code: '07.012' }]))).toBe('06.004');
    expect(replacesOf(applyOverrides(swapped, [{ materialName: 'Stahl', code: '06.004' }]))).toBeUndefined();
  });

  it('later overrides win and an unknown code is reported, not dropped', () => {
    const map = applyOverrides(assignments, [
      { materialName: ' Glas ', code: '07.003' },
      { materialName: 'Glas', code: '99.999' },
    ]);
    const r = calculate(shares, ds, map).rows[4];
    expect(r.issue).toBe('unknown-code');
    expect(r.code).toBe('99.999');
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('rejects quantityFactor %s', (quantityFactor) => {
    expect(() => applyOverrides(assignments, [{ materialName: 'Beton', code: '01.002', quantityFactor }])).toThrow(RangeError);
  });
});
