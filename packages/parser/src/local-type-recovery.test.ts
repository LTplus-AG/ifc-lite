/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// Follow-up to #14409: with one unreadable type row, every first property read after an
// edit decoded all type rows. An element's own rows and the index must give the same type.
import { expect, it, vi } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractTypePropertiesOnDemand } from './index.js';
import { resolveCurrentTypeId, resolveCurrentTypeIdForProperties } from './current-type-relationships.js';

const WALLS = 200;
const guid = (id: number) => String(id).padStart(22, '0');
const wall = (i: number) => 1000 + i;
const assignment = (id: number, members: string, target: string) =>
  `#${id}=IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,${members},${target});`;

/** One type row per wall, plus row #4, which names a wall but no type. */
async function open(extra: string[] = []) {
  const walls = Array.from({ length: WALLS }, (_, i) => i);
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALLTYPE('${guid(1)}',$,'T1',$,$,(#3),$,$,$,.NOTDEFINED.);
#2=IFCWALLTYPE('${guid(2)}',$,'T2',$,$,(#3),$,$,$,.NOTDEFINED.);
#3=IFCPROPERTYSET('${guid(3)}',$,'P',$,(#5));
#5=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
${assignment(4, `(#${wall(0)})`, '$')}
${walls.map(i => `#${wall(i)}=IFCWALL('${guid(wall(i))}',$,'W',$,$,$,$,$,.NOTDEFINED.);`).join('\n')}
${extra.join('\n')}
${walls.map(i => assignment(5000 + i, `(#${wall(i)})`, i % 2 ? '#2' : '#1')).join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const getEntity = store.getEntity.bind(store);
  const reads = { rows: 0 };
  store.getEntity = (id: number) => {
    if (id === 4 || id >= 5000) reads.rows++;
    return getEntity(id);
  };
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const typeOf = (i: number) => extractTypePropertiesOnDemand(store, wall(i), view)?.typeId ?? null;
  return { store, view, editor, reads, typeOf };
}

it('reads only the wall\'s own type rows after an edit when another row names no type', async () => {
  const { editor, reads, typeOf } = await open();
  for (let edit = 0; edit < 3; edit++) {
    editor.setAttribute(wall(9), 'Name', `W${edit}`);
    reads.rows = 0;
    expect(typeOf(5)).toBe(2);
    expect(reads.rows).toBeLessThan(5);
  }
});

it('indexes the model after a few reads when many elements were edited', async () => {
  const { editor, reads, typeOf } = await open();
  for (let i = 0; i < WALLS; i++) editor.setAttribute(wall(i), 'Name', 'Renamed');
  let read = 0;
  do { reads.rows = 0; typeOf(read++); } while (reads.rows <= 5 && read < WALLS);
  expect(read).toBeLessThan(WALLS / 5);
});

it('indexes the model early when a caller holds the arrays of many added rows', async () => {
  // Each lookup by reference reads those arrays again, because the caller can change them.
  const ADDED = 500;
  const { store, view, editor } = await open();
  let reads = 0;
  for (let i = 0; i < ADDED; i++) editor.addEntity('IfcCartesianPoint', [[i, 0, 0]]);
  for (const { attributes } of view.getNewEntities()) {
    const point = attributes[0];
    Object.defineProperty(attributes, 0, { enumerable: true, configurable: true, get() { reads++; return point; } });
  }
  editor.setAttribute(wall(9), 'Name', 'Renamed');
  reads = 0;
  for (let i = 0; i < WALLS; i++) resolveCurrentTypeIdForProperties(store, wall(i), view);
  // One walk reads each array a few times. Without the count, dozens of walls cost a walk.
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThan(ADDED * 10);
});

it('indexes the model once when local reads have cost as much, with the same types before and after', async () => {
  const { editor, reads, typeOf } = await open();
  editor.setAttribute(wall(9), 'Name', 'Renamed');
  const types: Array<number | null> = [], switches: number[] = [];
  for (let i = 0; i < WALLS; i++) {
    reads.rows = 0;
    types.push(typeOf(i));
    if (reads.rows > 5) switches.push(i);
  }
  expect(switches).toHaveLength(1);
  expect(switches[0]).toBeGreaterThan(5);
  expect(switches[0]).toBeLessThan(WALLS - 5);
  expect(types).toEqual(Array.from({ length: WALLS }, (_, i) => (i % 2 ? 2 : 1)));
});

type Edit = (editor: StoreEditor, view: MutablePropertyView) => void;
const unlinked = [assignment(9000, '(#1000,5)', '#2')];
const recovery: Array<[string, string[], number, Edit]> = [
  ['the first of two rows in the file', [assignment(9000, '(#1000)', '#2')], 2, () => {}],
  ['a row the parser could not link', unlinked, 1, () => {}],
  ['the same row after a rename', unlinked, 1, editor => { editor.setAttribute(9000, 'Name', 'Renamed'); }],
  ['the same row after an edit to its members', unlinked, 2, editor => { editor.setPositionalAttribute(9000, 4, ['#1000']); }],
  ['a deleted row restored to its place before a later one', [], 2, (editor, view) => {
    editor.removeEntity(5000);
    const add = (type: string) => editor.addEntity('IfcRelDefinesByType', [guid(9), null, null, null, ['#1000'], type]).expressId;
    const first = add('#2');
    add('#1');
    const row = view.getNewEntity(first)!;
    editor.removeEntity(first);
    view.restoreNewEntity(row);
  }],
  ['added rows that are not in id order', [], 2, (editor, view) => {
    editor.removeEntity(5000);
    for (const [expressId, type] of [[9500, '#2'], [9400, '#1']] as const) {
      view.restoreNewEntity({ expressId, type: 'IfcRelDefinesByType', attributes: [guid(expressId), null, null, null, ['#1000'], type] });
    }
  }],
];
it.each(recovery)('gives a wall the same type before and after indexing: %s', async (_name, extra, expected, edit) => {
  const early = await open(extra), late = await open(extra);
  for (const { editor, view } of [early, late]) {
    edit(editor, view);
    editor.setAttribute(wall(9), 'Name', 'Renamed');
  }
  for (let i = 1; i < WALLS; i++) late.typeOf(i);
  expect(early.typeOf(0)).toBe(expected);
  expect(late.typeOf(0)).toBe(expected);
});

// The file writes these as quoted text or typed values, so they name no wall. The last
// value says whether an edit replaces a real reference.
const wrapped: Array<[string, IfcAttributeValue, boolean]> = [
  ['quoted text', [{ literal: '#1000' }], false],
  ['quoted text set by an edit', [{ literal: '#1000' }], true],
  ['a typed number', { typed: { type: 'IfcInteger', value: 1000 } }, false],
  ['a typed number set by an edit', { typed: { type: 'IfcInteger', value: 1000 } }, true],
  ['a typed number without the IFC prefix', { typed: { type: 'Integer', value: 1000 } }, false],
  ['a typed text', { typed: { type: 'IfcLabel', value: '#1000' } }, false],
];
it.each(wrapped)('does not apply a relationship to a wall that it names only as %s', async (_name, members, edit) => {
  for (const readable of [false, true]) for (const reads of [0, WALLS]) {
    const { store, view, editor, typeOf } = await open();
    if (readable) editor.removeEntity(4);
    editor.removeEntity(5000);
    for (const [type, target] of [['IfcRelDefinesByType', '#2'], ['IfcRelDefinesByProperties', '#3']]) {
      const { expressId } = editor.addEntity(type, [guid(9), null, null, null, edit ? ['#1000'] : members, target]);
      if (edit) editor.setPositionalAttribute(expressId, 4, members);
    }
    for (let i = 1; i < reads; i++) typeOf(i);
    for (const when of ['before', 'after']) {
      const state = `${when} another edit, ${reads} reads, ${readable ? 'no' : 'one'} unreadable row`;
      expect(typeOf(0), state).toBeNull();
      expect(resolveCurrentTypeId(store, wall(0), view), state).toBeNull();
      expect(extractPropertiesOnDemand(store, wall(0), view), state).toEqual([]);
      editor.setAttribute(wall(9), 'Name', 'Renamed');
    }
  }
});

it.each([["'#0' and leading zeros", '#0', '#01000'], ['a number beyond the id range', '#99999999999999999999', '#1000']])('reads %s as the saved file does', async (_name, first, second) => {
  for (const reads of [0, WALLS]) {
    const { store, view, editor, typeOf } = await open();
    editor.removeEntity(5000);
    editor.addEntity('IfcRelDefinesByType', [guid(9), null, null, null, [first], '#2']);
    editor.addEntity('IfcRelDefinesByType', [guid(9), null, null, null, [second], '#1']);
    editor.addEntity('IfcRelDefinesByProperties', [guid(9), null, null, null, [second], '#3']);
    for (let i = 1; i < reads; i++) typeOf(i);
    expect(typeOf(0)).toBe(1);
    expect(extractPropertiesOnDemand(store, wall(0), view).map(set => set.name)).toEqual(['P']);
  }
});

it('does not read quoted text in the file as a reference after an edit to the same row', async () => {
  const { view, editor, typeOf } = await open([assignment(9000, "('#1000')", '#2')]);
  editor.removeEntity(5000);
  expect(typeOf(0)).toBeNull();
  view.setPositionalAttribute(9000, 5, '#1');
  expect(typeOf(0)).toBeNull();
});

it('gives the type the file gives first when the type rows are listed by id', async () => {
  // A store reopened from the cache lists them that way. Row 9000 comes first in the file.
  const early = await open([assignment(9000, '(#1000)', '#2')]), late = await open([assignment(9000, '(#1000)', '#2')]);
  for (const { store, editor } of [early, late]) {
    store.entityIndex.byType.get('IFCRELDEFINESBYTYPE')!.sort((a, b) => a - b);
    editor.setAttribute(wall(9), 'Name', 'Renamed');
  }
  for (let i = 1; i < WALLS; i++) late.typeOf(i);
  expect([early.typeOf(0), late.typeOf(0)]).toEqual([2, 2]);
  expect(resolveCurrentTypeId(late.store, wall(0), late.view)).toBe(2);
});

it('does not index the model to repeat a read', async () => {
  const { editor, reads, typeOf } = await open();
  for (let i = 0; i < WALLS; i++) editor.setAttribute(wall(i), 'Name', 'Renamed');
  typeOf(0);
  reads.rows = 0;
  for (let i = 0; i < WALLS; i++) typeOf(0);
  expect(reads.rows).toBe(0);
});

it('lists the added rows once, however many elements have two added type rows', async () => {
  const { view, editor, typeOf } = await open();
  const ADDED = 4;
  for (let i = 0; i < ADDED; i++) for (const type of ['#2', '#1']) {
    editor.removeEntity(5000 + i);
    editor.addEntity('IfcRelDefinesByType', [guid(9), null, null, null, [`#${wall(i)}`], type]);
  }
  const list = vi.spyOn(view, 'readNewEntityKinds');
  expect(Array.from({ length: ADDED }, (_, i) => typeOf(i))).toEqual(Array(ADDED).fill(2));
  expect(list.mock.calls.filter(([type]) => type === undefined)).toHaveLength(1);
});

it('finds an edited type row through a view that cannot list its edits', async () => {
  const { store, view, editor } = await open();
  editor.removeEntity(5000);
  editor.setPositionalAttribute(5001, 4, [wall(0), wall(1)]);
  const partial = new Proxy(view, {
    get(target, key) {
      if (key === 'getAttributeOverrideEntityIds') return undefined;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  expect(extractTypePropertiesOnDemand(store, wall(0), partial)?.typeId).toBe(2);
});
