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
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab.js';
import { useViewerStore } from '@/store';
import { rebuildKeepingEdits } from '@/store/slices/mutation-room-rebuild.js';
import { commitStoreyOp } from '@/store/slices/mutation-storey.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { fakeSession, joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { entityForPath, pathForEntity, registerEntityMaps, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { bindFileRecords } from './file-records.js';
import { hydrateStructuredEntityAttributes } from './room-structured-attributes.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from './mutation-bridge.js';
import { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create.js';
import { treeBefore } from './tree-relations.js';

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
  '#72=IFCDIRECTION((1.,0.,0.));',
]);
const parse = (text: string | Uint8Array) => new IfcParser().parseColumnar(
  (typeof text === 'string' ? new TextEncoder().encode(text) : Uint8Array.from(text)).buffer,
  { disableWorkerScan: true },
);

afterEach(leaveRoom);

async function nativePeer(authorDoc: RoomDoc, file = STEP) {
  const peer = collab.createCollabDoc();
  const source = await parse(file);
  const view = new MutablePropertyView(source.properties, 'peer');
  const rejected: string[] = [];
  const sync = () => roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(authorDoc));
  sync();
  registerStoreSlot(source, roomSlotRef(0));
  bindFileRecords(peer, collab, roomSlotRef(0), source, undefined);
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
  const downloadStep = async () => (await exportModelStep({
    dataStore: source, modelId: 'peer', mutationView: view, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  })).content;
  const download = async () => parse(await downloadStep());

  return { peer, source, view, rejected, sync, detach, download, downloadStep };
}

it('#15350 a STEP peer receives a wall move, a storey elevation change and Undo', async () => {
  const author = await joinRoom(STEP, { owner: true });
  const { peer, source, view, rejected, sync, detach, download } = await nativePeer(author.doc);
  try {
    recordModellingCommit(useViewerStore, author.modelId,
      (editor, store) => reassignElementsToStoreyInStore(store, editor, [50], 30, 32));
    sync();
    assert.deepEqual(rejected, []);
    assert.equal(view.getPositionalMutationsForEntity(22)?.get(1) ?? `#${source.getEntity(22)?.attributes[1]}`, '#13');
    assert.equal(view.getPositionalMutationsForEntity(13)?.get(0) ?? `#${source.getEntity(13)?.attributes[0]}`, '#12');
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
  for (const damage of ['[object Object],[object Object]', { literal: '[object Object]' }, ['#50', null], [['#50']], []]) {
    assert.match(applyRemoteAttribute(view, source, 41, 'RelatedElements', damage) ?? '', /expected IFC references/);
  }
  assert.deepEqual(view.getPositionalMutationsForEntity(41)?.get(4), ['#50'], 'refusal preserves the previous reference list');
  const nested = await parse(STEP.replace('IFCRELAGGREGATES(', 'IFCRELNESTS('));
  const nestedView = new MutablePropertyView(nested.properties, 'nested-peer');
  for (const [nativeStore, nativeView] of [[source, view], [nested, nestedView]] as const) {
    assert.equal(applyRemoteAttribute(nativeView, nativeStore, 40, 'RelatedObjects', ['#30']), null);
    assert.equal(applyRemoteAttribute(nativeView, nativeStore, 40, 'RelatedObjects', []), null);
    assert.deepEqual(nativeView.getPositionalMutationsForEntity(40)?.get(5), [], 'the native peer also drops the last member');
  }
  assert.match(applyRemoteAttribute(view, source, 22, 'RelativePlacement', { literal: '[object Object]' }) ?? '', /expected IFC references/);
  assert.match(applyRemoteAttribute(view, source, 70, 'Name', { literal: 'wrong', typed: { type: 'IfcLabel', value: 'value' } })
    ?? '', /no IFC slot for structured attribute/);
  assert.equal(applyRemoteAttribute(view, source, 22, 'PlacementRelTo', null), null);
  assert.equal(view.getPositionalMutationsForEntity(22)?.get(0), null);
  assert.equal(view.getAttributeMutationsForEntity(50).length, 0);
});

it('#15350 received REALs in placement vectors survive STEP export for file and created records', async () => {
  const source = await parse(STEP);
  registerStoreSlot(source, roomSlotRef(0));
  const view = new MutablePropertyView(source.properties, 'peer');
  const pointPath = roomPath('new-point');
  const directionPath = roomPath('new-direction');
  const rejected: string[] = [];
  const point = createRemoteOverlayEntity(source, view, pointPath, 'IfcCartesianPoint', {
    Coordinates: [{ real: 1 }, 2, { real: 3 }],
  }, reason => rejected.push(reason));
  const direction = createRemoteOverlayEntity(source, view, directionPath, 'IfcDirection', {
    DirectionRatios: [0, { real: 1 }, 0],
  }, reason => rejected.push(reason));
  assert.ok(point && direction);
  point();
  direction();
  assert.deepEqual(rejected, []);
  assert.equal(applyRemoteAttribute(view, source, 12, 'Coordinates', [0, { real: 2 }, 7]), null);
  assert.match(applyRemoteAttribute(view, source, 12, 'Coordinates', [0, 'bad', 7]) ?? '', /valid numeric placement vector/);
  assert.match(applyRemoteAttribute(view, source, 72, 'DirectionRatios', [0, { real: 0 }, 0]) ?? '', /valid numeric placement vector/);

  const saved = await parse((await exportModelStep({
    dataStore: source, modelId: 'peer', mutationView: view, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  })).content);
  const pointId = entityForPath(source, pointPath);
  const directionId = entityForPath(source, directionPath);
  assert.ok(pointId && directionId);
  assert.deepEqual(saved.getEntity(pointId)?.attributes[0], [1, 2, 3]);
  assert.deepEqual(saved.getEntity(directionId)?.attributes[0], [0, 1, 0]);
  assert.deepEqual(saved.getEntity(12)?.attributes[0], [0, 2, 7]);
  assert.deepEqual(saved.getEntity(72)?.attributes[0], [1, 0, 0]);
});

it('#15350 reopening rejects invalid vectors and retains the original IFC values', async () => {
  const source = await parse(STEP);
  const attrs = new Map<number, Record<string, unknown>>([
    [12, { 'bsi::ifc::prop::Coordinates': [0, 'bad', 7] }],
    [72, { 'bsi::ifc::prop::DirectionRatios': [0, { real: 0 }, 0] }],
    [41, { 'bsi::ifc::prop::RelatedElements': [] }],
  ]);
  const paths = new Map([...attrs.keys()].map(id => [roomPath(String(id)), id]));
  const diagnostics = hydrateStructuredEntityAttributes(source, paths, path => ({
    attributes: attrs.get(paths.get(path)!),
  }));
  assert.equal(diagnostics.length, 3);
  assert.ok(diagnostics.some(message => message.includes('Coordinates: expected a valid numeric placement vector')));
  assert.ok(diagnostics.some(message => message.includes('DirectionRatios: expected a valid numeric placement vector')));
  assert.ok(diagnostics.some(message => message.includes('RelatedElements: expected IFC references')));
  assert.deepEqual(source.getEntity(12)?.attributes[0], [0, 0, 3]);
  assert.deepEqual(source.getEntity(72)?.attributes[0], [1, 0, 0]);
  assert.deepEqual(source.getEntity(41)?.attributes[4], [50, 51]);
});

const STEP_WITH_TRIMS = STEP.replace('ENDSEC;\nEND-ISO-10303-21;', [
  '#73=IFCCIRCLE(#6,1.);',
  '#74=IFCTRIMMEDCURVE(#73,(#5),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);',
  '#75=IFCTRIMMEDCURVE(#73,(#5),(IFCPARAMETERVALUE(2.)),.T.,.PARAMETER.);',
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n'));

it('#15350 hydration normalizes curve trims and retains existing positional values on refusal', async () => {
  const source = await parse(STEP_WITH_TRIMS);
  const point = roomPath('trim-point');
  const circle = roomPath('trim-circle');
  const first = roomPath('first-trimmed-curve');
  const second = roomPath('second-trimmed-curve');
  const originalFirst = source.getEntity(74)?.attributes[2];
  const originalSecond = source.getEntity(75)?.attributes[1];
  assert.ok(originalFirst && originalSecond);
  const paths = new Map([[point, 5], [circle, 73], [first, 74], [second, 75]]);
  registerEntityMaps(source, new Map([...paths].map(([path, id]) => [id, path])), paths);
  const updates = new Map<string, Record<string, unknown>>([
    [first, {
      'bsi::ifc::prop::Trim1': [{ 'ifc-lite::entityPath': point }, ['IFCPARAMETERVALUE', 0.25]],
      'bsi::ifc::prop::Trim2': [{ 'ifc-lite::entityPath': circle }],
    }],
    [second, { 'bsi::ifc::prop::Trim1': '[object Object]' }],
  ]);

  const diagnostics = hydrateStructuredEntityAttributes(source, paths, path => ({ attributes: updates.get(path) }));

  assert.deepEqual(diagnostics, [
    `${first}.Trim2: invalid IFC curve trim`,
    `${second}.Trim1: invalid IFC curve trim`,
  ]);
  assert.deepEqual(source.getEntity(74)?.attributes[1], ['#5', { typed: { type: 'IfcParameterValue', value: 0.25 } }]);
  assert.deepEqual(source.getEntity(74)?.attributes[2], originalFirst);
  assert.deepEqual(source.getEntity(75)?.attributes[1], originalSecond);
});

it('#15350 a joined room reopens mixed-case trims and reports an invalid curve reference', async () => {
  const room = await joinRoom(STEP_WITH_TRIMS, { owner: true });
  const state = useViewerStore.getState();
  const source = state.models.get(room.modelId)?.ifcDataStore;
  const editor = state.storeEditors.get(room.modelId);
  assert.ok(source && editor);
  assert.equal(ensureSourceRoomEntities(useViewerStore, room.modelId, editor, [74], source), true);
  const curvePath = pathForEntity(source, 74);
  const pointPath = pathForEntity(source, 5);
  const circlePath = pathForEntity(source, 73);
  assert.ok(curvePath && pointPath && circlePath);

  const doc = collab.createCollabDoc();
  const { reconstructor, store, notices } = joiner(doc, room.blobs, 'reopened-trim');
  try {
    roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room.doc));
    collab.setAttribute(doc, curvePath, 'bsi::ifc::prop::Trim1', [
      { 'ifc-lite::entityPath': pointPath }, ['IfcParameterValue', 0.25],
    ]);
    collab.setAttribute(doc, curvePath, 'bsi::ifc::prop::Trim2', [{ 'ifc-lite::entityPath': circlePath }]);
    await reconstructor.reconstruct();

    const reopened = [...store.get().models.values()][0]?.ifcDataStore;
    assert.ok(reopened);
    const curveId = entityForPath(reopened, curvePath);
    const pointId = entityForPath(reopened, pointPath);
    assert.ok(curveId && pointId);
    assert.deepEqual(reopened.getEntity(curveId)?.attributes.slice(1, 3), [
      [`#${pointId}`, { typed: { type: 'IfcParameterValue', value: 0.25 } }],
      null,
    ]);
    assert.ok(notices.some(notice => notice.includes(`${curvePath}.Trim2: invalid IFC curve trim`)));
  } finally {
    doc.destroy();
  }
});

it('#15350 a room rebuild carries an unsent placement helper reference to the new IFC IDs', async () => {
  const { modelId } = await joinRoom(STEP, { owner: true });
  const state = useViewerStore.getState();
  const model = state.models.get(modelId);
  const source = model?.ifcDataStore;
  const old = state.getMutationView(modelId);
  assert.ok(model && source && old);
  const placementPath = roomPath('local-placement'), axisPath = roomPath('axis-placement');
  registerEntityMaps(source, new Map([[22, placementPath], [6, axisPath]]), new Map([[placementPath, 22], [axisPath, 6]]));
  old.setPositionalAttribute(22, 1, '#6');
  const rebuilt = await parse(STEP.replace(/#(6|22)\b/g, (_, id: string) => `#${Number(id) + 100}`));
  registerEntityMaps(rebuilt, new Map([[122, placementPath], [106, axisPath]]), new Map([[placementPath, 122], [axisPath, 106]]));

  const dropped = rebuildKeepingEdits(useViewerStore, modelId, () => {
    useViewerStore.setState({ models: new Map(state.models).set(modelId, { ...model, ifcDataStore: rebuilt }) });
  });
  assert.deepEqual(dropped, []);
  assert.equal(useViewerStore.getState().getMutationView(modelId)?.getPositionalMutationsForEntity(122)?.get(1), '#106');
});

for (const kind of ['IfcRelAggregates', 'IfcRelNests'] as const) {
  it(`#15350 a STEP owner and joined editor both unlink the last child of ${kind}`, async (t) => {
    const relationId = 73;
    const relationPath = roomPath('ifc-lite-ref-73');
    const wallPath = roomPath('0wall00000000000000000');
    const lowerPath = roomPath('0storey000000000000000');
    const file = STEP.replace('(#50,#51),#30', '(#51),#30')
      .replace('ENDSEC;\nEND-ISO-10303-21;',
        `#73=${kind.toUpperCase()}('0rellink00000000000000',$,$,$,#30,(#50));\nENDSEC;\nEND-ISO-10303-21;`);
    const joined = await joinRoom(file, {
      beforeJoin(doc) {
        collab.setChild(doc, lowerPath, wallPath, wallPath);
        collab.createEntity(doc, relationPath, {
          ifcClass: kind,
          attributes: {
            'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': lowerPath },
            'bsi::ifc::prop::RelatedObjects': [{ 'ifc-lite::entityPath': wallPath }],
          },
        });
      },
    });
    const owner = await nativePeer(joined.doc, file);
    registerEntityPath(owner.source, relationId, relationPath);
    const present = joined.person();
    const assertMembership = async (linked: boolean) => {
      owner.sync();
      assert.deepEqual(owner.rejected, []);
      const relation = treeBefore(owner.source, owner.view, [relationId]).relations.get(relationId);
      assert.equal(relation?.children.has(50), linked, 'STEP peer sees the effective relationship');
      const reconstructed = await present.now();
      const wallId = entityForPath(reconstructed, wallPath);
      const storeyId = entityForPath(reconstructed, lowerPath);
      assert.ok(wallId && storeyId);
      assert.equal(reconstructed.spatialHierarchy?.elementToStorey.get(wallId), linked ? storeyId : undefined,
        'the joined viewer agrees with the STEP peer');
    };
    try {
      const joinedStore = useViewerStore.getState().models.get(joined.modelId)?.ifcDataStore;
      assert.ok(joinedStore);
      const joinedRelationId = entityForPath(joinedStore, relationPath);
      assert.ok(joinedRelationId);
      await assertMembership(true);

      recordModellingCommit(useViewerStore, joined.modelId, editor => editor.setPositionalAttribute(joinedRelationId, 5, []));
      owner.sync();
      const content = await owner.downloadStep();
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
      t.diagnostic(`UNLINK_EXPORT ${kind} ${text.split(/\r?\n/).find(line => /^#73\s*=/.test(line)) ?? 'omitted'}`);
      const saved = await parse(content);
      assert.ok(!saved.getEntity(relationId), 'the saved file omits the empty relationship');
      assert.ok(saved.getEntity(50), 'unlinking the wall keeps the wall in the file');
      await assertMembership(false);
    } finally {
      owner.detach();
      owner.peer.destroy();
    }
  });
}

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

for (const refuse of [false, true]) {
  it(refuse ? '#15350 a refused second write rolls back both storey lists'
    : '#15350 a joined editor undoes and redoes both existing storey lists on the STEP peer', async (t) => {
    const file = STEP.replace('ENDSEC;\nEND-ISO-10303-21;', [
      "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',$,$,$,(#52),#32);",
      "#52=IFCWALL('2wall00000000000000000',$,'C',$,$,#62,$,$,$);",
      '#62=IFCLOCALPLACEMENT(#22,#6);', 'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'));
    const lower = roomPath('0storey000000000000000'), upper = roomPath(UPPER_GUID);
    const walls = [0, 1, 2].map(n => roomPath(n + 'wall00000000000000000'));
    const lists = [41, 42].map(id => roomPath('ifc-lite-ref-' + id));
    const joined = await joinRoom(file, {
      beforeJoin(doc) {
        for (const [i, path] of lists.entries()) {
          collab.createEntity(doc, path, {
            ifcClass: 'IfcRelContainedInSpatialStructure',
            attributes: {
              'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
              'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': i ? upper : lower },
              'bsi::ifc::prop::RelatedElements': (i ? walls.slice(2) : walls.slice(0, 2))
                .map(wall => ({ 'ifc-lite::entityPath': wall })),
            },
          });
        }
      },
    });
    const owner = await nativePeer(joined.doc, file);
    try {
      lists.forEach((path, i) => registerEntityPath(owner.source, 41 + i, path));
      const state = () => useViewerStore.getState();
      const store = state().models.get(joined.modelId)?.ifcDataStore;
      assert.ok(store);
      const local = (path: string) => {
        const id = entityForPath(store, path);
        assert.ok(id, path);
        return id;
      };
      const records = lists.map(local), ids = walls.map(local);
      const observe = async (stage: string) => {
        owner.sync();
        assert.deepEqual(owner.rejected, []);
        const view = state().mutationViews.get(joined.modelId);
        assert.ok(view);
        const own = treeBefore(store, view, records).relations;
        const editor = records.map(id => {
          const rel = own.get(id);
          assert.ok(rel);
          return [...rel.children].map(child => 50 + ids.indexOf(child)).sort();
        });
        const saved = await owner.download();
        const peer = [41, 42].map((id, i) => {
          const row = saved.getEntity(id);
          assert.equal(row?.attributes[5], i ? 32 : 30);
          const members = row?.attributes[4];
          assert.ok(Array.isArray(members));
          return [...members].sort();
        });
        const levels = [50, 51, 52].map(id => saved.spatialHierarchy?.elementToStorey.get(id));
        t.diagnostic(JSON.stringify({ stage, editor, peer, levels }));
        return { editor, peer, levels };
      };

      const before = await observe('before');
      // A changes affiliation, B and C stay. No placement or relationship is created.
      recordModellingCommit(useViewerStore, joined.modelId, editor => {
        editor.setPositionalAttribute(records[0], 4, ['#' + ids[1]]);
        editor.setPositionalAttribute(records[1], 4, ['#' + ids[2], '#' + ids[0]]);
      });
      assert.deepEqual(state().undoStacks.get(joined.modelId)?.slice(-2).map(m => m.type),
        ['UPDATE_POSITIONAL_ATTRIBUTE', 'UPDATE_POSITIONAL_ATTRIBUTE']);
      const moved = await observe('move');
      if (refuse) {
        const { mirrorAttributeEdit } = state();
        let writes = 0;
        useViewerStore.setState({
          mirrorAttributeEdit: (...args) => {
            if (args[2] === 'bsi::ifc::prop::RelatedElements' && ++writes === 2) return false;
            return mirrorAttributeEdit(...args);
          },
        });
        try { state().undo(joined.modelId); }
        finally { useViewerStore.setState({ mirrorAttributeEdit }); }
        assert.ok(writes >= 2);
        assert.equal(state().canUndo(joined.modelId), true);
        assert.equal(state().canRedo(joined.modelId), false);
        assert.deepEqual(await observe('refusal'), moved);
        // The whole batch must still be undoable once the room accepts writes.
      }
      state().undo(joined.modelId);
      const undone = await observe('undo');
      assert.equal(state().canRedo(joined.modelId), true);
      state().redo(joined.modelId);
      const redone = await observe('redo');
      const original = { editor: [[50, 51], [52]], peer: [[50, 51], [52]], levels: [30, 30, 32] };
      const changed = { editor: [[51], [50, 52]], peer: [[51], [50, 52]], levels: [32, 30, 32] };
      assert.deepEqual({ before, moved, undone, redone },
        { before: original, moved: changed, undone: original, redone: changed });
    } finally {
      owner.detach();
      owner.peer.destroy();
    }
  });
}
