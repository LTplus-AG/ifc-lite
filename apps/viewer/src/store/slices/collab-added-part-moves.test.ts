/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element added to a shared room moves with what it is placed on, for the
 * people who joined as for the one who shared (#14992). The STEP file of the
 * room does not hold it. Its records go through the viewer's own publisher.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { IfcParser } from '@ifc-lite/parser';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { seedGeometryToRoom } from '@/lib/collab/geometry-sync';
import { CollabAttempt, collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { composeWorldPlacement } from '@/lib/compare/worldPlacement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab';
import { useViewerStore, type ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { fakeSession, geomApi, joiner, localIdOf, recipientState, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { CHAIR, WALL, WINDOW, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { reconcilePlacement } from './collabSlice.placement';
import { getOrCreateStoreEditor } from './mutationSlice.editor';

type Vec3 = [number, number, number];
type Path = NonNullable<ReturnType<typeof pathForEntity>>;
const state = () => useViewerStore.getState();
const model = () => state().models.get(WALL_MODEL)!;
const room = () => liveCollabAttempt()!.session!.doc as RoomDoc;
const pathOf = (id: number): Path => pathForEntity(model().ifcDataStore!, id)!;
const round = (values: readonly number[]) => values.map((value) => Math.round(value * 1e6) / 1e6 + 0);
/** The local placements of the wall and of the storey in the shared file. */
const ON_THE_WALL = WALL + 1, ON_THE_STOREY = 41;

async function shareWall(rewrite = withHostedElements(1)): Promise<void> {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
  const { ifcDataStore: store, geometryResult, idOffset } = model();
  await state().startCollab({ roomId: `added-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
    portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
  }] } });
  state().clearPendingMeshTranslations();
}
beforeEach(() => shareWall());
afterEach(() => { state().stopCollab(); state().clearPendingMeshTranslations(); });

interface Part { id: number; placement: number; path: Path }

/** The person who shares adds a piece of furniture one metre along `parent` and publishes it as a tool does, then its shape. */
async function addPart(parent: number, number: number): Promise<Part> {
  const store = model().ifcDataStore!, editor = getOrCreateStoreEditor(state, () => {}, WALL_MODEL);
  assert.ok(editor);
  const point = editor.addEntity('IfcCartesianPoint', [[1, 0, 0]]).expressId;
  const axes = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
  const placement = editor.addEntity('IfcLocalPlacement', [`#${parent}`, `#${axes}`]).expressId;
  const id = editor.addEntity('IfcFurniture', [
    `3cUkl32yn9qRSPvBJVy00${number}`, null, `Part ${number}`, null, null, `#${placement}`, null, null, null,
  ]).expressId;
  assert.ok(ensureSourceRoomEntities(useViewerStore, WALL_MODEL, editor, [id], store), 'setup: the room has the element');
  const path = pathOf(id), blobs = await liveCollabAttempt()!.blobStore();
  await seedGeometryToRoom(geomApi, fakeSession(room()), blobs, [{
    ...model().geometryResult!.meshes[0], ifcType: 'IfcFurniture',
    positions: Float32Array.of(number, 0, 0, number + 1, 0, 0, number, 1, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
  }], () => path);
  assert.ok(collab.getGeometryRef(room(), path), 'setup: the room has its shape');
  return { id, placement, path };
}

/** Someone who joined moves an element in the room, metres along the axes of the model. */
function otherMoves(path: Path, by: Vec3): void {
  const doc = collab.createCollabDoc();
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room()));
  const { location } = collab.getEntityPlacement(doc, path) ?? { location: [0, 0, 0] };
  collab.setEntityPlacement(doc, path, { location: location.map((value, i) => value + by[i]) as Vec3 });
  roomYjs.applyUpdate(room(), roomYjs.encodeStateAsUpdate(doc));
}

/** Another person in the room: what their picture adds to each shape, along the axes of the file. */
async function guest() {
  const doc = room(), roomId = `added-guest-${crypto.randomUUID()}`;
  const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
  attempt.apis = collabAttemptApis(collab);
  const { reconstructor } = joiner(doc, await liveCollabAttempt()!.blobStore(), roomId, {
    store: recipient,
    applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
    reconcile: (modelId, store, entityId, placement) =>
      reconcilePlacement(attempt, () => recipient.get() as unknown as ViewerState, () => undefined, modelId, store, doc, entityId, placement),
  });
  return {
    /** What the viewer does a moment after each change of the room. */
    follow: () => reconstructor.reconstruct(),
    leave: () => reconstructor.teardown(),
    shown: (path: Path): number[] => {
      const { models, pendingMeshTranslations } = recipient.get(), [joined] = models.values();
      const [x, y, z] = pendingMeshTranslations?.get(toGlobalIdFromModels(models, joined.id, localIdOf(joined, path))) ?? [0, 0, 0];
      return round([x, -z, y]);
    },
  };
}

/** What the person who shares has: how far the element is from where it was added, in the picture and in the saved file. */
async function ownerHas({ id }: Part, start: Vec3): Promise<{ picture: number[]; file: number[] }> {
  const { content } = await exportModelStep({
    modelId: WALL_MODEL, dataStore: model().ifcDataStore!, mutationView: state().mutationViews.get(WALL_MODEL), scheduleState: null,
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
  });
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
  const saved = composeWorldPlacement(await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true }), id);
  assert.ok(saved, 'the saved file has the element');
  const [x, y, z] = state().pendingMeshTranslations?.get(toGlobalIdFromModels(state().models, WALL_MODEL, id)) ?? [0, 0, 0];
  return { picture: round([x, -z, y]), file: round([3, 7, 11].map((at, i) => saved[at] - start[i])) };
}

for (const late of [false, true]) {
  it(`a part added to a wall follows it for ${late ? 'someone who joins afterwards' : 'someone in the room'}, as in the saved file (#14992)`, async () => {
    const other = await guest();
    try {
      if (!late) await other.follow();
      const part = await addPart(ON_THE_WALL, 1), apart = await addPart(ON_THE_STOREY, 2);
      if (!late) await other.follow();
      otherMoves(pathOf(WALL), [3, 2, 0]);
      await other.follow();
      assert.deepEqual(other.shown(pathOf(WALL)), [3, 2, 0]);
      assert.deepEqual(other.shown(part.path), [3, 2, 0], 'the part added to the wall');
      assert.deepEqual(other.shown(pathOf(WINDOW)), [3, 2, 0], 'the window the file has in it');
      for (const path of [apart.path, pathOf(CHAIR)]) assert.deepEqual(other.shown(path), [0, 0, 0], 'what stands on the storey');
      // The wall starts at (2, 1, 0) and the part one metre along it.
      assert.deepEqual(await ownerHas(part, [3, 1, 0]), { picture: [3, 2, 0], file: [3, 2, 0] });
      assert.deepEqual(await ownerHas(apart, [1, 0, 0]), { picture: [0, 0, 0], file: [0, 0, 0] });
    } finally { other.leave(); }
  });
}

it('a part added to a wall that was moved before follows both moves (#14992)', async () => {
  const other = await guest();
  try {
    await other.follow();
    otherMoves(pathOf(WALL), [1, 0, 0]);
    await other.follow();
    // The viewer sends a shape without the moves it inherits, so the first one counts for the new part too.
    const part = await addPart(ON_THE_WALL, 1);
    await other.follow();
    assert.deepEqual(other.shown(part.path), [1, 0, 0]);
    otherMoves(pathOf(WALL), [0, 2, 0]);
    await other.follow();
    assert.deepEqual(other.shown(part.path), [1, 2, 0]);
    assert.deepEqual(other.shown(pathOf(WINDOW)), [1, 2, 0]);
  } finally { other.leave(); }
});

it('parts added on top of each other move once with every one below them (#14992)', async () => {
  const other = await guest();
  try {
    const first = await addPart(ON_THE_WALL, 1), second = await addPart(first.placement, 2);
    await other.follow();
    otherMoves(first.path, [0, 0, 1]);
    await other.follow();
    assert.deepEqual(other.shown(first.path), [0, 0, 1]);
    assert.deepEqual(other.shown(second.path), [0, 0, 1], 'an added part takes along what was added to it');
    assert.deepEqual(other.shown(pathOf(WALL)), [0, 0, 0], 'the wall below stays');
    otherMoves(pathOf(WALL), [2, 0, 0]);
    await other.follow();
    for (const { path } of [first, second]) assert.deepEqual(other.shown(path), [2, 0, 1]);
    assert.deepEqual(other.shown(pathOf(WINDOW)), [2, 0, 0]);
  } finally { other.leave(); }
});

it('undo and redo take an added part along for the others too (#14992)', async () => {
  const other = await guest();
  try {
    const part = await addPart(ON_THE_WALL, 1);
    await other.follow();
    assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
    assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 2, 0]).ok);
    for (const [step, expected] of [
      [() => {}, [1, 2, 0]], [() => state().undo(WALL_MODEL), [1, 0, 0]], [() => state().undo(WALL_MODEL), [0, 0, 0]],
      [() => state().redo(WALL_MODEL), [1, 0, 0]], [() => state().redo(WALL_MODEL), [1, 2, 0]],
    ] as const) {
      step();
      await other.follow();
      for (const path of [pathOf(WALL), part.path, pathOf(WINDOW)]) assert.deepEqual(other.shown(path), expected);
    }
  } finally { other.leave(); }
});

it('of the parts added to a wall whose placement is shared, the one that belongs to the wall goes with it (#14992)', async () => {
  state().stopCollab();
  // The shelf stands on the wall's very placement, so moving the wall gives the wall one of its own. The handle has to
  // belong to the window for that: where a part's owner is unclear, the move is refused.
  await shareWall((step) => withHostedElements(1)(step)
    .replace("'Shelf',$,$,#131,", "'Shelf',$,$,#51,")
    .replace('ENDSEC;\nEND-ISO', "#174=IFCRELAGGREGATES('5cUkl32yn9qRSPvBJVyWY3',$,$,$,#110,(#120));\nENDSEC;\nEND-ISO"));
  const other = await guest();
  try {
    const own = await addPart(ON_THE_WALL, 1), stranger = await addPart(ON_THE_WALL, 2);
    const editor = getOrCreateStoreEditor(state, () => {}, WALL_MODEL)!;
    const relation = editor.addEntity('IfcRelAggregates', ['3cUkl32yn9qRSPvBJVy009', null, null, null, `#${WALL}`, [`#${own.id}`]]).expressId;
    assert.ok(ensureSourceRoomEntities(useViewerStore, WALL_MODEL, editor, [relation], model().ifcDataStore!));
    await other.follow();
    otherMoves(pathOf(WALL), [1, 0, 0]);
    await other.follow();
    for (const [part, moved] of [[own, 1], [stranger, 0]] as const) {
      assert.deepEqual(other.shown(part.path), [moved, 0, 0]);
      assert.deepEqual(await ownerHas(part, [3, 1, 0]), { picture: [moved, 0, 0], file: [moved, 0, 0] });
    }
  } finally { other.leave(); }
});
