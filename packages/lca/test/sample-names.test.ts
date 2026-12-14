/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored names from apps/viewer/public/samples (building-architecture.ifc,
 * infra-bridge.ifc) that the lexical matcher used to assign wrong (#13669).
 * The fixture holds only the KBOB codes and names these cases need, with
 * invented factors.
 */

import { describe, expect, it } from 'vitest';
import { matchMaterials, parseDataset } from '../src/index.js';
import { readJson } from './helpers.js';

const dataset = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const match = (name: string) => matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], dataset);
const assigned = async (name: string) => (await match(name)).assignments.get(name)?.code;

describe('sample material names (#13669)', () => {
  it('reads sand-lime as Kalksandstein, not Sand', async () => {
    for (const name of ['stone_sand-lime', 'Sand-lime brick', 'Sandlime', 'Sandlime block', 'Calcium silicate brick']) expect(await assigned(name), name).toBe('02.002');
  });

  it('assigns no masonry block to granite masonry, and natural stone to granite', async () => {
    const { matches, assignments } = await match('stone_granite_masonry');
    expect(assignments.has('stone_granite_masonry')).toBe(false);
    // Still listed for the user to pick.
    expect(matches[0].candidates.map((c) => c.code)).toContain('02.002');
    expect(await assigned('Granite')).toBe('11.015');
    // Natural stone is any of the entries `Naturstein` ranks.
    expect(await assigned('Natural stone')).toMatch(/^(?:11\.015|03\.009)$/);
  });

  it('ranks the product a word names over its family: MDF, not Brettschichtholz', async () => {
    expect(await assigned('wood_mdf_plate')).toBe('07.012');
    // A repeated word is charged once.
    const { matches } = await match('wood wood mdf mdf');
    expect(matches[0].candidates.find((c) => c.code === '07.002')?.score).toBe((await match('wood mdf')).matches[0].candidates.find((c) => c.code === '07.002')?.score);
  });

  it('keeps calcium silicate boards and sand limestone off Kalksandstein', async () => {
    for (const name of ['Calcium silicate board', 'Sand limestone']) expect(await assigned(name), name).not.toBe('02.002');
  });

  it('charges a word only an entry has whole, not a compound part', async () => {
    // `fibre` is inside MDF's `fibres`, `fenster` inside Fensterrahmen: neither asks for a more specific product.
    expect(await assigned('Wood fibre board')).toBe('07.002');
    expect(await assigned('Glas Fenster')).toBe('05.001');
  });

  it('charges a leftover word only in the group of the best candidates', async () => {
    // `metall` is named by window frames and enamelling (group 14, which the steel family also reaches), not by stainless sheet.
    expect(await assigned('Metall - Edelstahl gebürstet')).toMatch(/^06\.00[46]$/);
  });
});
