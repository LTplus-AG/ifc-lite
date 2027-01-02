/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, RelationshipGraphBuilder, RelationshipType, StringTable, type IfcAttributeValue } from '@ifc-lite/data';
import { contiguousSourceBytes } from './source-bytes.js';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import * as parserExports from './current-type-relationships.js';
import {
  IfcParser,
  effectiveMetadataRecord,
  extractPropertiesOnDemand,
  extractTypeEntityOwnQuantities,
  extractTypePropertiesOnDemand,
  extractTypeQuantitiesOnDemand,
  readCurrentTypeQuantities,
} from './index.js';
import { MAX_RELATION_REFERENCES, MAX_RELATIONSHIPS } from './current-type-relationships.js';
import { readCurrentEntityQuantities } from './current-occurrence-quantities.js';
import { hasDanglingDefinedTarget } from './defined-set-order.js';
import { selectionEditedRelationshipsForSubject, selectionRelationshipEditIds } from './selection-relationship-edits.js';
import type { IfcDataStore } from './columnar-parser.js';

// A reverted module lacks this export. Fail the contract assertion before
// invoking it so the revert oracle can distinguish a regression from a load error.
function currentTypeResolver() {
  expect(Object.hasOwn(parserExports, 'resolveCurrentTypeId')).toBe(true);
  expect(typeof parserExports.resolveCurrentTypeId).toBe('function');
  return parserExports.resolveCurrentTypeId;
}

function assertCurrentTypeId(store: IfcDataStore, entityId: number, view: MetadataReadView, expected: number | null | undefined): void {
  expect(currentTypeResolver()(store, entityId, view)).toBe(expected);
}

function assertCurrentTypeIdForProperties(store: IfcDataStore, entityId: number, view: MetadataReadView, expected: number | null): void {
  expect(currentTypeResolver()(store, entityId, view, { propertiesOnly: true })).toBe(expected);
}

async function session() {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  return { store, view, editor };
}

it('#9352 raw properties resolve current complex members, reference labels and units', async () => {
  const { store, view, editor } = await session();
  const material = editor.addEntity('IfcMaterial', ['Steel', null, null]);
  const reference = editor.addEntity('IfcPropertyReferenceValue', ['Finish', null, null, `#${material.expressId}`]);
  const unit = editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', '.MILLI.', '.METRE.']);
  const length = editor.addEntity('IfcPropertySingleValue', ['Length', null, { typed: { type: 'IfcLengthMeasure', value: 450 } }, `#${unit.expressId}`]);
  const complex = editor.addEntity('IfcComplexProperty', ['Specification', null, 'Assembly', [`#${reference.expressId}`, `#${length.expressId}`]]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000002', null, 'Pset_RawAuthoring', null, [`#${complex.expressId}`]]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000003', null, null, null, ['#1'], `#${set.expressId}`]);
  const read = () => extractPropertiesOnDemand(store, 1, view)[0].properties[0];
  expect(read().members).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Finish', value: 'Steel' }),
    expect.objectContaining({ name: 'Length', value: 450, unit: 'mm', unitSiScale: .001 }),
  ]));
  editor.setAttribute(material.expressId, 'Name', 'Aluminium');
  editor.setPositionalAttribute(length.expressId, 2, { typed: { type: 'IfcLengthMeasure', value: 600 } });
  expect(read().members).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Finish', value: 'Aluminium' }),
    expect.objectContaining({ name: 'Length', value: 600 }),
  ]));
});

it('#9352 a cyclic raw complex property reports its existing depth guard', async () => {
  const { store, view, editor } = await session();
  const complex = editor.addEntity('IfcComplexProperty', ['Loop', null, 'Cycle', []]);
  editor.setPositionalAttribute(complex.expressId, 3, [`#${complex.expressId}`]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000002', null, 'Pset_RawAuthoring', null, [`#${complex.expressId}`]]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000003', null, null, null, ['#1'], `#${set.expressId}`]);
  expect(extractPropertiesOnDemand(store, 1, view)[0].properties[0].value).toMatch(/truncat|limit|depth/i);
});

it('#9352 deleting or changing a raw association updates property membership', async () => {
  const { store, view, editor } = await session();
  const prop = editor.addEntity('IfcPropertySingleValue', ['Flag', null, true, null]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000002', null, 'Pset_RawAuthoring', null, [`#${prop.expressId}`]]);
  const rel = editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000003', null, null, null, ['#1'], `#${set.expressId}`]);
  expect(extractPropertiesOnDemand(store, 1, view)).toHaveLength(1);
  editor.removeEntity(rel.expressId);
  expect(extractPropertiesOnDemand(store, 1, view)).toEqual([]);
});


it('#9352 current property reads do not enumerate unrelated authored entities', async () => {
  const { store, view, editor } = await session();
  for (let i = 0; i < 1000; i++) editor.addEntity('IfcCartesianPoint', [[i, 0, 0]]);
  const prop = editor.addEntity('IfcPropertySingleValue', ['Flag', null, true, null]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000002', null, 'Pset_RawAuthoring', null, [`#${prop.expressId}`]]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000003', null, null, null, ['#1'], `#${set.expressId}`]);
  const ordinary = vi.spyOn(view, 'getNewEntities'), borrowed = vi.spyOn(view, 'readNewEntities');
  try {
    expect(extractPropertiesOnDemand(store, 1, view)[0].properties[0].value).toBe(true);
    expect(ordinary).not.toHaveBeenCalled();
    expect(borrowed).not.toHaveBeenCalled();
  } finally { ordinary.mockRestore(); borrowed.mockRestore(); }
});


it('#9352 a table-backed store retains saved properties when a mutation view is supplied', async () => {
  const { store, view, editor } = await session();
  const builder = new PropertyTableBuilder(new StringTable());
  builder.add({ entityId: 1, psetName: 'Pset_Saved', psetGlobalId: '0000000000000000000002', propName: 'FireRating', value: 'EI60', propType: PropertyValueType.Label });
  store.properties = builder.build();
  store.source = contiguousSourceBytes(new Uint8Array(0));
  expect(extractPropertiesOnDemand(store, 1, view)).toEqual(extractPropertiesOnDemand(store, 1));
  const prop = editor.addEntity('IfcPropertySingleValue', ['Flag', null, true, null]);
  const set = editor.addEntity('IfcPropertySet', ['0000000000000000000003', null, 'Pset_Raw', null, [`#${prop.expressId}`]]);
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000004', null, null, null, ['#1'], `#${set.expressId}`]);
  expect(extractPropertiesOnDemand(store, 1, view).map(set => set.name)).toEqual(['Pset_Saved', 'Pset_Raw']);
});

for (const kind of ['Door', 'Window']) it(`#9352 IFC2X3 Ifc${kind}Style type properties remain readable with a view`, async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC2X3'));ENDSEC;
DATA;
#1=IFC${kind.toUpperCase()}('0000000000000000000001',$,'Occurrence',$,$,$,$,$,2.1,.9);
#2=IFC${kind.toUpperCase()}STYLE('0000000000000000000002',$,'Style',$,$,(#4),$,$,.NOTDEFINED.,.NOTDEFINED.,.F.,.F.);
#3=IFCRELDEFINESBYTYPE('0000000000000000000003',$,$,$,(#1),#2);
#4=IFCPROPERTYSET('0000000000000000000004',$,'Pset_Style',$,(#5));
#5=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  expect(extractTypePropertiesOnDemand(store, 1, view)).toMatchObject({ typeName: 'Style', properties: [expect.objectContaining({ name: 'Pset_Style' })] });
  expect(extractTypePropertiesOnDemand(store, 1, view)).toEqual(extractTypePropertiesOnDemand(store, 1));
});

it('invalidates cached type relationships on revision bump and in-place graph, index, and relationshipsPending replacement', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'T2',$,$,(#21,#22),$,$,$,.NOTDEFINED.);
#21=IFCPROPERTYSET('0000000000000000000021',$,'P',$,(#23));
#22=IFCELEMENTQUANTITY('0000000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#24));
#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI120'),$);
#24=IFCQUANTITYAREA('NetSideArea',$,$,25.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#16=IFCRELDEFINESBYTYPE('0000000000000000000016',$,$,$,(#1),#20);
#90=IFCRELDEFINESBYPROPERTIES('0000000000000000000090',$,$,$,(#1),#11);
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const fullGraph = store.relationships;
  const partialBuilder = new RelationshipGraphBuilder();
  partialBuilder.addEdge(20, 1, RelationshipType.DefinesByType, 16);
  const partialGraph = partialBuilder.build();
  const baseIndex = store.selectionRelationshipIndex!;

  const view = new MutablePropertyView(null, 'm');
  // Start with a graph that only carries #16 -> #20 (same store.source and revision 0).
  store.relationships = partialGraph;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    assertCurrentTypeId(store, 1, activeView, 20);
    expect(extractTypePropertiesOnDemand(store, 1, activeView)).toMatchObject({ typeId: 20, typeName: 'T2' });
    expect(readCurrentTypeQuantities(store, 1, activeView)).toMatchObject({
      status: 'available',
      value: expect.objectContaining({ typeId: 20, typeName: 'T2' }),
    });
  }

  // Replace store.relationships in place with fullGraph (#15 -> #10 precedes #16 -> #20), without changing revision or source.
  store.relationships = fullGraph;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    assertCurrentTypeId(store, 1, activeView, 10);
    expect(extractTypePropertiesOnDemand(store, 1, activeView)).toMatchObject({ typeId: 10, typeName: 'T1' });
    expect(readCurrentTypeQuantities(store, 1, activeView)).toMatchObject({
      status: 'available',
      value: expect.objectContaining({ typeId: 10, typeName: 'T1' }),
    });
  }

  // Replace store.selectionRelationshipIndex in place with a refused index, then restore it.
  store.selectionRelationshipIndex = { ...baseIndex, typeRefusals: new Map([[90, 'Refused']]) };
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    expect(readCurrentTypeQuantities(store, 1, activeView)).toMatchObject({ status: 'unavailable', value: null });
    assertCurrentTypeId(store, 1, activeView, 10);
    expect(extractTypePropertiesOnDemand(store, 1, activeView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  }
  store.selectionRelationshipIndex = baseIndex;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    expect(readCurrentTypeQuantities(store, 1, activeView)).toMatchObject({
      status: 'available',
      value: expect.objectContaining({ typeId: 10, typeName: 'T1' }),
    });
  }

  // Replacing store.relationships in place on a legacy store (without selectionRelationshipIndex) also refreshes missing rows.
  const legacyStore: IfcDataStore = { ...store, selectionRelationshipIndex: undefined, relationships: fullGraph };
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    assertCurrentTypeId(legacyStore, 1, activeView, 10);
    expect(extractTypePropertiesOnDemand(legacyStore, 1, activeView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  }
  // Quantities read #15, which this graph lacks. Properties follow the graph, as a read without a view does.
  legacyStore.relationships = partialGraph;
  expect(extractTypePropertiesOnDemand(legacyStore, 1)).toMatchObject({ typeId: 20, typeName: 'T2' });
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    assertCurrentTypeId(legacyStore, 1, activeView, 10);
    expect(extractTypePropertiesOnDemand(legacyStore, 1, activeView)).toMatchObject({ typeId: 20, typeName: 'T2' });
  }

  // Toggle store.relationshipsPending in place on a type whose quantity set arrives through index.typeDefinitions.
  const pendingText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,$,$,$,$,.NOTDEFINED.);
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_Pending',$,$,(#14));
#14=IFCQUANTITYAREA('NetSideArea',$,$,12.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#17=IFCRELDEFINESBYPROPERTIES('0000000000000000000017',$,$,$,(#10),#12);
ENDSEC;END-ISO-10303-21;`;
  const pendingStore = await new IfcParser().parseColumnar(new TextEncoder().encode(pendingText).buffer, { disableWorkerScan: true });
  const typeOnlyBuilder = new RelationshipGraphBuilder();
  typeOnlyBuilder.addEdge(10, 1, RelationshipType.DefinesByType, 15);
  pendingStore.relationships = typeOnlyBuilder.build();
  pendingStore.relationshipsPending = undefined;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    expect(readCurrentTypeQuantities(pendingStore, 1, activeView)).toEqual({ status: 'available', reason: null, value: null });
  }
  pendingStore.relationshipsPending = true;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    expect(readCurrentTypeQuantities(pendingStore, 1, activeView)).toMatchObject({
      status: 'available',
      value: expect.objectContaining({
        typeId: 10,
        quantities: [expect.objectContaining({ name: 'Qto_Pending' })],
      }),
    });
  }
  pendingStore.relationshipsPending = undefined;
  for (const activeView of [view, SOURCE_ONLY_VIEW] as const) {
    expect(readCurrentTypeQuantities(pendingStore, 1, activeView)).toEqual({ status: 'available', reason: null, value: null });
  }
});

it('hard resource-limit refusals preserve strict quantity refusals while recovering local type properties within bounded reads', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,.NOTDEFINED.);
#99=IFCWALL('0000000000000000000099',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0000000000000000000020',$,'T2',$,$,(#11),$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#16=IFCRELDEFINESBYPROPERTIES('0000000000000000000016',$,$,$,(#1),#11);
ENDSEC;END-ISO-10303-21;`;
  const baseStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const baseIndex = baseStore.selectionRelationshipIndex!;
  const noViewBaseline = extractTypePropertiesOnDemand(baseStore, 1);
  expect(noViewBaseline).toMatchObject({ typeId: 10, typeName: 'T1' });

  const countReads = (store: IfcDataStore) => {
    let reads = 0;
    const readIds: number[] = [];
    const orig = store.getEntity.bind(store);
    const wrapped: IfcDataStore = {
      ...store,
      getEntity(id: number) {
        reads++;
        readIds.push(id);
        return orig(id);
      },
    };
    return { store: wrapped, getReads: () => reads, getReadIds: () => readIds };
  };

  // Row-limit refusal on selectionRelationshipIndex must not trigger lenient fallback for strict reads,
  // while property-only readers recover element 1's local assignment within bounded reads.
  const overRows = countReads({
    ...baseStore,
    selectionRelationshipIndex: { ...baseIndex, typeRows: MAX_RELATIONSHIPS + 1 },
  });
  const rowsView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(overRows.store, 1, rowsView)).toMatchObject({ status: 'unavailable', value: null });
  expect(extractTypeQuantitiesOnDemand(overRows.store, 1, rowsView)).toBeNull();
  assertCurrentTypeId(overRows.store, 1, rowsView, undefined);
  expect(overRows.getReads()).toBe(0);
  assertCurrentTypeIdForProperties(overRows.store, 1, rowsView, 10);
  expect(extractTypePropertiesOnDemand(overRows.store, 1, rowsView)).toEqual(noViewBaseline);
  expect(overRows.getReadIds()).not.toContain(16);
  expect(overRows.getReads()).toBeLessThanOrEqual(8);

  // Reference-limit refusal on selectionRelationshipIndex must not trigger lenient fallback for strict reads,
  // while property-only readers recover element 1's local assignment within bounded reads.
  const overRefs = countReads({
    ...baseStore,
    selectionRelationshipIndex: { ...baseIndex, typeReferences: MAX_RELATION_REFERENCES + 1 },
  });
  const refsView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(overRefs.store, 1, refsView)).toMatchObject({ status: 'unavailable', value: null });
  expect(extractTypeQuantitiesOnDemand(overRefs.store, 1, refsView)).toBeNull();
  assertCurrentTypeId(overRefs.store, 1, refsView, undefined);
  expect(overRefs.getReads()).toBe(0);
  assertCurrentTypeIdForProperties(overRefs.store, 1, refsView, 10);
  expect(extractTypePropertiesOnDemand(overRefs.store, 1, refsView)).toEqual(noViewBaseline);
  expect(overRefs.getReadIds()).not.toContain(16);
  expect(overRefs.getReads()).toBeLessThanOrEqual(8);

  // #14409: the first unrelated edit enables the SDK's overlay reader.
  for (const limited of [overRows, overRefs]) {
    const { store } = limited;
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    editor.setAttribute(99, 'Name', 'Other edited wall');
    expect(readCurrentTypeQuantities(store, 1, view)).toMatchObject({ status: 'unavailable', value: null });
    expect(extractTypePropertiesOnDemand(store, 1, view)).toEqual(noViewBaseline);
    expect(limited.getReads()).toBeLessThanOrEqual(16);
    editor.setPositionalAttribute(15, 5, '#20');
    expect(extractTypePropertiesOnDemand(store, 1, view)).toMatchObject({ typeId: 20, typeName: 'T2' });
    editor.removeEntity(15);
    expect(extractTypePropertiesOnDemand(store, 1, view)).toBeNull();
    editor.addEntity('IfcRelDefinesByType', ['0000000000000000000031', null, null, null, ['#1'], '#10']);
    expect(extractTypePropertiesOnDemand(store, 1, view)).toEqual(noViewBaseline);

    const oversized = new Array<number>(MAX_RELATION_REFERENCES + 1).fill(1);
    Object.defineProperty(oversized, 0, { get() { throw new Error('oversized list was scanned'); } });
    const own = { ...store, getEntity(id: number) {
      if (id !== 15) return store.getEntity(id);
      return { expressId: 15, type: 'IFCRELDEFINESBYTYPE', attributes: [null, null, null, null, oversized, 10] };
    } };
    expect(extractTypePropertiesOnDemand(own, 1, new MutablePropertyView(null, 'm'))).toBeNull();
  }

  // Loading-row-limit refusal on a relationshipsPending store must not scan or decode rows for strict reads,
  // recovers local type properties within bounded reads, and restores strict reads once relationshipsPending clears.
  const loadingRowLimit = 65_536;
  const pendingByType = new Map(baseStore.entityIndex.byType);
  pendingByType.set('IFCRELDEFINESBYTYPE', new Array<number>(loadingRowLimit + 1).fill(15));
  const pending = countReads({
    ...baseStore,
    selectionRelationshipIndex: undefined,
    relationshipsPending: true,
    entityIndex: { ...baseStore.entityIndex, byType: pendingByType },
  });
  const pendingView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(pending.store, 1, pendingView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('still loading'),
    value: null,
  });
  expect(extractTypeQuantitiesOnDemand(pending.store, 1, pendingView)).toBeNull();
  assertCurrentTypeId(pending.store, 1, pendingView, undefined);
  expect(pending.getReads()).toBe(0);
  assertCurrentTypeIdForProperties(pending.store, 1, pendingView, 10);
  expect(extractTypePropertiesOnDemand(pending.store, 1, pendingView)).toEqual(noViewBaseline);
  expect(pending.getReadIds()).not.toContain(16);
  expect(pending.getReads()).toBeLessThanOrEqual(8);

  pending.store.relationshipsPending = undefined;
  pending.store.entityIndex = baseStore.entityIndex;
  assertCurrentTypeId(pending.store, 1, pendingView, 10);
  expect(readCurrentTypeQuantities(pending.store, 1, pendingView)).toMatchObject({
    status: 'available',
    value: expect.objectContaining({ typeId: 10, typeName: 'T1' }),
  });
  expect(extractTypePropertiesOnDemand(pending.store, 1, pendingView)).toMatchObject({ typeId: 10, typeName: 'T1' });
});

// #14409: the first relation has no graph edge until the target is repaired.
it.each(['normal', 'references', 'legacy', 'pending'])(
  'skips an untouched empty target and honors repairs in %s stores', async mode => {
    const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#99=IFCWALL('0000000000000000000099',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'Original',$,$,(#11),$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0000000000000000000020',$,'Repaired',$,$,(#11),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#16=IFCRELDEFINESBYTYPE('0000000000000000000016',$,$,$,(#1),$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#17=IFCRELDEFINESBYPROPERTIES('0000000000000000000017',$,$,$,(#99),#11);
ENDSEC;END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
    if (mode === 'references') {
      store.selectionRelationshipIndex = { ...store.selectionRelationshipIndex!, typeReferences: MAX_RELATION_REFERENCES + 1 };
    } else if (mode !== 'normal') {
      store.selectionRelationshipIndex = undefined;
      store.relationshipsPending = mode === 'pending' ? true : undefined;
      const rows = new Array<number>(MAX_RELATIONSHIPS + 1).fill(16);
      rows[1] = 15;
      store.entityIndex.byType.set('IFCRELDEFINESBYTYPE', rows);
    }
    for (const edit of ['named', 'positional']) {
      const view = new MutablePropertyView(null, 'm');
      const editor = new StoreEditor(store, view);
      editor.setAttribute(99, 'Name', 'Renamed');
      const selected = () => extractTypePropertiesOnDemand(store, 1, view)?.typeId;
      expect(selected(), edit).toBe(10);
      if (edit === 'named') editor.setAttribute(16, 'RelatingType', '#20');
      else editor.setPositionalAttribute(16, 5, '#20');
      expect(selected(), edit).toBe(20);
      editor.removeEntity(15);
      expect(selected(), edit).toBe(20);
    }
  },
);

it('oversized individual lists refuse without iterating elements or returning partial assignments while keeping unaffected rows valid', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Affected',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'Unaffected',$,$,$,$,$,.NOTDEFINED.);
#99=IFCWALL('0000000000000000000099',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'T2',$,$,(#21,#22),$,$,$,.NOTDEFINED.);
#21=IFCPROPERTYSET('0000000000000000000021',$,'P',$,(#23));
#22=IFCELEMENTQUANTITY('0000000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#24));
#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI120'),$);
#24=IFCQUANTITYAREA('NetSideArea',$,$,25.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#16=IFCRELDEFINESBYTYPE('0000000000000000000016',$,$,$,(#1),#20);
#17=IFCRELDEFINESBYTYPE('0000000000000000000017',$,$,$,(#2),#10);
ENDSEC;END-ISO-10303-21;`;
  const baseStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

  let readsOf15 = 0;
  let oversizedSlotScans = 0;
  const oversizedMembers = new Array<number>(MAX_RELATION_REFERENCES + 1);
  oversizedMembers[0] = 1;
  Object.defineProperty(oversizedMembers, 1, { get() { oversizedSlotScans++; return 1; } });

  const origGetEntity = baseStore.getEntity.bind(baseStore);
  const storeWithOversized15: IfcDataStore = {
    ...baseStore,
    getEntity(id: number) {
      if (id === 15) {
        readsOf15++;
        return { expressId: 15, type: 'IFCRELDEFINESBYTYPE', attributes: ['0000000000000000000015', null, null, null, oversizedMembers, 10] };
      }
      return origGetEntity(id);
    },
  };

  // Case 1: Per-entity oversized list without global refusal.
  // #1 must NOT fall through to #16 -> #20 or trigger lenient rebuild; unaffected #2 stays valid.
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(storeWithOversized15, view);
  expect(readCurrentTypeQuantities(storeWithOversized15, 1, view)).toMatchObject({ status: 'unavailable', value: null });
  const readsAfterStrict = readsOf15;
  assertCurrentTypeId(storeWithOversized15, 1, view, undefined);
  assertCurrentTypeIdForProperties(storeWithOversized15, 1, view, null);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 1, view)).toBeNull();
  expect(readsOf15).toBeLessThanOrEqual(readsAfterStrict + 1);

  expect(readCurrentTypeQuantities(storeWithOversized15, 2, view)).toMatchObject({
    status: 'available',
    value: expect.objectContaining({ typeId: 10, typeName: 'T1' }),
  });
  assertCurrentTypeId(storeWithOversized15, 2, view, 10);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 2, view)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // Case 2: Same oversized indexed row under an unrelated malformed IfcRelDefinesByProperties global refusal.
  // Strict quantity refusal holds globally and eager malformed recovery fails closed for strict type IDs
  // (reading #15 once without iterating its 262,145 slots), while property-only local recovery still refuses
  // #1's own oversized #15 and recovers healthy unaffected #2 identically regardless of query order.
  editor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000090', null, null, null, ['#99'], null]);
  expect(readCurrentTypeQuantities(storeWithOversized15, 1, view)).toMatchObject({ status: 'unavailable', value: null });
  expect(readCurrentTypeQuantities(storeWithOversized15, 2, view)).toMatchObject({ status: 'unavailable', value: null });
  const readsBeforeLenient = readsOf15;
  assertCurrentTypeId(storeWithOversized15, 1, view, undefined);
  assertCurrentTypeId(storeWithOversized15, 2, view, undefined);
  assertCurrentTypeId(storeWithOversized15, 1, view, undefined);
  expect(readsOf15).toBe(readsBeforeLenient + 1);
  assertCurrentTypeIdForProperties(storeWithOversized15, 2, view, 10);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 2, view)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(readsOf15).toBe(readsBeforeLenient + 1);
  assertCurrentTypeIdForProperties(storeWithOversized15, 1, view, null);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 1, view)).toBeNull();
  expect(readsOf15).toBeLessThanOrEqual(readsBeforeLenient + 2);

  // Reverse query order (#2 before #1) on a fresh revision yields the exact same result.
  const reverseView = new MutablePropertyView(null, 'm'), reverseEditor = new StoreEditor(storeWithOversized15, reverseView);
  reverseEditor.addEntity('IfcRelDefinesByProperties', ['0000000000000000000091', null, null, null, ['#99'], null]);
  const readsBeforeReverse = readsOf15;
  assertCurrentTypeId(storeWithOversized15, 2, reverseView, undefined);
  assertCurrentTypeIdForProperties(storeWithOversized15, 2, reverseView, 10);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 2, reverseView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  assertCurrentTypeId(storeWithOversized15, 1, reverseView, undefined);
  expect(readsOf15).toBe(readsBeforeReverse + 1);
  assertCurrentTypeIdForProperties(storeWithOversized15, 1, reverseView, null);
  expect(extractTypePropertiesOnDemand(storeWithOversized15, 1, reverseView)).toBeNull();
  expect(readsOf15).toBeLessThanOrEqual(readsBeforeReverse + 2);
  expect(oversizedSlotScans).toBe(0);
});

it('bounds exceptional, edited/created, and partial-store lenient recovery without silently returning partial assignments', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'B',$,$,$,$,$,.NOTDEFINED.);
#99=IFCWALL('0000000000000000000099',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#3=IFCRELDEFINESBYTYPE('0000000000000000000003',$,$,$,(#99),#10);
#4=IFCRELDEFINESBYPROPERTIES('0000000000000000000004',$,$,$,(#99),$);
#5=IFCRELDEFINESBYPROPERTIES('0000000000000000000005',$,$,$,(#2),#11);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'T2',$,$,(#21,#22),$,$,$,.NOTDEFINED.);
#21=IFCPROPERTYSET('0000000000000000000021',$,'P',$,(#23));
#22=IFCELEMENTQUANTITY('0000000000000000000022',$,'Qto_WallBaseQuantities',$,$,(#24));
#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI120'),$);
#24=IFCQUANTITYAREA('NetSideArea',$,$,25.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#16=IFCRELDEFINESBYTYPE('0000000000000000000016',$,$,$,(#2),#10);
ENDSEC;END-ISO-10303-21;`;
  const baseStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const baseIndex = baseStore.selectionRelationshipIndex!;
  const origGetEntity = baseStore.getEntity.bind(baseStore);

  // 1a. Genuine earlier malformed IfcRelDefinesByType #3 (rank 0, earlier byteOffset) ahead of
  //     later resource-limit IfcRelDefinesByType #15 (rank 0, later byteOffset) in typeRefusals
  //     must refuse with resource-limit and 0 decodes; deleting #15 unblocks unaffected #2.
  let readsOf3 = 0;
  let readsOf15 = 0;
  const refusedExceptionalStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: {
      ...baseIndex,
      typeRefusals: new Map([
        [3, 'Native type relationship target is unreadable'],
        [15, 'Native quantity references exceed the read limit'],
      ]),
    },
    getEntity(id: number) {
      if (id === 3) readsOf3++;
      if (id === 15) readsOf15++;
      return origGetEntity(id);
    },
  };
  const exView = new MutablePropertyView(null, 'm'), exEditor = new StoreEditor(refusedExceptionalStore, exView);
  expect(readCurrentTypeQuantities(refusedExceptionalStore, 2, exView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceed the read limit'),
    value: null,
  });
  assertCurrentTypeId(refusedExceptionalStore, 2, exView, undefined);
  expect(readsOf3).toBe(0);
  expect(readsOf15).toBe(0);
  assertCurrentTypeIdForProperties(refusedExceptionalStore, 2, exView, 10);
  expect(extractTypePropertiesOnDemand(refusedExceptionalStore, 2, exView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(readsOf3).toBe(0);
  expect(readsOf15).toBe(0);

  exEditor.removeEntity(15);
  expect(readCurrentTypeQuantities(refusedExceptionalStore, 2, exView)).toMatchObject({ status: 'unavailable', value: null });
  assertCurrentTypeId(refusedExceptionalStore, 2, exView, 10);
  expect(extractTypePropertiesOnDemand(refusedExceptionalStore, 2, exView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // 1b. Earlier malformed IfcRelDefinesByType #3 (rank 0) ahead of resource-limit IfcRelDefinesByProperties #4 (rank 1)
  //     also refuses strict reads with resource-limit and 0 decodes while recovering #2's local type properties.
  let unrelatedPropRefusalReads = 0;
  let ownPropRefusalReads = 0;
  const refusedPropLimitStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: {
      ...baseIndex,
      typeRefusals: new Map([
        [3, 'Native type relationship target is unreadable'],
        [4, 'Native quantity references exceed the read limit'],
      ]),
    },
    getEntity(id: number) {
      if (id === 3 || id === 4 || id === 15) unrelatedPropRefusalReads++;
      if (id === 16) ownPropRefusalReads++;
      return origGetEntity(id);
    },
  };
  const propRefusalView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(refusedPropLimitStore, 2, propRefusalView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceed the read limit'),
    value: null,
  });
  assertCurrentTypeId(refusedPropLimitStore, 2, propRefusalView, undefined);
  expect(unrelatedPropRefusalReads).toBe(0);
  expect(ownPropRefusalReads).toBe(0);
  assertCurrentTypeIdForProperties(refusedPropLimitStore, 2, propRefusalView, 10);
  expect(extractTypePropertiesOnDemand(refusedPropLimitStore, 2, propRefusalView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(unrelatedPropRefusalReads).toBe(0);
  expect(ownPropRefusalReads).toBeLessThanOrEqual(1);

  // 1c. selectionRelationshipIndex.typeReferences > MAX_RELATION_REFERENCES masked by malformed #4 in typeRefusals
  //     must refuse strict reads with resource-limit and 0 decodes while recovering #2's local type properties.
  let unrelatedMaskedRefsReads = 0;
  let ownMaskedRefsReads = 0;
  const maskedOverRefsStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: {
      ...baseIndex,
      typeReferences: MAX_RELATION_REFERENCES + 1,
      typeRefusals: new Map([[4, 'Native type relationship target is unreadable']]),
    },
    getEntity(id: number) {
      if (id === 3 || id === 4 || id === 15) unrelatedMaskedRefsReads++;
      if (id === 16) ownMaskedRefsReads++;
      return origGetEntity(id);
    },
  };
  const maskedRefsView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(maskedOverRefsStore, 2, maskedRefsView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceed the read limit'),
    value: null,
  });
  assertCurrentTypeId(maskedOverRefsStore, 2, maskedRefsView, undefined);
  expect(unrelatedMaskedRefsReads).toBe(0);
  expect(ownMaskedRefsReads).toBe(0);
  assertCurrentTypeIdForProperties(maskedOverRefsStore, 2, maskedRefsView, 10);
  expect(extractTypePropertiesOnDemand(maskedOverRefsStore, 2, maskedRefsView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(unrelatedMaskedRefsReads).toBe(0);
  expect(ownMaskedRefsReads).toBeLessThanOrEqual(1);

  // 2. Exceptional retryTypeRows entry with oversized list alongside malformed #4 fails closed.
  const retryOversized = new Array<number>(MAX_RELATION_REFERENCES + 1);
  retryOversized[0] = 1;
  let retryReads15 = 0;
  const retryStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: { ...baseIndex, retryTypeRows: [15] },
    getEntity(id: number) {
      if (id === 15) {
        retryReads15++;
        return { expressId: 15, type: 'IFCRELDEFINESBYTYPE', attributes: ['0000000000000000000015', null, null, null, retryOversized, 10] };
      }
      return origGetEntity(id);
    },
  };
  const retryView = new MutablePropertyView(null, 'm');
  assertCurrentTypeId(retryStore, 2, retryView, undefined);
  assertCurrentTypeId(retryStore, 1, retryView, undefined);
  expect(retryReads15).toBe(1);
  assertCurrentTypeIdForProperties(retryStore, 2, retryView, 10);
  expect(extractTypePropertiesOnDemand(retryStore, 2, retryView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  assertCurrentTypeIdForProperties(retryStore, 1, retryView, null);
  expect(extractTypePropertiesOnDemand(retryStore, 1, retryView)).toBeNull();
  expect(retryReads15).toBeLessThanOrEqual(3);

  // 3. Created/edited rows exceeding cumulative MAX_RELATION_REFERENCES behind malformed #4 fail closed
  //    for strict reads (no partial assignment returned), while each element's local type properties stay within budget.
  const halfBudget = Math.floor(MAX_RELATION_REFERENCES / 2) + 100;
  const bigMembersA = new Array<string>(halfBudget).fill('#1');
  const bigMembersB = new Array<string>(halfBudget).fill('#2');
  const editView = new MutablePropertyView(null, 'm'), editEditor = new StoreEditor(baseStore, editView);
  editEditor.addEntity('IfcRelDefinesByType', ['0000000000000000000031', null, null, null, bigMembersA, '#20']);
  editEditor.addEntity('IfcRelDefinesByType', ['0000000000000000000032', null, null, null, bigMembersB, '#20']);
  expect(readCurrentTypeQuantities(baseStore, 1, editView)).toMatchObject({ status: 'unavailable', value: null });
  assertCurrentTypeId(baseStore, 1, editView, undefined);
  assertCurrentTypeId(baseStore, 2, editView, undefined);
  assertCurrentTypeIdForProperties(baseStore, 1, editView, 10);
  assertCurrentTypeIdForProperties(baseStore, 2, editView, 10);
  expect(extractTypePropertiesOnDemand(baseStore, 1, editView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(extractTypePropertiesOnDemand(baseStore, 2, editView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // 4. Partial store/view (!canUseIncidentIndex: view without getAttributeOverrideEntityIds/getEffectiveChanges):
  //    a) Over MAX_RELATIONSHIPS rows behind malformed #4 aborts without decoding IfcRelDefinesByType rows.
  const asPartialView = (inner: MutablePropertyView): MetadataReadView => ({
    isDeleted: (id) => inner.isDeleted(id),
    getNewEntities: () => inner.getNewEntities(),
    getNewEntity: (id) => inner.getNewEntity(id),
    getPositionalMutationsForEntity: (id) => inner.getPositionalMutationsForEntity(id),
    getAttributeMutationsForEntity: (id) => inner.getAttributeMutationsForEntity(id),
    getMutationRevision: () => inner.getMutationRevision(),
    getTypeMutations: () => inner.getTypeMutations(),
  });
  const overByType = new Map(baseStore.entityIndex.byType);
  overByType.set('IFCRELDEFINESBYTYPE', new Array<number>(MAX_RELATIONSHIPS + 1).fill(15));
  let partialTypeReads = 0;
  const partialOverRowsStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: undefined,
    entityIndex: { ...baseStore.entityIndex, byType: overByType },
    getEntity(id: number) {
      if (id === 15) partialTypeReads++;
      return origGetEntity(id);
    },
  };
  const partialOverView = asPartialView(new MutablePropertyView(null, 'm'));
  expect(readCurrentTypeQuantities(partialOverRowsStore, 1, partialOverView)).toMatchObject({ status: 'unavailable', value: null });
  assertCurrentTypeId(partialOverRowsStore, 1, partialOverView, undefined);
  expect(extractTypePropertiesOnDemand(partialOverRowsStore, 1, partialOverView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(partialTypeReads).toBe(1);

  //    b) Partial view within bounds preserves canonical retype ordering and resolves unaffected rows under malformed #4,
  //       while cumulative references past MAX_RELATION_REFERENCES fail closed without returning partial assignments.
  const partialValidStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: undefined,
  };
  const partialInnerView = new MutablePropertyView(null, 'm');
  const partialValidEditor = new StoreEditor(partialValidStore, partialInnerView);
  partialInnerView.setEntityType(5, 'IfcRelDefinesByType');
  partialValidEditor.setPositionalAttribute(5, 5, '#20');
  const partialValidView = asPartialView(partialInnerView);
  expect(readCurrentTypeQuantities(partialValidStore, 2, partialValidView)).toMatchObject({ status: 'unavailable', value: null });
  // Source IfcRelDefinesByType #16 (rank 0) still beats retyped #5 (rank 1) on the partial view.
  assertCurrentTypeId(partialValidStore, 2, partialValidView, 10);
  expect(extractTypePropertiesOnDemand(partialValidStore, 2, partialValidView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  const partialBudgetStore: IfcDataStore = {
    ...partialValidStore,
    getEntity(id: number) {
      if (id === 15) return { expressId: 15, type: 'IFCRELDEFINESBYTYPE', attributes: ['0000000000000000000015', null, null, null, new Array<number>(halfBudget).fill(1), 10] };
      if (id === 16) return { expressId: 16, type: 'IFCRELDEFINESBYTYPE', attributes: ['0000000000000000000016', null, null, null, new Array<number>(halfBudget).fill(2), 10] };
      return origGetEntity(id);
    },
  };
  const partialBudgetView = asPartialView(new MutablePropertyView(null, 'm'));
  assertCurrentTypeId(partialBudgetStore, 1, partialBudgetView, undefined);
  assertCurrentTypeId(partialBudgetStore, 2, partialBudgetView, undefined);
  expect(extractTypePropertiesOnDemand(partialBudgetStore, 1, partialBudgetView)).toMatchObject({ typeId: 10, typeName: 'T1' });
  expect(extractTypePropertiesOnDemand(partialBudgetStore, 2, partialBudgetView)).toMatchObject({ typeId: 10, typeName: 'T1' });
});

it('legacy tombstones, missing getTombstones, and relationshipsPending loading limits refuse ahead of malformed rows with zero decodes', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'B',$,$,$,$,$,.NOTDEFINED.);
#99=IFCWALL('0000000000000000000099',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#4=IFCRELDEFINESBYPROPERTIES('0000000000000000000004',$,$,$,(#99),$);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
ENDSEC;END-ISO-10303-21;`;
  const baseStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const baseIndex = baseStore.selectionRelationshipIndex!;
  const origGetEntity = baseStore.getEntity.bind(baseStore);

  // 1. Legacy store (no selectionRelationshipIndex) past MAX_RELATIONSHIPS behind malformed #4:
  //    a) Unrelated tombstones (walls / non-typing IDs) must not reduce effective typing row count.
  const overByType = new Map(baseStore.entityIndex.byType);
  overByType.set('IFCRELDEFINESBYTYPE', new Array<number>(MAX_RELATIONSHIPS + 1).fill(15));
  let legacyReadsOf4 = 0;
  let legacyReadsOf15 = 0;
  const legacyOverStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: undefined,
    entityIndex: { ...baseStore.entityIndex, byType: overByType },
    getEntity(id: number) {
      if (id === 4) legacyReadsOf4++;
      if (id === 15) legacyReadsOf15++;
      return origGetEntity(id);
    },
  };
  const legacyBaseline = extractTypePropertiesOnDemand(baseStore, 1);
  const unrelatedTombstones = new Set<number>([2, 99]);
  for (let i = 5000; i < 5500; i++) unrelatedTombstones.add(i);
  const innerTombstoneView = new MutablePropertyView(null, 'm');
  const tombstoneView: MetadataReadView = {
    isDeleted: (id) => unrelatedTombstones.has(id) || innerTombstoneView.isDeleted(id),
    getTombstones: () => unrelatedTombstones,
    getNewEntities: () => innerTombstoneView.getNewEntities(),
    getNewEntity: (id) => innerTombstoneView.getNewEntity(id),
    getPositionalMutationsForEntity: (id) => innerTombstoneView.getPositionalMutationsForEntity(id),
    getAttributeMutationsForEntity: (id) => innerTombstoneView.getAttributeMutationsForEntity(id),
    getAttributeOverrideEntityIds: () => innerTombstoneView.getAttributeOverrideEntityIds(),
    getMutationRevision: () => innerTombstoneView.getMutationRevision(),
    getTypeMutations: () => innerTombstoneView.getTypeMutations(),
  };
  expect(readCurrentTypeQuantities(legacyOverStore, 1, tombstoneView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceeds the read limit'),
    value: null,
  });
  assertCurrentTypeId(legacyOverStore, 1, tombstoneView, undefined);
  expect(legacyReadsOf4).toBe(0);
  expect(legacyReadsOf15).toBe(0);
  assertCurrentTypeIdForProperties(legacyOverStore, 1, tombstoneView, 10);
  expect(extractTypePropertiesOnDemand(legacyOverStore, 1, tombstoneView)).toEqual(legacyBaseline);
  expect(legacyReadsOf4).toBe(0);
  expect(legacyReadsOf15).toBeLessThanOrEqual(1);

  //    b) View with getAttributeOverrideEntityIds and WITHOUT getTombstones must also refuse strict reads with 0 decodes
  //       while recovering local type properties within bounded reads.
  legacyReadsOf15 = 0;
  const noTombstonesView: MetadataReadView = {
    isDeleted: (id) => innerTombstoneView.isDeleted(id),
    getNewEntities: () => innerTombstoneView.getNewEntities(),
    getNewEntity: (id) => innerTombstoneView.getNewEntity(id),
    getPositionalMutationsForEntity: (id) => innerTombstoneView.getPositionalMutationsForEntity(id),
    getAttributeMutationsForEntity: (id) => innerTombstoneView.getAttributeMutationsForEntity(id),
    getAttributeOverrideEntityIds: () => innerTombstoneView.getAttributeOverrideEntityIds(),
    getMutationRevision: () => innerTombstoneView.getMutationRevision(),
    getTypeMutations: () => innerTombstoneView.getTypeMutations(),
  };
  expect(readCurrentTypeQuantities(legacyOverStore, 1, noTombstonesView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceeds the read limit'),
    value: null,
  });
  assertCurrentTypeId(legacyOverStore, 1, noTombstonesView, undefined);
  expect(legacyReadsOf4).toBe(0);
  expect(legacyReadsOf15).toBe(0);
  assertCurrentTypeIdForProperties(legacyOverStore, 1, noTombstonesView, 10);
  expect(extractTypePropertiesOnDemand(legacyOverStore, 1, noTombstonesView)).toEqual(legacyBaseline);
  expect(legacyReadsOf4).toBe(0);
  expect(legacyReadsOf15).toBeLessThanOrEqual(1);

  //    c) Legacy store with earlier malformed IfcRelDefinesByType #15 ahead of created rows
  //       crossing MAX_RELATION_REFERENCES must throw resource-limit ahead of malformed for strict reads;
  //       local property recovery keeps #1 null (rank-0 #15 has null target) while recovering #2 from #82.
  const legacyRefLimitStore: IfcDataStore = { ...baseStore, selectionRelationshipIndex: undefined };
  const legacyRefView = new MutablePropertyView(null, 'm');
  const legacyRefEditor = new StoreEditor(legacyRefLimitStore, legacyRefView);
  const halfBudget = Math.floor(MAX_RELATION_REFERENCES / 2) + 100;
  legacyRefEditor.setPositionalAttribute(15, 5, null);
  legacyRefEditor.addEntity('IfcRelDefinesByType', ['0000000000000000000081', null, null, null, new Array<string>(halfBudget).fill('#1'), '#10']);
  legacyRefEditor.addEntity('IfcRelDefinesByType', ['0000000000000000000082', null, null, null, new Array<string>(halfBudget).fill('#2'), '#10']);
  expect(readCurrentTypeQuantities(legacyRefLimitStore, 1, legacyRefView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('exceed the read limit'),
    value: null,
  });
  assertCurrentTypeId(legacyRefLimitStore, 1, legacyRefView, undefined);
  assertCurrentTypeId(legacyRefLimitStore, 2, legacyRefView, undefined);
  assertCurrentTypeIdForProperties(legacyRefLimitStore, 1, legacyRefView, null);
  expect(extractTypePropertiesOnDemand(legacyRefLimitStore, 1, legacyRefView)).toBeNull();
  assertCurrentTypeIdForProperties(legacyRefLimitStore, 2, legacyRefView, 10);
  expect(extractTypePropertiesOnDemand(legacyRefLimitStore, 2, legacyRefView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // 2. relationshipsPending: true with selectionRelationshipIndex present and
  //    LOADING_ROW_LIMIT < typeRows <= MAX_RELATIONSHIPS under malformed #4 (even with unrelated wall tombstones)
  //    must refuse strict reads with 0 decodes, recover local type properties, and restore strict reads once pending clears.
  const loadingRowLimit = 65_536;
  let pendingIndexedReads4 = 0;
  let pendingIndexedReads15 = 0;
  const pendingIndexedStore: IfcDataStore = {
    ...baseStore,
    relationshipsPending: true,
    selectionRelationshipIndex: {
      ...baseIndex,
      typeRows: loadingRowLimit + 1,
      typeRefusals: new Map([[4, 'Native type relationship target is unreadable']]),
    },
    getEntity(id: number) {
      if (id === 4) pendingIndexedReads4++;
      if (id === 15) pendingIndexedReads15++;
      return origGetEntity(id);
    },
  };
  const pendingIndexedView = new MutablePropertyView(null, 'm');
  const pendingIndexedEditor = new StoreEditor(pendingIndexedStore, pendingIndexedView);
  pendingIndexedEditor.removeEntity(2);
  pendingIndexedEditor.removeEntity(99);
  expect(readCurrentTypeQuantities(pendingIndexedStore, 1, pendingIndexedView)).toMatchObject({ status: 'unavailable', value: null });
  assertCurrentTypeId(pendingIndexedStore, 1, pendingIndexedView, undefined);
  expect(pendingIndexedReads4).toBe(0);
  expect(pendingIndexedReads15).toBe(0);
  assertCurrentTypeIdForProperties(pendingIndexedStore, 1, pendingIndexedView, 10);
  expect(extractTypePropertiesOnDemand(pendingIndexedStore, 1, pendingIndexedView)).toEqual(legacyBaseline);
  expect(pendingIndexedReads4).toBe(0);
  expect(pendingIndexedReads15).toBeLessThanOrEqual(1);

  pendingIndexedStore.relationshipsPending = undefined;
  assertCurrentTypeId(pendingIndexedStore, 1, pendingIndexedView, 10);
  expect(extractTypePropertiesOnDemand(pendingIndexedStore, 1, pendingIndexedView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // 3. Legacy relationshipsPending: true (no selectionRelationshipIndex) past LOADING_ROW_LIMIT behind malformed #4
  //    must refuse strict reads as still loading with 0 decodes while recovering local type properties.
  const pendingLegacyByType = new Map(baseStore.entityIndex.byType);
  pendingLegacyByType.set('IFCRELDEFINESBYTYPE', new Array<number>(loadingRowLimit + 1).fill(15));
  let pendingLegacyReads4 = 0;
  let pendingLegacyReads15 = 0;
  const pendingLegacyStore: IfcDataStore = {
    ...baseStore,
    selectionRelationshipIndex: undefined,
    relationshipsPending: true,
    entityIndex: { ...baseStore.entityIndex, byType: pendingLegacyByType },
    getEntity(id: number) {
      if (id === 4) pendingLegacyReads4++;
      if (id === 15) pendingLegacyReads15++;
      return origGetEntity(id);
    },
  };
  const pendingLegacyView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(pendingLegacyStore, 1, pendingLegacyView)).toMatchObject({
    status: 'unavailable',
    reason: expect.stringContaining('still loading'),
    value: null,
  });
  assertCurrentTypeId(pendingLegacyStore, 1, pendingLegacyView, undefined);
  expect(pendingLegacyReads4).toBe(0);
  expect(pendingLegacyReads15).toBe(0);
  assertCurrentTypeIdForProperties(pendingLegacyStore, 1, pendingLegacyView, 10);
  expect(extractTypePropertiesOnDemand(pendingLegacyStore, 1, pendingLegacyView)).toEqual(legacyBaseline);
  expect(pendingLegacyReads4).toBe(0);
  expect(pendingLegacyReads15).toBeLessThanOrEqual(1);
});

it('deferred property and quantity atoms remain readable on live views with mutation precedence and canonical getEntity', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'Wall-1',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALLTYPE('0000000000000000000011',$,'WT1',$,$,(#21,#31),$,$,$,.STANDARD.);
#12=IFCRELDEFINESBYTYPE('0000000000000000000012',$,$,$,(#10),#11);
#20=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('typeB'),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'P',$,(#20));
#30=IFCQUANTITYAREA('NetSideArea',$,$,20.,$);
#31=IFCELEMENTQUANTITY('0000000000000000000031',$,'Qto_WallBaseQuantities',$,$,(#30));
#40=IFCPROPERTYSINGLEVALUE('OccProp',$,IFCLABEL('occA'),$);
#41=IFCPROPERTYSET('0000000000000000000041',$,'P_Occ',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#10),#41);
#50=IFCQUANTITYLENGTH('Length',$,$,4.5,$);
#51=IFCELEMENTQUANTITY('0000000000000000000051',$,'Qto_Occ',$,$,(#50));
#52=IFCRELDEFINESBYPROPERTIES('0000000000000000000052',$,$,$,(#10),#51);
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, {
    disableWorkerScan: true,
    deferPropertyAtomIndex: true,
  });
  for (const id of [20, 30, 40, 50]) {
    expect(store.entityIndex.byId.has(id)).toBe(false);
    expect(store.deferredEntityIndex?.has(id)).toBe(true);
  }

  expect(extractTypePropertiesOnDemand(store, 10)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeB' });
  expect(extractTypeQuantitiesOnDemand(store, 10)?.quantities[0]?.quantities[0]).toMatchObject({ name: 'NetSideArea', value: 20 });
  expect(extractPropertiesOnDemand(store, 10)[0]?.properties[0]).toMatchObject({ name: 'OccProp', value: 'occA' });
  expect(readCurrentEntityQuantities(store, 10, 10)).toMatchObject({
    refused: false,
    sets: [expect.objectContaining({ name: 'Qto_Occ', quantities: [expect.objectContaining({ name: 'Length', value: 4.5 })] })],
  });

  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  editor.setAttribute(10, 'Name', 'Wall-Live');

  expect(extractTypePropertiesOnDemand(store, 10, view)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeB' });
  expect(readCurrentTypeQuantities(store, 10, view)).toMatchObject({
    status: 'available',
    value: {
      typeId: 11,
      quantities: [expect.objectContaining({ name: 'Qto_WallBaseQuantities', quantities: [expect.objectContaining({ name: 'NetSideArea', value: 20 })] })],
    },
  });
  expect(extractTypeEntityOwnQuantities(store, 11, view)[0]?.quantities[0]).toMatchObject({ name: 'NetSideArea', value: 20 });
  expect(extractPropertiesOnDemand(store, 10, view)[0]?.properties[0]).toMatchObject({ name: 'OccProp', value: 'occA' });
  expect(readCurrentEntityQuantities(store, 10, 10, view)).toMatchObject({
    refused: false,
    sets: [expect.objectContaining({ name: 'Qto_Occ', quantities: [expect.objectContaining({ name: 'Length', value: 4.5 })] })],
  });

  const maskedStore: IfcDataStore = {
    ...store,
    getEntity(id: number) {
      return id === 20 ? null : store.getEntity(id);
    },
  };
  expect(effectiveMetadataRecord(maskedStore, 20, view)).toBeNull();
  expect(effectiveMetadataRecord(store, 20, view)?.attributes[0]).toBe('B');

  const createdRow: ReturnType<MetadataReadView['getNewEntities']>[number] = {
    expressId: 20,
    type: 'IfcPropertySingleValue',
    attributes: ['B', null, { typed: { type: 'IfcLabel', value: 'createdWins' } }, null],
  };
  const createdView: MetadataReadView = {
    ...SOURCE_ONLY_VIEW,
    getMutationRevision: () => 1,
    getNewEntities: () => [createdRow],
    getNewEntity: (id: number) => (id === 20 ? createdRow : null),
  };
  expect(extractTypePropertiesOnDemand(store, 10, createdView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'createdWins' });

  editor.setPositionalAttribute(20, 2, { typed: { type: 'IfcLabel', value: 'typeEdited' } });
  expect(extractTypePropertiesOnDemand(store, 10, view)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeEdited' });

  editor.removeEntity(20);
  expect(effectiveMetadataRecord(store, 20, view)).toBeNull();
  expect(extractTypePropertiesOnDemand(store, 10, view)).toEqual({ typeId: 11, typeName: 'WT1', properties: [] });
});

it('in-place entityIndex and deferredEntityIndex swaps invalidate effectiveMetadataRecord and selection relationship caches at the same revision', async () => {
  const propText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#40=IFCWALL('0000000000000000000040',$,'W1',$,$,$,$,$,.NOTDEFINED.);
#41=IFCWALLTYPE('0000000000000000000041',$,'WT1',$,$,(#42),$,$,$,.STANDARD.);
#42=IFCPROPERTYSET('0000000000000000000042',$,'P',$,(#50));
#50=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('typeB'),$);
#51=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('typeZ'),$);
#56=IFCRELDEFINESBYTYPE('0000000000000000000056',$,$,$,(#40),#41);
ENDSEC;END-ISO-10303-21;`;
  const propStore = await new IfcParser().parseColumnar(new TextEncoder().encode(propText).buffer, { disableWorkerScan: true });
  const ref50 = propStore.entityIndex.byId.get(50)!;
  const ref51 = propStore.entityIndex.byId.get(51)!;
  const propView = new MutablePropertyView(null, 'm'), propEditor = new StoreEditor(propStore, propView);
  propEditor.setAttribute(40, 'Name', 'W1-Live');
  const rev = propView.getMutationRevision();

  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeB' });

  const remappedById = new Map(propStore.entityIndex.byId);
  remappedById.set(50, ref51);
  propStore.entityIndex = { ...propStore.entityIndex, byId: remappedById };
  expect(propView.getMutationRevision()).toBe(rev);
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeZ' });

  const removedById = new Map(propStore.entityIndex.byId);
  removedById.delete(50);
  propStore.entityIndex = { ...propStore.entityIndex, byId: removedById };
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)).toEqual({ typeId: 41, typeName: 'WT1', properties: [] });

  propStore.deferredEntityIndex = new Map([[50, ref50]]);
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeB' });
  propStore.deferredEntityIndex = new Map([[50, ref51]]);
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeZ' });
  delete propStore.deferredEntityIndex;
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)).toEqual({ typeId: 41, typeName: 'WT1', properties: [] });

  const relText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'W1',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'W2',$,$,$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0000000000000000000020',$,'WT1',$,$,$,$,$,$,.STANDARD.);
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10),#20);
#31=IFCRELDEFINESBYTYPE('0000000000000000000031',$,$,$,(#11),#20);
ENDSEC;END-ISO-10303-21;`;
  const relStore = await new IfcParser().parseColumnar(new TextEncoder().encode(relText).buffer, { disableWorkerScan: true });
  const ref10 = relStore.entityIndex.byId.get(10)!;
  const ref31 = relStore.entityIndex.byId.get(31)!;
  const relView = new MutablePropertyView(null, 'm'), relEditor = new StoreEditor(relStore, relView);
  relEditor.setAttribute(30, 'Name', 'RelEdited');

  expect(selectionRelationshipEditIds(relStore, relView).has(30)).toBe(true);
  expect([...selectionEditedRelationshipsForSubject(relStore, relView, 10, ['IFCRELDEFINESBYTYPE'])]).toEqual([30]);
  expect([...selectionEditedRelationshipsForSubject(relStore, relView, 11, ['IFCRELDEFINESBYTYPE'])]).toEqual([]);

  const remappedRel = new Map(relStore.entityIndex.byId);
  remappedRel.set(30, ref31);
  relStore.entityIndex = { ...relStore.entityIndex, byId: remappedRel };
  expect([...selectionEditedRelationshipsForSubject(relStore, relView, 10, ['IFCRELDEFINESBYTYPE'])]).toEqual([]);
  expect([...selectionEditedRelationshipsForSubject(relStore, relView, 11, ['IFCRELDEFINESBYTYPE'])]).toEqual([31]);

  const nonRelById = new Map(relStore.entityIndex.byId);
  nonRelById.set(30, ref10);
  relStore.entityIndex = { ...relStore.entityIndex, byId: nonRelById };
  expect(selectionRelationshipEditIds(relStore, relView).has(30)).toBe(false);

  const without30 = new Map(relStore.entityIndex.byId);
  without30.delete(30);
  relStore.entityIndex = { ...relStore.entityIndex, byId: without30 };
  relStore.deferredEntityIndex = new Map([[30, ref31]]);
  expect(selectionRelationshipEditIds(relStore, relView).has(30)).toBe(true);
});

it('in-place entityIndex and deferredEntityIndex swaps invalidate defined-set dangling and complex-quantity validity caches', async () => {
  const danglingText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'W1',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'W2',$,$,$,$,$,.NOTDEFINED.);
#20=IFCPROPERTYSET('0000000000000000000020',$,'P1',$,());
#21=IFCRELDEFINESBYPROPERTIES('0000000000000000000021',$,$,$,(#10),#20);
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#11),#20);
ENDSEC;END-ISO-10303-21;`;
  const base = await new IfcParser().parseColumnar(new TextEncoder().encode(danglingText).buffer, { disableWorkerScan: true });
  const ref20 = base.entityIndex.byId.get(20)!;
  const ref22 = base.entityIndex.byId.get(22)!;
  const emptyGraph = new RelationshipGraphBuilder().build();

  const editedStore: IfcDataStore = {
    ...base,
    relationships: emptyGraph,
    selectionRelationshipIndex: { ...base.selectionRelationshipIndex!, exceptionalSubjects: new Map(), retryTypeRows: [] },
  };
  const editView = new MutablePropertyView(null, 'm'), editEditor = new StoreEditor(editedStore, editView);
  editEditor.setAttribute(21, 'Name', 'Edited');
  expect(hasDanglingDefinedTarget(editedStore, 10, editView)).toBe(false);
  const editedWithout20 = new Map(editedStore.entityIndex.byId);
  editedWithout20.delete(20);
  editedStore.entityIndex = { ...editedStore.entityIndex, byId: editedWithout20 };
  expect(hasDanglingDefinedTarget(editedStore, 10, editView)).toBe(true);
  editedStore.deferredEntityIndex = new Map([[20, ref20]]);
  expect(hasDanglingDefinedTarget(editedStore, 10, editView)).toBe(false);

  const retryStore: IfcDataStore = {
    ...base,
    relationships: emptyGraph,
    selectionRelationshipIndex: { ...base.selectionRelationshipIndex!, exceptionalSubjects: new Map(), retryTypeRows: [21] },
  };
  const retryView = new MutablePropertyView(null, 'm');
  expect(hasDanglingDefinedTarget(retryStore, 10, retryView)).toBe(false);
  expect(hasDanglingDefinedTarget(retryStore, 10)).toBe(false);
  const retryWithout20 = new Map(retryStore.entityIndex.byId);
  retryWithout20.delete(20);
  retryStore.entityIndex = { ...retryStore.entityIndex, byId: retryWithout20 };
  expect(hasDanglingDefinedTarget(retryStore, 10, retryView)).toBe(true);
  expect(hasDanglingDefinedTarget(retryStore, 10)).toBe(true);
  const retryRemapped = new Map(retryWithout20);
  retryRemapped.set(21, ref22);
  retryStore.entityIndex = { ...retryStore.entityIndex, byId: retryRemapped };
  expect(hasDanglingDefinedTarget(retryStore, 10, retryView)).toBe(false);
  expect(hasDanglingDefinedTarget(retryStore, 11, retryView)).toBe(true);
  retryStore.deferredEntityIndex = new Map([[20, ref20]]);
  expect(hasDanglingDefinedTarget(retryStore, 11, retryView)).toBe(false);

  const complexText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'W1',$,$,$,$,$,.NOTDEFINED.);
#30=IFCQUANTITYLENGTH('Sub',$,$,1.5,$);
#31=IFCPHYSICALCOMPLEXQUANTITY('Group',$,(#30),'Layer',$,$);
#32=IFCELEMENTQUANTITY('0000000000000000000032',$,'Qto_Wall',$,$,(#31));
#33=IFCRELDEFINESBYPROPERTIES('0000000000000000000033',$,$,$,(#10),#32);
ENDSEC;END-ISO-10303-21;`;
  const qStore = await new IfcParser().parseColumnar(new TextEncoder().encode(complexText).buffer, {
    disableWorkerScan: true,
    deferPropertyAtomIndex: true,
  });
  expect(qStore.entityIndex.byId.has(30)).toBe(false);
  expect(qStore.deferredEntityIndex?.has(30)).toBe(true);
  const qView = new MutablePropertyView(null, 'm'), qEditor = new StoreEditor(qStore, qView);
  qEditor.setAttribute(10, 'Name', 'W1-Live');
  const origDeferred = qStore.deferredEntityIndex!;
  expect(readCurrentEntityQuantities(qStore, 10, 10, qView)).toMatchObject({ refused: false, ids: [32] });
  qStore.deferredEntityIndex = new Map();
  expect(readCurrentEntityQuantities(qStore, 10, 10, qView)).toMatchObject({ refused: true, ids: [32] });
  qStore.deferredEntityIndex = origDeferred;
  expect(readCurrentEntityQuantities(qStore, 10, 10, qView)).toMatchObject({ refused: false, ids: [32] });
});

it('memoizes per-subject lookup refusals across direct and legacy paths without breaking mixed null-member conventions or retryTypeRows scaling', async () => {
  const extraRels = Array.from({ length: 20 }, (_, i) =>
    `#${200 + i}=IFCRELDEFINESBYTYPE('${String(200 + i).padStart(22, '0')}',$,$,$,(#1),#10);`);
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'MixedNull',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'CleanSibling',$,$,$,$,$,.NOTDEFINED.);
#3=IFCWALL('0000000000000000000003',$,'Untyped',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
${extraRels.join('\n')}
#300=IFCRELDEFINESBYTYPE('0000000000000000000300',$,$,$,($,#1),#10);
#301=IFCRELDEFINESBYTYPE('0000000000000000000301',$,$,$,(#2),#10);
ENDSEC;END-ISO-10303-21;`;
  const directStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const legacyStore: IfcDataStore = { ...directStore, selectionRelationshipIndex: undefined };

  for (const store of [directStore, legacyStore]) {
    const view = new MutablePropertyView(null, 'm');
    expect(readCurrentTypeQuantities(store, 2, view)).toMatchObject({ status: 'available', value: expect.objectContaining({ typeId: 10 }) });
    assertCurrentTypeId(store, 2, view, 10);

    const getEdgesSpy = vi.spyOn(store.relationships.inverse, 'getEdges');
    try {
      for (let i = 0; i < 25; i++) {
        expect(readCurrentTypeQuantities(store, 1, view)).toMatchObject({ status: 'unavailable', value: null });
        assertCurrentTypeId(store, 1, view, undefined);
        expect(extractTypePropertiesOnDemand(store, 1, view)).toMatchObject({ typeId: 10, typeName: 'T1' });
        assertCurrentTypeId(store, 3, view, null);
      }
      const callsFor1 = getEdgesSpy.mock.calls.filter(([id, kind]) => id === 1 && kind === RelationshipType.DefinesByType).length;
      const callsFor3 = getEdgesSpy.mock.calls.filter(([id, kind]) => id === 3 && kind === RelationshipType.DefinesByType).length;
      // One strict lookup and one for the recorded assignments, both kept across the 25 repeats.
      expect(callsFor1).toBe(2);
      expect(callsFor3).toBe(1);
    } finally {
      getEdgesSpy.mockRestore();
    }
    expect(extractTypePropertiesOnDemand(store, 1, view)).toEqual(extractTypePropertiesOnDemand(store, 1));
  }

  // Unexpected transient source errors in lookup must NOT be memoized as permanent refusals.
  let failOnce = true;
  const origGetEntity = directStore.getEntity.bind(directStore);
  const transientStore: IfcDataStore = {
    ...directStore,
    getEntity(id: number) {
      if (id === 301 && failOnce) {
        failOnce = false;
        throw new Error('transient source read failure');
      }
      return origGetEntity(id);
    },
  };
  const transientView = new MutablePropertyView(null, 'm');
  expect(() => extractTypePropertiesOnDemand(transientStore, 2, transientView)).toThrow('transient source read failure');
  assertCurrentTypeId(transientStore, 2, transientView, 10);
  expect(extractTypePropertiesOnDemand(transientStore, 2, transientView)).toMatchObject({ typeId: 10, typeName: 'T1' });

  // retryTypeRows already decoded into editedBySubject must not be re-scanned for every subject lookup.
  const retryText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
${Array.from({ length: 30 }, (_, i) => `#${10 + i}=IFCWALL('${String(10 + i).padStart(22, '0')}',$,'W${i}',$,$,$,$,$,.NOTDEFINED.);`).join('\n')}
#100=IFCWALLTYPE('0000000000000000000100',$,'T1',$,$,(#101),$,$,$,.NOTDEFINED.);
#101=IFCPROPERTYSET('0000000000000000000101',$,'P',$,(#102));
#102=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
${Array.from({ length: 30 }, (_, i) => `#${200 + i}=IFCRELDEFINESBYTYPE('${String(200 + i).padStart(22, '0')}',$,$,$,(#${10 + i}),#100);`).join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const retryBase = await new IfcParser().parseColumnar(new TextEncoder().encode(retryText).buffer, { disableWorkerScan: true });
  const retryRows = Array.from({ length: 30 }, (_, i) => 200 + i);
  const retryStore: IfcDataStore = {
    ...retryBase,
    selectionRelationshipIndex: { ...retryBase.selectionRelationshipIndex!, retryTypeRows: retryRows },
  };
  const retryView = new MutablePropertyView(null, 'm');
  const byIdSpy = vi.spyOn(retryStore.entityIndex.byId, 'get');
  try {
    for (let i = 0; i < 30; i++) {
      expect(readCurrentTypeQuantities(retryStore, 10 + i, retryView)).toEqual({ status: 'available', reason: null, value: null });
      assertCurrentTypeId(retryStore, 10 + i, retryView, 100);
    }
    // Linear in retryRows (initial coverage decode), not quadratic N * R across 30 subjects.
    expect(byIdSpy.mock.calls.length).toBeGreaterThan(0);
    expect(byIdSpy.mock.calls.length).toBeLessThan(300);
  } finally {
    byIdSpy.mockRestore();
  }
});

it('rejects null-mixed RelatingType lists so source and live property readers agree while strict quantities refuse consistently', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'BadRelating',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('0000000000000000000002',$,'CleanSibling',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),($,#10));
#16=IFCRELDEFINESBYTYPE('0000000000000000000016',$,$,$,(#2),#10);
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');

  expect(store.relationships.inverse.getEdges(1, RelationshipType.DefinesByType)).toEqual([]);
  expect(store.selectionRelationshipIndex?.typeRefusals.has(15)).toBe(true);
  expect(extractTypePropertiesOnDemand(store, 1)).toBeNull();
  expect(extractTypePropertiesOnDemand(store, 1, view)).toBeNull();
  expect(extractTypeQuantitiesOnDemand(store, 1)).toBeNull();
  expect(readCurrentTypeQuantities(store, 1, view)).toMatchObject({ status: 'unavailable', value: null });
  expect(readCurrentTypeQuantities(store, 2, view)).toMatchObject({ status: 'unavailable', value: null });
  assertCurrentTypeId(store, 1, view, null);
  assertCurrentTypeId(store, 2, view, 10);
  expect(extractTypePropertiesOnDemand(store, 2, view)).toMatchObject({ typeId: 10, typeName: 'T1' });
});

it('charges malformed relationship members before scanning the next list (#14409)', async () => {
  const ids = [11, 12, 13];
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCPROPERTYSET('0000000000000000000002',$,'P',$,(#3));
#3=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('W'),$);
${ids.map(id => `#${id}=IFCRELDEFINESBYPROPERTIES('00000000000000000000${id}',$,$,$,(#1),#2);`).join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const base = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  for (const mode of ['legacy', 'retry', 'edited']) {
    let scans = 0;
    const members = new Array<number>(MAX_RELATION_REFERENCES / 2).fill(1);
    Object.defineProperty(members, 0, { get() { scans++; return 1; } });
    // Keep the decoded row identity but make its target unreadable after visiting the list.
    const store: IfcDataStore = {
      ...base,
      relationships: new RelationshipGraphBuilder().build(),
      selectionRelationshipIndex: mode === 'legacy' ? undefined : {
        ...base.selectionRelationshipIndex!, retryTypeRows: mode === 'retry' ? ids : [],
      },
      getEntity(id: number) {
        if (!ids.includes(id)) return base.getEntity(id);
        return { expressId: id, type: 'IFCRELDEFINESBYPROPERTIES', attributes: [null, null, null, null, members, null] };
      },
    };
    const view = new MutablePropertyView(null, 'm');
    if (mode === 'edited') {
      const editor = new StoreEditor(store, view);
      for (const id of ids) editor.setAttribute(id, 'Name', 'Edited');
    }
    scans = 0;
    expect(readCurrentTypeQuantities(store, 1, view), mode).toMatchObject({
      status: 'unavailable', reason: expect.stringContaining('exceed the read limit'), value: null,
    });
    expect(scans, mode).toBe(2);
  }
});

it('does not double-charge valid edited source relationships past half the reference limit (#14409)', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,(#11,#12),$,$,$,.NOTDEFINED.);
#11=IFCPROPERTYSET('0000000000000000000011',$,'P',$,(#13));
#12=IFCELEMENTQUANTITY('0000000000000000000012',$,'Qto_WallBaseQuantities',$,$,(#14));
#13=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#14=IFCQUANTITYAREA('NetSideArea',$,$,10.,$);
#15=IFCRELDEFINESBYTYPE('0000000000000000000015',$,$,$,(#1),#10);
#16=IFCRELDEFINESBYPROPERTIES('0000000000000000000016',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#12)));
ENDSEC;END-ISO-10303-21;`;
  const base = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const halfPlusOne = Math.floor(MAX_RELATION_REFERENCES / 2) + 1;
  const members = Array.from({ length: halfPlusOne }, (_, i) => i + 1);
  const editedMembers = Array.from({ length: halfPlusOne }, (_, i) => (i === 0 ? 1 : i + 1000));
  const store: IfcDataStore = {
    ...base,
    selectionRelationshipIndex: { ...base.selectionRelationshipIndex!, typeReferences: halfPlusOne + 1 },
    getEntity(id: number) {
      if (id !== 15) return base.getEntity(id);
      return { expressId: 15, type: 'IFCRELDEFINESBYTYPE', attributes: ['0000000000000000000015', null, null, null, members, 10] };
    },
  };
  const nameEditView = new MutablePropertyView(null, 'm');
  new StoreEditor(store, nameEditView).setAttribute(15, 'Name', 'Edited');
  expect(readCurrentTypeQuantities(store, 1, nameEditView)).toMatchObject({
    status: 'available',
    value: expect.objectContaining({ typeId: 10 }),
  });
  assertCurrentTypeId(store, 1, nameEditView, 10);

  const memberEditView = new MutablePropertyView(null, 'm');
  const memberEditor = new StoreEditor(store, memberEditView);
  memberEditor.setPositionalAttribute(15, 4, editedMembers);
  memberEditor.setPositionalAttribute(16, 5, { typed: { type: 'IfcPropertySetDefinitionSet', value: [12] } });
  expect(readCurrentTypeQuantities(store, 1, memberEditView)).toMatchObject({
    status: 'available',
    value: expect.objectContaining({ typeId: 10 }),
  });
  assertCurrentTypeId(store, 1, memberEditView, 10);
});

it('rejects nested relationship lists before copying their contents (#14409)', async () => {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCPROPERTYSET('0000000000000000000002',$,'P',$,(#3));
#3=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('W'),$);
#4=IFCRELDEFINESBYPROPERTIES('0000000000000000000004',$,$,$,(#1),#2);
ENDSEC;END-ISO-10303-21;`;
  const base = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  for (const slot of [4, 5]) {
    let scans = 0;
    const inner = new Array<number>(MAX_RELATION_REFERENCES).fill(1);
    Object.defineProperty(inner, 0, { get() { scans++; return 1; } });
    const attributes: IfcAttributeValue[] = [null, null, null, null, [1], 2];
    attributes[slot] = [inner];
    const store: IfcDataStore = {
      ...base, relationships: new RelationshipGraphBuilder().build(), selectionRelationshipIndex: undefined,
      getEntity(id: number) {
        return id === 4 ? { expressId: id, type: 'IFCRELDEFINESBYPROPERTIES', attributes } : base.getEntity(id);
      },
    };
    const result = readCurrentTypeQuantities(store, 1, new MutablePropertyView(null, 'm'));
    expect(scans).toBe(0);
    expect(result.status).toBe('unavailable');
  }
});

const definitionTargetCases: ReadonlyArray<readonly [string, 'legacy' | 'retry' | 'edited', (list: number[]) => IfcAttributeValue]> = [
  ['bare', 'legacy', (list) => list],
  ['bare', 'retry', (list) => list],
  ['bare', 'edited', (list) => list],
  ['typed-set', 'legacy', (list) => ['IFCPROPERTYSETDEFINITIONSET', list]],
  ['typed-set', 'edited', (list) => ['IFCPROPERTYSETDEFINITIONSET', list]],
  ['literal-typed-set', 'legacy', (list) => [{ literal: 'IFCPROPERTYSETDEFINITIONSET' }, list]],
  ['other-typed', 'legacy', (list) => ['IFCLABEL', list]],
];
for (const [shape, mode, wrap] of definitionTargetCases) {
  it(`charges oversized definition target lists before the next relationship: ${shape} ${mode} (#14409)`, async () => {
    const ids = [11, 12, 13];
    const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCPROPERTYSET('0000000000000000000002',$,'P',$,(#3));
#3=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('W'),$);
#4=IFCWALLTYPE('0000000000000000000004',$,'T1',$,$,$,$,$,$,.NOTDEFINED.);
${ids.map(id => `#${id}=IFCRELDEFINESBYPROPERTIES('00000000000000000000${id}',$,$,$,(#1),#2);`).join('\n')}
ENDSEC;END-ISO-10303-21;`;
    const base = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
    let scans = 0;
    const nonDefs = new Array<number>(MAX_RELATION_REFERENCES / 2).fill(1);
    Object.defineProperty(nonDefs, 0, { get() { scans++; return 1; } });
    const target = wrap(nonDefs);
    const store: IfcDataStore = {
      ...base,
      relationships: new RelationshipGraphBuilder().build(),
      selectionRelationshipIndex: mode === 'legacy' ? undefined : {
        ...base.selectionRelationshipIndex!, retryTypeRows: mode === 'retry' ? ids : [],
      },
      getEntity(id: number) {
        if (!ids.includes(id)) return base.getEntity(id);
        return { expressId: id, type: 'IFCRELDEFINESBYPROPERTIES', attributes: [null, null, null, null, [1], target] };
      },
    };
    const view = new MutablePropertyView(null, 'm');
    if (mode === 'edited') {
      const editor = new StoreEditor(store, view);
      for (const id of ids) editor.setAttribute(id, 'Name', 'Edited');
    }
    // Repeated targets count toward the raw limit without repeating metadata work.
    const deleted = vi.spyOn(view, 'isDeleted');
    scans = 0;
    expect(readCurrentTypeQuantities(store, 1, view), `${shape}:${mode}`).toMatchObject({
      status: 'unavailable', reason: expect.stringContaining('exceed the read limit'), value: null,
    });
    expect(scans, `${shape}:${mode}`).toBe(2);
    expect(deleted.mock.calls.filter(([id]) => id === 1).length).toBeLessThan(32);
    deleted.mockRestore();
  });
}

it('avoids invoking target getters on exhausted budgets and bounds lenient type-assignment scans (#14409)', async () => {
  const ids = [11, 12, 13];
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,$);
#2=IFCPROPERTYSET('0000000000000000000002',$,'P',$,(#3));
#3=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('W'),$);
${ids.map(id => `#${id}=IFCRELDEFINESBYPROPERTIES('00000000000000000000${id}',$,$,$,(#1),#2);`).join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const base = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

  // A 2-element target array with a getter at index 0 must not fire when the budget is already exhausted.
  let smallGetterScans = 0;
  const fullMembers = new Array<number>(MAX_RELATION_REFERENCES).fill(1);
  const twoTargets = [1, 1];
  Object.defineProperty(twoTargets, 0, { get() { smallGetterScans++; return 1; } });
  const exhaustedStore: IfcDataStore = {
    ...base,
    relationships: new RelationshipGraphBuilder().build(),
    selectionRelationshipIndex: undefined,
    getEntity(id: number) {
      if (id === 11) return { expressId: 11, type: 'IFCRELDEFINESBYPROPERTIES', attributes: [null, null, null, null, fullMembers, null] };
      if (id === 12) return { expressId: 12, type: 'IFCRELDEFINESBYPROPERTIES', attributes: [null, null, null, null, [1], twoTargets] };
      return base.getEntity(id);
    },
  };
  const exhaustedView = new MutablePropertyView(null, 'm');
  expect(readCurrentTypeQuantities(exhaustedStore, 1, exhaustedView)).toMatchObject({
    status: 'unavailable', reason: expect.stringContaining('exceed the read limit'), value: null,
  });
  expect(smallGetterScans).toBe(0);

  // Lenient type-assignment recovery behind a malformed property relationship must also charge before materializing.
  const lenientText = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#4=IFCRELDEFINESBYPROPERTIES('0000000000000000000004',$,$,$,(#1),$);
#10=IFCWALLTYPE('0000000000000000000010',$,'T1',$,$,$,$,$,$,.NOTDEFINED.);
${ids.map(id => `#${id}=IFCRELDEFINESBYTYPE('00000000000000000000${id}',$,$,$,(#1),#10);`).join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const lenientBase = await new IfcParser().parseColumnar(new TextEncoder().encode(lenientText).buffer, { disableWorkerScan: true });
  let lenientScans = 0;
  const lenientMembers = new Array<number>(MAX_RELATION_REFERENCES / 2).fill(1);
  Object.defineProperty(lenientMembers, 0, { get() { lenientScans++; return 1; } });
  const lenientStore: IfcDataStore = {
    ...lenientBase,
    selectionRelationshipIndex: { ...lenientBase.selectionRelationshipIndex!, typeReferences: 3 },
    getEntity(id: number) {
      if (!ids.includes(id)) return lenientBase.getEntity(id);
      return { expressId: id, type: 'IFCRELDEFINESBYTYPE', attributes: [null, null, null, null, lenientMembers, 10] };
    },
  };
  const lenientView = new MutablePropertyView(null, 'm');
  assertCurrentTypeId(lenientStore, 1, lenientView, undefined);
  expect(lenientScans).toBe(2);
});

// #14409: a relationship row must read the same whichever reader decoded it
// first. "warm" caches the row through an unguarded reader before the guarded
// one; "guarded-first" runs the guarded reader, then the unguarded one.
const NESTED_READ_ORDERS = ['cold', 'warm', 'guarded-first'] as const;
type NestedReadOrder = typeof NESTED_READ_ORDERS[number];

async function parseNestedMemberRows(rows: readonly string[]): Promise<IfcDataStore> {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'Other',$,$,$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0000000000000000000020',$,'First',$,$,(#22),$,$,$,.NOTDEFINED.);
#21=IFCWALLTYPE('0000000000000000000021',$,'Second',$,$,(#22),$,$,$,.NOTDEFINED.);
#22=IFCPROPERTYSET('0000000000000000000022',$,'P',$,(#23));
#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
${rows.join('\n')}
ENDSEC;END-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
}

function typeRow(id: number, members: string, target: string, description = '$'): string {
  return `#${id}=IFCRELDEFINESBYTYPE('00000000000000000000${id}',$,$,${description},${members},${target});`;
}

/** Runs a guarded reader twice in the given order and returns both answers. */
function readInOrder<T>(store: IfcDataStore, view: MetadataReadView, order: NestedReadOrder, guarded: () => T, row = 30): [T, T] {
  if (order === 'warm') effectiveMetadataRecord(store, row, view);
  const first = guarded();
  if (order === 'guarded-first') effectiveMetadataRecord(store, row, view);
  return [first, guarded()];
}

const EDITED_NESTED_MEMBERS: ReadonlyArray<IfcAttributeValue> = [['#10', []], [[], '#10'], ['#10', ['#11']], [10, []]];
// The parser links no element to a source row with one of these lists. `5` and
// `#5` decode alike, as do `*` and `$`, so only the recorded links tell them apart.
const UNLINKED_SOURCE_MEMBERS = ['(#10,())', '(#10,(#11))', '(#10,5)', '(5,#10)', '(#10,*)', "(#10,'x')", '(#10,.T.)', "(#10,IFCLABEL('x'))"];
const LINKED_SOURCE_MEMBERS = ['(#10,$)', '(#10,#99)'];

/** Marks an unrelated row as over the limit, so only the element's own rows are read. */
function withInventoryOverLimit(store: IfcDataStore): IfcDataStore {
  const index = store.selectionRelationshipIndex!;
  const typeRefusals = new Map(index.typeRefusals).set(39, 'Native type relationship references exceed the read limit');
  return { ...store, selectionRelationshipIndex: { ...index, typeRefusals } };
}

for (const order of NESTED_READ_ORDERS) {
  for (const [scope, prepare] of [['model-wide', (store: IfcDataStore) => store], ['element-only', withInventoryOverLimit]] as const) {
    it(`keeps readable members of an edited list with a nested list (${scope} recovery, ${order})`, async () => {
      const store = prepare(await parseNestedMemberRows([typeRow(30, '(#10)', '#20'), typeRow(39, '(#11)', '#21')]));
      for (const members of EDITED_NESTED_MEMBERS) {
        const view = new MutablePropertyView(null, 'm');
        const editor = new StoreEditor(store, view);
        editor.setPositionalAttribute(30, 4, members);
        editor.setAttribute(10, 'Name', 'Renamed');
        const types = readInOrder(store, view, order, () => extractTypePropertiesOnDemand(store, 10, view)?.typeId);
        expect(types, JSON.stringify(members)).toEqual([20, 20]);
        // The model-wide index must answer itself, not only through the element's rows.
        assertCurrentTypeId(store, 10, view, scope === 'model-wide' ? 20 : undefined);
        // The skipped member must not leak into the row other readers share.
        const shared = effectiveMetadataRecord(store, 30, view)?.attributes[4];
        expect(shared, JSON.stringify(members)).toEqual(members);
      }
    });

    it(`reads an unedited source row as the parser linked it (${scope} recovery, ${order})`, async () => {
      for (const members of [...UNLINKED_SOURCE_MEMBERS, ...LINKED_SOURCE_MEMBERS]) {
        const linked = LINKED_SOURCE_MEMBERS.includes(members);
        for (const later of [[], [typeRow(31, '(#10)', '#21')]]) {
          const store = prepare(await parseNestedMemberRows([typeRow(30, members, '#20'), ...later, typeRow(39, '(#11)', '#21')]));
          const expected = linked ? 20 : later.length > 0 ? 21 : undefined;
          expect(extractTypePropertiesOnDemand(store, 10)?.typeId, members).toBe(expected);
          for (const editedWall of [undefined, 10, 11]) {
            const view = new MutablePropertyView(null, 'm');
            if (editedWall !== undefined) new StoreEditor(store, view).setAttribute(editedWall, 'Name', 'Renamed');
            const types = readInOrder(store, view, order, () => extractTypePropertiesOnDemand(store, 10, view)?.typeId);
            expect(types, `${members} with ${later.length} later rows, edited wall ${editedWall}`).toEqual([expected, expected]);
            // Quantities take a plain number for an id, and refuse only this wall for `$`.
            const strict = members.includes('5') ? 20 : members.includes('$') ? undefined : expected ?? null;
            assertCurrentTypeId(store, 10, view, scope === 'model-wide' ? strict : undefined);
          }
        }
      }
    });
  }

  it(`refuses quantities for an authored row with an unexpected list (${order})`, async () => {
    const store = await parseNestedMemberRows([typeRow(39, '(#11)', '#21')]);
    for (const [description, members] of [[null, ['#10', ['#11']]], [['Text'], ['#10']]] as const) {
      const view = new MutablePropertyView(null, 'm');
      const row = new StoreEditor(store, view).addEntity('IfcRelDefinesByType',
        ['0000000000000000000040', null, null, description, members, '#20'] as IfcAttributeValue[]).expressId;
      const statuses = readInOrder(store, view, order, () => readCurrentTypeQuantities(store, 10, view).status, row);
      expect(statuses).toEqual(['unavailable', 'unavailable']);
      expect(extractTypePropertiesOnDemand(store, 10, view)?.typeId).toBe(20);
    }
  });

  it(`refuses quantities when replaced source coverage holds a nested list (${order})`, async () => {
    const parsed = await parseNestedMemberRows([typeRow(30, '(#10,(#11))', '#20')]);
    // Without its exceptional facts the replaced source row is read for coverage.
    const store: IfcDataStore = { ...parsed, selectionRelationshipIndex: {
      ...parsed.selectionRelationshipIndex!, unverifiedTypeRows: [], typeExceptionalReferences: new Map(), typeRefusals: new Map(),
    } };
    const view = new MutablePropertyView(null, 'm');
    new StoreEditor(store, view).setPositionalAttribute(30, 4, ['#10']);
    if (order === 'warm') effectiveMetadataRecord(store, 30, SOURCE_ONLY_VIEW);
    const statuses = readInOrder(store, view, order, () => readCurrentTypeQuantities(store, 10, view).status);
    expect(statuses).toEqual(['unavailable', 'unavailable']);
    expect(extractTypePropertiesOnDemand(store, 10, view)?.typeId).toBe(20);
  });
}
