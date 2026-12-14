/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored names from apps/viewer/public/samples (building-architecture.ifc,
 * infra-bridge.ifc) that the lexical matcher used to assign wrong (#13669),
 * and the masonry and binder names around them (#13691). The fixture holds
 * KBOB codes and names only, with invented factors.
 */

import { describe, expect, it } from 'vitest';
import { matchMaterials, parseDataset } from '../src/index.js';
import { readJson } from './helpers.js';
import { allowedChange, assignedAll, SWEEP_NAMES } from './sample-names.sweep.js';

const dataset = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const assigned = async (names: readonly string[]) => Object.fromEntries(await assignedAll(matchMaterials, dataset, names));
const all = (names: readonly string[], code: string | null) => Object.fromEntries(names.map((n) => [n, code]));

describe('sample material names (#13669, #13691)', () => {
  it('reads sand-lime masonry units as Kalksandstein, not Sand', async () => {
    const units = ['stone_sand-lime', 'Sand-lime brick', 'Sand lime bricks', 'Sandlime block', 'Sand lime masonry', 'Sand lime stones', 'Sand-lime brickwork', 'Calcium silicate brick'];
    expect(await assigned(units)).toEqual(all(units, '02.002'));
    // Whole words: blockboard is a wood panel, limestone no sand-lime.
    const others = await assigned(['Sand lime blockboard', 'Sand limestone']);
    expect(Object.values(others)).not.toContain('02.002');
  });

  it('leaves a masonry unit beside a binder unassigned, wherever the binder stands', async () => {
    const binders = [
      'Sandlime blocks thin bed mortar', 'Sandlime blocks cement mortar', 'Sandlime blocks joint mortar', 'Sandlime blocks bedding mortar',
      'Sandlime blocks tile adhesive', 'Sandlime blocks glue', 'Sandlime blocks Klebemörtel', 'Sandlime blocks Mörtelbett',
      'mortar Sand lime brick', 'Sand lime brick mortar Platte', 'Sand lime brick mortar panneau', 'Sandlime masonry mortar white',
      'Calcium silicate masonry plaster façade', 'Kalksandstein Klebemörtel', 'Brick mortar', 'Masonry mortar',
    ];
    expect(await assigned(binders)).toEqual(all(binders, null));
    // A binder word only as a whole word or a compound's end or start: a mortarboard is no mortar.
    // A negated binder says the units come without it.
    const units = ['Sandlime blocks mortarboard', 'Sandlime blocks rendering', 'Sandlime blocks plasterwork', 'Kalksandstein ohne Mörtel', 'Sand lime brick without mortar'];
    expect(await assigned(units)).toEqual(all(units, '02.002'));
  });

  it('lets a unit key decide only when no other word names another material', async () => {
    // A second material, or a qualifier KBOB has as a product (`white`, `Platte`).
    const undecided = ['Sandlime blocks Platte', 'Sand lime brick Steinwolle', 'Steinwolle Sand lime brick', 'Sand lime brick white'];
    expect(await assigned(undecided)).toEqual(all(undecided, null));
    // Words the entry names itself (`Kalk` and `Stein` in Kalksandstein) leave it decided.
    const decided = ['Sand lime blocks Kalk', 'Sandlime blocks Stein', 'Sand lime brick wall'];
    expect(await assigned(decided)).toEqual(all(decided, '02.002'));
  });

  it('reads MDF beside a wood word as MDF, not Brettschichtholz', async () => {
    const mdf = ['wood_mdf_plate', 'Bois MDF', 'Panneau de bois MDF', 'MDF Holz'];
    expect(await assigned(mdf)).toEqual(all(mdf, '07.012'));
    // The phrase still says wood: negating wood leaves the name unclear, as on main.
    const negated = ['Wood MDF ohne Holz', 'bois MDF without wood', 'MDF wood sans bois', 'Wood MDF without timber'];
    expect(await assigned(negated)).toEqual(all(negated, null));
  });

  it('moves no sweep name from main except as the fix allows', async () => {
    const main = readJson('./fixtures/sample-names-main.json') as Record<string, string | null>;
    const now = await assignedAll(matchMaterials, dataset, SWEEP_NAMES);
    const moved = SWEEP_NAMES.filter((n) => now.get(n) !== main[n]);
    expect(moved.filter((n) => !allowedChange(n, main[n], now.get(n) ?? null)).map((n) => [n, main[n], now.get(n)])).toEqual([]);
    // The fix moves names at all: the sand-lime units, the binders and the wood MDF phrases.
    for (const code of ['02.002', '07.012', null]) expect(moved.some((n) => now.get(n) === code), String(code)).toBe(true);
  }, 60_000);
});
