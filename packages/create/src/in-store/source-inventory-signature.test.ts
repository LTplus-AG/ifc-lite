// SPDX-License-Identifier: MPL-2.0
import { expect, it, vi } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { hostOpeningCandidates } from './host-opening-candidates.js';
import { orderedWallJoinCandidates } from './wall-join-order.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { readStoreyInventory } from './storey/storey-model.js';
import { newStorey, parse } from './wall-join-mesh.oracle.js';

it('#10420 source inventories tolerate a missing columnar entities table', async () => {
  const { store: original, view, storeyId } = await newStorey();
  const store = { ...original };
  Reflect.deleteProperty(store, 'entities');
  const reader = new AnchorEntityReader(store, view);
  expect.soft(() => [...hostOpeningCandidates(store, storeyId, view)]).not.toThrow();
  expect.soft(() => [...orderedWallJoinCandidates(store, view, new Set([storeyId]), reader)]).not.toThrow();
  expect(readStoreyInventory(store, view).storeys.map(row => row.expressId)).toContain(storeyId);
});

it('#13362 finds only the selected wall’s source joins without an overlay or a class walk', async () => {
  const store = await parse(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('joins.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#4=IFCPROJECT('0proj00000000000000001',$,'Wall joins',$,$,$,$,$,$);
#1=IFCWALL('0wall00000000000000001',$,'A',$,$,$,$,$,.STANDARD.);
#2=IFCWALL('0wall00000000000000002',$,'B',$,$,$,$,$,.STANDARD.);
#3=IFCWALL('0wall00000000000000003',$,'C',$,$,$,$,$,.STANDARD.);
#10=IFCRELCONNECTSPATHELEMENTS('0join00000000000000001',$,$,$,$,#1,#2,(),(),.ATSTART.,.ATEND.);
#11=IFCRELCONNECTSPATHELEMENTS('0join00000000000000002',$,$,$,$,#2,#3,(),(),.ATSTART.,.ATEND.);
ENDSEC;
END-ISO-10303-21;`);
  const walls = new Set([1]);
  const reader = new AnchorEntityReader(store, null);
  const classWalk = vi.spyOn(reader, 'ids');
  const bounded = [...orderedWallJoinCandidates(store, null, walls, reader)];
  expect(classWalk).not.toHaveBeenCalled();
  classWalk.mockRestore();
  expect(bounded).toEqual([10]);
  const view = new MutablePropertyView(null, 'empty');
  expect([...orderedWallJoinCandidates(store, view, walls, new AnchorEntityReader(store, view))]).toEqual(bounded);
});
