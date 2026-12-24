/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the journal and its replay hold after an undo or redo that names its record, and after removals (#14640). */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const PSET = 'Pset_A', WALL = 1, { Label, Real, Integer } = PropertyValueType, { Length } = QuantityType;
const FILE = [
  { name: 'Note', type: Label, value: 'good' },
  { name: 'Gap', type: Real, value: 20, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' },
  { name: 'Range', type: PropertyValueType.String, value: '1 .. 9', values: ['1', '9'], structure: 'bounded' as const },
];

/** `ids`: the properties know their record, as those of a file do. `onRead` counts the reads of the file's quantities. */
function open({ ids = true, quantities = 2, onRead = () => {} } = {}): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(10);
  view.setOnDemandExtractor(id => id !== WALL ? [] : [{ name: PSET, globalId: 'p', properties: FILE.map((property, i) => ({ ...property, ...(ids && { expressId: 100 + i }) })) }]);
  view.setQuantityExtractor(id => {
    onRead();
    return id !== WALL ? [] : ['Q', 'Q:Extra'].map(name => ({ name, globalId: name, quantities: Array.from({ length: quantities }, (_, i) => ({ name: `N${i}`, type: Length, value: 1 })) }));
  });
  return view;
}
const journal = (view: MutablePropertyView): Mutation[] => JSON.parse(view.exportMutations()).mutations;
const shown = (view: MutablePropertyView) => structuredClone([view.getForEntity(WALL).map(set => set.properties),
  view.getQuantitiesForEntity(WALL).map(set => [set.name, set.quantities.map(({ name, value }) => [name, value])])]);
/** The session, and both ways to replay it, show the same. */
function expectReplay(view: MutablePropertyView, when = ''): void {
  const exported = open(), records = open();
  exported.importMutations(view.exportMutations());
  records.applyMutations(view.getMutations());
  expect(shown(exported), `exported journal ${when}`).toEqual(shown(view));
  expect(shown(records), `records of the view ${when}`).toEqual(shown(view));
}
// `main` undoes a property as its viewer does; the branch has a function for it.
const branch = existsSync(new URL('./property-replay.ts', import.meta.url));
const replay = branch ? (await import(/* @vite-ignore */ './property-replay' + '.js')).replayPropertyMutation : null;
const property = (view: any, row: Mutation, dir: 'undo' | 'redo') => {
  if (replay) return replay(view, row, dir, true);
  const { type, entityId: id, psetName: set, propName: name } = row as any;
  if (dir === 'undo') {
    if (type === 'CREATE_PROPERTY') view.deleteProperty(id, set, name, true);
    else if (row.oldValue !== undefined) type === 'DELETE_PROPERTY' ? view.setProperty(id, set, name, row.oldValue, row.valueType, row.unit, true, row.dataType)
      : view.setProperty(id, set, name, row.oldValue, row.valueType, undefined, true, (row as any).oldDataType);
  } else if (type === 'DELETE_PROPERTY') view.deleteProperty(id, set, name, true);
  else view.setProperty(id, set, name, row.newValue, row.valueType, row.unit, true, row.dataType);
};
const write = (view: any, row: Mutation, dir: 'undo' | 'redo') => {
  const run = () => {
    if (row.setOverlay) view.restoreSetOverlay(row.setOverlay[dir === 'undo' ? 'before' : 'after']);
    else if (row.type === 'CREATE_QUANTITY' && dir === 'undo' && !branch) view.removeQuantityMutation(row.entityId, row.psetName!, row.propName);
    else if (row.type.endsWith('QUANTITY')) replayQuantityMutation(view, row, dir, true); else property(view, row, dir);
  };
  if (view.replayRecord) view.replayRecord(row, dir, run); else run();
};
type Step = [string, any?];
const act = (view: MutablePropertyView, [op, arg]: Step, member: string, skip: number) => {
  if (op === 'undo' || op === 'redo') return write(view, view.getMutations().slice(skip)[arg], op);
  const [n, u, d] = arg;
  if (op === 'p') view.setProperty(WALL, PSET, member, n, Real, u, false, d);
  else if (op === 'note') view.setProperty(WALL, PSET, 'Note', `n${n}`, Label);
  else if (op === 'del') view.deleteProperty(WALL, PSET, member);
  else if (op === 'delset') { if (view.getForEntity(WALL).length) view.deletePropertySet(WALL, PSET); }
  else if (op === 'q') view.setQuantity(WALL, 'Q', 'N0', n, Length, u);
  else if (op === 'qdel') view.deleteQuantity(WALL, 'Q', 'N0');
  else view.deleteQuantitySet(WALL, 'Q');
};
const start = (renamed: boolean) => { const view = open(); if (renamed) view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' }); return view; };
const see = (v: MutablePropertyView) => JSON.stringify([v.getForEntity(WALL).map(s => s.properties.map(p => [p.name, p.value, p.unit, p.dataType])), v.getQuantitiesForEntity(WALL).map(s => [s.name, s.quantities.map(q => [q.name, q.value, q.unit])])]);
const again = (view: MutablePropertyView) => { const f = open(); f.importMutations(view.exportMutations()); return see(f); };
const names = (view: MutablePropertyView) => view.getForEntity(WALL).flatMap(set => set.properties.map(p => p.name));



// The same numbers and times in every run, so that two versions can be compared to the last character.
let tick = 1;
const next = () => (tick = (tick * 48271) % 2147483647) / 2147483647;
Math.random = next; Date.now = () => 1_700_000_000_000;
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: (list: Uint8Array) => { for (let i = 0; i < list.length; i++) list[i] = Math.floor(next() * 256); return list; },
  randomUUID: () => Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') } });
const plain = (view: MutablePropertyView) => JSON.stringify([view.getMutations(), JSON.parse(view.exportMutations()).mutations]);

const gen = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const CASES = process.env.CASES!;
if (process.env.ROLE === 'find') it('any order', { timeout: 600000 }, () => {
  const out: string[] = [], cases: unknown[] = [];
  for (const renamed of [false, true]) for (const seeds of [1200, 1500]) for (let seed = 0; seed < seeds; seed++) {
    // 1200: as in the earlier check, nothing is undone under a later whole-set edit that is still live. 1500: anything goes.
    const r = gen(seed), pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)], view = start(renamed), steps: Step[] = [], hash = createHash('sha256');
    const skip = view.getMutationCount(), member = renamed ? 'Moved' : 'Gap'; let differs = false;
    for (let i = 0; i < 6; i++) {
      const rows = view.getMutations().slice(skip), k = r(); let step: Step;
      if (k < 0.55 || !rows.length) {
        const arg = pick([[1, 'METRE'], [5, undefined], [5, null], [6, 'FOOT', 'IFCREAL'], [7, undefined, 'IFCREAL']]);
        step = [pick(['p', 'p', 'p', 'note', 'del', 'delset', 'q', 'qdel', 'qset'] as const), arg];
      } else {
        const row = pick(rows), kindOf = (m: Mutation) => m.type.includes('QUANTITY');
        if (seeds === 1200 && rows.slice(rows.indexOf(row) + 1).some(l => !l.undone && l.setOverlay && kindOf(l) === kindOf(row) && (!l.propName || l.propName === row.propName || row.setOverlay))) continue;
        step = [row.undone ? 'redo' : 'undo', rows.indexOf(row)];
      }
      steps.push(step); act(view, step, member, skip); hash.update(plain(view));
      if (!differs && again(view) !== see(view)) { differs = true; if (seeds === 1200) { cases.push({ renamed, steps: structuredClone(steps.map(s => [s[0], Array.isArray(s[1]) ? s[1].map((x: unknown) => x === undefined ? 'UNDEF' : x) : s[1]])) }); break; } }
    }
    out.push(`${renamed} ${seeds} ${seed} ${differs} ${hash.digest('hex')}`);
  }
  writeFileSync(process.env.DIGEST!, out.join('\n')); writeFileSync(CASES, JSON.stringify(cases));
  console.log('ORDERS sessions', out.length, 'cases', cases.length, 'anything goes, differing', out.filter(l => / 1500 \d+ true/.test(l)).length);
  expect(out.length).toBe(5400);
});
else it('the differing orders', () => {
  const cases = JSON.parse(readFileSync(CASES, 'utf8')) as { renamed: boolean; steps: Step[] }[]; let right = 0;
  for (const { renamed, steps } of cases) {
    const view = start(renamed), skip = view.getMutationCount(); let text: string;
    try {
      for (const [op, arg] of steps) act(view, [op, Array.isArray(arg) ? arg.map(x => x === 'UNDEF' ? undefined : x) : arg], renamed ? 'Moved' : 'Gap', skip);
      const same = again(view) === see(view); if (same) right++;
      text = same ? 'RIGHT' : 'differs';
      text += `\n   session ${see(view)}\n   replay  ${again(view)}`;
    } catch (error) { text = `error ${error}`; }
    console.log('VERDICT', process.env.WHO, renamed ? 'renamed' : 'plain', steps.map(([op, arg]) => op + (op === 'p' || typeof arg === 'number' ? JSON.stringify(arg) : '')).join(' | '), '->', text);
  }
  console.log('VERDICTS', process.env.WHO, 'right', right, 'of', cases.length); expect(cases.length).toBeGreaterThan(0);
});
