/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14953: when the kept storey lifts of a model still count, and when they are worked out again. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { FIXTURE_WALL_B as WALL, parseFixtureModel } from '@/components/viewer/anonymized-export/anonymized-export-fixture.test-support';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { levelTargetOf } from './level-targets';

afterEach(() => useViewerStore.getState().clearAllModels());

const wall = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });

async function open() {
  const model = { ...fixtureModel('m', { idOffset: 0 }), ifcDataStore: await parseFixtureModel(), maxExpressId: 88,
    geometryResult: { meshes: [wall(WALL)], totalTriangles: 1, totalVertices: 3 } as unknown as GeometryResult };
  useViewerStore.setState({ ...fixtureModels(model), geometryResult: null, mutationViews: new Map() } as never);
  const target = () => levelTargetOf('m', useViewerStore.getState().models, 5, undefined, undefined)!;
  const first = target();
  assert.deepEqual([...first.entry!.offsets.keys()], [WALL], 'setup: the wall is lifted');
  assert.equal(target(), first, 'kept while nothing changes');
  return { target, first };
}

it('a model whose ids are moved in place gets lifts under its new ids', async () => {
  const { target } = await open(), model = useViewerStore.getState().models.get('m')!;
  model.idOffset = 1000;
  model.geometryResult!.meshes[0].expressId += 1000;
  assert.deepEqual([...target().entry!.offsets.keys()], [1000 + WALL]);
});

it('a shape that is replaced by one other shape is seen: every replacement makes a new list', async () => {
  const { target, first } = await open(), next = wall(WALL);
  useViewerStore.getState().replaceEntityMeshes('m', new Map([[WALL, [next]]]), undefined, 'own');
  const { entry } = target();
  assert.notEqual(entry, first.entry);
  assert.equal(entry!.geometryRefs.get(WALL), useViewerStore.getState().models.get('m')!.geometryResult!.meshes[0]);
  assert.notEqual(entry!.geometryRefs.get(WALL), first.entry!.geometryRefs.get(WALL));
});

it('a shape that is removed takes its lift with it', async () => {
  const { target } = await open();
  useViewerStore.getState().pruneGeometryMeshes(new Set([WALL]));
  assert.equal(target().entry, undefined);
});
