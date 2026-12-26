/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeAll, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { readFile } from 'node:fs/promises';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { copyBatchInStore } from './copy-batch.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { splitElementInStore } from './element-split.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';

type Session = Awaited<ReturnType<typeof open>>;
const SET = 'Pset_Tracking', OTHER = 'Pset_Other', QTO = 'Qto_Tracking';

/** A session that reads as the viewer and the SDK do: the file with the session's own relations. */
async function open(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  view.setPredefinedSetNames((id, occurrence, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrence));
  configureAuthoredQuantityReader(store, view);
  const save = () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
  return { store, view, save };
}

let saved: Uint8Array, wall: number, neighbour: number;
/** Two walls that share their property sets and their quantity set in the file. */
beforeAll(async () => {
  const s = await open(await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const editor = new StoreEditor(s.store, s.view);
  const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => `#${editor.addEntity(type, attributes).expressId}`;
  [wall, neighbour] = [5, 9].map(y => addOrdinaryElementInStore(editor, resolveSpatialAnchor(s.store, 42, s.view),
    { kind: 'wall', params: { Start: [0, y, 0], End: [8, y, 0], Thickness: .2, Height: 3 } }));
  const label = (name: string, value: string) => add('IfcPropertySingleValue', [name, null, { typed: { type: 'IfcLabel', value } }, null]);
  const count = (name: string, value: number) => add('IfcQuantityCount', [name, null, null, value]);
  const layers = add('IfcPropertyListValue', ['Layers', null, ['p', 'q'].map(value => ({ typed: { type: 'IfcLabel', value } })), null]);
  [
    add('IfcPropertySet', ['0000000000000000000A01', null, SET, null, [label('Note', 'before'), label('Keep', 'kept'), layers]]),
    add('IfcPropertySet', ['0000000000000000000A02', null, OTHER, null, [label('Free', 'other')]]),
    add('IfcElementQuantity', ['0000000000000000000A03', null, QTO, null, null, [count('Pieces', 1), count('Parts', 2)]]),
  ].forEach((set, i) => add('IfcRelDefinesByProperties', [`0000000000000000000B0${i}`, null, null, null, [`#${wall}`, `#${neighbour}`], set]));
  saved = s.save();
}, 120_000);

type Members = Record<string, string>;
const NAMES = [SET, OTHER, QTO, 'Pset_New', 'Pset_Renamed'];
/** The tracked sets of `id` as `{ set: { member: value token } }`, read from the text of the file. */
function inFile(file: Uint8Array, id: number): Record<string, Members> {
  const records = new Map([...new TextDecoder().decode(file).matchAll(/^#(\d+)=(\w+)\((.*)\);$/gm)].map(m => [m[1], { type: m[2], args: m[3] }]));
  const out: Record<string, Members> = {};
  for (const { type, args } of records.values()) {
    if (type !== 'IFCRELDEFINESBYPROPERTIES' || !new RegExp(`[(,]#${id}[,)]`).test(args)) continue;
    const set = records.get(/#(\d+)$/.exec(args)![1])!.args, name = NAMES.find(n => set.includes(`'${n}'`));
    if (!name) continue;
    expect(out, `one ${name} on #${id}`).not.toHaveProperty(name);
    out[name] = Object.fromEntries([.../\(([^()]*)\)$/.exec(set)![1].matchAll(/#(\d+)/g)].map(m => {
      const [, member, value] = /^'([^']*)',\$,(.*)$/.exec(records.get(m[1])!.args)!;
      return [member, value.replace(/,\$$/, '').replace(/^\$,/, '')];
    }));
  }
  return out;
}
/** The same sets as the session shows them. */
function inSession({ view }: Session, id: number) {
  return Object.fromEntries(view.getForEntity(id).filter(set => NAMES.includes(set.name))
    .map(set => [set.name, Object.fromEntries(set.properties.map(p => [p.name, p.value]))]));
}
const setCount = (file: Uint8Array) => new TextDecoder().decode(file).match(new RegExp(`'(${NAMES.join('|')})'`, 'g'))!.length;

const BASE = {
  [SET]: { Note: "IFCLABEL('before')", Keep: "IFCLABEL('kept')", Layers: "(IFCLABEL('p'),IFCLABEL('q'))" },
  [OTHER]: { Free: "IFCLABEL('other')" },
  [QTO]: { Pieces: '1', Parts: '2' },
};
const { Note, Keep, Layers } = BASE[SET];

const copy = (s: Session, id: number) => copyBatchInStore(s.store, new StoreEditor(s.store, s.view), [id], [{ offset: [0, 3, 0] }])[0];
const COPIES: Record<string, (s: Session, id: number) => number> = {
  duplicate: (s, id) => copy(s, id).copyId,
  // The viewer reads a duplicate through its source from here on.
  'duplicate in the viewer': (s, id) => {
    const { copyId, copiedFrom } = copy(s, id);
    for (const [added, source] of copiedFrom) s.view.setEntityAlias(added, source);
    return copyId;
  },
  mirror: (s, id) => mirrorElementsInStore(s.store, new StoreEditor(s.store, s.view), [id], { axis: [[0, 0], [1, 0]], copy: true })[0],
};

/** Per case: the edit of the wall, and the sets the wall has in the file afterwards. */
const EDITS: Record<string, [(view: MutablePropertyView) => void, Record<string, Members>]> = {
  'changed property': [v => v.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label),
    { ...BASE, [SET]: { Note: "IFCLABEL('after')", Keep, Layers } }],
  'deleted property': [v => v.deleteProperty(wall, SET, 'Note'), { ...BASE, [SET]: { Keep, Layers } }],
  'renamed property': [v => v.renameProperty([wall], { psetName: SET, propName: 'Layers' }, { psetName: SET, propName: 'Plies' }),
    { ...BASE, [SET]: { Note, Keep, Plies: Layers } }],
  'property moved to another set': [v => v.renameProperty([wall], { psetName: SET, propName: 'Note' }, { psetName: OTHER, propName: 'Note' }),
    { ...BASE, [SET]: { Keep, Layers }, [OTHER]: { ...BASE[OTHER], Note } }],
  'added property': [v => v.setProperty(wall, SET, 'New', 'n', PropertyValueType.Label),
    { ...BASE, [SET]: { ...BASE[SET], New: "IFCLABEL('n')" } }],
  'added set': [v => v.setProperty(wall, 'Pset_New', 'New', 'n', PropertyValueType.Label),
    { ...BASE, Pset_New: { New: "IFCLABEL('n')" } }],
  'deleted set': [v => v.deletePropertySet(wall, SET), { [OTHER]: BASE[OTHER], [QTO]: BASE[QTO] }],
  'set deleted and made again': [v => {
    v.deletePropertySet(wall, SET);
    v.setProperty(wall, SET, 'Note', 'fresh', PropertyValueType.Label);
  }, { ...BASE, [SET]: { Note: "IFCLABEL('fresh')" } }],
  'changed quantity': [v => v.setQuantity(wall, QTO, 'Pieces', 11, QuantityType.Count), { ...BASE, [QTO]: { Pieces: '11', Parts: '2' } }],
  'deleted quantity set': [v => v.deleteQuantitySet(wall, QTO), { [SET]: BASE[SET], [OTHER]: BASE[OTHER] }],
};
const CASES = Object.keys(EDITS).flatMap(edit => Object.keys(COPIES).map(by => [edit, by] as const));
const sameNumbers = (sets: Record<string, Members>) => Object.fromEntries(Object.entries(sets)
  .map(([name, members]) => [name, name === QTO ? Object.fromEntries(Object.entries(members).map(([k, v]) => [k, String(parseFloat(v))])) : members]));

it.each(CASES)('%s: the %s shows and saves what the source shows', async (edit, by) => {
  const s = await open(saved), [change, expected] = EDITS[edit];
  change(s.view);
  const shown = inSession(s, wall), shownBeside = inSession(s, neighbour);
  const added = COPIES[by](s, wall);
  expect(inSession(s, added)).toEqual(shown);
  expect(inSession(s, wall)).toEqual(shown);
  expect(inSession(s, neighbour)).toEqual(shownBeside);
  const file = s.save();
  for (const id of [added, wall]) expect(sameNumbers(inFile(file, id))).toEqual(expected);
  expect(sameNumbers(inFile(file, neighbour))).toEqual(BASE);
});

it.each(['duplicate', 'duplicate in the viewer', 'mirror', 'split'])('the %s and its source take later edits apart, and a copy of the copy keeps them', async by => {
  const s = await open(saved);
  s.view.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label);
  const added = by === 'split'
    ? splitElementInStore(s.store, new StoreEditor(s.store, s.view), wall, { kind: 'wall', distance: 2 }).addedId
    : COPIES[by](s, wall);
  expect(s.view.getPropertyValue(added, SET, 'Note')).toBe('after');
  s.view.setProperty(added, SET, 'Keep', 'on the copy', PropertyValueType.Label);
  s.view.setProperty(wall, SET, 'Note', 'on the source', PropertyValueType.Label);
  const again = COPIES[by === 'split' ? 'mirror' : by](s, added);
  const file = s.save();
  const values = (id: number) => { const { Note: note, Keep: keep } = inFile(file, id)[SET]; return [note, keep]; };
  expect(values(wall)).toEqual(["IFCLABEL('on the source')", Keep]);
  for (const id of [added, again]) expect(values(id)).toEqual(["IFCLABEL('after')", "IFCLABEL('on the copy')"]);
  expect(values(neighbour)).toEqual([Note, Keep]);
});

it('only a copy that differs from the shared set gets a set of its own, and undo leaves nothing', async () => {
  const s = await open(saved);
  const step = () => recordCompoundMutation(s.view, draft => copyBatchInStore(s.store, new StoreEditor(s.store, draft), [wall], [{ offset: [0, 3, 0] }])[0].copyId);
  const undo = () => undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The copy must undo as one step'); });
  const plain = setCount(s.save());
  step();
  expect(setCount(s.save())).toBe(plain);
  undo();
  // An edit taken back leaves the shared set in place.
  s.view.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label);
  s.view.setProperty(wall, SET, 'Note', 'before', PropertyValueType.Label);
  const takenBack = setCount(s.save());
  step();
  expect(setCount(s.save())).toBe(takenBack);
  undo();
  s.view.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label);
  const edited = setCount(s.save()), changes = s.view.getEffectiveChanges(), history = s.view.getMutationCount();
  const added = step();
  expect(setCount(s.save())).toBe(edited + 1);
  undo();
  expect(s.view.getEffectiveChanges()).toEqual(changes);
  expect(s.view.getMutationCount()).toBe(history);
  expect(s.view.getPropertyMutationsForSet(added, SET)).toEqual([]);
  const file = s.save();
  expect(setCount(file)).toBe(edited);
  expect(inFile(file, added)).toEqual({});
  expect(inFile(file, neighbour)).toMatchObject({ [SET]: BASE[SET] });
});

it.each(Object.keys(COPIES))('%s: an edited set is copied beside a predefined set of the same name', async by => {
  const before = await open(saved), editor = new StoreEditor(before.store, before.view);
  // The depth of the lining, then twelve empty attributes.
  const { expressId } = editor.addEntity('IfcDoorLiningProperties', ['0000000000000000000A04', null, SET, null, .1, ...Array<null>(12).fill(null)]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000B04', null, null, null, [`#${wall}`], `#${expressId}`]);
  const s = await open(before.save()), plain = inSession(s, wall);
  const linings = (file: Uint8Array) => new TextDecoder().decode(file).match(/^#\d+=IFCDOORLININGPROPERTIES\(.*$/gm);
  s.view.setProperty(wall, SET, 'Note', 'after', PropertyValueType.Label);
  const added = COPIES[by](s, wall), file = s.save();
  for (const session of [s, await open(file)]) for (const id of [added, wall]) {
    expect(inSession(session, id)).toEqual({ ...plain, [SET]: { ...plain[SET], Note: 'after' } });
    expect(extractPredefinedPropertySetNames(session.store, id, session.view)).toEqual([SET]);
  }
  expect(linings(file)).toEqual(linings(before.save()));
  // A set of that name still can't be made as a whole.
  expect(() => s.view.createPropertySet(added, SET, [])).toThrow(/predefined property set/);
});

it('keeps the data type of a value when another set deleted one with the same joined name (#14841)', async () => {
  const first = await open(saved);
  first.view.createPropertySet(wall, 'Pset_New:Extra', ['Free', 'Rest'].map(name => ({ name, value: 'file', type: PropertyValueType.Label })));
  const s = await open(first.save());
  s.view.deleteProperty(wall, 'Pset_New:Extra', 'Free');
  s.view.createPropertySet(wall, 'Pset_New', [{ name: 'Extra:Free', value: 'mine', type: PropertyValueType.String, dataType: 'IFCTEXT' }]);
  const { copyId } = copy(s, wall);
  const members = (name: string) => s.view.getForEntity(copyId).find(set => set.name === name)?.properties.map(p => [p.name, p.value]);
  expect(members('Pset_New')).toEqual([['Extra:Free', 'mine']]);
  expect(members('Pset_New:Extra')).toEqual([['Rest', 'file']]);
  expect(s.view.getPropertyMutation(copyId, 'Pset_New', 'Extra:Free')?.dataType).toBe('IFCTEXT');
});
