/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15259: after an edit the filter option lists read the edited elements, not
 * the model, and are the lists a scan of the whole model gives.
 */

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayPropertyMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { configureMutationView } from '@/utils/configureMutationView';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { discoverFilterValues, discoverPropertyAndQuantitySchema, propValueKey } from './filter-schema.js';
import { effectiveCandidateIds } from './filter-schema-effective.js';

const guid = (id: number) => String(id).padStart(22, '0');

// Two spellings of one name (composed and decomposed) sort as equal, so their order comes from the scan.
const COMPOSED = 'Caf\\X2\\00E9\\X0\\', DECOMPOSED = 'Cafe\\X2\\0301\\X0\\';

async function parse(records: readonly string[]): Promise<IfcDataStore> {
  const text = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

/** All lists. No list depends on the order of the `propertyValues` keys, which are looked up by name. */
const listsOf = (store: IfcDataStore, view: MutablePropertyView) => {
  const values = discoverFilterValues(store, view);
  return { names: discoverPropertyAndQuantitySchema(store, undefined, view), values: { ...values, propertyValues: [...values.propertyValues].sort(([a], [b]) => (a < b ? -1 : 1)) } };
};
/** A detached copy of the view names no model it belongs to, so its lists always come from a scan of the whole model. */
const scanned = (store: IfcDataStore, view: MutablePropertyView) => listsOf(store, view.snapshotForInspection());

/** The elements whose sets `run` reads. */
function elementsRead(run: () => unknown): Set<number> {
  const read = new Set<number>();
  const { getForEntity, getQuantitiesForEntity } = MutablePropertyView.prototype;
  const spies = [
    mock.method(MutablePropertyView.prototype, 'getForEntity', function (this: MutablePropertyView, ...args: Parameters<typeof getForEntity>) { read.add(args[0]); return getForEntity.apply(this, args); }),
    mock.method(MutablePropertyView.prototype, 'getQuantitiesForEntity', function (this: MutablePropertyView, ...args: Parameters<typeof getQuantitiesForEntity>) { read.add(args[0]); return getQuantitiesForEntity.apply(this, args); }),
  ];
  try { run(); } finally { for (const spy of spies) spy.mock.restore(); }
  return read;
}

/**
 * `count` walls from #1000 on, each with its own set `S` (A = its number) and the shared set #21 `Shared` (B = b).
 * `plain` walls after them have only `Shared`. With `quantities`, the first wall has #70 `Qto` and no wall has #71 `Unused`. `special` walls have a material, a classification and a class of their own.
 */
function walls(count: number, { plain = 0, special = [], quantities = false }: { plain?: number; special?: readonly number[]; quantities?: boolean } = {}): Promise<IfcDataStore> {
  const ids = Array.from({ length: count + plain }, (_, index) => 1000 + index), every = ids.map((id) => `#${id}`).join(',');
  return parse([
    `#20=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);`, `#21=IFCPROPERTYSET('${guid(21)}',$,'Shared',$,(#20));`,
    `#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(${every}),#21);`,
    ...(quantities ? [
      `#68=IFCQUANTITYLENGTH('L',$,$,1.,$);`, `#70=IFCELEMENTQUANTITY('${guid(70)}',$,'Qto',$,$,(#68));`, `#71=IFCELEMENTQUANTITY('${guid(71)}',$,'Unused',$,$,(#68));`,
      `#72=IFCRELDEFINESBYPROPERTIES('${guid(72)}',$,$,$,(#1000),#70);`,
    ] : []),
    ...(special.length ? [
      `#23=IFCMATERIAL('Common',$,$);`, `#24=IFCRELASSOCIATESMATERIAL('${guid(24)}',$,$,$,(${every}),#23);`,
      `#25=IFCCLASSIFICATIONREFERENCE($,'Common',$,$,$,$);`, `#26=IFCRELASSOCIATESCLASSIFICATION('${guid(26)}',$,$,$,(${every}),#25);`,
    ] : []),
    ...special.flatMap((id, index) => [
      `#${30 + index}=IFCMATERIAL('${[COMPOSED, DECOMPOSED][index]}',$,$);`, `#${40 + index}=IFCRELASSOCIATESMATERIAL('${guid(40 + index)}',$,$,$,(#${id}),#${30 + index});`,
      `#${50 + index}=IFCCLASSIFICATIONREFERENCE($,'Code ${index}',$,$,$,$);`, `#${60 + index}=IFCRELASSOCIATESCLASSIFICATION('${guid(60 + index)}',$,$,$,(#${id}),#${50 + index});`,
    ]),
    ...ids.slice(0, count).flatMap((id) => [
      `#${id + 10_000}=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('${id}'),$);`,
      `#${id + 20_000}=IFCPROPERTYSET('${guid(id + 20_000)}',$,'S',$,(#${id + 10_000}));`,
      `#${id + 30_000}=IFCRELDEFINESBYPROPERTIES('${guid(id + 30_000)}',$,$,$,(#${id}),#${id + 20_000});`,
    ]),
    ...ids.map((id) => `#${id}=IFCWALL('${guid(id)}',$,'W',$,$,$,$,$,.${['SHEAR', 'PARAPET'][special.indexOf(id)] ?? 'SOLIDWALL'}.);`),
  ]);
}

test('after an edit the lists read the edited element, not the model (#15259)', async () => {
  const store = await walls(100), view = createModelMutationView(store, 'm');
  assert.equal(elementsRead(() => listsOf(store, view)).size, 100);

  view.setProperty(1007, 'New', 'P', 'added', PropertyValueType.String);
  let lists: ReturnType<typeof listsOf> | undefined;
  assert.deepEqual([...elementsRead(() => { lists = listsOf(store, view); })], [1007]);
  assert.deepEqual(lists, scanned(store, view));
  assert.ok(lists?.names.psets.some(([name]) => name === 'New'));

  view.setProperty(1008, 'S', 'A', 'changed', PropertyValueType.String);
  view.setAttribute(1009, 'Name', 'Renamed');
  assert.deepEqual([...elementsRead(() => { lists = listsOf(store, view); })].sort(), [1007, 1008, 1009]);
  assert.deepEqual(lists, scanned(store, view));

  view.clear();
  assert.equal(elementsRead(() => { lists = listsOf(store, view); }).size, 0);
  assert.deepEqual(lists, scanned(store, view));
});

test('an edit that other elements can show reads the model again (#15259)', async () => {
  const edits: [string, (view: MutablePropertyView, store: IfcDataStore) => void][] = [
    ['the record of a shared set', (view) => { view.setPositionalAttribute(21, 2, 'Other'); }],
    ['the name of a shared set', (view) => { view.setAttribute(21, 'Name', 'Other'); }],
    ['a deleted relation', (view) => { view.deleteEntity(22); }],
    ['a deleted element', (view) => { view.deleteEntity(1003); }],
    ['a retyped element', (view) => { view.setEntityType(1003, 'IfcSlab'); }],
    ['a class token', (view) => { view.setAttribute(1003, 'PredefinedType', 'SHEAR'); }],
    ['a new relation', (view) => { view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(90), null, null, null, ['#1003'], '#21004']); }],
    ['a map the host replaced', (_view, store) => { store.onDemandPropertyMap = new Map([...store.onDemandPropertyMap!].slice(0, 5)); }],
    ['a map the host shortened', (_view, store) => { store.onDemandPropertyMap!.delete(1003); }],
  ];
  for (const [label, edit] of edits) {
    const store = await walls(80), view = createModelMutationView(store, 'm');
    view.setExpressIdWatermark(100_000);
    listsOf(store, view);
    edit(view, store);
    let lists: ReturnType<typeof listsOf> | undefined;
    assert.ok(elementsRead(() => { lists = listsOf(store, view); }).size > 1, label);
    assert.deepEqual(lists, scanned(store, view), label);
  }
});

test('a map changed in place at the same size reads the model again (#15259)', async () => {
  const changes: [string, (store: IfcDataStore) => void][] = [
    ['an element moved to the end', ({ onDemandPropertyMap: map }) => { const sets = map!.get(1000)!; map!.delete(1000); map!.set(1000, sets); }],
    ['another quantity set', ({ onDemandQuantityMap: map }) => { map!.set(1000, [71]); }],
    ['a quantity set replaced inside its list', ({ onDemandQuantityMap: map }) => { map!.get(1000)![0] = 71; }],
  ];
  for (const [label, change] of changes) {
    const store = await walls(300, { quantities: true }), view = createModelMutationView(store, 'm');
    const before = listsOf(store, view);
    change(store);
    view.setAttribute(1001, 'Name', 'Renamed');
    const lists = listsOf(store, view);
    assert.deepEqual(lists, scanned(store, view), label);
    assert.notDeepEqual(lists, before, label);
  }
});

test('a view with a reader of its own neither uses nor fills the counts (#15259)', async () => {
  const replaced: [string, (view: MutablePropertyView) => void][] = [
    ['properties', (view) => view.setOnDemandExtractor(() => [])],
    ['quantities', (view) => view.setQuantityExtractor(() => [])],
  ];
  for (const [label, replace] of replaced) {
    const store = await walls(3, { quantities: true }), [own, other] = [createModelMutationView(store, 'a'), createModelMutationView(store, 'b')];
    replace(own);
    const empty = listsOf(store, own);
    assert.deepEqual(empty, scanned(store, own), label);
    assert.deepEqual(listsOf(store, other), scanned(store, other), label);
    assert.notDeepEqual(listsOf(store, other), empty, label);
    replace(other); // now that the counts are there
    assert.deepEqual(listsOf(store, other), empty, label);
    // Configured again, it reads the counts again.
    configureMutationView(other, store);
    assert.equal(elementsRead(() => listsOf(store, other)).size, 0, label);
  }
});

test('two views and two models do not share edits (#15259)', async () => {
  const store = await walls(3), other = await walls(2);
  const [first, second, third] = [createModelMutationView(store, 'a'), createModelMutationView(store, 'b'), createModelMutationView(other, 'c')];
  first.setProperty(1000, 'S', 'A', 'first', PropertyValueType.String);
  second.setProperty(1000, 'S', 'A', 'second', PropertyValueType.String);
  const values = ([in_, view]: readonly [IfcDataStore, MutablePropertyView]) => discoverFilterValues(in_, view).propertyValues.get(propValueKey('S', 'A'));
  assert.deepEqual(([[store, first], [store, second], [other, third], [store, first]] as const).map(values),
    [['1001', '1002', 'first'], ['1001', '1002', 'second'], ['1000', '1001'], ['1001', '1002', 'first']]);
});

test('a list cut at 200 values keeps the values a scan keeps (#15259)', async () => {
  const store = await walls(300), view = createModelMutationView(store, 'm');
  listsOf(store, view);
  // #1199 is the wall whose value fills the list.
  for (const id of [1005, 1199, 1200, 1299]) {
    view.clear();
    view.setProperty(id, 'S', 'A', `edited ${id}`, PropertyValueType.String);
    assert.deepEqual(listsOf(store, view), scanned(store, view), `#${id}`);
  }
  // The first new value is the 200th and still fits, the second does not.
  const near = await walls(199, { plain: 2 }), nearView = createModelMutationView(near, 'm');
  listsOf(near, nearView);
  for (const id of [1199, 1200]) {
    nearView.setProperty(id, 'S', 'A', `more ${id}`, PropertyValueType.String);
    const lists = listsOf(near, nearView);
    assert.equal(new Map(lists.values.propertyValues).get(propValueKey('S', 'A'))?.length, 200);
    assert.deepEqual(lists, scanned(near, nearView), `#${id}`);
  }
});

test('two spellings that sort as equal stay in the order of the scan (#15259)', async () => {
  const store = await walls(5), view = createModelMutationView(store, 'm');
  listsOf(store, view);
  view.setProperty(1003, 'S', 'A', 'Cafe\u0301', PropertyValueType.String);
  view.setProperty(1001, 'S', 'A', 'Caf\u00e9', PropertyValueType.String);
  assert.deepEqual(listsOf(store, view), scanned(store, view));
});

test('an edited element outside the sample of 5,000 joins the lists (#15259)', async () => {
  const special = [1001, 6199], store = await walls(5_200, { special }), view = createModelMutationView(store, 'm');
  const before = listsOf(store, view).values;
  assert.deepEqual([before.materials, before.classifications, before.predefinedTypes], [['Common'], ['Common'], ['SOLIDWALL']]);
  for (const id of [1000, special[1], special[0]]) {
    view.setProperty(id, 'S', 'C', `value ${id}`, PropertyValueType.String);
    assert.deepEqual(listsOf(store, view), scanned(store, view), `#${id}`);
  }
  const after = listsOf(store, view).values;
  assert.deepEqual([after.materials.length, after.classifications, after.predefinedTypes], [3, ['Code 0', 'Code 1', 'Common'], ['PARAPET', 'SHEAR', 'SOLIDWALL']]);
});

/** Every method of the view that writes, once or more, on the walls of {@link walls}. */
const WRITES: Record<string, (view: MutablePropertyView, store: IfcDataStore) => void> = {
  setProperty: (view) => { view.setProperty(1003, 'New', 'P', 'x', PropertyValueType.String); },
  deleteProperty: (view) => { view.deleteProperty(1003, 'S', 'A'); },
  removePropertyMutation: (view) => { view.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String); view.removePropertyMutation(1003, 'S', 'A'); },
  createPropertySet: (view) => { view.createPropertySet(1003, 'New', [{ name: 'P', value: 'x' }]); },
  deletePropertySet: (view) => { view.deletePropertySet(1003, 'S'); view.deletePropertySet(1004, 'S', { globalId: guid(21_004) }); },
  renameProperty: (view) => { view.renameProperty([1003], { psetName: 'S' }, { psetName: 'Renamed' }); view.renameProperty([1004], { psetName: 'S', propName: 'A' }, { psetName: 'S', propName: 'Z' }); },
  replayFileUnitProperty: (view, store) => {
    view.renameProperty([1003], { psetName: 'S', propName: 'A' }, { psetName: 'S', propName: 'Z' });
    // Record the edit on a copy so only replay changes the cached value on the live view (#15349).
    const edit = view.snapshotForInspection().setProperty(1003, 'S', 'Z', 'replayed', PropertyValueType.Label);
    assert.equal(edit.unitFromFile, true);
    assert.deepEqual(discoverFilterValues(store, view).propertyValues.get(propValueKey('S', 'Z')), ['1003']);
    assert.equal(view.replayFileUnitProperty(edit), true);
    assert.equal(view.getPropertyValue(1003, 'S', 'Z'), 'replayed');
  },
  restoreRenamedRow: (view) => {
    view.renameProperty([1003], { psetName: 'S', propName: 'A' }, { psetName: 'S', propName: 'Z' });
    for (const row of view.getMutationsForEntity(1003)) view.restoreRenamedRow(row, 'before');
  },
  setQuantity: (view) => { view.setQuantity(1000, 'Qto', 'New', 2, QuantityType.Length); },
  setQuantityInFileUnit: (view) => { view.setQuantityInFileUnit(1000, 'Qto', 'L', 2, QuantityType.Length, { symbol: undefined }); },
  deleteQuantity: (view) => { view.deleteQuantity(1000, 'Qto', 'L'); },
  removeQuantityMutation: (view) => { view.setQuantity(1003, 'Qto', 'New', 2, QuantityType.Length); view.removeQuantityMutation(1003, 'Qto', 'New'); },
  createQuantitySet: (view) => { view.createQuantitySet(1003, 'Added', [{ name: 'W', value: 1, quantityType: QuantityType.Length }]); },
  deleteQuantitySet: (view) => { view.deleteQuantitySet(1000, 'Qto'); },
  setAttribute: (view) => { view.setAttribute(1003, 'PredefinedType', 'SHEAR'); },
  removeAttributeMutation: (view) => { view.setAttribute(1003, 'PredefinedType', 'SHEAR'); view.removeAttributeMutation(1003, 'PredefinedType'); },
  setPositionalAttribute: (view) => { view.setPositionalAttribute(1003, 8, '.SHEAR.'); },
  removePositionalMutation: (view) => { view.setPositionalAttribute(1003, 8, '.SHEAR.'); view.removePositionalMutation(1003, 8); },
  setEntityType: (view) => { view.setEntityType(1003, 'IfcSlab', 'FLOOR'); },
  removeTypeMutation: (view) => { view.setEntityType(1003, 'IfcSlab', 'FLOOR'); view.removeTypeMutation(1003); },
  createEntity: (view) => { view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(90), null, null, null, ['#1003'], '#21004']); },
  deleteEntity: (view) => { view.deleteEntity(1003); },
  restoreFromTombstone: (view) => { view.setProperty(1003, 'New', 'P', 'x', PropertyValueType.String); view.deleteEntity(1003); view.restoreFromTombstone(1003); },
  restoreNewEntity: (view) => { const wall = view.createEntity('IFCWALL', [guid(91), null, 'Added', null, null, null, null, null, '.SHEAR.']); view.deleteEntity(wall.expressId); view.restoreNewEntity(wall); },
  setEntityAlias: (view) => { view.setEntityAlias(view.createEntity('IFCWALL', [guid(92), null, 'Copy']).expressId, 1003); },
  restoreSetOverlay: (view) => { const row = view.deletePropertySet(1003, 'S'); if (row.setOverlay) view.restoreSetOverlay(row.setOverlay.before); },
  replayRecord: (view) => { const row = view.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String); view.replayRecord(row, 'undo', () => view.removePropertyMutation(1003, 'S', 'A')); },
  runAtomic: (view) => { view.runAtomic((draft) => draft.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String)); },
  prepareAtomic: (view) => { view.prepareAtomic((draft) => draft.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String)).commit(); },
  applyMutations: (view) => { const row = view.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String); view.clear(); view.applyMutations([row]); },
  importMutations: (view) => { view.setProperty(1003, 'S', 'A', 'x', PropertyValueType.String); const saved = view.exportMutations(); view.clear(); view.importMutations(saved); },
  clear: (view) => { view.deleteEntity(1003); view.clear(); },
  setPredefinedSetNames: (view) => { view.setPredefinedSetNames(() => ['S']); },
  setQuantityBaseRevisions: (view) => { view.setQuantityBaseRevisions(null); },
  setAttributeSource: (view, store) => { view.setAttributeSource(store); },
  setAttributeExtractor: (view) => { view.setAttributeExtractor(() => 'x'); },
  setOnDemandExtractor: (view) => { view.setOnDemandExtractor(() => []); },
  setQuantityExtractor: (view) => { view.setQuantityExtractor(() => []); },
};

test('the lists are those of a scan after every method that writes (#15259)', async () => {
  // A method added to the view needs a line in WRITES: `locallyEdited` may have to know it.
  // `settledForFile` starts with `set`, but only returns a detached read snapshot for file export (#15377).
  const methods = Object.getOwnPropertyNames(MutablePropertyView.prototype)
    .filter((name) => name !== 'settledForFile' && /^(set|create|delete|remove|restore|rename|replay|apply|import|clear|run|prepare)/.test(name));
  assert.deepEqual(methods.sort(), Object.keys(WRITES).sort());
  for (const [method, write] of Object.entries(WRITES)) {
    const store = await walls(80, { quantities: true, special: [1001, 1002] }), view = createModelMutationView(store, 'm');
    view.setExpressIdWatermark(100_000);
    listsOf(store, view);
    const called = mock.method(view, method as 'setProperty');
    write(view, store);
    assert.ok(called.mock.callCount() > 0, method);
    called.mock.restore();
    assert.deepEqual(listsOf(store, view), scanned(store, view), method);
    // The same with an ordinary edit on top, as the counts are asked again.
    view.setProperty(1005, 'S', 'A', 'other', PropertyValueType.String);
    assert.deepEqual(listsOf(store, view), scanned(store, view), `${method}, then another edit`);
  }
});

test('a class bucket put in another order in place reads the model again (#15259)', async () => {
  for (const without of [undefined, 'onDemandMaterialMap', 'onDemandClassificationMap'] as const) {
    const special = [1001, 6199], store = await walls(5_200, { special });
    if (without) store[without] = new Map(); // the list then samples the buckets as well
    const view = createModelMutationView(store, 'm'), label = without ?? 'predefined types';
    const before = listsOf(store, view).values.predefinedTypes;
    assert.deepEqual(before, ['SOLIDWALL'], label);
    // @raw-entity-enumeration-ok the test changes the parsed bucket itself
    const bucket = store.entityIndex.byType.get('IFCWALL')! as number[], sampled = effectiveCandidateIds(store, view, undefined, 5_000);
    const from = bucket.indexOf(special[0]), to = bucket.indexOf(sampled.find((id) => bucket.includes(id))!);
    [bucket[from], bucket[to]] = [bucket[to], bucket[from]];
    view.setAttribute(1010, 'Name', 'Renamed');
    const after = listsOf(store, view);
    assert.deepEqual(after, scanned(store, view), label);
    assert.deepEqual(after.values.predefinedTypes, ['SHEAR', 'SOLIDWALL'], label);
  }
});

function randomOf(seed: number) {
  let state = seed;
  const next = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n), of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}
type Random = ReturnType<typeof randomOf>;

const SETS = ['Pset_WallCommon', 'pset_WALLcommon', 'Other'], PROPS = ['A', 'B', 'C'];

function randomModel(r: Random) {
  const records: string[] = [], sets: number[] = [], rels: number[] = [];
  const spelled = r.chance(0.15) ? [COMPOSED, DECOMPOSED] : [];
  let next = 10;
  const add = (body: (id: number) => string) => { const id = next++; records.push(`#${id}=${body(id)};`); return id; };
  const refs = (ids: readonly number[]) => ids.map((id) => `#${id}`).join(',');
  const text = () => `'${r.of([...SETS, ...spelled, 'x', 'y', ' ', ''])}'`;
  const member = () => {
    const name = `'${r.of([...PROPS, ...spelled])}'`;
    if (r.chance(0.12)) return add(() => `IFCPROPERTYENUMERATEDVALUE(${name},$,(IFCLABEL('x'),IFCLABEL('z')),$)`);
    if (r.chance(0.06)) { const from = r.int(150); return add(() => `IFCPROPERTYLISTVALUE(${name},$,(${Array.from({ length: 120 }, (_, index) => `IFCINTEGER(${from + index})`).join(',')}),$)`); }
    return add(() => `IFCPROPERTYSINGLEVALUE(${name},$,${r.of([`IFCLABEL(${text()})`, 'IFCREAL(2.)', 'IFCBOOLEAN(.T.)', '$'])},$)`);
  };
  const members = (make: () => number) => refs(Array.from({ length: r.chance(0.1) ? 0 : 1 + r.int(3) }, make));
  const setName = () => (r.chance(0.05) ? '$' : `'${r.of([...SETS, ...spelled])}'`);
  const pset = () => { const id = add((self) => `IFCPROPERTYSET('${guid(self)}',$,${setName()},$,(${members(member)}))`); sets.push(id); return id; };
  const qset = () => add((self) => `IFCELEMENTQUANTITY('${guid(self)}',$,${setName()},$,$,(${members(() => add(() => `IFCQUANTITYLENGTH('${r.of(['L', 'W', ...spelled])}',$,$,${r.of(['1.', '2.'])},$)`))}))`);
  const lining = () => add((self) => `IFCDOORLININGPROPERTIES('${guid(self)}',$,'Lining',$,0.05,0.04,$,$,$,$,$,$,$,$,$,$,$)`);
  const relate = (to: readonly number[], set: number) => { rels.push(add((id) => `IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(${refs(to)}),#${set})`)); };

  for (let i = 0; i < 3; i++) pset();
  const type = add((id) => `IFCDOORTYPE('${guid(id)}',$,'T',$,$,(${refs([r.of(sets), qset(), ...(r.chance(0.5) ? [lining()] : [])])}),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$)`);
  const elements = Array.from({ length: 6 }, (_, i) => add((id) => `IFCDOOR('${guid(id)}',$,'D${i}',$,$,$,$,$,2.,1.,${r.of(['.DOOR.', '.GATE.', '$'])},.SINGLE_SWING_LEFT.,$)`));
  for (const element of elements) for (let i = r.int(4); i > 0; i--) relate([element], r.chance(0.6) ? pset() : qset());
  relate(elements.slice(1, 4), r.of(sets));
  if (r.chance(0.3)) relate([type, elements[5]], pset());
  if (r.chance(0.3)) relate([r.of(elements)], lining());
  add((id) => `IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,(${refs(elements.slice(0, 3))}),#${type})`);
  for (const element of elements) {
    if (r.chance(0.4)) { const material = add(() => `IFCMATERIAL(${text()},$,${text()})`); add((id) => `IFCRELASSOCIATESMATERIAL('${guid(id)}',$,$,$,(#${element}),#${material})`); }
    if (r.chance(0.4)) {
      const system = add(() => `IFCCLASSIFICATION($,$,$,${text()},$,$,$)`), code = add(() => `IFCCLASSIFICATIONREFERENCE($,${text()},${text()},#${system},$,$)`);
      add((id) => `IFCRELASSOCIATESCLASSIFICATION('${guid(id)}',$,$,$,(#${element}),#${code})`);
    }
  }
  return { records, sets, rels, type, elements };
}

/** How often each kind of edit was made. */
const made = new Map<string, number>();

function edit(r: Random, store: IfcDataStore, view: MutablePropertyView, model: ReturnType<typeof randomModel>, anywhere: boolean): void {
  const target = r.of(anywhere ? [...model.elements, model.type] : model.elements), sets = view.getForEntity(target), set = sets.length ? r.of(sets) : undefined;
  const names = [...SETS, 'New', 'Caf\u00e9', 'Cafe\u0301'];
  const name = set && r.chance(0.8) ? set.name : r.of(names), property = set?.properties.length ? r.of(set.properties).name : 'A';
  const value = () => r.of(['x', 'y', 'n', '', 'Caf\u00e9', 'Cafe\u0301']);
  const qsets = view.getQuantitiesForEntity(target), qset = qsets.length ? r.of(qsets) : undefined, qname = qset?.name ?? 'Qto_New';
  const own: [string, () => unknown][] = [
    ['set', () => view.setProperty(target, name, r.of([property, 'New']), value(), PropertyValueType.String)],
    ['delete property', () => view.deleteProperty(target, name, property)],
    ['delete set', () => view.deletePropertySet(target, name)],
    ['delete set by GlobalId', () => view.deletePropertySet(target, name, { globalId: set?.globalId })],
    ['create set', () => view.createPropertySet(target, r.of(names), [{ name: r.of(PROPS), value: value() }])],
    ['rename set', () => view.renameProperty([target], { psetName: name }, { psetName: r.of(names) })],
    ['move property', () => view.renameProperty([target], { psetName: name, propName: property }, { psetName: r.of(names), propName: r.of([...PROPS, 'Moved']) })],
    ['set quantity', () => view.setQuantity(target, qname, r.of(['L', 'New', 'Caf\u00e9']), 3, QuantityType.Length)],
    ['delete quantity', () => view.deleteQuantity(target, qname, qset?.quantities[0]?.name ?? 'L')],
    ['delete quantity set', () => view.deleteQuantitySet(target, qname)],
    ['label', () => view.setAttribute(target, r.of(['Name', 'Description', 'ObjectType', 'Tag']), value())],
    ['label taken back', () => { for (const id of model.elements) view.removeAttributeMutation(id, r.of(['Name', 'Tag'])); }],
    ['created and taken back', () => view.deleteEntity(view.createEntity('IfcDoor', [guid(9900), null, 'Gone']).expressId)],
    ['clear', () => { if (r.chance(0.3)) view.clear(); }],
    ['undo', () => undoRecordedMutationOperations(view, 1 + r.int(2), (draft, row) => {
      if (row.setOverlay) draft.restoreSetOverlay(row.setOverlay.before);
      else if (row.type.endsWith('_PROPERTY')) replayPropertyMutation(draft, row, 'undo', true);
      else if (row.type === 'UPDATE_ATTRIBUTE') draft.removeAttributeMutation(row.entityId, row.attributeName!);
      else if (row.type === 'DELETE_ENTITY') draft.restoreFromTombstone(row.entityId);
      else throw new Error('not undone here');
    })],
  ];
  const shared: typeof own = [
    ['class token', () => view.setAttribute(target, 'PredefinedType', r.of(['TRAPDOOR', 'USERDEFINED']))],
    ['record of a set', () => view.setPositionalAttribute(r.of(model.sets), 2, r.of(names))],
    ['name of a set', () => view.setAttribute(r.of(model.sets), 'Name', r.of(names))],
    ['slot of an element', () => view.setPositionalAttribute(target, 10, '.TRAPDOOR.')],
    ['retype', () => view.setEntityType(target, r.of(['IfcWall', 'IfcWindow']))],
    ['delete record', () => view.deleteEntity(r.of([target, ...model.rels, ...model.sets]))],
    ['deleted and restored', () => { view.deleteEntity(target); for (const id of view.getTombstones()) view.restoreFromTombstone(id); }],
    ['new relation', () => view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(9001), null, null, null, [`#${target}`], `#${r.of(model.sets)}`])],
    ['copy', () => view.setEntityAlias(view.createEntity('IFCDOOR', [guid(9002), null, 'Copy']).expressId, target)],
    ['map replaced', () => { const map = r.chance(0.5) ? 'onDemandPropertyMap' as const : 'onDemandQuantityMap' as const; store[map] = new Map([...store[map]!].filter(() => r.chance(0.7))); }],
  ];
  const [kind, run] = r.of(anywhere ? [...own, ...shared] : own);
  const revision = view.getMutationRevision();
  run();
  if (view.getMutationRevision() !== revision || kind === 'map replaced') made.set(kind, (made.get(kind) ?? 0) + 1);
}

test('the lists of a scan, in the same order, on random models after random edits (#15259)', async () => {
  const warnings = mock.method(console, 'warn', () => {});
  const SEEDS = 150, STEPS = 8;
  let counted = 0;
  try {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = randomOf(seed * 7919), model = randomModel(r), store = await parse(model.records), view = createModelMutationView(store, 'm');
      view.setExpressIdWatermark(10_000);
      const anywhere = seed % 3 === 0;
      for (let step = 0; step <= STEPS; step++) {
        if (step) try { edit(r, store, view, model, anywhere); } catch { /* swallow-ok: an edit the view refuses leaves it as it was */ }
        // Some edits are followed by the next one before the dialog opens.
        if (r.chance(0.25)) continue;
        // Some edits make a read fail, such as another class for the type of an element: then with the same error.
        const outcome = (run: typeof listsOf) => { try { return run(store, view); } catch (error) { return String(error); } };
        const expected = outcome(scanned), editedIds = view.getEditedEntityIds();
        let lists: ReturnType<typeof outcome> | undefined;
        const read = elementsRead(() => { lists = outcome(listsOf); });
        assert.deepEqual(lists, expected, `seed ${seed} step ${step}`);
        if (editedIds.size && [...read].every((id) => editedIds.has(id))) counted++;
      }
    }
  } finally { warnings.mock.restore(); }
  assert.ok(counted > SEEDS, `only ${counted} answers came without a scan`);
  assert.deepEqual([...made].filter(([, count]) => count >= 3).map(([kind]) => kind).sort(), ['class token', 'clear', 'copy', 'create set', 'created and taken back',
    'delete property', 'delete quantity', 'delete quantity set', 'delete record', 'delete set', 'delete set by GlobalId', 'deleted and restored', 'label', 'label taken back', 'map replaced',
    'move property', 'name of a set', 'new relation', 'record of a set', 'rename set', 'retype', 'set', 'set quantity', 'slot of an element', 'undo']);
});
