/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored names from apps/viewer/public/samples (building-architecture.ifc,
 * infra-bridge.ifc) that the lexical matcher used to assign wrong (#13669),
 * and the near misses review found around the fix. The fixture holds only the
 * KBOB codes and names these cases need, with invented factors.
 */

import { describe, expect, it } from 'vitest';
import { matchMaterials, parseDataset } from '../src/index.js';
import { lexicalMatch } from '../src/match.js';
import { nameNegations } from '../src/normalize.js';
import { readJson } from './helpers.js';

const dataset = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const match = (name: string) => matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], dataset);
const assigned = async (name: string) => (await match(name)).assignments.get(name)?.code;
const scoreOf = (name: string, code: string) => lexicalMatch({ name }, dataset, 50).find((c) => c.code === code)?.score;

describe('sample material names (#13669)', () => {
  it('reads sand-lime masonry as Kalksandstein, not Sand', async () => {
    for (const name of ['stone_sand-lime', 'Sand-lime brick', 'Sand lime bricks', 'Sandlime block', 'Sand lime masonry', 'Sand lime stones', 'Sand-lime brickwork', 'Calcium silicate brick']) {
      expect(await assigned(name), name).toBe('02.002');
    }
  });

  it('reads sand-lime as Kalksandstein only as masonry, and never as Sand', async () => {
    // Bare, as mortar, render or board, or with a word that does not say masonry: no KBOB entry fits.
    const names = ['Sand lime', 'Sandlime', 'Sand lime wall', 'Sand lime units', 'Sand lime mortar', 'Sand-lime mortars', 'Sand/lime render', 'Sand lime renderings', 'Sand lime plaster', 'Sand lime plasterboard', 'Sand lime stoneware tiles'];
    for (const name of names) expect(await assigned(name), name).toBeUndefined();
    // Whole words: limestone is no sand-lime, so Sand stays as on main.
    expect(await assigned('Sand limestone')).toBe('03.013');
    expect(await assigned('Calcium silicate board')).not.toBe('02.002');
  });

  it('reads a negation beside a key that names no entry as usual', async () => {
    // A key with no terms is not emptied by the negation, so the name is not unclear and Sand stays.
    for (const name of ['Granite sand ohne Zement', 'Granite sand without cement']) {
      expect(nameNegations(name).unclear, name).toBe(false);
      expect(await assigned(name), name).toBe('03.013');
    }
  });

  it('reads a key that names no entry as a gloss beside an entry head noun, else as a concept no candidate names', async () => {
    // Beside a German head noun: the entry decides, as on main.
    expect(await assigned('Natursteinplatte (granite)')).toBe('11.015');
    // A gloss counts as a word no entry names: `Kies granite` scores as `Kies zzz`, not as a name its keys explain.
    expect(scoreOf('Kies granite', '03.011')).toBe(scoreOf('Kies zzz', '03.011'));
    expect(await assigned('Kalksandstein (sand-lime)')).toBe('02.002');
    expect(await assigned('Granite sand')).toBe('03.013');
    // A dropped gloss's words match nothing: `Kalksandstein sand lime` is no Sand.
    expect(await assigned('Kalksandstein sand lime')).toBe('02.002');
    // Beside no head noun the stone is a concept no candidate names: nothing assigns.
    for (const name of ['Granite composite', 'Granite White', 'Granite dust', 'Sand lime composite', 'Granite Stahl', 'Granite steel']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // What a slab is laid in is no slab.
    for (const name of ['Granite tile adhesive', 'Granite tile mortar', 'Granite tile mortars', 'Granite tile adhesives', 'Granite paving sand']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // An unexplained word that is another group's entry name costs nothing: sand-blasted steel stays steel.
    expect(await assigned('Steel sand blasted')).toBe('06.012');
    // Only beside a stone: `EPS mortar` keeps its EPS.
    for (const name of ['EPS mortar', 'Adhesive EPS']) expect(await assigned(name), name).toBe('10.004.03');
  });

  it('assigns a stem only with a word that says its use (stem x modifier sweep)', async () => {
    const uses = new Set(['slab', 'tiles', 'paving', 'cladding', 'brick', 'block', 'masonry']);
    const modifiers = ['plate', 'block', 'profile', 'façade', 'roof', 'element', 'fibre', 'ballast', 'composite', 'White', 'wall', 'units', 'dust', 'panel', 'board', 'grey', 'gravel', 'aggregate', 'mortar', 'render', 'insulation', 'slab', 'tiles', 'paving', 'cladding', 'brick', 'masonry'];
    for (const stem of ['Granite', 'Natural stone', 'Sandlime', 'Sand lime']) {
      for (const modifier of modifiers) {
        for (const name of [`${stem} ${modifier}`, `${modifier} ${stem}`]) {
          const code = await assigned(name);
          const expected = !uses.has(modifier) || !name.startsWith(stem)
            ? undefined
            : /^(granite|natural stone)$/i.test(stem) ? (['slab', 'tiles', 'paving', 'cladding'].includes(modifier) ? '11.015' : undefined) : (['brick', 'block', 'masonry'].includes(modifier) ? '02.002' : undefined);
          expect(code, name).toBe(expected);
        }
      }
    }
  });

  it('assigns no masonry block to granite masonry', async () => {
    const { matches, assignments } = await match('stone_granite_masonry');
    expect(assignments.has('stone_granite_masonry')).toBe(false);
    // Still listed for the user to pick.
    expect(matches[0].candidates.map((c) => c.code)).toContain('02.002');
  });

  it('reads granite and natural stone as a slab only when named as one', async () => {
    for (const name of ['Granite slab', 'Granite slabs', 'Granite tiles', 'Granite paving', 'Granite floors', 'Natural stone cladding', 'Natural stone claddings', 'Natural stone pavers']) {
      expect(await assigned(name), name).toBe('11.015');
    }
    // Bare or as aggregate, no KBOB entry fits.
    for (const name of ['Granite', 'Natural stone', 'Granite aggregate', 'crushed granite', 'Granite chippings', 'Granite gravel', 'Natural stone gravel']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // Whole words only.
    for (const name of ['Natural stoneware tiles', 'Granitersatz', 'Graniteware', 'Granite floorboards']) expect(await assigned(name), name).toBeUndefined();
    // Stoneware is no natural stone, graniteware no granite: the brick key alone decides, as on main.
    for (const name of ['Natural stoneware brick', 'Graniteware brick']) expect(await assigned(name), name).toBe('02.001');
  });

  it('ranks the product a word names over its family: MDF, not Brettschichtholz', async () => {
    for (const name of ['wood_mdf_plate', 'Bois MDF', 'Panneau de bois MDF']) expect(await assigned(name), name).toBe('07.012');
    // A repeated word is charged once.
    expect(scoreOf('wood wood mdf mdf', '07.002')).toBe(scoreOf('wood mdf', '07.002'));
  });

  it('charges a word only an entry has whole, not a compound part', async () => {
    // `fibre` is inside MDF's `fibres`: it costs what a word no entry names costs.
    expect(scoreOf('Wood fibre board', '07.002')).toBe(scoreOf('Wood zzz board', '07.002'));
    // `fenster` is inside Fensterrahmen: glazing keeps its rank.
    expect(await assigned('Glas Fenster')).toBe('05.001');
  });

  it('charges a leftover word only in the group of the best candidates', async () => {
    // `metall` is named by window frames and enamelling (group 14, which the steel family also reaches), not by stainless sheet.
    expect(await assigned('Metall - Edelstahl gebürstet')).toMatch(/^06\.00[46]$/);
  });
});
