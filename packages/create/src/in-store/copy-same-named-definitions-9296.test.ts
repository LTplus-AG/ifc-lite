/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it, expect } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, QuantityTableBuilder, QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { copyBatchInStore } from './copy-batch.js';

// #9296: the #40/#71 Custom_B graph from the shared-set export regression,
// with a simple placement so the wall also exercises the real copy path.
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('same-named-copy.ifc','',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,#100,$,$,$);
#21=IFCWALL('2Z2BGIG3j5fRzbeoRb82L2',$,'Wall B',$,$,#100,$,$,$);
#22=IFCWALL('2Z2BGIG3j5fRzbeoRb82L3',$,'Wall C',$,$,#100,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('B1',$,IFCLABEL('b1'),$);
#31=IFCPROPERTYLISTVALUE('Layers',$,(IFCLABEL('p'),IFCLABEL('q')),$);
#32=IFCPROPERTYENUMERATION('FireClassEnum',(IFCLABEL('A'),IFCLABEL('B')),$);
#33=IFCPROPERTYENUMERATEDVALUE('FireClass',$,(IFCLABEL('A')),#32);
#34=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(2.),IFCREAL(1.),$,$);
#35=IFCPROPERTYTABLEVALUE('Curve',$,(IFCREAL(1.),IFCREAL(2.)),(IFCREAL(10.),IFCREAL(20.)),$,$,$,$);
#36=IFCPROPERTYSINGLEVALUE('C1',$,IFCLABEL('c1'),$);
#37=IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#36));
#38=IFCPROPERTYREFERENCEVALUE('Doc',$,$,#39);
#39=IFCDOCUMENTREFERENCE($,$,'Spec',$,$);
#40=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A60',$,'Custom_B',$,(#30,#31,#33,#34,#35,#37,#38));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20,#21,#22),#40);
#70=IFCPROPERTYSINGLEVALUE('B1',$,IFCLABEL('second'),$);
#71=IFCPROPERTYSET('1yqM3I0Wn6ah7BCQg6Cf_V',$,'Custom_B',$,(#70));
#72=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#20),#71);
#100=IFCLOCALPLACEMENT($,#101);
#101=IFCAXIS2PLACEMENT3D(#102,$,$);
#102=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

it('#9296 copying edited #40 retains distinct same-named #71 and untouched shared owners', async () => {
  const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const store = await parse(new TextEncoder().encode(IFC)), view = new MutablePropertyView(null, 'copy');
  view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
  view.setProperty(20, 'Custom_B', 'B1', 'edited');
  const save = () => new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
  const sets = (data: typeof store, id: number) => extractPropertiesOnDemand(data, id).filter(set => set.name === 'Custom_B');
  const history = view.getMutationCount();
  const copy = recordCompoundMutation(view, draft => copyBatchInStore(store, new StoreEditor(store, draft),
    [20], [{ offset: [0, 3, 0] }])[0].copyId);
  const reopened = await parse(save());
  expect(sets(reopened, copy)).toHaveLength(2);
  expect(sets(reopened, copy).map(set => set.properties.find(member => member.name === 'B1')?.value)).toEqual(['edited', 'second']);
  expect(sets(reopened, copy).map(set => set.properties)).toEqual(sets(reopened, 20).map(set => set.properties));
  // Equal is not enough: both once lost the value of `Range` (#15377).
  for (const id of [20, copy]) {
    expect(sets(reopened, id)[0].properties.filter(member => member.name !== 'B1'))
      .toEqual(sets(store, 20)[0].properties.filter(member => member.name !== 'B1'));
  }
  for (const id of [21, 22]) {
    expect(sets(reopened, id)).toHaveLength(1);
    expect(sets(reopened, id)[0].properties).toEqual(sets(store, id)[0].properties);
  }
  undoRecordedMutationOperations(view, 1, () => { throw new Error('The copy must undo as one operation'); });
  expect(view.getMutationCount()).toBe(history);
  const undone = await parse(save());
  expect(undone.entities.getTypeName(copy)).toBe('Unknown');
  expect(sets(undone, 20).map(set => set.properties)).toEqual(sets(reopened, 20).map(set => set.properties));
});

it.each(['update', 'delete'] as const)('preserves untouched property classes on readerless copies after %s (#14977)', async edit => {
  const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const store = await parse(new TextEncoder().encode(IFC));
  const view = new MutablePropertyView(null, 'm');
  // #21 has just the first set. Its six other members each use a different IfcProperty subtype.
  view.setProperty(21, 'Custom_B', 'B1', 'edited');
  if (edit === 'delete') view.deleteProperty(21, 'Custom_B', 'B1');
  const copy = (id: number) => copyBatchInStore(store, new StoreEditor(store, view), [id], [{ offset: [0, 3, 0] }])[0].copyId;
  const first = copy(21), second = copy(first);
  const saved = await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const original = extractPropertiesOnDemand(store, 21)[0].properties;
  const untouched = original.filter(p => p.name !== 'B1');
  expect(untouched.find(p => p.name === 'Layers')).toMatchObject({ structure: 'list', values: ['p', 'q'] });
  for (const id of [21, first, second]) {
    const members = extractPropertiesOnDemand(saved, id).flatMap(s => s.properties);
    expect.soft(members.filter(p => p.name === 'B1').map(p => p.value), `B1 of #${id}`).toEqual(edit === 'delete' ? [] : ['edited']);
    expect.soft(members.filter(p => p.name !== 'B1'), `other members of #${id}`).toEqual(untouched);
  }
  expect(extractPropertiesOnDemand(saved, 22)[0].properties).toEqual(original);
});

const ROOM_SETS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('same-named-room-sets.ifc','',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall A',$,$,#100,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('RelProp',$,IFCLABEL('from-rel-pset'),$);
#40=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A60',$,'Overlap_P',$,(#30));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20),#40);
#50=IFCQUANTITYLENGTH('RelLen',$,$,4.2,$);
#60=IFCELEMENTQUANTITY('1yqM3I0Wn6ah7BCQg6Cf_V',$,'Overlap_Q',$,$,(#50));
#61=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M3',$,$,$,(#20),#60);
#100=IFCLOCALPLACEMENT($,#101);
#101=IFCAXIS2PLACEMENT3D(#102,$,$);
#102=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

it('#14903 copying a room model keeps same-named property and quantity sets across edits and related definitions on export', async () => {
  const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  const store = await parse(new TextEncoder().encode(ROOM_SETS_IFC));
  const props = new PropertyTableBuilder(store.strings);
  props.add({ entityId: 20, psetName: 'Overlap_P', psetGlobalId: '', propName: 'RelProp', propType: PropertyValueType.Label, value: 'from-rel-pset' });
  props.add({ entityId: 20, psetName: 'Overlap_Q', psetGlobalId: '', propName: 'RoomProp', propType: PropertyValueType.Label, value: 'from-room-pset' });
  props.add({ entityId: 20, psetName: 'Edited_P', psetGlobalId: '', propName: 'Note', propType: PropertyValueType.Label, value: 'before' });
  props.add({ entityId: 20, psetName: 'Edited_Q', psetGlobalId: '', propName: 'Note', propType: PropertyValueType.Label, value: 'untouched' });
  const qtys = new QuantityTableBuilder(store.strings);
  qtys.add({ entityId: 20, qsetName: 'Overlap_Q', quantityName: 'RelLen', quantityType: QuantityType.Length, value: 4.2 });
  qtys.add({ entityId: 20, qsetName: 'Overlap_P', quantityName: 'RoomLen', quantityType: QuantityType.Length, value: 3.5 });
  qtys.add({ entityId: 20, qsetName: 'Edited_P', quantityName: 'Length', quantityType: QuantityType.Length, value: 6 });
  qtys.add({ entityId: 20, qsetName: 'Edited_Q', quantityName: 'Length', quantityType: QuantityType.Length, value: 7 });
  store.properties = props.build();
  store.quantities = qtys.build();
  store.sharedFile = { schemaVersion: 'IFC4', records: new Map() };
  const view = new MutablePropertyView(store.properties, 'copy');
  view.setQuantityExtractor(id => store.quantities.getForEntity(id));
  view.setProperty(20, 'Edited_P', 'Note', 'edited');
  view.setQuantity(20, 'Edited_Q', 'Length', 9, QuantityType.Length);
  const copy = copyBatchInStore(store, new StoreEditor(store, view), [20], [{ offset: [0, 3, 0] }])[0].copyId;
  const reopened = await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const psets = extractPropertiesOnDemand(reopened, copy);
  const qsets = extractQuantitiesOnDemand(reopened, copy);
  expect(psets.filter(set => set.name === 'Overlap_P')).toHaveLength(1);
  expect(psets.find(set => set.name === 'Overlap_P')?.properties.find(p => p.name === 'RelProp')?.value).toBe('from-rel-pset');
  expect(psets.find(set => set.name === 'Overlap_Q')?.properties.find(p => p.name === 'RoomProp')?.value).toBe('from-room-pset');
  expect(psets.find(set => set.name === 'Edited_P')?.properties.find(p => p.name === 'Note')?.value).toBe('edited');
  expect(psets.find(set => set.name === 'Edited_Q')?.properties.find(p => p.name === 'Note')?.value).toBe('untouched');
  expect(qsets.filter(set => set.name === 'Overlap_Q')).toHaveLength(1);
  expect(qsets.find(set => set.name === 'Overlap_Q')?.quantities.find(q => q.name === 'RelLen')?.value).toBeCloseTo(4.2, 6);
  expect(qsets.find(set => set.name === 'Overlap_P')?.quantities.find(q => q.name === 'RoomLen')?.value).toBeCloseTo(3.5, 6);
  expect(qsets.find(set => set.name === 'Edited_P')?.quantities.find(q => q.name === 'Length')?.value).toBeCloseTo(6, 6);
  expect(qsets.find(set => set.name === 'Edited_Q')?.quantities.find(q => q.name === 'Length')?.value).toBeCloseTo(9, 6);
});

it('#14903 charges shared sets across one whole batch and starts fresh on the same editor', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ROOM_SETS_IFC).buffer, { disableWorkerScan: true });
  const props = new PropertyTableBuilder(store.strings);
  // A related set is inspected for every copy, even when its relationship supplies the values.
  for (let i = 0; i < 5_000; i++) props.add({
    entityId: 20, psetName: 'Overlap_P', psetGlobalId: '', propName: 'P' + i, propType: PropertyValueType.Label, value: 'v',
  });
  store.properties = props.build();
  store.sharedFile = { schemaVersion: 'IFC4', records: new Map() };
  const view = new MutablePropertyView(store.properties, 'copy'), editor = new StoreEditor(store, view);
  const copy = (count: number) => copyBatchInStore(store, editor, [20],
    Array.from({ length: count }, (_, i) => ({ offset: [0, i + 1, 0] })));
  const before = view.getNewEntities().length;
  expect(() => copy(10)).toThrow(/50000 values in one operation/);
  expect(view.getNewEntities()).toHaveLength(before);
  expect(copy(6)).toHaveLength(6);
  expect(copy(6)).toHaveLength(6);
});
