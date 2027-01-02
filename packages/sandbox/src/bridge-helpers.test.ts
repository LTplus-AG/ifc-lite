/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shared bridge helpers had no test file. `toRef` has 30+ call sites
 * across the bridge namespaces and is the only thing standing between a
 * script-supplied object and an EntityRef the SDK will act on; `withAliases`
 * exists solely so scripts can write `e.GlobalId` as well as `e.globalId`.
 *
 * Dropping `toRef`'s shape validation, and dropping an alias from
 * `withAliases`, both left the package suite green.
 */

import { describe, expect, it } from 'vitest';
import type { EntityData } from '@ifc-lite/sdk';
import { mapNamedProperties, toRef, withAliases } from './bridge-helpers.js';

describe('toRef', () => {
  it('accepts a wrapped ref', () => {
    expect(toRef({ ref: { modelId: 'm1', expressId: 42 }, name: 'Wall' })).toEqual({
      modelId: 'm1',
      expressId: 42,
    });
  });

  it('accepts a bare ref', () => {
    expect(toRef({ modelId: 'm1', expressId: 42 })).toEqual({ modelId: 'm1', expressId: 42 });
  });

  it('rejects a wrapped ref whose fields have the wrong types', () => {
    // A script can hand any shape across the boundary. Each of these has a
    // `ref` object, so a validation-free version would return it and let the
    // SDK act on a ref with no usable expressId.
    expect(toRef({ ref: { modelId: 'm1', expressId: '42' } })).toBeNull();
    expect(toRef({ ref: { modelId: 1, expressId: 42 } })).toBeNull();
    expect(toRef({ ref: { modelId: 'm1' } })).toBeNull();
    expect(toRef({ ref: { expressId: 42 } })).toBeNull();
    expect(toRef({ ref: {} })).toBeNull();
  });

  it('rejects a bare object whose fields have the wrong types', () => {
    expect(toRef({ modelId: 'm1', expressId: '42' })).toBeNull();
    expect(toRef({ modelId: 42, expressId: 42 })).toBeNull();
    expect(toRef({ name: 'Wall' })).toBeNull();
  });

  it('rejects nullish and non-object input', () => {
    expect(toRef(null)).toBeNull();
    expect(toRef(undefined)).toBeNull();
    expect(toRef(0)).toBeNull();
    expect(toRef('')).toBeNull();
  });

  it('prefers the wrapped ref over sibling fields when both are present', () => {
    expect(
      toRef({ ref: { modelId: 'inner', expressId: 1 }, modelId: 'outer', expressId: 2 }),
    ).toEqual({ modelId: 'inner', expressId: 1 });
  });

  it('falls back to the bare fields when the wrapped ref is unusable', () => {
    // The fallback returns the OUTER object itself (extra keys and all), not a
    // freshly built ref — so assert the identifying fields rather than an
    // exact shape.
    expect(toRef({ ref: { modelId: 'inner' }, modelId: 'outer', expressId: 2 })).toMatchObject({
      modelId: 'outer',
      expressId: 2,
    });
  });

  it('rejects an expressId that is not a finite positive integer', () => {
    // typeof NaN/Infinity/-1/1.5 is all 'number', so the old `typeof
    // ref.expressId === 'number'` check let each of these through as a
    // seemingly-valid ref. bridge-store.ts's requireStoreyId already
    // enforces Number.isInteger(id) && id > 0 for storey ids; toRef must
    // hold express ids to the same standard, since every bim.mutate/store/
    // query call site trusts a non-null toRef() result as a real entity.
    expect(toRef({ modelId: 'm1', expressId: NaN })).toBeNull();
    expect(toRef({ modelId: 'm1', expressId: Infinity })).toBeNull();
    expect(toRef({ modelId: 'm1', expressId: -Infinity })).toBeNull();
    expect(toRef({ modelId: 'm1', expressId: -1 })).toBeNull();
    expect(toRef({ modelId: 'm1', expressId: 1.5 })).toBeNull();
    // 0 is the case bridge-store.ts:319-321 calls out by name: EXPRESS ids
    // are 1-based, so `#0` is never a valid reference. It is also the only
    // rejected value that is a finite integer, so a `> 0` written as `>= 0`
    // would keep every other case above passing.
    expect(toRef({ modelId: 'm1', expressId: 0 })).toBeNull();
    // Regression guard: a real, valid express id must still pass.
    expect(toRef({ modelId: 'm1', expressId: 1 })).toEqual({ modelId: 'm1', expressId: 1 });
  });
});

describe('withAliases', () => {
  const entity = {
    ref: { modelId: 'm1', expressId: 7 },
    globalId: '0YvCT2_$X3_xJG3rzD8L_8',
    name: 'Basic Wall',
    type: 'IfcWall',
    description: 'exterior',
    objectType: 'Wall:Basic',
  } as unknown as EntityData;

  it('exposes every field under BOTH the camelCase and PascalCase spelling', () => {
    const aliased = withAliases(entity);
    // Enumerated as an exact shape: a missing alias is the whole failure mode,
    // and spot-checking one pair would not catch a different one going away.
    expect(aliased).toEqual({
      ref: { modelId: 'm1', expressId: 7 },
      globalId: '0YvCT2_$X3_xJG3rzD8L_8',
      GlobalId: '0YvCT2_$X3_xJG3rzD8L_8',
      name: 'Basic Wall',
      Name: 'Basic Wall',
      type: 'IfcWall',
      Type: 'IfcWall',
      description: 'exterior',
      Description: 'exterior',
      objectType: 'Wall:Basic',
      ObjectType: 'Wall:Basic',
    });
  });

  it('keeps the two spellings SYMMETRIC — every attribute has both, carrying one value (#2422)', () => {
    // The exact-shape test above pins today's six attributes. This pins the
    // invariant that made #2422 resolve as "keep both": a script may reach any
    // attribute under either spelling and get the same answer. A seventh
    // attribute added under only one spelling, or an alias wired to the wrong
    // source field, would satisfy the exact-shape test after a routine update
    // and still break the promise `bim-globals.d.ts` makes to script authors.
    const aliased = withAliases(entity);
    const camel = Object.keys(aliased).filter((k) => k !== 'ref' && k[0] === k[0]?.toLowerCase());
    expect(camel.length).toBeGreaterThan(0);
    for (const key of camel) {
      const pascal = key[0]!.toUpperCase() + key.slice(1);
      expect(Object.keys(aliased)).toContain(pascal);
      expect(aliased[pascal]).toBe(aliased[key]);
    }
    // ...and nothing is PascalCase-only either.
    const pascalOnly = Object.keys(aliased).filter(
      (k) => k[0] === k[0]?.toUpperCase() && !(k[0]!.toLowerCase() + k.slice(1) in aliased),
    );
    expect(pascalOnly).toEqual([]);
  });

  it('carries an absent field through as undefined under both spellings', () => {
    const sparse = { ref: { modelId: 'm1', expressId: 7 }, name: 'Wall' } as unknown as EntityData;
    const aliased = withAliases(sparse);
    expect(Object.keys(aliased).sort()).toEqual(
      [
        'Description',
        'GlobalId',
        'Name',
        'ObjectType',
        'Type',
        'description',
        'globalId',
        'name',
        'objectType',
        'ref',
        'type',
      ].sort(),
    );
    expect(aliased.GlobalId).toBeUndefined();
    expect(aliased.Name).toBe('Wall');
  });
});

describe('mapNamedProperties', () => {
  it('exposes each property under every spelling the schema promises', () => {
    expect(
      mapNamedProperties([{ name: 'IsExternal', value: true, type: 'IfcBoolean' }]),
    ).toEqual([
      {
        name: 'IsExternal',
        Name: 'IsExternal',
        value: true,
        Value: true,
        NominalValue: true,
        type: 'IfcBoolean',
        Type: 'IfcBoolean',
      },
    ]);
  });

  it('maps every entry, not just the first', () => {
    const mapped = mapNamedProperties([
      { name: 'A', value: 1, type: 'IfcInteger' },
      { name: 'B', value: 2, type: 'IfcInteger' },
    ]);
    expect(mapped.map((p) => p.Name)).toEqual(['A', 'B']);
    expect(mapped.map((p) => p.NominalValue)).toEqual([1, 2]);
  });

  it('returns an empty list for no properties', () => {
    expect(mapNamedProperties([])).toEqual([]);
  });

  it('passes quantity explicit unit fields through only when present (#15257)', () => {
    expect(
      mapNamedProperties([
        { name: 'NetFloorArea', value: 12, type: 1, explicitUnit: 'm²', explicitUnitSiScale: 1 },
        { name: 'CustomArea', value: 50, type: 1, explicitUnitUnresolved: true },
        { name: 'UnitlessArea', value: 129.17, type: 1 },
      ]),
    ).toEqual([
      {
        name: 'NetFloorArea', Name: 'NetFloorArea',
        value: 12, Value: 12, NominalValue: 12,
        type: 1, Type: 1,
        explicitUnit: 'm²', explicitUnitSiScale: 1,
      },
      {
        name: 'CustomArea', Name: 'CustomArea',
        value: 50, Value: 50, NominalValue: 50,
        type: 1, Type: 1,
        explicitUnitUnresolved: true,
      },
      {
        name: 'UnitlessArea', Name: 'UnitlessArea',
        value: 129.17, Value: 129.17, NominalValue: 129.17,
        type: 1, Type: 1,
      },
    ]);
  });
});
