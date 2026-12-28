/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A joiner sees the file's own units (#14923): from a real share, through a real document, to the rebuilt model. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, declaredProjectUnits, extractLengthUnitScale, extractProjectUnits, extractQuantitiesOnDemand, quantitySiScale, readCurrentProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import type { CollabSeedModel } from './owner-seed.js';
import { createRoomSpatialContext } from './room-spatial-context.js';
import { roomStepExportSource } from './room-step-export.js';
import { applyRoomUnits } from './room-units.js';
import { ownerShare, joiner } from '@/test/collab-room-harness.js';
import { currentProjectUnitContext } from '@/lib/units/current-project-unit-context.js';
import { resolveQuantityDisplay } from '@/lib/units/display.js';
import { buildExportModel } from '@/lib/lists/export/model.js';
import { pickElementQuantities } from '@/components/viewer/tools/measure-modes/quantities.js';
import { siConverterFor } from '@/components/viewer/tools/measure-modes/quantity-source.js';
import { resolveListColumnUnits } from '@/lib/units/list-column-units.js';

const MM = '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);';
const FEET = `#3=IFCCONVERSIONBASEDUNIT(#5,.LENGTHUNIT.,'FOOT',#6);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#4);`;

const ifc = (unit: string, length = '3000.', more = '') => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
${unit}
#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,$);
#11=IFCQUANTITYLENGTH('Length',$,$,${length},$);
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('0000000000000000000013',$,$,$,(#10),#12);
${more}
ENDSEC;
END-ISO-10303-21;
`;

const LOCAL_AREA = `#21=IFCCONTEXTDEPENDENTUNIT(#22,.AREAUNIT.,'LOCAL AREA');
#22=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);`;
/** Quantities with a unit of their own: 3 m in a millimetre file, 2 in a unit that cannot be read, and a plain 200 mm. */
const OWN = ifc(MM, '200.', `#14=IFCQUANTITYLENGTH('Height',$,#31,3.,$);
#15=IFCQUANTITYLENGTH('Depth',$,#32,2.,$);
#16=IFCELEMENTQUANTITY('0000000000000000000016',$,'Qto_Odd',$,$,(#17));
#17=IFCQUANTITYLENGTH('Depth',$,#32,2.,$);
#18=IFCRELDEFINESBYPROPERTIES('0000000000000000000018',$,$,$,(#10),#16);
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#32=IFCCONTEXTDEPENDENTUNIT(#33,.LENGTHUNIT.,'ELL');
#33=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);`).replace("$,$,(#11));", "$,$,(#11,#14,#15));");

const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const seed = (modelId: string, store: IfcDataStore, extra: Partial<CollabSeedModel> = {}): CollabSeedModel =>
  ({ modelId, name: `${modelId}.ifc`, store, isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4', ...extra });

async function room(...models: CollabSeedModel[]) {
  const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, models, new Map(models.map((model, i) => [model.modelId, collab.modelSlotRef(`m${i}`)])));
  return { doc, blobs };
}

async function join({ doc, blobs }: Awaited<ReturnType<typeof room>>) {
  const guest = joiner(doc, blobs, 'r');
  await guest.reconstructor.reconstruct();
  return [...guest.store.get().models.values()].map((model) => model.ifcDataStore!);
}

/** The wall's length as the property panel shows it. */
function shown(store: IfcDataStore, overrides: Record<string, string> = {}) {
  const wall = [...store.entities.expressId].find((id) => store.quantities.getForEntity(id).length > 0)!;
  const quantity = store.quantities.getForEntity(wall)[0]!.quantities[0]!, { value } = quantity;
  const display = resolveQuantityDisplay(value, quantity.type, currentProjectUnitContext(store, null).value!, overrides, quantity);
  return `${display.converted ?? value} ${display.unit}`;
}

/** Take a field out of a slot's record, as a version that did not have it would have left it. */
function without(doc: ReturnType<typeof collab.createCollabDoc>, slotId: string, field: string) {
  const models = collab.modelsMap(doc);
  const { [field]: _gone, ...rest } = models.get(slotId) as unknown as Record<string, unknown>;
  models.set(slotId, rest as never);
}
const put = (doc: ReturnType<typeof collab.createCollabDoc>, units: unknown) => {
  const models = collab.modelsMap(doc);
  models.set('m0', { ...(models.get('m0') as object), units } as never);
};

describe('the units of a shared file', () => {
  it('shows 3000 mm to a joiner as 3000 mm', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    assert.equal(shown(store!), '3000 mm');
    const units = extractProjectUnits(store!.source, store!.entityIndex);
    assert.equal(quantitySiScale({ name: 'Length', value: 3000, type: QuantityType.Length }, units), 0.001);
  });

  it('keeps an unreadable SI prefix out of a joiner’s totals while preserving a known area (#15057)', async () => {
    const step = ifc(MM.replace('.MILLI.', '.BANANA.'), '3000.', '#21=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);')
      .replace('((#3))', '((#3,#21))');
    const [store] = await join(await room(seed('a', await parse(step))));
    assert.equal(shown(store!, { LENGTHUNIT: 'mm' }), '3000 null');
    const units = extractProjectUnits(store!.source, store!.entityIndex);
    const convert = siConverterFor(units);
    assert.ok(Number.isNaN(convert({ name: 'Length', value: 3000, type: QuantityType.Length })));
    assert.equal(convert({ name: 'Area', value: 12, type: QuantityType.Area }), 12);
  });

  it('keeps a conversion unit: ten feet are ten feet', async () => {
    const owner = await parse(ifc(FEET, '10.'));
    const [store] = await join(await room(seed('a', owner)));
    const { unit } = resolveQuantityDisplay(10, QuantityType.Length, extractProjectUnits(owner.source, owner.entityIndex), {});
    assert.equal(shown(store!), `10 ${unit}`);
    assert.notEqual(shown(store!), '10 m');
    assert.equal(extractProjectUnits(store!.source, store!.entityIndex).resolvedForUnitType('LENGTHUNIT')?.siScale, 0.3048);
  });

  it('keeps each model of a room in its own units', async () => {
    const stores = await join(await room(seed('a', await parse(ifc(MM))), seed('b', await parse(ifc(FEET, '10.')))));
    assert.deepEqual(stores.map((store) => extractProjectUnits(store.source, store.entityIndex)
      .resolvedForUnitType('LENGTHUNIT')?.siScale), [0.001, 0.3048]);
  });

  it("knows a feet file's area unit as its owner does, with and without the file in the room", async () => {
    const text = ifc(FEET, '10.', `#21=IFCCONVERSIONBASEDUNIT(#23,.AREAUNIT.,'SQUARE FOOT',#24);
#22=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#23=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#24=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#22);`).replace('((#3))', '((#3,#21))');
    const owner = await parse(text), area = (store: IfcDataStore) => extractProjectUnits(store.source, store.entityIndex).resolvedForUnitType('AREAUNIT');
    assert.equal(area(owner)?.siScale, 0.09290304);
    for (const file of [{}, { portableStepSource: new TextEncoder().encode(text), portableStepSourceFormat: 'step' as const }]) {
      assert.deepEqual(area((await join(await room(seed('a', owner, file))))[0]!), area(owner));
    }
  });

  it('writes lengths in the unit of the file, with and without the file in the room, and in an older room that holds it (#14943)', async () => {
    const text = ifc(FEET, '10.'), file = { portableStepSource: new TextEncoder().encode(text), portableStepSourceFormat: 'step' as const };
    const plain = await room(seed('a', await parse(text))), held = await room(seed('a', await parse(text), file)), older = await room(seed('a', await parse(text), file));
    const unplaced = await room(seed('a', await parse(text))); // nothing but the unit itself says that it is in feet
    without(unplaced.doc, 'm0', 'spatialContext');
    for (const field of ['units', 'spatialContext']) without(older.doc, 'm0', field);
    for (const shared of [plain, held, older, unplaced]) {
      const [store] = await join(shared);
      assert.equal(extractLengthUnitScale(store!.source, store!.entityIndex), 0.3048);
      assert.equal(store!.lengthUnitScale, 0.3048);
    }
  });

  it('shows no unit for a kind the file does not declare', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    assert.equal(resolveQuantityDisplay(80, QuantityType.Weight, currentProjectUnitContext(store!, null).value!, {}).unit, null);
  });

  it('reads a file without any unit in metres, as its owner does, and not as one with a unit that cannot be read', async () => {
    const none = await parse(ifc('', '3.').replace('$,#2);', '$,$);').replace('#2=IFCUNITASSIGNMENT((#3));', ''));
    const shared = await room(seed('a', none));
    assert.deepEqual(extractProjectUnits(none.source, none.entityIndex).unitForType('LENGTHUNIT', 'm'), { symbol: 'm', siScale: 1 });
    assert.equal(shown((await join(shared))[0]!), '3 m');
    const unreadable = await room(seed('a', await parse(ifc("#3=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'ELL',$);", '3.'))));
    assert.deepEqual(collab.getModelSlot(unreadable.doc, 'm0')?.units, {});
    assert.equal(shown((await join(unreadable))[0]!), '3 null');
  });

  it('does not take a unit assignment that is broken for one that is missing', async () => {
    const units = async (text: string) => collab.getModelSlot((await room(seed('a', await parse(text)))).doc, 'm0')?.units;
    const good = ifc(MM), mm = { symbol: 'mm', siScale: 0.001 };
    assert.deepEqual(await units(good.replace('$,#2);', '$,$);')), { LENGTHUNIT: { symbol: 'm', siScale: 1 } });
    for (const [what, text] of Object.entries({
      'no such record': good.replace('$,#2);', '$,#999);'),
      'not an assignment': good.replace('$,#2);', '$,#10);'),
      'only units that do not exist': good.replace('((#3))', '((#998,#999))'),
      'no unit at all': good.replace('((#3))', '($)'),
      'money only': good.replace(MM, "#3=IFCMONETARYUNIT('CHF');"),
    })) assert.deepEqual(await units(text), {}, what);
    // One of two is missing, and nobody can say of which kind it was: no kind counts as not declared.
    const partly = await units(good.replace('((#3))', '((#3,#999))'));
    assert.deepEqual([partly?.LENGTHUNIT, partly?.AREAUNIT, partly?.VOLUMEUNIT], [mm, null, null]);
  });

  it('says of a unit that it cannot be read, also when a joiner shares the model again', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM, '3000.', LOCAL_AREA).replace('((#3))', '((#3,#21))')))));
    const units = extractProjectUnits(store!.source, store!.entityIndex);
    assert.deepEqual([units.isUnreadable('AREAUNIT'), units.isUnreadable('VOLUMEUNIT'), units.isUnreadable('LENGTHUNIT')], [true, false, false]);
    const again = await room(seed('b', store!, { isIfcx: true, schemaVersion: 'IFC5', spatialContext: createRoomSpatialContext(store!) }));
    assert.deepEqual(collab.getModelSlot(again.doc, 'm0')?.units, { LENGTHUNIT: { symbol: 'mm', siScale: 0.001 }, AREAUNIT: null });
  });

  it('states none when the projects of one file differ, and theirs when they agree', async () => {
    const second = (prefix: string) => `#21=IFCPROJECT('0000000000000000000021',$,'Q',$,$,$,$,$,#22);
#22=IFCUNITASSIGNMENT((#23));
#23=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);`;
    const differing = await room(seed('a', await parse(ifc(MM, '3000.', second('$')))));
    assert.deepEqual(collab.getModelSlot(differing.doc, 'm0')?.units, {});
    assert.equal(shown((await join(differing))[0]!), '3000 null');
    assert.equal(shown((await join(await room(seed('a', await parse(ifc(MM, '3000.', second('.MILLI.')))))))[0]!), '3000 mm');
  });

  it('shows the number without a unit in an old room, whatever unit is chosen for display', async () => {
    const old = await room(seed('a', await parse(ifc(MM))));
    without(old.doc, 'm0', 'units');
    const [store] = await join(old);
    assert.equal(shown(store!), '3000 null');
    assert.equal(shown(store!, { LENGTHUNIT: 'cm' }), '3000 null');
    // Shared again by someone who does not know the unit either, they are still not metres.
    const again = await room(seed('b', store!, { isIfcx: true, schemaVersion: 'IFC5', spatialContext: createRoomSpatialContext(store!) }));
    assert.deepEqual(collab.getModelSlot(again.doc, 'm0')?.units, {});
    assert.equal(shown((await join(again))[0]!), '3000 null');
  });

  it('reads them from the file itself where an old room holds it', async () => {
    const text = ifc(MM);
    const old = await room(seed('a', await parse(text), { portableStepSource: new TextEncoder().encode(text), portableStepSourceFormat: 'step' }));
    without(old.doc, 'm0', 'units');
    assert.equal(shown((await join(old))[0]!), '3000 mm');
  });

  it('does not use what another participant wrote wrongly, and keeps the rest', async () => {
    const shared = await room(seed('a', await parse(ifc(MM))));
    put(shared.doc, {
      LENGTHUNIT: { symbol: 'mm', siScale: 0.001 }, AREAUNIT: { symbol: 'm²', siScale: 0 }, VOLUMEUNIT: { symbol: 'm³', siScale: Infinity },
      MASSUNIT: { symbol: 'k'.repeat(65), siScale: 1 }, TIMEUNIT: { symbol: 's' }, 'no type': { symbol: 'x', siScale: 1 }, FORCEUNIT: null,
      THERMODYNAMICTEMPERATUREUNIT: { symbol: '°F', siScale: 0.5, siOffset: 'much' }, NOSUCHUNIT: { symbol: 'q', siScale: 2 },
    });
    // A kind that is named but not usable is unreadable, which is not the same as one the file does not declare.
    assert.deepEqual(collab.getModelSlot(shared.doc, 'm0')!.units, {
      LENGTHUNIT: { symbol: 'mm', siScale: 0.001 }, AREAUNIT: null, VOLUMEUNIT: null, MASSUNIT: null, TIMEUNIT: null, FORCEUNIT: null,
      THERMODYNAMICTEMPERATUREUNIT: null, NOSUCHUNIT: { symbol: 'q', siScale: 2 },
    });
    const [store] = await join(shared);
    assert.equal(shown(store!), '3000 mm');
    assert.equal(extractProjectUnits(store!.source, store!.entityIndex).resolvedForUnitType('NOSUCHUNIT'), undefined);
    for (const broken of ['mm', 7, null, []]) {
      put(shared.doc, broken);
      assert.equal(shown((await join(shared))[0]!), '3000 null');
    }
  });

  it('survives an older version writing the same record', async () => {
    const shared = await room(seed('a', await parse(ifc(MM))));
    // What every version does when a joiner edits the georeference: spread the raw record and replace one field.
    const models = collab.modelsMap(shared.doc), record = models.get('m0') as unknown as Record<string, unknown>;
    models.set('m0', { ...record, spatialContext: structuredClone(record.spatialContext) } as never);
    assert.equal(shown((await join(shared))[0]!), '3000 mm');
  });

  it('passes them on when a joiner shares the rebuilt model again', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    const again = await room(seed('b', store!, { isIfcx: true, schemaVersion: 'IFC5', spatialContext: createRoomSpatialContext(store!) }));
    assert.deepEqual(collab.getModelSlot(again.doc, 'm0')?.units, { LENGTHUNIT: { symbol: 'mm', siScale: 0.001 } });
  });

  it('exports what the joiner sees: 3000 mm, and a changed 3500 mm', async () => {
    const text = ifc(MM);
    const [store] = await join(await room(seed('a', await parse(text), { portableStepSource: new TextEncoder().encode(text), portableStepSourceFormat: 'step' })));
    const wall = [...store!.entities.expressId].find((id) => store!.quantities.getForEntity(id).length > 0)!;
    for (const [edited, length] of [[false, 3000], [true, 3500]] as const) {
      const view = new MutablePropertyView(store!.properties, 'a');
      if (edited) view.setQuantity(wall, 'Qto_WallBaseQuantities', 'Length', 3500, QuantityType.Length);
      const source = roomStepExportSource(store!, view, 'a')!;
      const { content } = await new StepExporter(source.dataStore, source.mutationView).exportAsync({ schema: 'IFC4', applyMutations: true, includeGeometry: true });
      const file = await parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
      const quantity = extractQuantitiesOnDemand(file, file.entityIndex.byType.get('IFCWALL')![0]!)[0]!.quantities[0]!;
      assert.equal(quantity.value * quantitySiScale(quantity, extractProjectUnits(file.source, file.entityIndex)), length / 1000);
    }
  });

  it('converts a quantity with a unit of its own into the unit of the file, and says of one that cannot be converted that its unit is not known', async () => {
    const [store] = await join(await room(seed('a', await parse(OWN))));
    const wall = [...store!.entities.expressId].find((id) => store!.quantities.getForEntity(id).length > 0)!;
    assert.deepEqual(store!.quantities.getForEntity(wall).map(({ name, quantities }) => [name, quantities.map((each) => [each.name, each.value, each.explicitUnitUnresolved])]),
      [['Qto_WallBaseQuantities', [['Length', 200, undefined], ['Height', 3000, undefined], ['Depth', 2, true]]], ['Qto_Odd', [['Depth', 2, true]]]]);
  });

  it('exports quantities with a unit of their own as the file has them, and an edited one in the unit of the file', async (t) => {
    const text = new TextEncoder().encode(OWN), shared = await room(seed('a', await parse(OWN), { portableStepSource: text, portableStepSourceFormat: 'step' }));
    const own = (await parse(OWN)), lengths = async (store: IfcDataStore, height?: number, name = 'Height') => {
      const wall = [...store.entities.expressId].find((id) => store.quantities.getForEntity(id).length > 0)!;
      const view = new MutablePropertyView(store.properties, 'a');
      if (height !== undefined) view.setQuantity(wall, 'Qto_WallBaseQuantities', name, height, QuantityType.Length);
      const source = roomStepExportSource(store, view, 'a')!;
      const { content } = await new StepExporter(source.dataStore, source.mutationView).exportAsync({ schema: 'IFC4', applyMutations: true, includeGeometry: true });
      const file = await parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
      return { changed: source.mutationView !== undefined, sets: extractQuantitiesOnDemand(file, file.entityIndex.byType.get('IFCWALL')![0]!) };
    };
    const [store] = await join(shared), untouched = await lengths(store!);
    assert.equal(untouched.changed, false, 'nothing was edited');
    assert.deepEqual(untouched.sets, extractQuantitiesOnDemand(own, 10));
    const height = (await lengths(store!, 3500)).sets.flatMap(({ quantities }) => quantities).find(({ name }) => name === 'Height')!;
    assert.equal(height.value * quantitySiScale(height, extractProjectUnits(own.source, own.entityIndex)), 3.5);
    // An older version sent the bare numbers, which is no edit either.
    without(shared.doc, 'm0', 'units');
    const wall = [...collab.entitiesMap(shared.doc).keys()].find((path) => collab.getQuantityValue(shared.doc, path, 'Qto_WallBaseQuantities', 'Height') === 3000)!;
    for (const [set, name, value] of [['Qto_WallBaseQuantities', 'Height', 3], ['Qto_WallBaseQuantities', 'Depth', 2], ['Qto_Odd', 'Depth', 2]] as const) {
      collab.setQuantityValue(shared.doc, wall, set, name, value);
    }
    const [old] = await join(shared), ofWall = (sets: typeof untouched.sets) => sets.find(({ name }) => name === 'Qto_WallBaseQuantities')!.quantities;
    assert.deepEqual((await lengths(old!)).sets, untouched.sets);
    // 3 is 3 m and 200 is 200 mm there, and nothing tells them apart: no length gets the unit of the file.
    const shownUnit = (type: QuantityType) => resolveQuantityDisplay(3, type, currentProjectUnitContext(old!, null).value!, {}).unit;
    assert.deepEqual([shownUnit(QuantityType.Length), shown(old!)], [null, '200 null']);
    // An edit there is in the unit the number was sent in: 4 is 4 m. One in a unit nobody can read is not written as millimetres.
    const change = (name: string, value: number) => collab.setQuantityValue(shared.doc, wall, 'Qto_WallBaseQuantities', name, value);
    t.mock.method(console, 'warn', () => {});
    change('Depth', 5);
    assert.deepEqual((await lengths((await join(shared))[0]!)).sets, untouched.sets);
    // The same for an edit that was not sent.
    assert.deepEqual((await lengths(old!, 5, 'Depth')).sets, untouched.sets);
    const unsent = ofWall((await lengths(old!, 4)).sets).find(({ name }) => name === 'Height')!;
    assert.equal(unsent.value * quantitySiScale(unsent, extractProjectUnits(own.source, own.entityIndex)), 4);
    change('Height', 4);
    const metres = ofWall((await lengths((await join(shared))[0]!)).sets).find(({ name }) => name === 'Height')!;
    assert.equal(metres.value * quantitySiScale(metres, extractProjectUnits(own.source, own.entityIndex)), 4);
  });

  it('exports the quantity the room was never given when all others of its set were removed there', async () => {
    const text = new TextEncoder().encode(OWN), shared = await room(seed('a', await parse(OWN), { portableStepSource: text, portableStepSourceFormat: 'step' }));
    const set = 'Qto_WallBaseQuantities', paths = [...collab.entitiesMap(shared.doc).keys()];
    const wall = paths.find((path) => collab.getQuantityValue(shared.doc, path, set, 'Height') === 3000)!;
    for (const name of ['Length', 'Height']) collab.deleteQuantityValue(shared.doc, wall, set, name);
    const [store] = await join(shared), source = roomStepExportSource(store!, new MutablePropertyView(store!.properties, 'a'), 'a')!;
    assert.deepEqual(source.mutationView!.getQuantitiesForEntity(10).map(({ name, quantities }) => [name, quantities.map((each) => [each.name, each.value])]),
      [[set, [['Depth', 2]]], ['Qto_Odd', [['Depth', 2]]]]);
  });

  it('leaves IFCX rooms in SI, also those from before models had a record', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    for (const legacy of [false, true]) {
      const doc = collab.createCollabDoc();
      if (legacy) collab.metaMap(doc).set('header', { id: 'x' } as never);
      else collab.createModelSlot(doc, 'm0', { name: 'x.ifcx', order: 0, schemaVersion: 'IFC5' });
      const model = { ...store!, entityIndex: { ...store!.entityIndex } } as IfcDataStore;
      applyRoomUnits(model, collab.listModelSlots(doc)[0]!);
      assert.equal(declaredProjectUnits(model.entityIndex), undefined);
    }
  });

  it('leaves a list without known units bare, and marks the numbers it cannot convert', async () => {
    const [known, unknown] = await (async () => {
      const shared = await room(seed('a', await parse(ifc(MM))), seed('b', await parse(ifc(MM))));
      without(shared.doc, 'm1', 'units');
      return join(shared);
    })();
    const column = [{ id: 'l', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', quantityType: QuantityType.Length }] as never;
    const units = (store: IfcDataStore) => extractProjectUnits(store.source, store.entityIndex);
    const alone = resolveListColumnUnits(column, new Map([['b', units(unknown!)]]), {});
    assert.deepEqual([alone.unitSymbol(0), alone.convertCell(0, 3000, 'b')], [null, 3000]);
    // A unit chosen for display changes nothing: the numbers stay as they are and are still added up.
    const chosen = resolveListColumnUnits(column, new Map([['b', units(unknown!)]]), { LENGTHUNIT: 'cm' });
    assert.deepEqual([chosen.unitSymbol(0), chosen.convertCell(0, 3000, 'b')], [null, 3000]);
    const both = resolveListColumnUnits(column, new Map([['a', units(known!)], ['b', units(unknown!)]]), {});
    assert.deepEqual([both.unitSymbol(0), both.convertCell(0, 3000, 'a'), both.convertCell(0, 3000, 'b')], ['mm', 3000, '3000 ?']);
    // Two models that both say nothing may well be in different units, so their numbers are not added up either.
    const neither = resolveListColumnUnits(column, new Map([['b', units(unknown!)], ['c', units(unknown!)]]), {});
    assert.deepEqual([neither.unitSymbol(0), neither.convertCell(0, 3000, 'b')], [null, '3000 ?']);
    const rows = ['a', 'b'].map((modelId) => ({ modelId, entityId: 10, values: [3000] })) as never;
    const model = buildExportModel({ title: 't', columns: column, rows, grouping: { columnId: '', sumColumnIds: ['l'] }, numericCols: [true], columnWidths: [],
      generatedAt: '', modelUnits: new Map([['a', units(known!)], ['b', units(unknown!)]]), unitDisplayOverrides: {} } as never);
    assert.deepEqual([model.totals.sums.l, model.warningKeys], [3000, ['lists.resultChrome.unknownUnits']]);
    assert.match(model.warning!, /not in the totals/);
  });

  it('does not work an area out from the length unit where the file has an area unit nobody can read', async () => {
    const units = async (text: string) => { const store = await parse(text); return extractProjectUnits(store.source, store.entityIndex); };
    const square = '#21=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);', two = (more: string) => ifc(MM, '3000.', more).replace('((#3))', '((#3,#21))');
    const [joined] = await join(await room(seed('a', await parse(two(LOCAL_AREA)))));
    const column = [{ id: 'a', source: 'quantity', psetName: 'Q', propertyName: 'Area', quantityType: QuantityType.Area }] as never;
    const list = resolveListColumnUnits(column, new Map([
      ['known', await units(two(square))], ['unread', extractProjectUnits(joined!.source, joined!.entityIndex)], ['left out', await units(ifc(MM))],
    ]), {});
    assert.deepEqual(['known', 'unread', 'left out'].map((model) => list.convertCell(0, 1_000_000, model)), [1_000_000, '1000000 ?', 1]);
    assert.equal(list.sourceUnitSymbol(0, 'unread'), null);
  });

  it('keeps layer thickness in metres, whatever the models know', async () => {
    const old = await room(seed('a', await parse(ifc(MM))), seed('b', await parse(ifc(MM))));
    for (const slot of ['m0', 'm1']) without(old.doc, slot, 'units');
    const [first, second] = (await join(old)).map((store) => extractProjectUnits(store.source, store.entityIndex));
    const column = [{ id: 't', source: 'material', propertyName: 'LayerThickness' }] as never;
    for (const models of [new Map([['a', first!]]), new Map([['a', first!], ['b', second!]])]) {
      const plain = resolveListColumnUnits(column, models, {}), chosen = resolveListColumnUnits(column, models, { LENGTHUNIT: 'cm' });
      assert.deepEqual([plain.unitSymbol(0), plain.convertCell(0, 0.2, 'a')], ['m', 0.2]);
      assert.deepEqual([chosen.unitSymbol(0), chosen.convertCell(0, 0.2, 'a')], ['cm', 20]);
    }
  });

  it('says that the measuring tool leaves out a quantity whose unit is not known', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    const toSi = siConverterFor(extractProjectUnits(store!.source, store!.entityIndex));
    const sets = (type: QuantityType) => [{ name: 'Q', quantities: [{ name: 'X', type, value: 3000 }] }];
    const length = pickElementQuantities(sets(QuantityType.Length), toSi);
    assert.deepEqual([length.unreadable, length.picked[0]?.value], [0, 3]);
    // Omitted AREAUNIT derives mm² from LENGTHUNIT = mm (#14995); an undeclared weight or unreadable area stays unknown.
    const area = pickElementQuantities(sets(QuantityType.Area), toSi);
    assert.deepEqual([area.unreadable, area.picked[0]?.value], [0, 0.003]);
    assert.deepEqual(pickElementQuantities(sets(QuantityType.Weight), toSi), { picked: [], unreadable: 1 });
    const [unread] = await join(await room(seed('a', await parse(ifc(MM, '3000.', LOCAL_AREA).replace('((#3))', '((#3,#21))')))));
    assert.deepEqual(pickElementQuantities(sets(QuantityType.Area), siConverterFor(extractProjectUnits(unread!.source, unread!.entityIndex))), { picked: [], unreadable: 1 });
  });

  it('are no longer known once the unit assignment of the project is taken away or replaced', async () => {
    const [store] = await join(await room(seed('a', await parse(ifc(MM)))));
    const project = [...store!.entities.expressId].find((id) => store!.entities.getTypeName(id) === 'IfcProject')!;
    const read = (edit: (view: MutablePropertyView) => void) => {
      const view = new MutablePropertyView(store!.properties, 'a');
      edit(view);
      const { status, value } = readCurrentProjectUnits(store!, view);
      return [status, value?.resolvedForUnitType('LENGTHUNIT')?.symbol];
    };
    assert.deepEqual(read((view) => view.setPositionalAttribute(project, 2, 'Renamed')), ['available', 'mm']);
    assert.deepEqual(read((view) => view.setPositionalAttribute(project, 8, null)), ['unavailable', undefined]);
    assert.deepEqual(read((view) => view.setPositionalAttribute(project, 8, '#99')), ['unavailable', undefined]);
    assert.deepEqual(read((view) => view.setAttribute(project, 'UnitsInContext', '$')), ['unavailable', undefined]);
    assert.deepEqual(read((view) => view.deleteEntity(project)), ['unavailable', undefined]);
    assert.deepEqual(read((view) => view.setEntityType(project, 'IFCPROJECTLIBRARY')), ['unavailable', undefined]);
  });
});
