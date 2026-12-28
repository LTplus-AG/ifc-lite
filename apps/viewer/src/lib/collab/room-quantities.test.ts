/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a quantity measures survives a shared room (#14866), from a real file through a real document into the exported file. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { shownWarning } from '@/lib/export/shown-warning.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { ownerShare, joiner } from '@/test/collab-room-harness.js';
import { pickElementQuantities } from '@/components/viewer/tools/measure-modes/quantities.js';
import { siConverterFor } from '@/components/viewer/tools/measure-modes/quantity-source.js';
import { currentProjectUnitContext } from '@/lib/units/current-project-unit-context.js';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch.js';
import { model, parseOther, seed, viewerHost } from '@/test/agent-tools-fixture.js';
import { useViewerStore } from '@/store/index.js';
import type { CollabSeedModel } from './owner-seed.js';
import { mergedOmissions, roomMergeInput } from './room-merged-export.js';
import { createRoomSpatialContext } from './room-spatial-context.js';

const SET = 'Qto_WallBaseQuantities', UNKNOWN = '(type or unit not known)', SAME_NAME = '(the set or one of its names is there more than once)';
/** A millimetre file whose area unit cannot be read. `quantities`: the records of the wall's sets, by set name. */
const ifc = (sets: ReadonlyArray<readonly [name: string, quantities: readonly string[]]>, units = '#3,#4') => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((${units}));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCCONTEXTDEPENDENTUNIT(#5,.AREAUNIT.,'LOCAL AREA');
#5=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCCONTEXTDEPENDENTUNIT(#8,.LENGTHUNIT.,'ELL');
#8=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#9=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.25),#6);
#12=IFCCONVERSIONBASEDUNIT(#8,.LENGTHUNIT.,'SPAN',#11);
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);
${sets.map(([name, quantities], i) => `${quantities.map((record, j) => `#${100 * (i + 1) + j}=${record};`).join('\n')}
#${100 * (i + 1) + 90}=IFCELEMENTQUANTITY('00000000000000000001${i}0',$,'${name}',$,$,(${quantities.map((_, j) => `#${100 * (i + 1) + j}`).join(',')}));
#${100 * (i + 1) + 91}=IFCRELDEFINESBYPROPERTIES('00000000000000000001${i}1',$,$,$,(#10),#${100 * (i + 1) + 90});`).join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
const bytes = (text: string) => new TextEncoder().encode(text);
const parse = (text: string) => new IfcParser().parseColumnar(bytes(text).buffer as ArrayBuffer);
const wallOf = (store: IfcDataStore) => [...store.entities.expressId].find((id) => store.entities.getName(id) === 'W')!;

async function share(text: string, extra: Partial<CollabSeedModel> = {}, store?: IfcDataStore) {
  const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  const shared: CollabSeedModel = { modelId: 'a', name: 'a.ifc', store: store ?? await parse(text), isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4',
    ...(text ? { portableStepSource: bytes(text), portableStepSourceFormat: 'step' as const } : {}), ...extra };
  await ownerShare(doc, blobs, [shared], new Map([['a', collab.modelSlotRef('m0')]]));
  const wall = [...collab.entitiesMap(doc).keys()].find((path) => path.includes('0000000000000000000010'))!;
  return { doc, blobs, wall };
}
async function join({ doc, blobs }: { doc: ReturnType<typeof collab.createCollabDoc>; blobs: InstanceType<typeof collab.MemoryBlobStore> }): Promise<IfcDataStore> {
  const guest = joiner(doc, blobs, 'r');
  await guest.reconstructor.reconstruct();
  return [...guest.store.get().models.values()][0]!.ifcDataStore!;
}
/** What an older viewer does: it knows the number only. */
function oldWrite(doc: ReturnType<typeof collab.createCollabDoc>, wall: string, set: string, name: string, value: number): void {
  const sets = collab.entitiesMap(doc).get(wall)!.get('quantities') as { has(k: string): boolean; get(k: string): { set(k: string, v: number): void } };
  if (!sets.has(set)) collab.setQuantityValue(doc, wall, set, name, value);
  sets.get(set).set(name, value);
}
/** The wall's quantity records in the exported file, as text, so that no reader of ours can hide a wrong type or unit. */
async function exported(store: IfcDataStore, edit?: (view: MutablePropertyView, wall: number) => void, applyMutations = true) {
  const view = new MutablePropertyView(store.properties, 'a');
  view.setQuantityExtractor((id) => store.quantities.getForEntity(id));
  edit?.(view, wallOf(store));
  const { content, stats, shownWarnings } = await exportModelStep({ modelId: 'a', dataStore: store, mutationView: view, scheduleState: null,
    options: { schema: 'IFC4', applyMutations, includeGeometry: true } });
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
  const records = [...text.matchAll(/=(IFCQUANTITY[A-Z]+\('[^']*',\$,[^)]*\));/g)].map(([, record]) => record!.replace(/,\$\)$/, ')'));
  return { shownWarnings, records: records.sort(), warnings: stats.warnings.filter((each) => each.includes('quantity value')), view, text };
}

describe('quantities of a shared file', () => {
  it('have the type of the file, also where their name suggests another', async () => {
    const shared = await share(ifc([[SET, ["IFCQUANTITYTIME('Duration',$,$,12.,$)", "IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYVOLUME('Fill',$,$,2.,$)"]]]));
    // Only what the name would get wrong is noted.
    assert.deepEqual(collab.listDeclaredQuantities(shared.doc).map(({ name, declaration }) => [name, declaration]),
      [['Duration', { type: 'IfcQuantityTime' }], ['Fill', { type: 'IfcQuantityVolume' }]]);
    const store = await join(shared), wall = wallOf(store);
    assert.deepEqual(store.quantities.getForEntity(wall)[0]!.quantities.map(({ name, type }) => [name, type]),
      [['Duration', QuantityType.Time], ['Length', QuantityType.Length], ['Fill', QuantityType.Volume]]);
    assert.deepEqual([...store.quantities.quantityType], [QuantityType.Time, QuantityType.Length, QuantityType.Volume]);
  });

  it('are shown and measured in a unit of their own, or as unknown', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,#7,2.,$)", "IFCQUANTITYAREA('NetArea',$,#9,5.,$)"]]])));
    const sets = store.quantities.getForEntity(wallOf(store)), toSi = siConverterFor(currentProjectUnitContext(store, null).value!);
    assert.deepEqual(sets[0]!.quantities, [
      { name: 'Length', value: 2, type: QuantityType.Length, explicitUnitUnresolved: true },
      { name: 'NetArea', value: 5, type: QuantityType.Area, explicitUnit: 'm²', explicitUnitSiScale: 1 },
    ]);
    const { picked, unreadable } = pickElementQuantities(sets, toSi);
    assert.deepEqual([picked.map(({ quantityType, value }) => [quantityType, value]), unreadable], [[[QuantityType.Area, 5]], 1]);
  });

  it('keep that when a joiner shares the model again', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYTIME('Duration',$,$,12.,$)", "IFCQUANTITYLENGTH('Length',$,#7,2.,$)"]]])));
    const again = await join(await share('', { isIfcx: true, schemaVersion: 'IFC5', spatialContext: createRoomSpatialContext(store) }, store));
    assert.deepEqual(again.quantities.getForEntity(wallOf(again)), store.quantities.getForEntity(wallOf(store)));
  });
});

describe('the file a joiner exports', () => {
  const FILE = ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYTIME('Duration',$,$,12.,$)"]]]);

  it('has an edited quantity with its type and in the unit of the file', async () => {
    const store = await join(await share(FILE));
    const { records, warnings } = await exported(store, (view, wall) => {
      view.setQuantity(wall, SET, 'Duration', 15, QuantityType.Time);
      view.setQuantity(wall, SET, 'Height', 2.5, QuantityType.Length, 'm');
      view.setQuantity(wall, SET, 'Width', 200, QuantityType.Length);
    });
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Height',$,$,2500.)", "IFCQUANTITYLENGTH('Length',$,$,3000.)",
      "IFCQUANTITYLENGTH('Width',$,$,200.)", "IFCQUANTITYTIME('Duration',$,$,15.)"]);
    assert.deepEqual(warnings, []);
  });

  it('leaves as it was, and names, what an older viewer added or changed without saying what it measures', async () => {
    const shared = await share(FILE);
    oldWrite(shared.doc, shared.wall, 'Qto_Custom', 'Duration', 12);
    oldWrite(shared.doc, shared.wall, SET, 'Duration', 13);
    oldWrite(shared.doc, shared.wall, SET, 'Length', 3500);
    const { records, warnings } = await exported(await join(shared));
    // Nothing was noted for the length, as its name says it right: the number is in the unit of the file.
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Length',$,$,3500.)", "IFCQUANTITYTIME('Duration',$,$,12.)"]);
    assert.deepEqual(warnings, [`2 quantity value(s) of the shared model not written: #10 ${SET}.Duration ${UNKNOWN}, #10 Qto_Custom.Duration ${UNKNOWN}`]);
  });

  it('goes by what was noted for the numbers it writes, not by the notes of the last rebuild (#14949)', async () => {
    const shared = await share(FILE), store = await join(shared);
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Length', 3.5, { type: 'IfcQuantityLength', unit: { symbol: 'm', siScale: 1 } });
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Height', 2500, { type: 'IfcQuantityLength' });
    oldWrite(shared.doc, shared.wall, SET, 'Duration', 13);
    const { records, warnings } = await exported(store);
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Height',$,$,2500.)", "IFCQUANTITYLENGTH('Length',$,$,3500.)", "IFCQUANTITYTIME('Duration',$,$,12.)"]);
    assert.deepEqual(warnings, [`1 quantity value(s) of the shared model not written: #10 ${SET}.Duration ${UNKNOWN}`]);
  });

  it('has a changed type or unit also when the number is the same', async () => {
    const shared = await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYTIME('Duration',$,$,12.,$)", "IFCQUANTITYLENGTH('Height',$,#6,3.,$)",
      "IFCQUANTITYLENGTH('Depth',$,#7,2.,$)", "IFCQUANTITYAREA('NetArea',$,#9,5.,$)"]]])), store = await join(shared);
    const declare = (name: string, value: number, declaration: collab.QuantityDeclaration) => collab.setQuantityValue(shared.doc, shared.wall, SET, name, value, declaration);
    declare('Length', 3000, { type: 'IfcQuantityLength', unit: { symbol: 'm', siScale: 1 } });
    declare('Duration', 12, { type: 'IfcQuantityCount' });
    declare('Height', 3000, { type: 'IfcQuantityLength', unit: { symbol: 'mm', siScale: 0.001 } });
    declare('NetArea', 5, { type: 'IfcQuantityArea', unit: { symbol: 'cm²', siScale: 0.0001 } });
    const { text, records, warnings } = await exported(store);
    // The height is the same length as before, so the file keeps its record. The unit of the depth was never known.
    const area = /'NetArea',\$,#(\d+),5\./.exec(text)?.[1];
    assert.match(text, new RegExp(`#${area}=IFCSIUNIT\\(\\*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.\\);`));
    assert.deepEqual(records, [`IFCQUANTITYAREA('NetArea',$,#${area},5.)`, "IFCQUANTITYCOUNT('Duration',$,$,12.)", "IFCQUANTITYLENGTH('Depth',$,#7,2.)",
      "IFCQUANTITYLENGTH('Height',$,#6,3.)", "IFCQUANTITYLENGTH('Length',$,$,3000000.)"]);
    assert.deepEqual(warnings, []);
  });

  it('is named when the room no longer knows what an equal number measures', async () => {
    const shared = await share(FILE), store = await join(shared);
    assert.deepEqual((await exported(store)).warnings, [], 'nothing was changed');
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Length', 3000, { type: null });
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Duration', 13, { type: 'IfcQuantityCount' });
    oldWrite(shared.doc, shared.wall, SET, 'Duration', 12);
    const { records, warnings } = await exported(store);
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Length',$,$,3000.)", "IFCQUANTITYTIME('Duration',$,$,12.)"]);
    assert.deepEqual(warnings, [`2 quantity value(s) of the shared model not written: #10 ${SET}.Length ${UNKNOWN}, #10 ${SET}.Duration ${UNKNOWN}`]);
  });

  it('has a number in the unit of the file when this person took its own unit away', async () => {
    const shared = await share(FILE);
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Length', 3.5, { type: 'IfcQuantityLength', unit: { symbol: 'm', siScale: 1 } });
    const store = await join(shared), lengthAfter = async (unit: null | undefined) =>
      (await exported(store, (view, wall) => { view.setQuantity(wall, SET, 'Length', 2, QuantityType.Length, unit); })).records[0];
    assert.equal(await lengthAfter(null), "IFCQUANTITYLENGTH('Length',$,$,2.)");
    assert.equal(await lengthAfter(undefined), "IFCQUANTITYLENGTH('Length',$,$,2000.)", 'the unit stays when only the number is changed');
  });

  it('does not name a quantity as missing that this person has since put right or removed', async () => {
    const shared = await share(ifc([[SET, ["IFCQUANTITYTIME('Duration',$,$,12.,$)", "IFCQUANTITYLENGTH('Length',$,$,3000.,$)"]], ['Q', ["IFCQUANTITYLENGTH('Depth',$,#7,2.,$)", "IFCQUANTITYLENGTH('Width',$,$,7.,$)"]]]));
    oldWrite(shared.doc, shared.wall, SET, 'Duration', 13);
    oldWrite(shared.doc, shared.wall, 'Qto_Custom', 'Duration', 12);
    collab.deleteQuantityValue(shared.doc, shared.wall, 'Q', 'Depth');
    const store = await join(shared);
    const named = (...each: string[]) => [`${each.length} quantity value(s) of the shared model not written: ${each.join(', ')}`];
    const duration = `#10 ${SET}.Duration ${UNKNOWN}`, custom = `#10 Qto_Custom.Duration ${UNKNOWN}`, depth = '#10 Q.Depth (not in the room, kept as in the file)';
    assert.deepEqual((await exported(store)).warnings, named(duration, depth, custom));
    const corrected = await exported(store, (view, wall) => { view.setQuantity(wall, SET, 'Duration', 13, QuantityType.Time); });
    assert.ok(corrected.records.includes("IFCQUANTITYTIME('Duration',$,$,13.)"));
    assert.deepEqual(corrected.warnings, named(depth, custom));
    const retyped = await exported(store, (view, wall) => { view.setQuantity(wall, 'Qto_Custom', 'Duration', 12, QuantityType.Time); });
    assert.ok(retyped.records.filter((each) => each === "IFCQUANTITYTIME('Duration',$,$,12.)").length === 2);
    assert.deepEqual(retyped.warnings, named(duration, depth));
    const removed = await exported(store, (view, wall) => { view.deleteQuantity(wall, SET, 'Duration'); view.deleteQuantitySet(wall, 'Qto_Custom'); view.deleteQuantitySet(wall, 'Q'); });
    assert.deepEqual([removed.records, removed.warnings], [["IFCQUANTITYLENGTH('Length',$,$,3000.)"], []]);
  });

  it('states the unit of an area, and never works one out, when the area unit cannot be read', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYAREA('NetArea',$,$,5.,$)", "IFCQUANTITYLENGTH('Length',$,$,3000.,$)"]]])));
    const added = await exported(store, (view, wall) => {
      view.setQuantity(wall, SET, 'GrossArea', 2, QuantityType.Area, 'm2');
      view.setQuantity(wall, SET, 'PlainArea', 2, QuantityType.Area);
    });
    // The one from the file stays as it is: its number was not touched.
    assert.deepEqual(added.records, ["IFCQUANTITYAREA('GrossArea',$,#9,2.)", "IFCQUANTITYAREA('NetArea',$,$,5.)", "IFCQUANTITYLENGTH('Length',$,$,3000.)"]);
    assert.deepEqual(added.warnings, [`1 quantity value(s) of the shared model not written: #10 ${SET}.PlainArea ${UNKNOWN}`]);
  });

  it('has every unit name an edit may use, not only those of the unit menu', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)"]]], '#3,#9')));
    const { records, warnings } = await exported(store, (view, wall) => {
      view.setQuantity(wall, SET, 'Length', 3.5, QuantityType.Length, 'METRE');
      view.setQuantity(wall, SET, 'Width', 20, QuantityType.Length, 'MILLIMETRE');
      view.setQuantity(wall, SET, 'Depth', 2, QuantityType.Length, 'yd');
      view.setQuantity(wall, SET, 'NetArea', 200, QuantityType.Area, 'dm2');
      view.setQuantity(wall, SET, 'Reach', 2, QuantityType.Length, 'SPAN');
      view.setQuantity(wall, SET, 'Height', 2, QuantityType.Length, 'cubit');
    });
    assert.deepEqual(records, ["IFCQUANTITYAREA('NetArea',$,$,2.)", "IFCQUANTITYLENGTH('Depth',$,$,1828.8)", "IFCQUANTITYLENGTH('Length',$,$,3500.)",
      "IFCQUANTITYLENGTH('Reach',$,$,500.)", "IFCQUANTITYLENGTH('Width',$,$,20.)"]);
    assert.deepEqual(warnings, [`1 quantity value(s) of the shared model not written: #10 ${SET}.Height ${UNKNOWN}`]);
  });

  it('states the unit with the quantity when the file has none of its kind', async () => {
    const shared = await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYTIME('Duration',$,$,12.,$)"]]], '#3'));
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Pause', 5, { type: 'IfcQuantityTime', unit: { symbol: 'min', siScale: 60 } });
    // A name that says another size than the room does would be read as that other size.
    collab.setQuantityValue(shared.doc, shared.wall, SET, 'Odd', 5, { type: 'IfcQuantityTime', unit: { symbol: 'h', siScale: 60 } });
    const { text, records, warnings } = await exported(await join(shared), (view, wall) => {
      view.setQuantity(wall, SET, 'Duration', 2, QuantityType.Time, 'h');
      view.setQuantity(wall, SET, 'NetVolume', 3, QuantityType.Volume, 'dm³');
    });
    const unitOf = (name: string) => {
      const [, id, value] = new RegExp(`\\('${name}',\\$,#(\\d+),([\\d.]+)`).exec(text) ?? [];
      return [value, new RegExp(`^#${id}=(.*);`, 'm').exec(text)?.[1]?.replace(/#\d+/g, '#')];
    };
    assert.deepEqual(['Duration', 'Pause', 'NetVolume'].map(unitOf), [['2.', "IFCCONVERSIONBASEDUNIT(#,.TIMEUNIT.,'HOUR',#)"],
      ['5.', "IFCCONVERSIONBASEDUNIT(#,.TIMEUNIT.,'MIN',#)"], ['3.', 'IFCSIUNIT(*,.VOLUMEUNIT.,.DECI.,.CUBIC_METRE.)']]);
    assert.equal(records.length, 4, records.join());
    assert.deepEqual(warnings, [`1 quantity value(s) of the shared model not written: #10 ${SET}.Odd ${UNKNOWN}`]);
  });

  it('leaves the others of an edited set in their own units, also in one it cannot read', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYLENGTH('Height',$,#6,3.,$)",
      "IFCQUANTITYLENGTH('Depth',$,#7,2.,$)", "IFCQUANTITYAREA('NetArea',$,#9,5.,$)"]]])));
    assert.deepEqual((await exported(store)).records, ["IFCQUANTITYAREA('NetArea',$,#9,5.)", "IFCQUANTITYLENGTH('Depth',$,#7,2.)",
      "IFCQUANTITYLENGTH('Height',$,#6,3.)", "IFCQUANTITYLENGTH('Length',$,$,3000.)"], 'nothing was edited');
    const { records, warnings } = await exported(store, (view, wall) => { view.setQuantity(wall, SET, 'Length', 3500, QuantityType.Length); });
    assert.deepEqual(records, ["IFCQUANTITYAREA('NetArea',$,#9,5.)", "IFCQUANTITYLENGTH('Depth',$,#7,2.)", "IFCQUANTITYLENGTH('Height',$,#6,3.)", "IFCQUANTITYLENGTH('Length',$,$,3500.)"]);
    assert.deepEqual(warnings, []);
  });

  it('keeps and names a quantity that is gone from the room but may never have been given to it', async () => {
    const shared = await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYLENGTH('Depth',$,#7,2.,$)"]]]));
    for (const name of ['Depth', 'Length']) collab.deleteQuantityValue(shared.doc, shared.wall, SET, name);
    const { records, warnings } = await exported(await join(shared));
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Depth',$,#7,2.)"]);
    assert.deepEqual(warnings, [`1 quantity value(s) of the shared model not written: #10 ${SET}.Depth (not in the room, kept as in the file)`]);
  });

  it('changes neither of two sets with the same name, and says so', async () => {
    const two = ifc([['Q', ["IFCQUANTITYLENGTH('Length',$,$,1000.,$)", "IFCQUANTITYLENGTH('Width',$,$,7.,$)"]], ['Q', ["IFCQUANTITYLENGTH('Length',$,$,2000.,$)"]]]);
    const file = ["IFCQUANTITYLENGTH('Length',$,$,1000.)", "IFCQUANTITYLENGTH('Length',$,$,2000.)", "IFCQUANTITYLENGTH('Width',$,$,7.)"];
    const shared = await share(two), store = await join(shared);
    assert.deepEqual(await exported(store).then(({ records, warnings }) => [records, warnings]), [file, []]);
    const edited = await exported(store, (view, wall) => { view.setQuantity(wall, 'Q', 'Length', 1500, QuantityType.Length); });
    const warning = [`1 quantity value(s) of the shared model not written: #10 Q.Length ${SAME_NAME}`];
    assert.deepEqual([edited.records, edited.warnings], [file, warning]);
    // Nor does it lose both when the set is removed, here or in the room.
    const gone = [`2 quantity value(s) of the shared model not written: #10 Q.Length ${SAME_NAME}, #10 Q.Width ${SAME_NAME}`];
    const removed = await exported(store, (view, wall) => { view.deleteQuantitySet(wall, 'Q'); });
    assert.deepEqual([removed.records, removed.warnings], [file, gone]);
    const without = await share(two);
    for (const name of ['Length', 'Width']) collab.deleteQuantityValue(without.doc, without.wall, 'Q', name);
    const left = await exported(await join(without));
    assert.deepEqual([left.records, left.warnings], [file, gone]);
    oldWrite(shared.doc, shared.wall, 'Q', 'Length', 1500);
    const changed = await exported(await join(shared));
    assert.deepEqual([changed.records, changed.warnings], [file, warning]);
  });

  it('has no quantity this person removed, nor a set', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYLENGTH('Length',$,$,3000.,$)", "IFCQUANTITYLENGTH('Height',$,#6,3.,$)"]], ['Q', ["IFCQUANTITYLENGTH('Width',$,$,7.,$)"]]])));
    const { records, warnings } = await exported(store, (view, wall) => { view.deleteQuantity(wall, SET, 'Length'); view.deleteQuantitySet(wall, 'Q'); });
    assert.deepEqual([records, warnings], [["IFCQUANTITYLENGTH('Height',$,#6,3.)"], []]);
  });

  it('has no edit that was undone', async () => {
    const store = await join(await share(FILE)), wall = wallOf(store), view = new MutablePropertyView(store.properties, 'a');
    view.setQuantityExtractor((id) => store.quantities.getForEntity(id));
    const before = useViewerStore.getState();
    try {
      useViewerStore.setState({ models: new Map([['a', { ...model('a', store), schemaVersion: 'IFC4' }]]), activeModelId: 'a', mutationViews: new Map([['a', view]]), editEnabled: true });
      const { setQuantity, undo } = useViewerStore.getState();
      assert.ok(setQuantity('a', wall, SET, 'Length', 3500, QuantityType.Length));
      assert.ok(setQuantity('a', wall, SET, 'Height', 2.5, QuantityType.Length, 'm'));
      undo('a'); undo('a');
      const { content, stats } = await exportModelStep({ modelId: 'a', dataStore: store, mutationView: view, scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } });
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
      assert.match(text, /IFCQUANTITYLENGTH\('Length',\$,\$,3000\./);
      assert.doesNotMatch(text, /'Height'/);
      assert.deepEqual(stats.warnings.filter((each) => each.includes('quantity value')), []);
    } finally { useViewerStore.setState(before, true); }
  });

  it('changes nothing in a set that has a name twice, and says so', async () => {
    const store = await join(await share(ifc([['Q', ["IFCQUANTITYLENGTH('Length',$,#6,1.,$)", "IFCQUANTITYLENGTH('Length',$,$,2000.,$)", "IFCQUANTITYLENGTH('Width',$,$,7.,$)"]]])));
    const { records, warnings } = await exported(store, (view, wall) => { view.setQuantity(wall, 'Q', 'Width', 8, QuantityType.Length); });
    assert.deepEqual(records, ["IFCQUANTITYLENGTH('Length',$,#6,1.)", "IFCQUANTITYLENGTH('Length',$,$,2000.)", "IFCQUANTITYLENGTH('Width',$,$,7.)"]);
    assert.deepEqual(warnings, [`1 quantity value(s) of the shared model not written: #10 Q.Width ${SAME_NAME}`]);
    const removed = await exported(store, (view, wall) => { view.deleteQuantitySet(wall, 'Q'); });
    assert.deepEqual([removed.records, removed.warnings], [records, [`2 quantity value(s) of the shared model not written: #10 Q.Length ${SAME_NAME}, #10 Q.Width ${SAME_NAME}`]]);
  });

  it('keeps the unit of a count when another of its set is edited', async () => {
    const store = await join(await share(ifc([[SET, ["IFCQUANTITYCOUNT('Pieces',$,#6,4.,$)", "IFCQUANTITYLENGTH('Length',$,$,3000.,$)"]]])));
    const { records, warnings } = await exported(store, (view, wall) => { view.setQuantity(wall, SET, 'Length', 3500, QuantityType.Length); });
    assert.deepEqual(records, ["IFCQUANTITYCOUNT('Pieces',$,#6,4.)", "IFCQUANTITYLENGTH('Length',$,$,3500.)"]);
    assert.deepEqual(warnings, []);
  });

  it('#14777 translates a missing quantity reason separately from its name', async () => {
    const shared = await share(FILE);
    oldWrite(shared.doc, shared.wall, 'Qto_Custom', 'Odd (kept)', 12);
    const { shownWarnings } = await exported(await join(shared));
    const tag = 'de';
    registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
    try {
      setLocale(tag);
      const text = shownWarnings.map(line => shownWarning(line)).join(' ');
      assert.match(text, /unbekanntem Typ.*#10 Qto_Custom.Odd \(kept\)/);
      assert.doesNotMatch(text, /shared model|not known/);
    } finally {
      setLocale('en');
    }
  });

  it('names every one of many, and none when the edits are not applied', async () => {
    const shared = await share(FILE);
    for (let i = 0; i < 12; i++) oldWrite(shared.doc, shared.wall, 'Qto_Custom', `Odd${i}`, i);
    const store = await join(shared), all = Array.from({ length: 12 }, (_, i) => `#10 Qto_Custom.Odd${i} ${UNKNOWN}`).join(', ');
    assert.deepEqual((await exported(store)).warnings, [`12 quantity value(s) of the shared model not written: ${all}`]);
    assert.deepEqual((await exported(store, undefined, false)).warnings, []);
    for (const applyMutations of [true, false]) {
      const { portable } = roomMergeInput({ id: 'a', name: 'a', store, applyMutations });
      assert.deepEqual(mergedOmissions(new Map([['a', portable!]])), applyMutations ? [`12 quantity value(s) of the shared model not written: ${all}`] : []);
    }
  });

  it('names them in a merged export by the assistant too', async () => {
    const shared = await share(FILE);
    oldWrite(shared.doc, shared.wall, 'Qto_Custom', 'Duration', 12);
    seed([model('A', await join(shared)), model('B', await parseOther())]);
    const run = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', { operation_id: 'exports.mergedStep', input: {
      schema: 'IFC4', include_geometry: true, apply_mutations: true, visible_only: false, section_mode: 'trim', model_ids: ['A', 'B'], unit_reconciliation: 'assume-shared',
    } }, { canEdit: () => true });
    assert.equal(run.isError, false, run.text);
    const { diagnostics_json } = (run.structured as { result: { diagnostics_json: string } }).result;
    assert.deepEqual(JSON.parse(diagnostics_json).omitted_quantities, [`1 quantity value(s) of the shared model not written: #10 Qto_Custom.Duration ${UNKNOWN}`]);
    assert.equal(JSON.parse(diagnostics_json).schedule_refused, null, 'stated beside them, here with no schedule');
  });
});
