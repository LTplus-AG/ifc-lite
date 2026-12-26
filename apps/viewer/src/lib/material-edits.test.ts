/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  buildMaterialUsageIndex, extractMaterialPropertiesForMaterialId, extractQuantitiesOnDemand, extractTypeQuantitiesOnDemand, IfcParser, type IfcDataStore,
} from '@ifc-lite/parser';
import { loadEffectiveMaterialStores } from '@/hooks/useEffectiveMaterialStores';
import { materializeEffectiveIfcStore } from '@/lib/effective-ifc-store';
import { createModelMutationView } from '@/utils/model-mutation-view';

const guid = (id: number) => String(id).padStart(22, '0');

/** Two walls of one type. `Mixed` is the name of a property set and of a quantity set of #1; both hang on one relationship. */
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#100=IFCPROJECT('${guid(100)}',$,'P',$,$,$,$,$,$);
#1=IFCWALL('${guid(1)}',$,'A',$,$,$,$,$,.NOTDEFINED.);
#2=IFCWALL('${guid(2)}',$,'B',$,$,$,$,$,.NOTDEFINED.);
#3=IFCWALLTYPE('${guid(3)}',$,'T',$,$,(#30,#32),$,$,$,.NOTDEFINED.);
#4=IFCRELDEFINESBYTYPE('${guid(4)}',$,$,$,(#1,#2),#3);
#10=IFCMATERIAL('Concrete',$,$);
#11=IFCMATERIAL('Insulation',$,$);
#12=IFCMATERIALLAYER(#10,0.2,$,$,$,$,$);
#13=IFCMATERIALLAYER(#11,0.1,$,$,$,$,$);
#14=IFCMATERIALLAYERSET((#12,#13),'Layers',$);
#15=IFCRELASSOCIATESMATERIAL('${guid(15)}',$,$,$,(#1),#14);
#16=IFCRELASSOCIATESMATERIAL('${guid(16)}',$,$,$,(#2),#10);
#17=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCMASSDENSITYMEASURE(2400.),$);
#18=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#17),#10);
#20=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('p'),$);
#21=IFCPROPERTYSET('${guid(21)}',$,'Mixed',$,(#20));
#22=IFCQUANTITYVOLUME('NetVolume',$,$,12.,$);
#23=IFCELEMENTQUANTITY('${guid(23)}',$,'Mixed',$,$,(#22));
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#1),IFCPROPERTYSETDEFINITIONSET((#21,#23)));
#25=IFCPROPERTYSET('${guid(25)}',$,'Shared',$,(#20));
#26=IFCRELDEFINESBYPROPERTIES('${guid(26)}',$,$,$,(#1,#2),#25);
#30=IFCPROPERTYSET('${guid(30)}',$,'OfType',$,(#20));
#31=IFCQUANTITYVOLUME('NetVolume',$,$,5.,$);
#32=IFCELEMENTQUANTITY('${guid(32)}',$,'OfTypeQto',$,$,(#31));
ENDSEC;
END-ISO-10303-21;
`;
const parse = (model = MODEL) => new IfcParser().parseColumnar(new TextEncoder().encode(model).buffer as ArrayBuffer, { disableWorkerScan: true });

/** The store the material tree and the material totals read after `edit`. */
async function materialStore(edit: (view: MutablePropertyView) => void, model = MODEL): Promise<{ store: IfcDataStore; view: MutablePropertyView; read: IfcDataStore }> {
  const store = await parse(model), view = createModelMutationView(store, 'm');
  edit(view);
  const stores = await loadEffectiveMaterialStores([{ modelId: 'm', store, schemaVersion: 'IFC4' }], new Map([['m', view]]), 1);
  return { store, view, read: stores.get('m')! };
}

/** All that the two material views read from a store. */
const materialsOf = (store: IfcDataStore) => [...buildMaterialUsageIndex(store).values()].map((usage) => ({
  ...usage, sets: extractMaterialPropertiesForMaterialId(store, usage.id),
  quantities: usage.entries.map(({ entityId }) => [extractQuantitiesOnDemand(store, entityId), extractTypeQuantitiesOnDemand(store, entityId)]),
}));

const HARMLESS: [string, (view: MutablePropertyView) => void][] = [
  ['a changed property', (view) => { view.setProperty(1, 'Shared', 'P', 'q', PropertyValueType.String); }],
  ['a new property set', (view) => { view.setProperty(2, 'New', 'N', 1, PropertyValueType.Real); }],
  ['a deleted property', (view) => { view.deleteProperty(2, 'Shared', 'P'); }],
  ['a deleted property set', (view) => { view.deletePropertySet(1, 'Shared'); }],
  ['a property inherited from the type', (view) => { view.setProperty(1, 'OfType', 'P', 'own', PropertyValueType.String); }],
  ['a property in a set with the name of a quantity set', (view) => { view.setProperty(1, 'Mixed', 'P', 'q', PropertyValueType.String); }],
  ['a new name', (view) => { view.setAttribute(1, 'Name', 'Renamed'); }],
];

for (const [name, edit] of HARMLESS) {
  test(`${name} leaves the material views on the store of the file (#15259)`, async () => {
    const { store, view, read } = await materialStore(edit);
    assert.ok(view.hasPendingChanges());
    assert.equal(read, store, 'the whole model was written and read again');
    const materials = materialsOf(store);
    assert.equal(materials.length, 2);
    assert.deepEqual(materials, materialsOf(await materializeEffectiveIfcStore(store, view, 'IFC4')));
  });
}

const REACHING: [string, (view: MutablePropertyView) => void][] = [
  ['a changed quantity', (view) => { view.setQuantity(1, 'Mixed', 'NetVolume', 3, QuantityType.Volume); }],
  ['a quantity of another kind with the same number', (view) => { view.setQuantity(1, 'Mixed', 'NetVolume', 12, QuantityType.Weight); }],
  ['a quantity in another unit with the same number', (view) => { view.setQuantity(1, 'Mixed', 'NetVolume', 12, QuantityType.Volume, 'dm3'); }],
  ['a deleted quantity', (view) => { view.deleteQuantity(1, 'Mixed', 'NetVolume'); }],
  ['a quantity set deleted by its GlobalId', (view) => { view.deleteQuantitySet(1, 'Mixed', { globalId: guid(23) }); }],
  ['a new quantity set', (view) => { view.setQuantity(2, 'Qto', 'NetVolume', 3, QuantityType.Volume); }],
  ['a deleted quantity set', (view) => { view.deleteQuantitySet(1, 'Mixed'); }],
  ['another class', (view) => { view.setEntityType(1, 'IfcSlab'); }],
  ['a material name', (view) => { view.setAttribute(10, 'Name', 'Timber'); }],
  ['a material property', (view) => { view.setProperty(10, 'Pset_MaterialCommon', 'MassDensity', 1, PropertyValueType.Real); }],
  ['a property of the type', (view) => { view.setProperty(3, 'OfType', 'P', 'q', PropertyValueType.String); }],
  ['another material on an element', (view) => { view.setPositionalAttribute(16, 5, '#11'); }],
  ['a deleted element', (view) => { view.deleteEntity(2); }],
  ['a harmless edit next to one that is not', (view) => { view.setAttribute(1, 'Name', 'x'); view.setQuantity(2, 'Qto', 'NetVolume', 3, QuantityType.Volume); }],
];

for (const [name, edit] of REACHING) {
  test(`${name} is read from a copy with the edits written in (#15259)`, async () => {
    const { store, read } = await materialStore(edit);
    assert.notEqual(read, store);
  });
}

test('taking the last reaching edit back returns to the store of the file (#15259)', async () => {
  const { store, read } = await materialStore((view) => {
    view.setProperty(1, 'New', 'N', 1, PropertyValueType.Real);
    view.setEntityType(1, 'IfcSlab');
    view.removeTypeMutation(1);
  });
  assert.equal(read, store);
});

test('a harmless edit of an element with unreadable quantities still shows its materials (#15259)', async () => {
  for (const members of ['$', "'text'", '#22', '((#22))']) {
    const model = MODEL.replace("'Mixed',$,$,(#22))", `'Mixed',$,$,${members})`);
    assert.notEqual(model, MODEL);
    const { store, view, read } = await materialStore((edited) => { edited.setAttribute(1, 'Name', 'Renamed'); }, model);
    assert.throws(() => view.getQuantitiesForEntity(1), members);
    assert.notEqual(read, store, members);
    assert.deepEqual([...buildMaterialUsageIndex(read).values()], [...buildMaterialUsageIndex(store).values()], members);
  }
});
