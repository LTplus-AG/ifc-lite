/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14643: a room inside another space had no storey until the file was edited,
 * so its first split was refused.
 */
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { effectiveStoreyId } from './edit/effective-storey.js';
import { splitElementInStore } from './element-split.js';
import { roomChainInStore } from './room-store.js';

const STOREY = 3, ROOM = 5, BATH = 7;
/** Storey #3 holds flat #4, which holds the 6 x 4 m room #5 and zone #6; the zone holds bath #7. */
const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#20),#21);
#2=IFCBUILDING('0000000000000000000002',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'L0',$,$,#30,$,$,.ELEMENT.,0.);
#4=IFCSPACE('0000000000000000000004',$,'Flat',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#5=IFCSPACE('0000000000000000000005',$,'Room',$,$,#31,#45,$,.ELEMENT.,.INTERNAL.,$);
#6=IFCSPATIALZONE('0000000000000000000006',$,'Wet zone',$,$,$,$,$,$);
#7=IFCSPACE('0000000000000000000007',$,'Bath',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#3,(#4));
#13=IFCRELAGGREGATES('0000000000000000000013',$,$,$,#4,(#5,#6));
#14=IFCRELAGGREGATES('0000000000000000000014',$,$,$,#6,(#7));
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#35,$);
#21=IFCUNITASSIGNMENT((#22));
#22=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#35);
#31=IFCLOCALPLACEMENT(#30,#35);
#35=IFCAXIS2PLACEMENT3D(#36,$,$);
#36=IFCCARTESIANPOINT((0.,0.,0.));
#40=IFCCARTESIANPOINT((3.,2.));
#41=IFCAXIS2PLACEMENT2D(#40,$);
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,6.,4.);
#43=IFCEXTRUDEDAREASOLID(#42,#35,#46,3.);
#44=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#43));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#46=IFCDIRECTION((0.,0.,1.));
ENDSEC;END-ISO-10303-21;`;

async function open() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  return { store, view, editor: new StoreEditor(store, view) };
}

it('a nested room is on the same storey before and after an unrelated edit', async () => {
  const { store, view, editor } = await open();
  const storeys = () => [ROOM, BATH].map((id) => effectiveStoreyId(store, view, id));
  expect(view.hasPendingChanges()).toBe(false);
  expect(storeys()).toEqual([STOREY, STOREY]);
  editor.setAttribute(2, 'Name', 'Renamed building');
  expect(view.hasPendingChanges()).toBe(true);
  expect(storeys()).toEqual([STOREY, STOREY]);
});

it('a nested room of an unedited file can be split', async () => {
  const { store, view, editor } = await open();
  expect(roomChainInStore(store, editor, ROOM)).toMatchObject({ ok: true, storeyId: STOREY });
  expect(view.hasPendingChanges()).toBe(false);
  const split = splitElementInStore(store, editor, ROOM, { kind: 'slab', a: [2, -1], b: [2, 5] });
  expect(split).toMatchObject({ sourceId: ROOM, storeyId: STOREY });
  expect([ROOM, split.addedId].map((id) => effectiveStoreyId(store, view, id))).toEqual([STOREY, STOREY]);
});
