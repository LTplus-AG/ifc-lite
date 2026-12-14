/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { applyOverrides, calculate, INDICATOR_KEYS, type Assignment, type Factors, type IndicatorKey, type MaterialQuantity } from '../src/index.js';
import { toDeclaredUnit } from '../src/calculate.js';
import { material, synthetic } from './helpers.js';

const ds = synthetic();
const concrete = material(ds, '01.002'); // kg, 2300 kg/m3
const brick = material(ds, '02.001'); // kg, 1100..1400 kg/m3
const glazing = material(ds, '05.001'); // m2, no mass basis
const bitumen = material(ds, '09.003'); // kg, 4.2 kg/m2
const timber = material(ds, '07.003'); // kg, 470 kg/m3

/** `m`'s impacts scaled by `k`. */
const scaledImpacts = (m: typeof concrete, k: number) =>
  Object.fromEntries(INDICATOR_KEYS.map((key) => {
    const f = m.impacts[key];
    return [key, { total: f.total * k, production: f.production * k, disposal: f.disposal * k }];
  })) as Record<IndicatorKey, Factors>;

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
    // Zero is zero for every density in the range, both ways (#13361 review).
    expect(toDeclaredUnit({ m3: 0 }, brick)).toBe(0);
    expect(toDeclaredUnit({ kg: 0 }, { ...brick, unit: 'm3' as const })).toBe(0);
    // A negative quantity stays invalid rather than a range (Neon r3 on #13361).
    expect(toDeclaredUnit({ m3: -5 }, brick)).toBe(-5);
  });
  it('reads a range midpoint and a forward overflow without losing the quantity (Astra round 2 on #13361)', () => {
    if (!brick.massPer || 'value' in brick.massPer) throw new Error('fixture brick has a mass range');
    const dense = { ...brick, unit: 'm3' as const, massPer: { ...brick.massPer, min: 1e308, max: 1.5e308 } };
    expect(toDeclaredUnit({ kg: 1e308 }, dense, { massRange: 'mean' })).toBeCloseTo(0.8);
    expect(toDeclaredUnit({ m3: 1e308 }, concrete)).toBe('overflow');
    // A negative quantity is invalid, however large: not an overflow.
    expect(calculate([{ elementId: 1, materialName: 'Beton', quantities: { m3: -1e308 } }], ds, new Map([['Beton', { code: concrete.code }]])).rows[0].issue).toBe('invalid-quantity');
    const r = calculate([{ elementId: 1, materialName: 'Beton', quantities: { m3: 1e308 } }], ds, new Map([['Beton', { code: concrete.code }]]));
    expect(r.rows[0].issue).toBe('overflow');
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
    // A 0 factor zeroes a ranged density too; a negative quantity stays invalid (Neon r5 on #13361).
    const ranged: MaterialQuantity = { elementId: 10, materialName: 'Backstein', quantities: { m3: 1 } };
    const zeroRange = calculate([ranged], ds, new Map([['Backstein', { code: brick.code, quantityFactor: 0 }]]));
    expect(zeroRange.rows[0].quantity).toEqual({ unit: 'kg', value: 0 });
    expect(zeroRange.rows[0].issue).toBeUndefined();
    expect(zeroRange.incompleteRows).toBe(0);
    const negativeRange = { ...ranged, quantities: { m3: -1 } };
    expect(calculate([negativeRange], ds, new Map([['Backstein', { code: brick.code, quantityFactor: 0 }]])).rows[0].issue).toBe('invalid-quantity');
    // A negative factor on a ranged density is invalid, not a range to pick (/code-review on 8d4ac361f0).
    expect(calculate([ranged], ds, new Map([['Backstein', { code: brick.code, quantityFactor: -1 }]])).rows[0].issue).toBe('invalid-quantity');
    // So is a factor that is not finite (Neon r6 on #13361).
    for (const quantityFactor of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(calculate([ranged], ds, new Map([['Backstein', { code: brick.code, quantityFactor }]])).rows[0].issue, String(quantityFactor)).toBe('invalid-quantity');
    }
  });

  it('labels a material group by its key, whatever spelling came first (#13361 review)', () => {
    const share = (materialName: string | null, elementId: number): MaterialQuantity => ({ elementId, materialName, quantities: { m3: 1 } });
    const unnamed = calculate([share('  ', 1), share(null, 2)], ds, new Map()).byMaterial;
    expect(unnamed).toHaveLength(1);
    expect(unnamed[0]).toMatchObject({ materialName: null, elementIds: [1, 2] });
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

describe('calculate, every indicator and phase (Astra on #13361)', () => {
  // Hand-computed from the fixture factors: quantity x factor per indicator and phase.
  type Phases = [total: number, production: number, disposal: number];
  type Expected = Record<IndicatorKey, Phases>;
  const beton: Expected = { // 2 m3 x 2300 kg/m3 = 4600 kg
    gwp: [460, 368, 92], ubp21: [690_000, 483_000, 207_000], pe: [1840, 1656, 184], peRenewable: [184, 165.6, 18.4], peNonRenewable: [1656, 1490.4, 165.6],
  };
  const holz: Expected = { // (1 + 0.5) m3 x 470 kg/m3 = 705 kg, two elements
    gwp: [211.5, 169.2, 42.3], ubp21: [317_250, 222_075, 95_175], pe: [846, 761.4, 84.6], peRenewable: [84.6, 76.14, 8.46], peNonRenewable: [761.4, 685.26, 76.14],
  };
  const bahn: Expected = { // 42 kg / 4.2 kg/m2 = 10 m2, converted backwards to a per-m2 factor
    gwp: [25, 20, 5], ubp21: [37_500, 26_250, 11_250], pe: [100, 90, 10], peRenewable: [10, 9, 1], peNonRenewable: [90, 81, 9],
  };
  const total: Expected = {
    gwp: [696.5, 557.2, 139.3], ubp21: [1_044_750, 731_325, 313_425], pe: [2786, 2507.4, 278.6], peRenewable: [278.6, 250.74, 27.86], peNonRenewable: [2507.4, 2256.66, 250.74],
  };
  const expectImpacts = (actual: Readonly<Record<IndicatorKey, Factors>>, expected: Expected) => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    for (const key of Object.keys(expected) as IndicatorKey[]) {
      const [total, production, disposal] = expected[key];
      expect(actual[key].total, `${key} total`).toBeCloseTo(total, 6);
      expect(actual[key].production, `${key} production`).toBeCloseTo(production, 6);
      expect(actual[key].disposal, `${key} disposal`).toBeCloseTo(disposal, 6);
    }
  };

  const perM2 = { ...bitumen, code: '09.903', unit: 'm2' as const };
  const data = { ...ds, materials: [...ds.materials, perM2] };
  const result = calculate(
    [
      { elementId: 1, materialName: 'Beton', quantities: { m3: 2 } },
      { elementId: 2, materialName: 'Holz', quantities: { m3: 1 } },
      { elementId: 3, materialName: 'Holz', quantities: { m3: 0.5 } },
      { elementId: 4, materialName: 'Bahn', quantities: { kg: 42 } },
      // Unquantified despite a quantity: the reason wins, nothing is counted.
      { elementId: 5, materialName: 'Beton', quantities: { m3: 5 }, unquantified: 'no-quantity' },
    ],
    data,
    new Map([['Beton', { code: concrete.code }], ['Holz', { code: timber.code }], ['Bahn', { code: perM2.code }]]),
  );

  it('sums each material and the totals from independent factors', () => {
    expect(result.byMaterial.map((m) => [m.materialName, m.elementIds, m.quantity, m.issueCount])).toEqual([
      ['Beton', [1, 5], { value: 4600, unit: 'kg' }, 1],
      ['Holz', [2, 3], { value: 705, unit: 'kg' }, 0],
      ['Bahn', [4], { value: 10, unit: 'm2' }, 0],
    ]);
    expectImpacts(result.byMaterial[0].impacts, beton);
    expectImpacts(result.byMaterial[1].impacts, holz);
    expectImpacts(result.byMaterial[2].impacts, bahn);
    expectImpacts(result.totals, total);
    expect(result.incompleteRows).toBe(1);
    expect(result.rows[4]).toMatchObject({ issue: 'no-quantity', quantity: null, impacts: null });
  });

  it('multiplies the published total, not the phase sum (Astra round 2 on #13361)', () => {
    // Published totals are rounded on their own, so they need not equal production + disposal.
    const phases = { total: 1, production: 0.5, disposal: 0.2 };
    const rounded = { ...concrete, code: '01.904', impacts: Object.fromEntries(INDICATOR_KEYS.map((k) => [k, phases])) as Record<IndicatorKey, Factors> };
    const r = calculate([{ elementId: 1, materialName: 'Beton', quantities: { kg: 10 } }], { ...ds, materials: [...ds.materials, rounded] }, new Map([['Beton', { code: rounded.code }]]));
    for (const key of INDICATOR_KEYS) expect(r.totals[key]).toEqual({ total: 10, production: 5, disposal: 2 });
  });

  it('reports an overflowing product or running sum instead of totalling Infinity', () => {
    const huge = (elementId: number, kg: number): MaterialQuantity => ({ elementId, materialName: 'Beton', quantities: { kg } });
    const betonOnly = new Map([['Beton', { code: concrete.code }]]);
    const product = calculate([huge(1, 1e308)], ds, betonOnly);
    expect(product.rows[0]).toMatchObject({ issue: 'overflow', impacts: null });
    expect(product.incompleteRows).toBe(1);
    // A valid quantity times a valid factor can overflow too.
    const scaled = calculate([huge(1, 1e308)], ds, new Map([['Beton', { code: concrete.code, quantityFactor: 10 }]]));
    expect(scaled.rows[0].issue).toBe('overflow');
    // Each row is finite (1e306 x 150 UBP), the second one's sum is not.
    const running = calculate([huge(1, 1e306), huge(2, 1e306)], ds, betonOnly);
    expect(running.rows.map((r) => r.issue)).toEqual([undefined, 'overflow']);
    expect(Number.isFinite(running.totals.ubp21.total)).toBe(true);
  });

  describe('each overflow guard on its own (Astra round 2 on #13361)', () => {
    const near = 0.6 * Number.MAX_VALUE;
    const kgFor = (m: typeof concrete, impact: number) => impact / Math.max(...INDICATOR_KEYS.map((k) => Math.abs(m.impacts[k].total)));
    const run = (materials: (typeof concrete)[], shares: Array<[name: string, code: string, kg: number]>) =>
      calculate(
        shares.map(([materialName, , kg], i) => ({ elementId: i + 1, materialName, quantities: { kg } })),
        { ...ds, materials: [...ds.materials, ...materials] },
        new Map(shares.map(([name, code]) => [name, { code }])),
      );
    const finite = (f: Readonly<Record<IndicatorKey, Factors>>) => INDICATOR_KEYS.every((k) => Object.values(f[k]).every(Number.isFinite));

    it('the grand total: two materials, each finite, overflow together', () => {
      const r = run([], [['Beton', concrete.code, kgFor(concrete, near)], ['Holz', timber.code, kgFor(timber, near)]]);
      expect(r.rows.map((row) => row.issue)).toEqual([undefined, 'overflow']);
      expect(finite(r.totals)).toBe(true);
      // The accepted row stays in the total (CodeRabbit on cdf731dcaf).
      expect(r.totals).toEqual(r.rows[0].impacts);
      expect(r.totals.gwp.total).toBeGreaterThan(0);
    });

    it('a material total: a negative material keeps the grand total finite', () => {
      const credit = { ...concrete, code: '01.905', impacts: scaledImpacts(concrete, -1) };
      const kg = kgFor(concrete, near);
      const r = run([credit], [['Gutschrift', credit.code, kg], ['Beton', concrete.code, kg], ['Beton', concrete.code, kg]]);
      expect(r.rows.map((row) => row.issue)).toEqual([undefined, undefined, 'overflow']);
      expect(r.byMaterial.every((m) => finite(m.impacts))).toBe(true);
      expect(r.byMaterial.find((m) => m.materialName === 'Beton')?.impacts).toEqual(r.rows[1].impacts);
      expect(r.byMaterial.find((m) => m.materialName === 'Gutschrift')?.impacts).toEqual(r.rows[0].impacts);
    });

    it('a material quantity: tiny factors keep the impacts finite', () => {
      const tiny = { ...concrete, code: '01.906', impacts: scaledImpacts(concrete, 1e-10) };
      const r = run([tiny], [['Beton', tiny.code, near], ['Beton', tiny.code, near]]);
      expect(r.rows.map((row) => row.issue)).toEqual([undefined, 'overflow']);
      expect(r.byMaterial[0].quantity).toEqual({ unit: 'kg', value: near });
    });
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
