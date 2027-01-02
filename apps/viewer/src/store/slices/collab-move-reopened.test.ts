/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15335: someone else moves or turns an element whose shape is only in the browser's stored copy, as in a reopened model.
 * The other person is a second copy of the room's document; the store, the session and the exporter are real.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { cancelActivity, useActivityJournal } from '@/lib/activity/activity-journal';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { liveCollabAttempt } from '@/lib/collab/session-attempt';
import { exportModelStep } from '@/lib/export/model-step-export';
import { withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { seedRectangleWall, WALL, WALL_MODEL, WALL_UNITS } from '@/test/rectangle-wall-fixture';
import { settle, waitUntil } from '@/test/settle';

type Vec3 = [number, number, number];
const state = () => useViewerStore.getState();
const model = () => state().models.get(WALL_MODEL)!;
const inMemory = () => model().geometryResult!.meshes.length > 0;
const missing = () => getToasts().filter(({ type, message }) => type === 'error' && message.includes('could not be loaded')).length;

afterEach(() => {
  state().stopCollab();
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();
  modelRotationBaker.clear();
  for (const { id } of getToasts()) dismiss(id);
});

const SHELF = 130;
/** Places a shelf relative to the wall, so that it goes along when the wall is moved. */
const withShelf = (step: string) => step.replace('(#50),#40);', '(#50,#130),#40);').replace('ENDSEC;\nEND-ISO', `#130=IFCFURNITURE('1cUkl32yn9qRSPvBJVy130',$,'Shelf',$,$,#131,#80,$,$);
#131=IFCLOCALPLACEMENT(#51,#132);
#132=IFCAXIS2PLACEMENT3D(#133,$,$);
#133=IFCCARTESIANPOINT((3.,0.5,1.5));
ENDSEC;
END-ISO`);

/**
 * The wall in a shared room, with its shape in the stored copy alone. Reads wait for `release`.
 * With `carrier` the stored shape is that of the shelf on it, and the wall has none, or one in memory.
 */
async function shareStored(carrier?: { drawn: boolean }) {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, carrier && withShelf);
  const { ifcDataStore: store, geometryResult, idOffset } = model();
  assert.ok(store && geometryResult);
  const wall = geometryResult.meshes, stored = carrier ? wall.map((mesh) => ({ ...mesh, expressId: SHELF })) : wall;
  const resident = carrier?.drawn ? wall : [];
  await state().startCollab({ roomId: `reopened-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store, isIfcx: false, meshes: [...resident, ...stored], idOffset, schemaVersion: 'IFC4' }] } });
  assert.ok(state().collabSession);
  const disk = { reads: 0, broken: false, release: () => {} };
  const released = new Promise<void>((resolve) => { disk.release = resolve; });
  setOpfsAnalysisBacking(store, { flatEvidence: stored, coordinateInfo: geometryResult.coordinateInfo, readMeshes: async (options) => {
    disk.reads++;
    await released;
    options?.signal?.throwIfAborted();
    if (disk.broken) throw new Error('no copy');
    return stored;
  } });
  const reopened = { ...geometryResult, meshes: resident };
  useViewerStore.setState({ models: new Map(state().models).set(WALL_MODEL, { ...model(), geometryResult: reopened }), geometryResult: reopened });

  const room = liveCollabAttempt()!.session!.doc as RoomDoc, path = pathForEntity(store, WALL)!, doc = collab.createCollabDoc();
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room));
  /** Someone else moves and turns the wall. */
  const move = (by: Vec3, yaw = 0) => {
    const { location, refDirection = [1, 0, 0] } = collab.getEntityPlacement(doc, path) ?? { location: [0, 0, 0] };
    const angle = Math.atan2(refDirection[1], refDirection[0]) + yaw;
    collab.setEntityPlacement(doc, path, { location: location.map((v, i) => v + by[i]) as Vec3, refDirection: [Math.cos(angle), Math.sin(angle), 0] });
    roomYjs.applyUpdate(room, roomYjs.encodeStateAsUpdate(doc));
  };
  return { disk, move };
}

const near = (actual: readonly number[], expected: readonly number[]) =>
  assert.ok(actual.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= 1e-6), `${actual} is not ${expected}`);
/** What the picture is still to be moved by, in IFC axes. */
function shown(): number[] {
  const [x, y, z] = state().pendingMeshTranslations?.get(WALL) ?? [0, 0, 0];
  return [x, -z, y];
}
/** The point and the direction the exported file places the wall with. */
async function saved(): Promise<{ point: number[]; direction: number[] }> {
  const { content } = await exportModelStep({ modelId: WALL_MODEL, dataStore: model().ifcDataStore!, mutationView: state().mutationViews.get(WALL_MODEL),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never, scheduleState: null });
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
  const placement = /IFCWALL\([^\n]*?,#(\d+),#\d+,/.exec(text)![1];
  const [point, , direction] = row(/#(\d+)$/.exec(row(placement))![1]).split(',');
  const numbers = (ref: string) => row(ref.slice(1)).replace(/[()]/g, '').split(',').map(Number);
  return { point: numbers(point), direction: numbers(direction) };
}

it('#15335 a move by someone else reaches the picture and the file together, once the shape is read', async () => {
  const { disk, move } = await shareStored();
  move([1, 2, 0.5]);
  near(shown(), [0, 0, 0]);
  assert.equal(state().collabGeometryNotice, null, 'nothing says that it is shown but not in the file');
  disk.release();
  await waitUntil(inMemory, 'the shape is read');
  near(shown(), [1, 2, 0.5]);
  near((await saved()).point, [3, 3, 0.5]);
  assert.deepEqual([disk.reads, missing(), state().collabGeometryNotice], [1, 0, null]);
  move([1, 0, 0]); // and from then on at once
  near(shown(), [2, 2, 0.5]);
  near((await saved()).point, [4, 3, 0.5]);
});

it('#15335 a move that was taken back during the read counts for nothing, and the last one in full', async () => {
  const { disk, move } = await shareStored();
  move([7, 0, 0]);
  move([-7, 0, 0]);
  move([9, 0, 0]);
  disk.release();
  await waitUntil(inMemory, 'the shape is read');
  near(shown(), [9, 0, 0]);
  near((await saved()).point, [11, 1, 0]);
  assert.equal(disk.reads, 1);
});

it('#15335 a turn by someone else is drawn about the point of the element and is in the file', async () => {
  const { disk, move } = await shareStored();
  move([1, 0, 0], Math.PI / 2);
  disk.release();
  await waitUntil(inMemory, 'the shape is read');
  const turn = state().pendingMeshRotations?.get(WALL);
  assert.ok(turn, 'the turn is drawn');
  near([turn.angle, ...turn.pivot], [Math.PI / 2, 3, 0, -1]);
  const file = await saved();
  near(file.point, [3, 1, 0]);
  near(file.direction, [0, 1, 0]);
});

it('#15335 a shape that cannot be read is said once, and the moves are made when it is there after all', async () => {
  const { disk, move } = await shareStored();
  disk.broken = true;
  disk.release();
  move([1, 0, 0]);
  await waitUntil(() => missing() > 0, 'the user is told');
  near(shown(), [0, 0, 0]);
  move([2, 0, 0]);
  await settle('no other read is started');
  assert.deepEqual([disk.reads, inMemory()], [1, false]);

  disk.broken = false;
  await withStoredModelsInMemory(useViewerStore, { modelIds: [WALL_MODEL], rewrites: [WALL_MODEL], commit() {} }); // as a turn of the model does
  near(shown(), [3, 0, 0]);
  near((await saved()).point, [5, 1, 0]);
});

for (const { name, drawn, cancelled } of [
  { name: 'without a shape, after a read that failed', drawn: false, cancelled: false },
  { name: 'with a shape in memory, after a read that was cancelled', drawn: true, cancelled: true },
]) {
  it(`#15335 every move of an element ${name}, is shown and in the file although what stands on it is only stored`, async () => {
    const { disk, move } = await shareStored({ drawn });
    disk.broken = true;
    move([1, 0, 0]);
    if (cancelled) for (const { id, outcome } of useActivityJournal.getState().jobs) if (outcome === 'running') cancelActivity(id);
    disk.release();
    await waitUntil(() => shown()[0] === 1, 'the first move is taken');
    near((await saved()).point, [3, 1, 0]);
    move([2, 0, 0]);
    near(shown(), [3, 0, 0]);
    near((await saved()).point, [5, 1, 0]);
    move([0, 1, 0]);
    near(shown(), [3, 1, 0]);
    near((await saved()).point, [5, 2, 0]);
  });
}

it('#15335 leaving the room before the shape is read says that the move is missing', async () => {
  const { disk, move } = await shareStored();
  move([1, 0, 0]);
  state().stopCollab();
  assert.equal(missing(), 1);
  disk.release();
  await settle('the read has ended');
  near(shown(), [0, 0, 0]);
  near((await saved()).point, [2, 1, 0]);
});
