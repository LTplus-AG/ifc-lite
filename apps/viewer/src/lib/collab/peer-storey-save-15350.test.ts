/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { planStoreyReassignment } from '@ifc-lite/create';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { registerEntityPath } from './entity-paths.js';
import { applyRemoteAttribute } from './mutation-bridge.js';
import { treeBefore } from './tree-relations.js';

const parse = (file: string | Uint8Array) => new IfcParser().parseColumnar(
  (typeof file === 'string' ? new TextEncoder().encode(file) : Uint8Array.from(file)).buffer,
  { disableWorkerScan: true },
);

async function peer(relation: string) {
  const store = await parse(stepFile([
    "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
    '#5=IFCCARTESIANPOINT((0.,0.,0.));',
    '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
    "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
    '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#9=IFCUNITASSIGNMENT((#8));',
    '#12=IFCCARTESIANPOINT((0.,0.,3.));',
    '#13=IFCAXIS2PLACEMENT3D(#12,$,$);',
    '#14=IFCCARTESIANPOINT((0.,0.,-2.));',
    '#15=IFCAXIS2PLACEMENT3D(#5,$,$);',
    '#20=IFCLOCALPLACEMENT($,#6);',
    '#22=IFCLOCALPLACEMENT($,#13);',
    "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Lower',$,$,#20,$,$,.ELEMENT.,0.);",
    "#32=IFCBUILDINGSTOREY('1storey000000000000000',$,'Upper',$,$,#22,$,$,.ELEMENT.,3.);",
    "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#32));",
    relation,
    "#50=IFCWALL('0wall00000000000000000',$,'A',$,$,#60,$,$,$);",
    '#60=IFCLOCALPLACEMENT(#20,#6);',
  ]));
  const view = new MutablePropertyView(store.properties, 'peer');
  const receive = (id: number, name: string, value: unknown) =>
    assert.equal(applyRemoteAttribute(view, store, id, `bsi::ifc::prop::${name}`, value), null);
  const save = async (applyMutations = true) => parse((await exportModelStep({
    dataStore: store, modelId: 'peer', mutationView: view,
    options: { schema: 'IFC4', applyMutations }, scheduleState: null,
  })).content);
  return { store, view, receive, save };
}

it('#15350 a peer can plan the return move and save the received placement chain', async () => {
  const { store, view, receive, save } = await peer(
    "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  );
  function ref(id: number, key: string) {
    const path = roomPath(key);
    registerEntityPath(store, id, path);
    return { 'ifc-lite::entityPath': path };
  }
  // Upper Z = 3 plus local Z = −2 puts the wall one metre above Lower. The source alone gives zero.
  receive(41, 'RelatingStructure', ref(32, '1storey000000000000000'));
  receive(60, 'PlacementRelTo', ref(22, 'ifc-lite-ref-122'));
  receive(60, 'RelativePlacement', ref(15, 'ifc-lite-ref-115'));
  receive(15, 'Location', ref(14, 'ifc-lite-ref-114'));

  const plan = planStoreyReassignment(store, view, [50], 32, 30);
  assert.deepEqual(plan.placements[0].relative.o, [0, 0, 1]);
  const saved = await save();
  assert.equal(saved.spatialHierarchy?.elementToStorey.get(50), 32);
  assert.equal(saved.getEntity(50)?.attributes[5], 60);
  assert.deepEqual(saved.getEntity(60)?.attributes, [22, 15]);
  assert.equal(saved.getEntity(15)?.attributes[0], 14);
  assert.deepEqual(saved.getEntity(14)?.attributes[0], [0, 0, -2]);
});

for (const kind of ['IfcRelAggregates', 'IfcRelNests']) {
  it(`#15350 peer save omits ${kind} after its only child leaves`, async () => {
    const { store, view, receive, save } = await peer(
      `#41=${kind.toUpperCase()}('0rellink00000000000000',$,$,$,#30,(#50));`,
    );
    const linked = () => treeBefore(store, view, [41]).relations.get(41)?.children.has(50);
    assert.equal(linked(), true);
    receive(41, 'RelatedObjects', []);
    assert.equal(linked(), false);

    // Both IFC4 relationships require at least one RelatedObjects member.
    const saved = await save();
    assert.ok(saved.getEntity(50));
    assert.deepEqual(saved.getEntity(40)?.attributes[5], [30, 32]);
    assert.ok(!saved.getEntity(41), 'an empty room relationship must be omitted from STEP');
    assert.equal(linked(), false, 'the live relationship still exists with no children');
    assert.deepEqual((await save(false)).getEntity(41)?.attributes[5], [50]);

    // The next received list must reuse the same live relation after a save.
    const wall = roomPath('0wall00000000000000000');
    registerEntityPath(store, 50, wall);
    receive(41, 'RelatedObjects', [{ 'ifc-lite::entityPath': wall }]);
    assert.equal(linked(), true);
    assert.deepEqual((await save()).getEntity(41)?.attributes[5], [50]);
  });
}
