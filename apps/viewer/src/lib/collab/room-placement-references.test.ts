/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { planStoreyReassignment, reassignElementsToStoreyInStore } from '@ifc-lite/create';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { useViewerStore } from '@/store';
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { fakeSession, joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from './mutation-bridge.js';
import { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create.js';

const UPPER_GUID = '1storey000000000000000';
const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  '#12=IFCCARTESIANPOINT((0.,0.,3.));', '#13=IFCAXIS2PLACEMENT3D(#12,$,$);',
  '#20=IFCLOCALPLACEMENT($,#6);', '#22=IFCLOCALPLACEMENT($,#13);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Lower',$,$,#20,$,$,.ELEMENT.,0.);",
  `#32=IFCBUILDINGSTOREY('${UPPER_GUID}',$,'Upper',$,$,#22,$,$,.ELEMENT.,3.);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#32));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#50=IFCWALL('0wall00000000000000000',$,'A',$,$,#60,$,$,$);",
  "#51=IFCWALL('1wall00000000000000000',$,'B',$,$,#61,$,$,$);",
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);',
  "#70=IFCPRODUCTDEFINITIONSHAPE('Shape',$,(#71));",
  "#71=IFCSHAPEREPRESENTATION(#7,'Body','Point',(#5));",
]);
const parse = (text: string | Uint8Array) => new IfcParser().parseColumnar(
  (typeof text === 'string' ? new TextEncoder().encode(text) : Uint8Array.from(text)).buffer,
  { disableWorkerScan: true },
);

afterEach(leaveRoom);

async function nativePeer(authorDoc: RoomDoc) {
  const peer = collab.createCollabDoc();
  const source = await parse(STEP);
  const view = new MutablePropertyView(source.properties, 'peer');
  const rejected: string[] = [];
  const sync = () => roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(authorDoc));
  sync();
  registerStoreSlot(source, roomSlotRef(0));
  const detach = attachRemoteApply(
    { ...collab, XFORMOP_KEY: collab.USD_XFORMOP, placementFromXformOp: () => null },
    fakeSession(peer),
    () => ({ modelId: 'peer', store: source }),
    {
      isLocallyDeleted: (_model, id) => view.isDeleted(id),
      onRejectedWrite: reason => rejected.push(reason),
      onEntityCreate: (_target, path, type, attrs, sourceId) =>
        createRemoteOverlayEntity(source, view, path, type, attrs, reason => rejected.push(reason), sourceId),
      onEntityDelete: (_model, id) => { deleteRemoteOverlayEntity(source, view, id); },
      onProperty: () => {},
      onPropertyDelete: () => {},
      onAttribute: (_model, id, name, value) => {
        const reason = applyRemoteAttribute(view, source, id, name, value);
        if (reason) rejected.push(reason);
      },
    },
  );
  const download = async () => parse((await exportModelStep({
    dataStore: source, modelId: 'peer', mutationView: view, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  })).content);

  return { peer, source, view, rejected, sync, detach, download };
}

it('#15350 a STEP peer receives a wall move, a storey elevation change and Undo', async () => {
  const author = await joinRoom(STEP, { owner: true });
  const { peer, source, view, rejected, sync, detach, download } = await nativePeer(author.doc);
  try {
    recordModellingCommit(useViewerStore, author.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, [50], 30, 32));
    sync();
    assert.deepEqual(rejected, []);
    assert.equal(view.getPositionalMutationsForEntity(22)?.get(1), '#13');
    assert.equal(view.getPositionalMutationsForEntity(13)?.get(0), '#12');
    assert.doesNotThrow(() => planStoreyReassignment(source, view, [51], 30, 32));

    const elevationEdit = collab.createCollabDoc();
    roomYjs.applyUpdate(elevationEdit, roomYjs.encodeStateAsUpdate(peer));
    collab.setAttribute(elevationEdit, roomPath('ifc-lite-ref-12'), 'bsi::ifc::prop::Coordinates', [0, 0, 7]);
    roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(elevationEdit));
    roomYjs.applyUpdate(author.doc, roomYjs.encodeStateAsUpdate(elevationEdit));
    elevationEdit.destroy();
    assert.deepEqual(useViewerStore.getState().mutationViews.get(author.modelId)?.getPositionalMutationsForEntity(12)?.get(0), [0, 0, 7]);
    assert.deepEqual(rejected, []);
    assert.deepEqual(view.getPositionalMutationsForEntity(12)?.get(0), [0, 0, 7]);
    const saved = await download();
    assert.deepEqual(saved.getEntity(12)?.attributes[0], [0, 0, 7]);
    assert.equal(saved.getEntity(13)?.attributes[0], 12);
    assert.equal(saved.getEntity(22)?.attributes[1], 13);
    assert.equal(saved.spatialHierarchy?.elementToStorey.get(50), 32);

    useViewerStore.getState().undo(author.modelId);
    sync();
    const undone = await download();
    assert.equal(undone.spatialHierarchy?.elementToStorey.get(50), 30);
    assert.equal(undone.getEntity(22)?.attributes[1], 13);
  } finally {
    detach();
    peer.destroy();
  }
});

it('#15350 moving the elevation in the Storeys manager reaches the STEP peer', async () => {
  const author = await joinRoom(STEP, { owner: true });
  const { peer, rejected, sync, detach, download } = await nativePeer(author.doc);
  try {
    const outcome = commitStoreyOp(useViewerStore, author.modelId, {
      kind: 'level', edit: { kind: 'elevation', storeyId: 32, Elevation: 7 },
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    sync();
    assert.deepEqual(rejected, []);
    const saved = await download();
    const placementId = Number(saved.getEntity(32)?.attributes[5]);
    const axisId = Number(saved.getEntity(placementId)?.attributes[1]);
    const pointId = Number(saved.getEntity(axisId)?.attributes[0]);
    assert.deepEqual(saved.getEntity(pointId)?.attributes[0], [0, 0, 7]);
    assert.equal(saved.getEntity(32)?.attributes[9], 7);
  } finally {
    detach();
    peer.destroy();
  }
});

it('#15350 a saved room reports a damaged placement and Download IFC keeps the valid source reference', async () => {
  const path = roomPath(UPPER_GUID);
  const wallPath = roomPath('0wall00000000000000000');
  const owner = await joinRoom(STEP, {
    owner: true,
    beforeJoin: doc => {
      collab.setAttribute(doc, path, 'bsi::ifc::prop::ObjectPlacement', '[object Object]');
      collab.setEntityPlacement(doc, wallPath, { location: [2, 0, 0] });
    },
  });
  const doc = collab.createCollabDoc();
  const { reconstructor, store, notices } = joiner(doc, owner.blobs, 'reopened');
  try {
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(owner.doc));
    await reconstructor.reconstruct();
    const model = [...store.get().models.values()][0];
    assert.ok(model?.ifcDataStore);
    const localId = entityForPath(model.ifcDataStore, path);
    assert.ok(localId !== null);
    assert.notEqual(model.ifcDataStore.getEntity(localId)?.attributes[5], '[object Object]');
    assert.ok(notices.some(notice => notice.includes('expected IFC references in this room attribute')));
    const saved = await exportModelStep({
      dataStore: model.ifcDataStore, modelId: model.id, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
    });
    const reopened = await parse(saved.content);
    assert.equal(reopened.getEntity(32)?.attributes[5], 22);
    const localWall = entityForPath(model.ifcDataStore, wallPath);
    assert.ok(localWall && localWall !== 50, 'the reopened room renumbers the wall');
    const placement = Number(reopened.getEntity(50)?.attributes[5]);
    const axis = Number(reopened.getEntity(placement)?.attributes[1]);
    const point = Number(reopened.getEntity(axis)?.attributes[0]);
    assert.deepEqual(reopened.getEntity(point)?.attributes[0], [2, 0, 0], 'a valid moved placement survives reopening and remapping');
  } finally {
    doc.destroy();
  }
});

it('#15350 refuses unknown structured attributes without breaking reference arrays or null values', async () => {
  const source = await parse(STEP);
  registerStoreSlot(source, roomSlotRef(0));
  const view = new MutablePropertyView(source.properties, 'peer');
  assert.match(applyRemoteAttribute(view, source, 50, 'usd::xformop', { transform: [[1]] }) ?? '', /no IFC slot/);
  assert.match(applyRemoteAttribute(view, source, 22, 'RelativePlacement', { unexpected: true }) ?? '', /unsupported IFC attribute/);
  assert.match(applyRemoteAttribute(view, source, 22, 'RelativePlacement', '[object Object]') ?? '', /expected IFC references/);
  const refs = [{ 'ifc-lite::entityPath': roomPath('0wall00000000000000000') }];
  assert.equal(applyRemoteAttribute(view, source, 41, 'RelatedElements', refs), null);
  assert.deepEqual(view.getPositionalMutationsForEntity(41)?.get(4), ['#50']);
  for (const damage of ['[object Object],[object Object]', { literal: '[object Object]' }, ['#50', null], [['#50']]]) {
    assert.match(applyRemoteAttribute(view, source, 41, 'RelatedElements', damage) ?? '', /expected IFC references/);
  }
  assert.deepEqual(view.getPositionalMutationsForEntity(41)?.get(4), ['#50'], 'refusal preserves the previous reference list');
  assert.match(applyRemoteAttribute(view, source, 22, 'RelativePlacement', { literal: '[object Object]' }) ?? '', /expected IFC references/);
  assert.match(applyRemoteAttribute(view, source, 70, 'Name', { literal: 'wrong', typed: { type: 'IfcLabel', value: 'value' } })
    ?? '', /no IFC slot for structured attribute/);
  assert.equal(applyRemoteAttribute(view, source, 22, 'PlacementRelTo', null), null);
  assert.equal(view.getPositionalMutationsForEntity(22)?.get(0), null);
  assert.equal(view.getAttributeMutationsForEntity(50).length, 0);
});

it('#15350 Download IFC quotes token-looking text in a STEP helper Name slot', async () => {
  const source = await parse(STEP);
  const view = new MutablePropertyView(source.properties, 'peer');
  for (const name of ['#12', '.T.', '[object Object]']) {
    assert.equal(applyRemoteAttribute(view, source, 70, 'Name', name), null);
    const saved = await exportModelStep({
      dataStore: source, modelId: 'peer', mutationView: view, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
    });
    assert.equal((await parse(saved.content)).getEntity(70)?.attributes[0], name);
  }
});
