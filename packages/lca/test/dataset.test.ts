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

describe('parseDataset', () => {
  it('accepts the contract, ignores unknown fields and lowercases UUIDs', () => {
    const d = parseDataset(doc());
    expect(d.version).toBe('synthetic-test-1');
    expect(d.materials).toHaveLength(16);
    expect('note' in d).toBe(false);
    expect(d.materials[0].uuid).toBe(d.materials[0].uuid.toLowerCase());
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
    const unit = doc();
    unit.materials[0] = { ...unit.materials[0], unit: 'l' };
    expect(() => parseDataset(unit)).toThrow(/unit 'l'/);

    const nan = doc();
    const impacts = nan.materials[0].impacts as Record<string, Record<string, unknown>>;
    nan.materials[0] = { ...nan.materials[0], impacts: { ...impacts, gwp: { ...impacts.gwp, total: Number.NaN } } };
    expect(() => parseDataset(nan)).toThrow(/impacts\.gwp\.total must be a finite number/);

    const missing = doc();
    const { pe: _drop, ...rest } = missing.materials[0].impacts as Record<string, unknown>;
    missing.materials[0] = { ...missing.materials[0], impacts: rest };
    expect(() => parseDataset(missing)).toThrow(/impacts\.pe is missing/);
  });

  it('accepts an ordered mass range and rejects a reversed or non-positive one', () => {
    const ok = parseDataset(doc()).materials.find((m) => m.code === '02.001');
    expect(ok?.massPer).toEqual({ unit: 'kg/m3', min: 1100, max: 1400 });

    const reversed = doc();
    reversed.materials[0] = { ...reversed.materials[0], massPer: { unit: 'kg/m3', min: 2400, max: 2300 } };
    expect(() => parseDataset(reversed)).toThrow(/positive ordered range/);

    const zero = doc();
    zero.materials[0] = { ...zero.materials[0], massPer: { unit: 'kg/m3', value: 0 } };
    expect(() => parseDataset(zero)).toThrow(/must be positive/);
  });

  it('keeps zeros and negative factors as published', () => {
    const d = doc();
    d.materials[0] = { ...d.materials[0], biogenicCarbon: -0.5 };
    expect(parseDataset(d).materials[0].biogenicCarbon).toBe(-0.5);
  });

  it('staticSource validates once and serves the same dataset', async () => {
    const source = staticSource(doc());
    expect(await source.load()).toBe(await source.load());
    expect(() => staticSource({})).toThrow(DatasetError);
  });
});
