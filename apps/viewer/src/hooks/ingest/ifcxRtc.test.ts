/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createClashEngine, findDuplicates } from '@ifc-lite/clash';
import { elementsFromStep } from '@ifc-lite/clash/step';
import { computeBounds } from '@/components/viewer/streamingBounds';
import { getEntityBounds, getEntityCenter, calculateGeometryBounds } from '@/utils/viewportUtils';
import { decodeFlatElementGeometry } from '@/lib/clash/clash-catalog-geom';
import { focusGeometryMatches } from '@/lib/clash/clash-focus-resolve';
import { fixtureModel } from '@/test/store-fixture.js';
import { pointCoordinates } from '@/components/viewer/tools/measure-modes/coordinates';
import { resolveRenderFrame } from '../useRenderFrameOffsets.js';
import { bcfWorldOffset } from '../bcf/viewpoint-world-frame.js';
import { parseIfcxViewerModel } from './viewerModelIngest.js';

const site = 2_600_000.125;
function model(xs: number[], cloud = false) {
  const data: object[] = xs.map((x, i) => ({
    path: 'wall-' + i, attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: 'https://example.org/IfcWall' },
      'usd::usdgeom::mesh': {
        points: [[x, 0, 0], [x + 0.2, 0, 0], [x + 0.2, 1, 0], [x, 1, 0],
          [x, 0, 1], [x + 0.2, 0, 1], [x + 0.2, 1, 1], [x, 1, 1]],
        faceVertexIndices: [0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,1,2,6,1,6,5,2,3,7,2,7,6,3,0,4,3,4,7],
      },
    },
  }));
  if (cloud) data.push({ path: 'scan', attributes: {
    'bsi::ifc::class': { code: 'IfcGeographicElement' },
    'points::array': { positions: [[2_600_001, 0, 1], [2_600_002, 1, 0]] },
  } });
  const buffer = new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data })).buffer;
  return parseIfcxViewerModel(buffer, undefined, { paramEvaluation: false });
}

it('#16156 fits and selects the IFC5 model in one frame with the inline scan', async () => {
  const { geometryResult: g } = await model([site], true);
  const [piece] = g.meshes;
  const bounds = getEntityBounds(g.meshes, piece.expressId);
  const pivot = getEntityCenter(g.meshes, piece.expressId);
  assert.ok(bounds && pivot);
  assert.deepEqual(computeBounds(g.meshes), bounds);
  assert.deepEqual(calculateGeometryBounds(g.meshes), bounds);
  assert.ok(Math.abs(bounds.max.x - bounds.min.x - 0.2) < 1e-5);
  const offset = g.coordinateInfo.wasmRtcOffset!;
  assert.ok(Math.abs(pivot.x + offset.x - site - 0.1) < 1e-5);
  const [scan] = g.pointClouds!;
  const first = scan.chunk.positions[0] + scan.origin![0];
  assert.equal(first + offset.x, 2_600_001);
  assert.ok(Math.abs(first - bounds.min.x - 0.875) < 1e-5);
  assert.equal(g.coordinateInfo.shiftedBounds.max.x + offset.x, 2_600_002);
});

it('#16156 retains the 25 mm gap, focus triangles and exact duplicates in a real IFC5 store', async () => {
  const { dataStore: store, geometryResult: { meshes } } = await model([site, site, site + 0.225]);
  assert.equal(store.schemaVersion, 'IFC5');
  const { elements } = elementsFromStep({ store, meshes, modelId: 'walls' });
  assert.equal(elements.length, 3);
  for (const piece of meshes) {
    const cached = elements.find(el => el.ref === piece.expressId);
    assert.ok(cached && piece.origin);
    assert.equal(cached.transform, undefined);
    const live = decodeFlatElementGeometry([{ mesh: piece, placedOrigin: piece.origin }]);
    assert.ok(focusGeometryMatches({ key: cached.key, ...live }, cached));
    assert.ok(Math.abs(cached.bounds.max[0] - cached.bounds.min[0] - 0.2) < 1e-5);
  }
  assert.deepEqual(findDuplicates(elements).clashes.map(hit => hit.severity), ['major']);
  const engine = createClashEngine({ backend: 'ts' });
  const result = await engine.run(elements, [{ id: 'gap', name: 'gap', a: 'IfcWall', mode: 'clearance', clearance: 0.03 }]);
  const gaps = result.clashes.filter(hit => hit.status === 'clearance');
  assert.equal(gaps.length, 2);
  for (const gap of gaps) assert.ok(Math.abs(gap.distance - 0.025) < 1e-5);
});

it('#16156 leaves a near site unshifted even when a second site cannot share its frame', async () => {
  const { geometryResult: near } = await model([0.125]);
  const { geometryResult: both } = await model([0.125, site]);
  assert.equal(near.coordinateInfo.wasmRtcOffset, undefined);
  assert.equal(both.coordinateInfo.wasmRtcOffset, undefined);
  assert.equal(near.meshes[0].origin, undefined);
  assert.deepEqual(both.meshes[0].positions, near.meshes[0].positions);
  assert.deepEqual(getEntityBounds(both.meshes, both.meshes[0].expressId), computeBounds(near.meshes));
  const far = both.meshes[1];
  assert.ok(Math.abs(far.positions[0] + far.origin![0] - site) < 1e-5);
});

it('#16156 Measure and BCF recover an inline cloud’s world coordinates without a mesh or frame fallback', async () => {
  const { geometryResult } = await model([], true);
  assert.equal(geometryResult.meshes.length, 0);
  const entry = fixtureModel('survey');
  entry.loadedAt = 1;
  entry.loadState = 'complete';
  entry.geometryResult = geometryResult;
  const models = new Map([[entry.id, entry]]);
  const frame = resolveRenderFrame(models, null);
  assert.equal(frame.anchorName, entry.name);
  const [cloud] = geometryResult.pointClouds!;
  const [x, y, z] = cloud.chunk.positions;
  const [ox, oy, oz] = cloud.origin!;
  const picked = { x: x + ox, y: y + oy, z: z + oz };
  const { world } = pointCoordinates(picked, frame);
  assert.deepEqual([world.x, world.y + 0, world.z], [2_600_001, 0, 1]);
  const offset = bcfWorldOffset(models, null);
  assert.deepEqual([picked.x + offset.x, offset.y - picked.z, picked.y + offset.z], [2_600_001, 0, 1]);
});
