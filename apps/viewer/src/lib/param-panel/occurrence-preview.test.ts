/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { useMeshPreviews } from '@/lib/mesh-preview';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { CabinetEvaluator, openCabinet } from './__tests__/cabinet.js';
import { createOccurrencePreview } from './occurrence-preview.js';
import { openPanelSession } from './session.js';

const original = useViewerStore.getState();
afterEach(() => { useViewerStore.setState(original); useMeshPreviews.setState({ previews: new Map() }); });

const ZERO = { x: 0, y: 0, z: 0 };
const BOX = { min: ZERO, max: { x: 1, y: 1, z: 1 } };
const info = (extra: Partial<CoordinateInfo> = {}): CoordinateInfo => ({ originShift: ZERO, originalBounds: BOX, shiftedBounds: BOX, hasLargeCoordinates: false, ...extra });
const triangle = (expressId: number, width: number): MeshData => ({
  expressId, color: [1, 1, 1, 1], normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
  positions: new Float32Array([0, 0, 0, width, 0, 0, 0, 1, 0]),
});

/** The second of two models, whose ids start at 1000. */
function load(coordinateInfo = info(), meshes = [triangle(1007, 1)]) {
  const model = {
    ...fixtureModel('second', { idOffset: 1000, entities: [{ expressId: 7, type: 'IfcFurniture' }, { expressId: 8, type: 'IfcWall' }] }),
    geometryResult: { meshes, coordinateInfo, totalTriangles: 1, totalVertices: 3 },
  } as FederatedModel;
  useViewerStore.setState(fixtureModels(fixtureModel('first', { entities: [{ expressId: 7, type: 'IfcWall' }] }), model));
  return model;
}
const shown = (id: number) => useMeshPreviews.getState().previews.get(id);
/** Where the widest corner of the first mesh is drawn along x. */
const corner = (id: number) => { const [mesh] = shown(id)!.meshes; return mesh.positions[3] + (mesh.origin?.[0] ?? 0); };

it('ifcx-param#95 previews under the global id of the occurrence and leaves the geometry of the file alone', async () => {
  const model = load();
  const preview = createOccurrencePreview('second', 7);
  const local = [triangle(7, 3)];
  assert.equal(await preview.show(local), true);
  assert.deepEqual([...useMeshPreviews.getState().previews.keys()], [1007]);
  assert.deepEqual([shown(1007)!.added, shown(1007)!.meshes[0].expressId, corner(1007)], [false, 1007, 3]);
  assert.notEqual(shown(1007)!.meshes[0].modelIndex, undefined);
  assert.equal(local[0].expressId, 7);
  assert.equal(model.geometryResult!.meshes[0].positions[3], 1);
  await preview.show(null);
  assert.equal(shown(1007), undefined);
  await preview.show(local);
  preview.dispose();
  assert.equal(useMeshPreviews.getState().previews.size, 0);
});

it('ifcx-param#95 a preview is drawn in the shared frame of a federation, and follows a change of it', async () => {
  load(info({ wasmRtcOffset: { x: 100, y: 0, z: 0 } }));
  const preview = createOccurrencePreview('second', 7);
  await preview.show([triangle(7, 3)]);
  assert.equal(corner(1007), -97);
  const { models } = useViewerStore.getState();
  const moved = { ...models.get('second')!, geometryResult: { ...models.get('second')!.geometryResult!, coordinateInfo: info({ wasmRtcOffset: { x: 50, y: 0, z: 0 } }) } };
  useViewerStore.setState({ models: new Map(models).set('second', moved) });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(corner(1007), -47);
  preview.dispose();
});

it('ifcx-param#95 refuses a preview it could not take back, and adds one for an occurrence without geometry', async () => {
  load(info(), [{ ...triangle(1007, 1), positions: new Float32Array(0) }]);
  const released = createOccurrencePreview('second', 7);
  assert.equal(await released.show([triangle(7, 3)]), false);
  assert.equal(useMeshPreviews.getState().previews.size, 0);
  released.dispose();
  load(info(), []);
  const unbaked = createOccurrencePreview('second', 7);
  assert.equal(await unbaked.show([triangle(7, 3)]), true);
  assert.equal(shown(1007)!.added, true);
  unbaked.dispose();
});

it('ifcx-param#95 reset cancels a refused placement even if the same model later recovers its vertices', async (t) => {
  const { scene, occurrence } = await openCabinet();
  const { expressId } = occurrence;
  const model = fixtureModel('cabinet', { entities: [{ expressId, type: 'IfcFurniture' }] });
  const frame = (mesh: MeshData, x: number) => useViewerStore.setState(fixtureModels({
    ...model, geometryResult: {
      meshes: [mesh], coordinateInfo: info({ wasmRtcOffset: { x, y: 0, z: 0 } }), totalTriangles: 1, totalVertices: 3,
    },
  }));
  frame({ ...triangle(expressId, 1), positions: new Float32Array(0) }, 0);
  const session = openPanelSession(scene, occurrence, {
    evaluator: new CabinetEvaluator(), preview: createOccurrencePreview(model.id, expressId),
    checker: { check: async () => ({ problems: [], failedChecks: [], hidden: [], disabled: [] }) },
  });
  t.after(() => session.dispose());
  const settle = async () => {
    for (let i = 0; i < 200 && session.getState().status.is === 'busy'; i++) await new Promise((resolve) => setImmediate(resolve));
    return session.getState().status.is;
  };
  session.set({ width: 0.9 });
  assert.equal(await settle(), 'undrawable');
  session.reset();
  frame(triangle(expressId, 1), 50);
  assert.equal(await settle(), 'file');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown(expressId), undefined);
  session.set({ width: 1.2 });
  assert.equal(await settle(), 'shown', 'the recovered model can draw a subsequent edit');
  session.dispose();
  assert.equal(shown(expressId), undefined);
});

it('ifcx-param#95 says when a preview could not follow its model, and answers a replaced draw with what the newer one did', async () => {
  load();
  const preview = createOccurrencePreview('second', 7);
  const redrawn: boolean[] = [];
  preview.onRedraw = (drawn) => { redrawn.push(drawn); };
  await preview.show([triangle(7, 3)]);
  assert.deepEqual(redrawn, []);
  const { models } = useViewerStore.getState();
  const second = models.get('second')!;
  // The model moves, and its own vertices are freed: the preview could not be taken back.
  const freed = { ...triangle(1007, 1), positions: new Float32Array(0) };
  const moved = { ...second, geometryResult: { ...second.geometryResult!, meshes: [freed], coordinateInfo: info({ wasmRtcOffset: { x: 50, y: 0, z: 0 } }) } };
  const first = preview.show([triangle(7, 4)]);
  useViewerStore.setState({ models: new Map(models).set('second', moved) });
  assert.equal(await first, false, 'the draw it was replaced by failed');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([redrawn, useMeshPreviews.getState().previews.size], [[false], 0]);
  preview.dispose();
});

it('ifcx-param#95 an edit during placement leaves the last valid preview in place', async () => {
  load();
  const preview = createOccurrencePreview('second', 7);
  await preview.show([triangle(7, 3)]);
  let current = true;
  const pending = preview.show([triangle(7, 9)], () => current);
  current = false;
  await pending;
  assert.equal(corner(1007), 3);
  preview.dispose();
});

it('ifcx-param#95 a replaced model owns its reused ids even before the old panel unmounts', async () => {
  load();
  const previous = createOccurrencePreview('second', 7);
  await previous.show([triangle(7, 3)]);
  const pending = previous.show([triangle(7, 4)]);
  load();
  assert.equal(shown(1007), undefined);
  const current = createOccurrencePreview('second', 7);
  await current.show([triangle(7, 5)]);
  assert.equal(await pending, false);
  assert.equal(await previous.show([triangle(7, 6)]), false);
  previous.dispose();
  assert.equal(corner(1007), 5);
  current.dispose();
});

it('ifcx-param#95 disposing an older panel cannot clear a newer preview of the same occurrence', async () => {
  const model = { ...load(info(), [triangle(7, 1)]), idOffset: 0 };
  useViewerStore.setState(fixtureModels(model));
  const old = createOccurrencePreview('second', 7);
  const current = createOccurrencePreview('second', 7);
  await old.show([triangle(7, 3)]);
  await current.show([triangle(7, 4)]);
  old.dispose();
  assert.equal(corner(7), 4);
  current.dispose();
  assert.equal(shown(7), undefined);
});

it('#16156 subtracts the model offset once from a distant preview and follows its federation', async () => {
  const x = 2_600_000.125;
  load(info({ wasmRtcOffset: { x, y: 0, z: 0 } }));
  const preview = createOccurrencePreview('second', 7);
  try {
    await preview.show([{ ...triangle(7, 3), origin: [x + 0.025, 0, 0] }]);
    assert.ok(Math.abs(corner(1007) - 3.025) < 1e-5);
    const { models } = useViewerStore.getState();
    const previous = models.get('second')!;
    const coordinateInfo = info({ wasmRtcOffset: { x: x + 1, y: 0, z: 0 } });
    const moved = { ...previous, geometryResult: { ...previous.geometryResult!, coordinateInfo } };
    useViewerStore.setState({ models: new Map(models).set('second', moved) });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(Math.abs(corner(1007) - 2.025) < 1e-5);
  } finally {
    preview.dispose();
  }
});
