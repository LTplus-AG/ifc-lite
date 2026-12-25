/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14775: random edits of a type's quantities, of its whole set, of the unit
 * records and of the project's units, with undo and redo in between. After each
 * one the properties card and the saved file have to say the same. The seeds are
 * fixed, so a failure repeats; its message lists the edits that led to it.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, readCurrentTypeQuantities } from '@ifc-lite/parser';
import { SET, TYPE, WALL, both, edits, open, step } from './__fixtures__/type-quantity-session.js';

const { Length, Area, Volume, Weight, Count } = QuantityType;
const STEPS = 25;
/** The refusal of #7353: a quantity still has the unit of its record, and that one cannot be read. */
const UNREADABLE = /^Native quantity unit (is unresolved or unsupported|dependency is unreadable)$/;
const FORMER = /names the unit ".*", which the project no longer uses/;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

/** Mulberry32: small, and the same numbers on every machine. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] };
}

type Row = Awaited<ReturnType<typeof both>>['card'][number];
const plain = (row: Row): Row => ({ set: row.set, name: row.name, type: row.type, value: row.value });

/** "known": the view reads the type's quantities from the file. Without that an undone edit may lose the file's unit, but card and file still agree. */
async function run(seed: number, known: boolean): Promise<Record<'agree' | 'refused' | 'former', number>> {
  const { next, pick } = random(seed);
  const session = await open({
    assigned: pick(['#2,#3,#4,#5', '#35,#3,#4,#5', '#35,#73', '#61,#3,#4,#5']),
    extra: ['#70=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.01),#2);', "#71=IFCCONVERSIONBASEDUNITWITHOFFSET(#33,.LENGTHUNIT.,'FINGER',#70,0.);",
      '#72=IFCDERIVEDUNITELEMENT(#35,2);', '#73=IFCDERIVEDUNIT((#72),.AREAUNIT.,$);', '#74=IFCUNITASSIGNMENT((#2,#3,#4,#5));'],
  });
  const { store, view } = session, editor = new StoreEditor(store, view);
  view.setQuantityExtractor(id => known && id === TYPE ? extractTypeEntityOwnQuantities(store, id, view) : extractQuantitiesOnDemand(store, id, view));
  const units = ['mm', 'cm', 'm', 'ft', 'SPAN', 'FOOT', 'FINGER', 'THUMB', 'HAND', 'SPAN²', 'cm²', 'm²', 'kg', 'furlong', '#30', '#31', '#35', '#71', '#999', ' ', null, undefined, undefined];
  const names = ['Plain', 'Stated', 'Sibling', 'Odd', 'Pieces', 'New'], kinds = [Length, Length, Area, Volume, Weight, Count];
  const log: string[] = [`seed ${seed}, ${known ? 'known' : 'unknown'}`];
  const say = (text: string) => { log.push(text); };
  const factor = () => ({ typed: { type: 'IfcLengthMeasure', value: pick([0.01, 0.2286, 0.3, 0.3048]) } });
  const madeAgain = () => view.getQuantitiesForEntity(TYPE).some(set => set.name === SET && !set.globalId);
  const changes: [weight: number, () => unknown][] = [
    [8, () => {
      // The view drops an edit in a deleted set, unless the set was made again.
      if (known && view.isQuantitySetDeleted(TYPE, SET) && !madeAgain()) return;
      const edit = [pick(names), Math.ceil(next() * 90), pick(kinds), pick(units)] as const;
      say(`setQuantity ${JSON.stringify(edit)}`);
      view.setQuantity(TYPE, SET, ...edit);
    }],
    [1, () => { const name = pick(names); say(`deleteQuantity ${name}`); view.deleteQuantity(TYPE, SET, name); }],
    [1, () => { say('deleteQuantitySet'); view.deleteQuantitySet(TYPE, SET); }],
    [2, () => {
      // The view keeps the rows of a session's own set that is written over, and a later undo finds them.
      if (known && madeAgain()) return;
      const rows = [pick(names)].map(name => ({ name, value: Math.ceil(next() * 90), quantityType: pick(kinds), unit: pick(units) ?? undefined }));
      say(`createQuantitySet ${JSON.stringify(rows)}`);
      view.createQuantitySet(TYPE, SET, rows);
    }],
    [2, () => { const [id, name] = [pick([35, 61, 71]), pick(['SPAN', 'HAND', 'FOOT', 'FINGER', 'THUMB'])]; say(`rename #${id} ${name}`); view.setPositionalAttribute(id, 2, name); }],
    [2, () => { const [id, value] = [pick([34, 60, 70]), factor()]; say(`size #${id} ${value.typed.value}`); view.setPositionalAttribute(id, 0, value); }],
    [1, () => { const prefix = pick(['.CENTI.', '.DECI.', '.MILLI.']); say(`prefix #30 ${prefix}`); view.setPositionalAttribute(30, 2, prefix); }],
    [1, () => { const [id, type] = [pick([30, 71]), pick(['IfcConversionBasedUnit', 'IfcContextDependentUnit'])]; if (id === 30 && type.startsWith('IfcConv')) return; say(`retype #${id} ${type}`); view.setEntityType(id, type); }],
    [1, () => { const id = pick([30, 31, 35, 61, 71, 73]); if (view.isDeleted(id)) return; say(`delete #${id}`); editor.removeEntity(id); }],
    [2, () => {
      const name = pick(['SPAN', 'HAND', 'THUMB']), size = factor();
      say(`add ${name} ${size.typed.value}`);
      const id = editor.addEntity('IfcMeasureWithUnit', [size, '#2']).expressId;
      editor.addEntity('IfcConversionBasedUnit', ['#33', '.LENGTHUNIT.', name, `#${id}`]);
    }],
    [2, () => { const members = pick([['#2', '#3'], ['#35', '#73'], ['#61', '#3'], ['#35'], ['#30', '#31']]); say(`assign ${members}`); view.setPositionalAttribute(8, 0, members); }],
    [1, () => { const context = pick(['#8', '#74']); say(`context ${context}`); view.setPositionalAttribute(1, 8, context); }],
  ];
  const weighted = changes.flatMap(([weight, change]) => Array<() => unknown>(weight).fill(change));

  const seen = { agree: 0, refused: 0, former: 0 };
  const check = async () => {
    const read = readCurrentTypeQuantities(store, WALL, view);
    let saved: Awaited<ReturnType<typeof both>>;
    try {
      saved = await both(session);
    } catch (error) {
      expect(String(error), log.join('\n')).toMatch(FORMER);
      if (read.status === 'available') expect(read.value!.quantities.flatMap(set => set.quantities).some(row => row.explicitUnitUnresolved), log.join('\n')).toBe(true);
      seen.former++;
      return JSON.stringify([read, String(error)]);
    }
    const { card, file, warnings } = saved;
    if (read.status === 'unavailable') {
      expect(read.reason, log.join('\n')).toMatch(UNREADABLE);
      seen.refused++;
    } else {
      // Only a unit that could not be written sets the two apart: the card says so, and the export reports it.
      const said = card.map((row, i) => row.explicitUnitUnresolved && !file[i]?.explicitUnitUnresolved ? { row: plain(row), unwritten: true } : { row, unwritten: false });
      expect(said.map(({ row }) => row), log.join('\n')).toEqual(file);
      if (said.some(({ unwritten }) => unwritten)) expect(warnings.length, log.join('\n')).toBeGreaterThan(0);
      seen.agree++;
    }
    return JSON.stringify([card, file, warnings]);
  };

  const first = await check(), done: Mutation[][] = [], undone: Mutation[][] = [], states = [first];
  const added: Parameters<typeof step>[3] = new Map();
  for (let i = 0; i < STEPS; i++) {
    const roll = next();
    if (roll < 0.2 && done.length) {
      say('undo');
      const last = done.pop()!;
      step(session, last, 'undo', added); undone.push(last); states.pop();
      const state = await check();
      if (known) expect(state, log.join('\n')).toBe(states.at(-1)); else states[states.length - 1] = state;
    } else if (roll < 0.3 && undone.length) {
      say('redo');
      const last = undone.pop()!;
      step(session, last, 'redo', added); done.push(last); states.push(await check());
    } else {
      const written = edits(session, pick(weighted));
      if (!written.length) continue;
      undone.length = 0; done.push(written); states.push(await check());
    }
  }
  const last = states.at(-1);
  for (const each of [...done].reverse()) step(session, each, 'undo', added);
  const start = await check();
  if (known) expect(start, `${log.join('\n')}\nundo all`).toBe(first);
  for (const each of done) step(session, each, 'redo', added);
  const end = await check();
  if (known) expect(end, `${log.join('\n')}\nredo all`).toBe(last);
  return seen;
}

const total = { agree: 0, refused: 0, former: 0 };
it.each([1, 2, 3, 5, 8, 13])('the card and the saved file agree after random edits (seed %i)', async seed => {
  for (const known of [true, false]) {
    const seen = await run(seed, known);
    for (const key of ['agree', 'refused', 'former'] as const) total[key] += seen[key];
  }
}, 60_000);

it('compared most states, and met both refusals', () => {
  expect(total.agree).toBeGreaterThan(200);
  expect(total.refused).toBeGreaterThan(0);
  expect(total.former).toBeGreaterThan(0);
});
