/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DatasetError, parseDataset, staticSource } from '../src/index.js';
import { syntheticJson } from './helpers.js';

type Doc = Record<string, unknown> & { materials: Array<Record<string, unknown>> };

function doc(): Doc {
  return syntheticJson() as Doc;
}

/** The synthetic document with its first material patched. */
function withFirst(patch: (m: Record<string, unknown>) => Record<string, unknown>): Doc {
  const d = doc();
  d.materials[0] = patch(d.materials[0]);
  return d;
}

describe('parseDataset', () => {
  it('freezes the parsed edition, so a cached index cannot go stale (Astra on #13361)', () => {
    const ds = parseDataset(syntheticJson());
    expect(() => {
      (ds.materials[0].name as { de: string }).de = 'renamed';
    }).toThrow(TypeError);
    expect(Object.isFrozen(ds.materials[0].impacts.gwp)).toBe(true);
  });

  it('accepts the contract, ignores unknown fields and lowercases UUIDs', () => {
    const d = parseDataset(withFirst((m) => ({ ...m, uuid: 'ABCDEFAB-1234-4ABC-8DEF-ABCDEFABCDEF' })));
    expect(d.version).toBe('synthetic-test-1');
    expect(d.materials).toHaveLength(16);
    expect('note' in d).toBe(false);
    expect(d.materials[0].uuid).toBe('abcdefab-1234-4abc-8def-abcdefabcdef');
  });

  it('rejects an edition with no materials, which would report zero impacts', () => {
    expect(() => parseDataset({ ...doc(), materials: [] })).toThrow(/materials is empty/);
  });

  it('rejects an unknown schema major instead of guessing', () => {
    expect(() => parseDataset({ ...doc(), schema: 'lcadata/dataset@2' })).toThrow(DatasetError);
  });

  it('rejects duplicate codes: overrides are keyed by code', () => {
    const d = doc();
    d.materials.push({ ...d.materials[0] });
    expect(() => parseDataset(d)).toThrow(/duplicate material code '01.002'/);
  });

  it('rejects unsupported units and non-finite or missing factors', () => {
    expect(() => parseDataset(withFirst((m) => ({ ...m, unit: 'l' })))).toThrow(/unit 'l'/);

    const nan = withFirst((m) => {
      const impacts = m.impacts as Record<string, Record<string, unknown>>;
      return { ...m, impacts: { ...impacts, gwp: { ...impacts.gwp, total: Number.NaN } } };
    });
    expect(() => parseDataset(nan)).toThrow(/impacts\.gwp\.total must be a finite number/);

    const missing = withFirst((m) => {
      const { pe: _drop, ...rest } = m.impacts as Record<string, unknown>;
      return { ...m, impacts: rest };
    });
    expect(() => parseDataset(missing)).toThrow(/impacts\.pe is missing/);
  });

  it('accepts an ordered mass range and rejects a reversed or non-positive one', () => {
    const ok = parseDataset(doc()).materials.find((m) => m.code === '02.001');
    expect(ok?.massPer).toEqual({ unit: 'kg/m3', min: 1100, max: 1400 });

    expect(() => parseDataset(withFirst((m) => ({ ...m, massPer: { unit: 'kg/m3', min: 2400, max: 2300 } })))).toThrow(/positive ordered range/);
    expect(() => parseDataset(withFirst((m) => ({ ...m, massPer: { unit: 'kg/m3', value: 0 } })))).toThrow(/must be positive/);
    expect(() => parseDataset(withFirst((m) => ({ ...m, massPer: { unit: 'toString', value: 1 } })))).toThrow(/not a mass unit/);
  });

  it('keeps zeros and negative factors as published', () => {
    expect(parseDataset(withFirst((m) => ({ ...m, biogenicCarbon: -0.5 }))).materials[0].biogenicCarbon).toBe(-0.5);
  });

  it('staticSource validates on load, once, and rejects like any other source', async () => {
    const source = staticSource(doc());
    expect(await source.load()).toBe(await source.load());
    await expect(staticSource({}).load()).rejects.toBeInstanceOf(DatasetError);
  });
});
