/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { readFile } from 'node:fs/promises';
import { copyBatchInStore } from './copy-batch.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { splitElementInStore } from './element-split.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

type Session = Awaited<ReturnType<typeof open>>;
const SET = 'Pset_Tracking';
/** What the overlay reads the saved sets through: the file alone, or the file with the session's own relations. */
type Base = 'file' | 'session';

async function open(bytes: Uint8Array, base: Base) {
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(base === 'file' ? id => extractPropertiesOnDemand(store, id)
    : (id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  const save = () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
  return { store, view, editor: new StoreEditor(store, view), save };
}

/** A saved wall whose property set holds integers a double cannot. */
async function savedWall(base: Base) {
  const first = await open(await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)), base);
  const id = addOrdinaryElementInStore(first.editor, resolveSpatialAnchor(first.store, 42, first.view),
    { kind: 'wall', params: { Start: [0, 5, 0], End: [8, 5, 0], Thickness: .2, Height: 3 } });
  const single = (name: string, type: string, value: string | number) =>
    `#${first.editor.addEntity('IfcPropertySingleValue', [name, null, { typed: { type, value } }, null]).expressId}`;
  const set = first.editor.addEntity('IfcPropertySet', ['0000000000000000000A01', null, SET, null, [
    single('Tag', 'IfcInteger', '1234567890123456789'),
    single('Moved', 'IfcInteger', '-9007199254740993'),
    single('Pieces', 'IfcCountMeasure', '1234567890123456789'),
    single('Typed', 'IfcInteger', '1111111111111111111'),
    single('Small', 'IfcInteger', 7),
    single('Note', 'IfcLabel', 'before'),
  ]]);
  first.editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000A02', null, null, null, [`#${id}`], `#${set.expressId}`]);
  return { ...await open(first.save(), base), id };
}

/** The `NominalValue` token of each property the set of `id` holds in the file. */
function tokens(file: Uint8Array, id: number): Record<string, string> {
  const records = new Map([...new TextDecoder().decode(file).matchAll(/^#(\d+)=(\w+)\((.*)\);$/gm)].map(m => [m[1], { type: m[2], args: m[3] }]));
  const rel = [...records.values()].filter(r => r.type === 'IFCRELDEFINESBYPROPERTIES' && new RegExp(`[(,]#${id}[,)]`).test(r.args))
    .map(r => records.get(/#(\d+)$/.exec(r.args)![1])!).filter(r => r.args.includes(`'${SET}'`));
  expect(rel).toHaveLength(1);
  return Object.fromEntries([.../\(([^()]*)\)$/.exec(rel[0].args)![1].matchAll(/#(\d+)/g)]
    .map(m => /^'([^']*)',\$,(.*),\$$/.exec(records.get(m[1])!.args)!.slice(1)));
}

const OPERATIONS: Record<string, (s: Session, id: number) => number> = {
  duplicate: (s, id) => copyBatchInStore(s.store, s.editor, [id], [{ offset: [0, 3, 0] }])[0].copyId,
  split: (s, id) => splitElementInStore(s.store, s.editor, id, { kind: 'wall', distance: 2 }).addedId,
  mirror: (s, id) => mirrorElementsInStore(s.store, s.editor, [id], { axis: [[0, 0], [1, 0]], copy: true })[0],
};

// With the session base a duplicate or mirrored copy already reads the shared set, so
// the edit itself is not cloned to it: a separate gap, not covered here.
const CASES: [string, Base][] = [['duplicate', 'file'], ['mirror', 'file'], ['split', 'file'], ['split', 'session']];

const UNTOUCHED = {
  Tag: 'IFCINTEGER(1234567890123456789)',
  Moved: 'IFCINTEGER(-9007199254740993)',
  Pieces: 'IFCCOUNTMEASURE(1234567890123456789)',
  Typed: 'IFCINTEGER(1111111111111111111)',
  Small: 'IFCINTEGER(7)',
  Note: "IFCLABEL('before')",
};

it.each(CASES)('%s (%s base) keeps the large integers beside an edited property', async (operation, base) => {
  const s = await savedWall(base);
  s.view.setProperty(s.id, SET, 'Note', 'after', PropertyValueType.Label);
  const added = OPERATIONS[operation](s, s.id);
  const again = OPERATIONS.duplicate(s, added);
  const file = s.save();
  const expected = { ...UNTOUCHED, Note: "IFCLABEL('after')" };
  for (const id of [s.id, added, again]) expect(tokens(file, id)).toEqual(expected);
});

it.each(CASES)('%s (%s base) keeps a large integer the user typed, and never puts the old one back', async (operation, base) => {
  const s = await savedWall(base);
  s.view.setProperty(s.id, SET, 'Typed', '9223372036854775807', PropertyValueType.Integer);
  // The nearest double of the saved value: a number can carry only this much.
  s.view.setProperty(s.id, SET, 'Tag', Number('1234567890123456789'), PropertyValueType.Integer);
  const added = OPERATIONS[operation](s, s.id);
  const file = s.save();
  const expected = { ...UNTOUCHED, Typed: 'IFCINTEGER(9223372036854775807)', Tag: 'IFCINTEGER(1234567890123456800)' };
  for (const id of [s.id, added]) expect(tokens(file, id)).toEqual(expected);
});

it.each(CASES)('%s (%s base) keeps a large integer whose property was only renamed', async (operation, base) => {
  const s = await savedWall(base);
  s.view.renameProperty([s.id], { psetName: SET, propName: 'Moved' }, { psetName: SET, propName: 'Renamed' });
  const added = OPERATIONS[operation](s, s.id);
  const file = s.save();
  const { Moved, ...rest } = UNTOUCHED;
  for (const id of [s.id, added]) expect(tokens(file, id)).toEqual({ ...rest, Renamed: Moved });
});
