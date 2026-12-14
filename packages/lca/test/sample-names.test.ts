/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored names from apps/viewer/public/samples (building-architecture.ifc,
 * infra-bridge.ifc) that the lexical matcher used to assign wrong (#13669).
 * The fixture holds KBOB codes and names only, with invented factors.
 */

import { describe, expect, it } from 'vitest';
import { matchMaterials, parseDataset } from '../src/index.js';
import { nameNegations } from '../src/normalize.js';
import { readJson } from './helpers.js';
import { INTENDED, SWEEP_NAMES } from './sample-names.sweep.js';

const dataset = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const assignedAll = async (names: readonly string[]) => {
  const { assignments } = await matchMaterials(names.map((materialName, elementId) => ({ elementId, materialName, quantities: { kg: 1 } })), dataset);
  return new Map(names.map((n) => [n, assignments.get(n)?.code ?? null]));
};
const assigned = async (name: string) => (await assignedAll([name])).get(name);

describe('sample material names (#13669)', () => {
  it('reads sand-lime masonry as Kalksandstein, not Sand', async () => {
    for (const name of ['stone_sand-lime', 'Sand-lime brick', 'Sand lime bricks', 'Sandlime block', 'Sand lime masonry', 'Sand lime stones', 'Sand-lime brickwork', 'Calcium silicate brick']) {
      expect(await assigned(name), name).toBe('02.002');
    }
    // Whole words: blockboard is a wood panel, limestone no sand-lime.
    expect(await assigned('Sand lime blockboard')).not.toBe('02.002');
    expect(await assigned('Sand limestone')).not.toBe('02.002');
  });

  it('assigns nothing to granite or natural stone masonry', async () => {
    // Whatever else the name says: the other words do not pick an entry either.
    for (const name of ['stone_granite_masonry', 'Granite masonry', 'Natural stone masonry', 'White granite masonry', 'Granite masonry Platte']) expect(await assigned(name), name).toBeNull();
  });

  it('does not read a negation as emptying a key that has no KBOB term', () => {
    // The negation rules out nothing granite masonry implies, so the name is not unclear.
    expect(nameNegations('Kalksandstein, granite masonry ohne Zement').unclear).toBe(false);
  });

  it('reads MDF beside a wood word as MDF, not Brettschichtholz', async () => {
    for (const name of ['wood_mdf_plate', 'Bois MDF', 'Panneau de bois MDF', 'MDF Holz']) expect(await assigned(name), name).toBe('07.012');
    // The phrase still says wood: negating wood leaves the name unclear, as on main.
    for (const name of ['Wood MDF ohne Holz', 'bois MDF without wood', 'MDF wood sans bois', 'Wood MDF without timber']) expect(await assigned(name), name).toBeNull();
  });

  it('matches every stem x modifier name as main did, except the intended changes', async () => {
    const main = readJson('./fixtures/sample-names-main.json') as Record<string, string | null>;
    const now = await assignedAll(SWEEP_NAMES);
    const changed = SWEEP_NAMES.filter((n) => now.get(n) !== main[n]).map((n) => [n, now.get(n)]);
    expect(Object.fromEntries(changed)).toEqual(INTENDED);
  }, 20_000);
});
