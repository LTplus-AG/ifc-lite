/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { computeZoneApportionmentNow } from '@/hooks/useZoneApportionment';
import { recomputeZoneAssignmentsNow } from '@/hooks/useZoneAssignmentSync';
import { exportZoneGeometry } from '@/hooks/useZoneGeometrySplit';
import { useViewerStore } from '@/store';
import type { ZoneSet } from '@/lib/zones';
import { zoneEvaluationIsCurrent } from '@/lib/zones/evaluation-owner';
import { drawnPreviews, fileScene, fileSceneBounds } from './file-scene.js';
import { setGlobalRendererRef } from './renderer-ref.js';

const original = useViewerStore.getState();
afterEach(() => { useViewerStore.setState(original); setGlobalRendererRef(null); });

const BASIN = 11;
/** A triangle from `x` to `x + 1`. */
const mesh = (expressId: number, x: number): MeshData => ({
  expressId, color: [1, 1, 1, 1], normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
  positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
});
/** Two zones along x: A from -5 to 5, B from 5 to 15. */
const ZONES: ZoneSet = {
  id: 'takt', name: 'Takt', visible: true, createdAt: 0, updatedAt: 0,
  zones: [['a', 0], ['b', 10]].map(([id, x]) => ({ id: String(id), name: String(id), center: [Number(x), 0, 0], size: [10, 10, 10], rotationY: 0 })),
};

/** A scene that draws `meshes`, with every model moved by `moved` along x. */
function sceneOf(meshes: MeshData[], moved = 0) {
  const pieces = (id: number) => { const own = meshes.filter((mesh) => mesh.expressId === id); return own.length ? own : undefined; };
  const box = (own: MeshData[] | undefined) => {
    if (!own) return null;
    const along = (axis: number) => own.flatMap(({ positions }) => [...positions].filter((_, index) => index % 3 === axis));
    const corner = (pick: (...values: number[]) => number) => ({ x: pick(...along(0)), y: pick(...along(1)), z: pick(...along(2)) });
    return { min: corner(Math.min), max: corner(Math.max) };
  };
  return {
    getAllMeshDataExpressIds: () => [...new Set(meshes.map(({ expressId }) => expressId))],
    getMeshDataPieces: pieces,
    getEntityBoundingBox: (id: number) => box(pieces(id)),
    getBounds: () => box(meshes),
    placeAppearanceSource: (source: MeshData) => ({ ...source, origin: [moved, 0, 0] as [number, number, number] }),
  };
}

/** The basin, in zone A by its file, drawn in zone B by a preview; and a new object the file draws nothing for. */
function previewing(moved = 0) {
  const scene = sceneOf([mesh(1, 8), mesh(BASIN, 9), mesh(12, 30)], moved);
  const entry = { preview: { meshes: [], added: false }, drawn: new Set<Float32Array>() };
  drawnPreviews(scene).set(BASIN, { ...entry, file: [mesh(BASIN, 2)] }).set(12, { ...entry, file: [] });
  return scene;
}

it('ifcx-param#95 answers for a previewed entity with the geometry of its file, where its model is now', () => {
  const plain = sceneOf([mesh(1, 8)]);
  assert.equal(fileScene(plain), plain, 'without a preview it is the scene itself');
  const scene = previewing(100);
  const file = fileScene(scene);
  assert.deepEqual(file.getAllMeshDataExpressIds().sort((a, b) => a - b), [1, BASIN]);
  assert.deepEqual(file.getEntityBoundingBox(BASIN), { min: { x: 102, y: 0, z: 0 }, max: { x: 103, y: 1, z: 0 } });
  assert.deepEqual([file.getMeshDataPieces(BASIN)?.[0].positions[0], file.getMeshDataPieces(12), file.getMeshDataPieces(1)?.[0].positions[0]], [2, undefined, 8]);
  assert.deepEqual(fileSceneBounds(previewing()), { min: { x: 2, y: 0, z: 0 }, max: { x: 9, y: 1, z: 0 } });
});

it('ifcx-param#95 zones are assigned and exported from the geometry of the file, not from a preview', async () => {
  /** What the zones of a scene give: who is where, and the file of zone A. */
  async function results(scene: ReturnType<typeof sceneOf>) {
    setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
    useViewerStore.setState({ zoneSets: [ZONES], zoneAssignments: new Map(), models: new Map(), geometryResult: { meshes: [{ ...mesh(BASIN, 2), geometryVolume: 1 }] } as never });
    recomputeZoneAssignmentsNow();
    const zones = [...useViewerStore.getState().zoneAssignments].map(([id, sets]) => [id, sets.takt.zoneId]).sort();
    const files: number[][] = [];
    const exported = await exportZoneGeometry(ZONES, 0, { split: () => { throw new Error('nothing to cut'); }, emit: (bytes) => files.push([...bytes]) });
    return { zones, exported: exported.ok && [exported.summary.whole, exported.summary.volumeM3], files, apportioned: computeZoneApportionmentNow(ZONES).byElement.size };
  }
  const without = await results(sceneOf([mesh(1, 8), mesh(BASIN, 2)]));
  assert.deepEqual([without.zones, without.exported], [[[1, 'b'], [BASIN, 'a']], [1, 1]]);
  assert.deepEqual(await results(previewing()), without);
});

it('ifcx-param#95 a zone evaluation stays current when a preview changes the order of the scene, and not when a box changes', () => {
  const meshes = [mesh(1, 8), mesh(BASIN, 2), mesh(12, 9)];
  const scene = sceneOf(meshes);
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  useViewerStore.setState({ zoneSets: [ZONES], zoneAssignments: new Map(), models: new Map() });
  recomputeZoneAssignmentsNow();
  const current = () => zoneEvaluationIsCurrent(useViewerStore.getState());
  assert.equal(current(), true);
  // The preview was drawn in place of the basin and has ended: its own meshes are the last ones now.
  meshes.push(...meshes.splice(1, 1));
  assert.equal(current(), true);
  meshes[2] = mesh(BASIN, 3);
  assert.equal(current(), false);
});
