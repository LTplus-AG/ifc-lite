/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { copyBatchInStore } from './copy-batch.js';

/** A project in metres, and a wall with a property that names millimetres itself. */
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('gap.ifc','',(''),(''),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,#9);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCWALL('2Z2BGIG3j5fRzbeoRb82L1',$,'Wall',$,$,#100,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(30.),#11);
#31=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('n'),$);
#40=IFCPROPERTYSET('3wkd_mjInDCfOthy7w_A60',$,'Pset_Own',$,(#30,#31));
#41=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M1',$,$,$,(#20),#40);
#100=IFCLOCALPLACEMENT($,#101);
#101=IFCAXIS2PLACEMENT3D(#102,$,$);
#102=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;`;

const parse = (bytes: Uint8Array) => new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });

it('a copy without a reader keeps the unit that an edited property names in the file (#14977)', async () => {
  const store = await parse(new TextEncoder().encode(IFC));
  const view = new MutablePropertyView(null, 'm');
  view.setProperty(20, 'Pset_Own', 'Gap', 40, PropertyValueType.Real);
  const copy = (id: number) => copyBatchInStore(store, new StoreEditor(store, view), [id], [{ offset: [0, 3, 0] }])[0].copyId;
  const first = copy(20), second = copy(first);
  const saved = await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  for (const id of [20, first, second]) {
    const members = extractPropertiesOnDemand(saved, id).flatMap(set => set.properties);
    expect.soft(members.map(member => member.name).sort(), `members of #${id}`).toEqual(['Gap', 'Note']);
    expect.soft(members.find(member => member.name === 'Gap'), `Gap of #${id}`).toMatchObject({ value: 40, unitSiScale: 0.001 });
    expect.soft(members.find(member => member.name === 'Note'), `Note of #${id}`).toMatchObject({ value: 'n' });
  }
});

it('a copy without a reader keeps the unit of a property renamed in a restored session (#14977)', async () => {
  const store = await parse(new TextEncoder().encode(IFC));
  const connected = new MutablePropertyView(null, 'm');
  connected.setOnDemandExtractor((id, current = connected, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence));
  connected.renameProperty([20], { psetName: 'Pset_Own', propName: 'Gap' }, { psetName: 'Pset_Own', propName: 'Gap2' });
  const view = new MutablePropertyView(null, 'm');
  const hash = { sourceContentHash: 'a'.repeat(64) };
  restoreOverlay(view, snapshotOverlay(connected, hash), hash);
  const copy = (id: number) => copyBatchInStore(store, new StoreEditor(store, view), [id], [{ offset: [0, 3, 0] }])[0].copyId;
  const first = copy(20), second = copy(first);
  const saved = await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  for (const id of [20, first, second]) {
    const members = extractPropertiesOnDemand(saved, id).flatMap(set => set.properties);
    expect.soft(members.map(member => member.name).sort(), `members of #${id}`).toEqual(['Gap2', 'Note']);
    expect.soft(members.find(member => member.name === 'Gap2'), `Gap2 of #${id}`).toMatchObject({ value: 30, unitSiScale: 0.001 });
    expect.soft(members.find(member => member.name === 'Note'), `Note of #${id}`).toMatchObject({ value: 'n' });
  }
});
