/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A journal replayed on a fresh view gives the sets of the session and of the saved file (#14584). */
import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { copyBatchInStore } from './copy-batch.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

type Session = Awaited<ReturnType<typeof open>>;
const SET = 'Pset_Tracking', QTO = 'Qto_Tracking';

async function open(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setPredefinedSetNames((id, occurrence, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrence));
  configureAuthoredQuantityReader(store, view);
  const save = () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
  return { store, view, save };
}

const files: Record<string, Uint8Array> = {};
let wall: number;
beforeAll(async () => {
  const s = await open(await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const editor = new StoreEditor(s.store, s.view);
  const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => `#${editor.addEntity(type, attributes).expressId}`;
  wall = addOrdinaryElementInStore(editor, resolveSpatialAnchor(s.store, 42, s.view),
    { kind: 'wall', params: { Start: [0, 5, 0], End: [8, 5, 0], Thickness: .2, Height: 3 } });
  let next = 0;
  const attach = (set: string) => add('IfcRelDefinesByProperties', [`0000000000000000000B0${next++}`, null, null, null, [`#${wall}`], set]);
  const label = (name: string, value: string) => add('IfcPropertySingleValue', [name, null, { typed: { type: 'IfcLabel', value } }, null]);
  attach(add('IfcPropertySet', ['0000000000000000000A01', null, SET, null, [label('Note', 'good'), label('Keep', 'kept')]]));
  attach(add('IfcElementQuantity', ['0000000000000000000A02', null, QTO, null, null,
    [add('IfcQuantityCount', ['Pieces', null, null, 1]), add('IfcQuantityCount', ['Parts', null, null, 2])]]));
  files['one set'] = s.save();
  attach(add('IfcDoorLiningProperties', ['0000000000000000000A03', null, SET, null, .1, ...Array<null>(12).fill(null)]));
  files['a predefined set of the same name'] = s.save();
  attach(add('IfcPropertySet', ['0000000000000000000A04', null, SET, null, [label('Note', 'second'), label('Only', 'o')]]));
  files['two sets and a predefined set of the same name'] = s.save();
}, 120_000);

const copy = (s: Session) => copyBatchInStore(s.store, new StoreEditor(s.store, s.view), [wall], [{ offset: [0, 3, 0] }])[0].copyId;
const shown = ({ view }: Session, ids: number[]) => ids.map(id => [
  ...view.getForEntity(id).map(set => [set.name, set.properties.map(p => [p.name, p.value])]),
  ...view.getQuantitiesForEntity(id).filter(set => set.name === QTO).map(set => [set.name, set.quantities.map(q => [q.name, q.value])]),
]);
/** The property sets alone, in a fixed order: a save writes new sets where it likes, and
 * a session lists no unedited quantity set of a copy, which its file does have. */
const properties = (sets: ReturnType<typeof shown>) => sets.map(element => element.filter(([name]) => name !== QTO)
  .map(set => JSON.stringify(set)).sort());
async function replay(s: Session, file: Uint8Array): Promise<Session> {
  const fresh = await open(file);
  for (const entity of s.view.getNewEntities()) fresh.view.restoreNewEntity(structuredClone(entity));
  fresh.view.importMutations(s.view.exportMutations());
  return fresh;
}

const EDITS: Record<string, (view: MutablePropertyView) => void> = {
  'changed property': v => v.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label),
  'deleted property': v => v.deleteProperty(wall, SET, 'Note'),
  'added property': v => v.setProperty(wall, SET, 'New', 'n', PropertyValueType.Label),
  'renamed property': v => v.renameProperty([wall], { psetName: SET, propName: 'Note' }, { psetName: SET, propName: 'Remark' }),
  'added set with a deleted member': v => {
    v.createPropertySet(wall, 'Pset_New', [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }]);
    v.deleteProperty(wall, 'Pset_New', 'A');
  },
  'deleted quantity': v => v.deleteQuantity(wall, QTO, 'Pieces'),
};
const FILES = ['one set', 'a predefined set of the same name', 'two sets and a predefined set of the same name'];

// Renaming a member that two sets of one name have is refused as ambiguous.
const CASES = FILES.flatMap(file => Object.keys(EDITS).map(edit => [edit, file] as const))
  .filter(([edit, file]) => edit !== 'renamed property' || !file.startsWith('two sets'));

it.each(CASES)('%s, then a copy, on an element with %s', async (edit, name) => {
  const s = await open(files[name]);
  EDITS[edit](s.view);
  const ids = [wall, copy(s)], expected = shown(s, ids);
  const replayed = await replay(s, files[name]);
  expect(shown(replayed, ids)).toEqual(expected);
  // The replayed view journals the same state, so a second replay agrees too.
  expect(shown(await replay(replayed, files[name]), ids)).toEqual(expected);
  const inFile = shown(await open(s.save()), ids);
  expect(shown(await open(replayed.save()), ids)).toEqual(inFile);
  expect(properties(inFile)).toEqual(properties(expected));
});

it('an element deleted and restored keeps its edits, and a deleted one stays deleted', async () => {
  const file = files['one set'], s = await open(file);
  s.view.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label);
  s.view.deleteEntity(wall);
  expect((await replay(s, file)).view.isDeleted(wall)).toBe(true);
  s.view.restoreFromTombstone(wall);
  const expected = shown(s, [wall]), replayed = await replay(s, file);
  expect(expected[0][0]).toEqual([SET, [['Note', 'after'], ['Keep', 'kept']]]);
  expect(shown(replayed, [wall])).toEqual(expected);
  for (const session of [s, replayed]) expect(shown(await open(session.save()), [wall])).toEqual(expected);
  s.view.deleteEntity(wall);
  expect((await replay(s, file)).view.isDeleted(wall)).toBe(true);
});
