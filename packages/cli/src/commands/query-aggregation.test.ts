/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `query-aggregation.ts` backs `ifc-lite query --sort` and had no test file.
 * Four separate mutations left the package's 271 tests green:
 *
 *   - inverting the quantity sort direction (`--desc` returned ascending),
 *   - dropping the camelCase attribute-key mapping (`--sort globalid` and
 *     `--sort objecttype` sorted every row by `undefined`, i.e. not at all),
 *   - swapping pset and property in a dotted `--sort Pset.Prop`, and
 *   - dropping the `|| 0` that turns an unparseable quantity into a number.
 *
 * Each branch of `sortEntities` is measured per-case: a two-element fixture
 * would be carried by one lucky comparison, so the fixtures below are ordered
 * so that *every* adjacent pair has to compare correctly.
 */

import { describe, expect, it } from 'vitest';
import { aggregateFinite, getQuantityValue, sortEntities, STANDARD_QTO_MAP } from './query-aggregation.js';

interface FakeEntity {
  ref: number;
  name?: string;
  type?: string;
  globalId?: string;
  objectType?: string;
}

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function missingQty(name: string, value = 0): { name: string; value: number } {
  const q = { name, value };
  Object.defineProperty(q, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
  return q;
}

/** Minimal stand-in for the SDK surface `sortEntities` actually touches. */
function fakeBim(
  quantities: Record<number, Array<{ name: string; quantities: Array<{ name: string; value: unknown }> }>> = {},
  properties: Record<number, Array<{ name: string; properties: Array<{ name: string; value: unknown }> }>> = {},
) {
  return {
    quantities: (ref: number) => quantities[ref] ?? [],
    properties: (ref: number) => properties[ref] ?? [],
  };
}

describe('getQuantityValue', () => {
  const bim = fakeBim({
    1: [
      { name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: 4.5 }] },
      { name: 'Qto_Custom', quantities: [{ name: 'Height', value: '3' }] },
    ],
    2: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: 'not a number' }] }],
  });

  it('finds a quantity in the first qset', () => {
    expect(getQuantityValue(bim, 1, 'Length')).toBe(4.5);
  });

  it('keeps searching past the first qset', () => {
    expect(getQuantityValue(bim, 1, 'Height')).toBe(3);
  });

  it('answers null — not 0 — when the quantity is absent', () => {
    // The distinction is load-bearing: `--sum` and `--sort` treat a missing
    // quantity differently from a present zero.
    expect(getQuantityValue(bim, 1, 'Volume')).toBeNull();
    expect(getQuantityValue(bim, 99, 'Length')).toBeNull();
  });

  it('answers 0, not NaN, for a present-but-unparseable value', () => {
    // Without the `|| 0`, this leaks NaN into `--sum` totals (NaN poisons the
    // whole sum) and into `--sort` comparisons (NaN comparisons are all false,
    // so the order silently becomes input order).
    const value = getQuantityValue(bim, 2, 'Length');
    expect(value).toBe(0);
    expect(Number.isNaN(value)).toBe(false);
  });

  // A STEP REAL literal with an extreme exponent (e.g. 1.0E400) parses to
  // f64::INFINITY without erroring in the decoder (see
  // rust/export/src/json.rs's finite_json_number and its test), so a
  // present-but-infinite quantity value is reachable from real files, not
  // just from a computed/synthetic one. `Number(Infinity) || 0` evaluates
  // to `Infinity` (Infinity is truthy), so the existing `|| 0` guard — built
  // to turn an unparseable string into a safe 0 — does not catch it.
  it('answers 0, not Infinity, for a present-but-non-finite value', () => {
    const infBim = fakeBim({
      3: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: Infinity }] }],
      4: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: -Infinity }] }],
    });
    const pos = getQuantityValue(infBim, 3, 'Length');
    const neg = getQuantityValue(infBim, 4, 'Length');
    expect(pos).toBe(0);
    expect(neg).toBe(0);
    expect(Number.isFinite(pos)).toBe(true);
    expect(Number.isFinite(neg)).toBe(true);
  });

  it('skips missing ($) measurements while keeping explicit 0 and does not match literal dotted names in unrelated sets', () => {
    const dottedBim = fakeBim({
      10: [
        { name: 'Other', quantities: [{ name: 'Takeoff.Run', value: 99 }] },
        { name: 'Takeoff', quantities: [missingQty('Run', 0)] },
        { name: 'Takeoff', quantities: [{ name: 'Run', value: 7 }] },
      ],
      11: [{ name: 'Other', quantities: [{ name: 'Takeoff.Run', value: 99 }] }],
      12: [{ name: 'Takeoff', quantities: [{ name: 'Run', value: 0 }] }],
      13: [{ name: 'Takeoff', quantities: [missingQty('Run', 0)] }],
    });
    expect(getQuantityValue(dottedBim, 10, 'Takeoff.Run')).toBe(7);
    expect(getQuantityValue(dottedBim, 11, 'Takeoff.Run')).toBeNull();
    expect(getQuantityValue(dottedBim, 12, 'Takeoff.Run')).toBe(0);
    expect(getQuantityValue(dottedBim, 13, 'Takeoff.Run')).toBeNull();
  });
});

describe('sortEntities — quantity sort', () => {
  const entities: FakeEntity[] = [
    { ref: 3, name: 'C' },
    { ref: 1, name: 'A' },
    { ref: 4, name: 'D' },
    { ref: 2, name: 'B' },
  ];
  const bim = fakeBim({
    1: [{ name: 'Qto', quantities: [{ name: 'Area', value: 10 }] }],
    2: [{ name: 'Qto', quantities: [{ name: 'Area', value: 20 }] }],
    3: [{ name: 'Qto', quantities: [{ name: 'Area', value: 30 }] }],
    4: [{ name: 'Qto', quantities: [{ name: 'Area', value: 40 }] }],
  });

  it('sorts ascending by default', () => {
    expect(sortEntities(entities, 'Area', false, bim).map((e) => e.ref)).toEqual([1, 2, 3, 4]);
  });

  it('sorts descending when asked', () => {
    expect(sortEntities(entities, 'Area', true, bim).map((e) => e.ref)).toEqual([4, 3, 2, 1]);
  });

  it('sorts absent and omitted ($) quantities last as null rather than 0, while sorting explicit 0 numerically', () => {
    const withMissing = [...entities, { ref: 9, name: 'Z' }];
    expect(sortEntities(withMissing, 'Area', false, bim).map((e) => e.ref)).toEqual([1, 2, 3, 4, 9]);
    expect(sortEntities(withMissing, 'Area', true, bim).map((e) => e.ref)).toEqual([4, 3, 2, 1, 9]);

    const mixedBim = fakeBim({
      1: [{ name: 'Qto', quantities: [missingQty('Length', 0)] }],
      2: [{ name: 'Qto', quantities: [{ name: 'Length', value: 0 }] }],
      3: [{ name: 'Qto', quantities: [{ name: 'Length', value: 5 }] }],
      4: [],
      5: [
        { name: 'Qto', quantities: [missingQty('Length', 0)] },
        { name: 'Qto', quantities: [{ name: 'Length', value: 2 }] },
      ],
    });
    const rows = [{ ref: 1 }, { ref: 3 }, { ref: 4 }, { ref: 5 }, { ref: 2 }];
    expect(sortEntities(rows, 'Length', false, mixedBim).map((e) => e.ref)).toEqual([2, 5, 3, 1, 4]);
    expect(sortEntities(rows, 'Length', true, mixedBim).map((e) => e.ref)).toEqual([3, 5, 2, 1, 4]);
    expect(sortEntities(rows, 'Qto.Length', false, mixedBim).map((e) => e.ref)).toEqual([2, 5, 3, 1, 4]);
    expect(sortEntities(rows, 'Qto.Length', true, mixedBim).map((e) => e.ref)).toEqual([3, 5, 2, 1, 4]);
  });

  it('does not mutate the caller\'s array', () => {
    const input = [...entities];
    sortEntities(input, 'Area', true, bim);
    expect(input.map((e) => e.ref)).toEqual([3, 1, 4, 2]);
  });
});

describe('sortEntities — attribute sort', () => {
  const entities: FakeEntity[] = [
    { ref: 3, name: 'Charlie', type: 'IfcSlab', globalId: 'G3', objectType: 'OT-3' },
    { ref: 1, name: 'Alpha', type: 'IfcColumn', globalId: 'G1', objectType: 'OT-1' },
    { ref: 4, name: 'Delta', type: 'IfcWall', globalId: 'G4', objectType: 'OT-4' },
    { ref: 2, name: 'Bravo', type: 'IfcDoor', globalId: 'G2', objectType: 'OT-2' },
  ];
  const bim = fakeBim();

  it('sorts by name', () => {
    expect(sortEntities(entities, 'name', false, bim).map((e) => e.ref)).toEqual([1, 2, 3, 4]);
    expect(sortEntities(entities, 'name', true, bim).map((e) => e.ref)).toEqual([4, 3, 2, 1]);
  });

  it('sorts by type', () => {
    // IfcColumn < IfcDoor < IfcSlab < IfcWall
    expect(sortEntities(entities, 'type', false, bim).map((e) => e.ref)).toEqual([1, 2, 3, 4]);
  });

  it('maps the lowercase spelling back to the camelCase entity key', () => {
    // `globalid` and `objecttype` are accepted spellings, but the entity field
    // is `globalId` / `objectType`. Without the mapping every row reads
    // `undefined`, every comparison is 0, and the "sort" is a no-op that
    // silently returns input order.
    for (const spelling of ['globalId', 'globalid', 'GlobalId']) {
      expect(
        sortEntities(entities, spelling, false, bim).map((e) => e.ref),
        `--sort ${spelling}`,
      ).toEqual([1, 2, 3, 4]);
    }
    for (const spelling of ['objectType', 'objecttype', 'ObjectType']) {
      expect(
        sortEntities(entities, spelling, true, bim).map((e) => e.ref),
        `--sort ${spelling} --desc`,
      ).toEqual([4, 3, 2, 1]);
    }
  });

  it('puts entities missing the attribute first, ascending', () => {
    const withMissing = [...entities, { ref: 9 }];
    expect(sortEntities(withMissing, 'name', false, bim).map((e) => e.ref)).toEqual([9, 1, 2, 3, 4]);
  });
});

describe('sortEntities — dotted Pset.Prop sort', () => {
  const entities: FakeEntity[] = [
    { ref: 3 },
    { ref: 1 },
    { ref: 4 },
    { ref: 2 },
  ];
  // `Pset_WallCommon.Rating` and `Rating.Pset_WallCommon` must not be
  // interchangeable: the second name is looked up INSIDE the first.
  const properties = {
    1: [{ name: 'Pset_WallCommon', properties: [{ name: 'Rating', value: 10 }] }],
    2: [{ name: 'Pset_WallCommon', properties: [{ name: 'Rating', value: 20 }] }],
    3: [{ name: 'Pset_WallCommon', properties: [{ name: 'Rating', value: 30 }] }],
    4: [{ name: 'Pset_WallCommon', properties: [{ name: 'Rating', value: 40 }] }],
  };
  const bim = fakeBim({}, properties);

  it('reads the property from the named pset, in that order', () => {
    expect(sortEntities(entities, 'Pset_WallCommon.Rating', false, bim).map((e) => e.ref)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(sortEntities(entities, 'Pset_WallCommon.Rating', true, bim).map((e) => e.ref)).toEqual([
      4, 3, 2, 1,
    ]);
  });

  it('finds nothing when pset and property are given the wrong way round', () => {
    // The counter-example that pins the order: a reversed lookup finds no
    // values at all, so the comparison is flat and input order survives.
    expect(sortEntities(entities, 'Rating.Pset_WallCommon', false, bim).map((e) => e.ref)).toEqual([
      3, 1, 4, 2,
    ]);
  });

  it('falls back to quantity sets when the pset has no such property', () => {
    const qtoBim = fakeBim(
      {
        1: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: 5 }] }],
        2: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: 1 }] }],
      },
      {},
    );
    expect(
      sortEntities([{ ref: 1 }, { ref: 2 }], 'Qto_WallBaseQuantities.Length', false, qtoBim).map(
        (e) => e.ref,
      ),
    ).toEqual([2, 1]);
  });

  it('compares non-numeric property values as text', () => {
    const textBim = fakeBim({}, {
      1: [{ name: 'Pset', properties: [{ name: 'Grade', value: 'C30' }] }],
      2: [{ name: 'Pset', properties: [{ name: 'Grade', value: 'A10' }] }],
      3: [{ name: 'Pset', properties: [{ name: 'Grade', value: 'B20' }] }],
    });
    expect(
      sortEntities([{ ref: 1 }, { ref: 2 }, { ref: 3 }], 'Pset.Grade', false, textBim).map(
        (e) => e.ref,
      ),
    ).toEqual([2, 3, 1]);
  });
});

describe('aggregateFinite empty group', () => {
  it('returns null, not NaN or Infinity, when no finite value was seen', () => {
    expect(aggregateFinite([], 'avg')).toBe(null);
    expect(aggregateFinite([], 'min')).toBe(null);
    expect(aggregateFinite([], 'max')).toBe(null);
    expect(aggregateFinite([], 'sum')).toBe(null);
    // An empty list, and one that is entirely non-finite, both count as
    // "no finite value was seen" per the function's own doc comment.
    expect(aggregateFinite([Number.NaN, Infinity, -Infinity], 'avg')).toBe(null);
  });

  it('still reduces normally once at least one finite value is present', () => {
    expect(aggregateFinite([2, 4], 'avg')).toBe(3);
    expect(aggregateFinite([2, 4], 'min')).toBe(2);
    expect(aggregateFinite([2, 4], 'max')).toBe(4);
  });
});

describe('STANDARD_QTO_MAP', () => {
  it('names each type\'s standard quantity set with its real IFC spelling', () => {
    expect(Object.keys(STANDARD_QTO_MAP.IfcWall)).toEqual(['Qto_WallBaseQuantities']);
    expect(STANDARD_QTO_MAP.IfcWall.Qto_WallBaseQuantities).toContain('GrossSideArea');
    expect(STANDARD_QTO_MAP.IfcSpace.Qto_SpaceBaseQuantities).toContain('NetFloorArea');
  });

  it('lists exactly one standard qset per covered type', () => {
    for (const [type, sets] of Object.entries(STANDARD_QTO_MAP)) {
      expect(Object.keys(sets), type).toHaveLength(1);
      const [setName] = Object.keys(sets);
      expect(setName, type).toMatch(/^Qto_\w+BaseQuantities$/);
      expect(sets[setName].length, `${type}.${setName}`).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('#15259 query sort key reads', () => {
  describe.each(['Length', 'Dimensions.Length'])('%s', sortBy => {
    it.each([64, 512, 4096])('reads each key once for %i rows including ties', size => {
      const rows = Array.from({ length: size }, (_, ref) => ({ ref }));
      const key = (ref: number) => (ref * 127 % 503) % 37;
      const expected = rows.slice().sort((a, b) => key(a.ref) - key(b.ref));
      let properties = 0;
      let quantities = 0;
      const bim = {
        properties(ref: number) {
          properties++;
          return ref % 2 === 0 ? [] : [
            { name: 'Dimensions', properties: [{ name: 'Length', value: key(ref) }] },
          ];
        },
        quantities(ref: number) {
          quantities++;
          return [{ name: 'Dimensions', quantities: [{ name: 'Length', value: sortBy !== 'Length' && ref % 2 ? -1 : key(ref) }] }];
        },
      };
      expect(sortEntities(rows, sortBy, false, bim)).toEqual(expected);
      expect({ properties, quantities }, sortBy).toEqual(sortBy === 'Length'
        ? { properties: 0, quantities: size }
        : { properties: size, quantities: size / 2 });
    });
  });

  it('keeps a single row free of lookups and refreshes missing keys on the next sort', () => {
    let available = false;
    let reads = 0;
    const bim = {
      properties(ref: number) {
        reads++;
        const value = ref === 1 ? (available ? 5 : null) : 3;
        return [{ name: 'Dimensions', properties: [{ name: 'Length', value }] }];
      },
      quantities: () => [],
    };
    const rows = [{ ref: 2 }, { ref: 1 }, { ref: 3 }];
    expect(sortEntities(rows.slice(0, 1), 'Dimensions.Length', false, bim)).toEqual([rows[0]]);
    expect(reads).toBe(0);
    expect(sortEntities(rows, 'Dimensions.Length', true, bim)).toEqual([rows[0], rows[2], rows[1]]);
    available = true;
    expect(sortEntities(rows, 'Dimensions.Length', true, bim)).toEqual([rows[1], rows[0], rows[2]]);
  });
});
