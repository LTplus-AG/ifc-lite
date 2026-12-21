/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, RelationshipGraphBuilder, StringTable } from '@ifc-lite/data';
import { contiguousSourceBytes } from './source-bytes.js';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import {
  IfcParser,
  effectiveMetadataRecord,
  extractPropertiesOnDemand,
  extractTypeEntityOwnQuantities,
  extractTypePropertiesOnDemand,
  extractTypeQuantitiesOnDemand,
  readCurrentTypeQuantities,
} from './index.js';
import { readCurrentEntityQuantities } from './current-occurrence-quantities.js';
import { hasDanglingDefinedTarget } from './defined-set-order.js';
import { selectionEditedRelationshipsForSubject, selectionRelationshipEditIds } from './selection-relationship-edits.js';
import type { IfcDataStore } from './columnar-parser.js';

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
  expect(extractTypePropertiesOnDemand(store, 10, view)).toBeNull();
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
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)).toBeNull();

  propStore.deferredEntityIndex = new Map([[50, ref50]]);
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeB' });
  propStore.deferredEntityIndex = new Map([[50, ref51]]);
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)?.properties[0]?.properties[0]).toMatchObject({ name: 'B', value: 'typeZ' });
  delete propStore.deferredEntityIndex;
  expect(extractTypePropertiesOnDemand(propStore, 40, propView)).toBeNull();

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
