/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12215: the from-bytes GLB assembler hands wasm LOCAL ids. It runs only for a
 * model at `idOffset` 0 (`glb-export-source.ts`), so in a federation that is the
 * first model, and the other model's renderer ids in the hidden/isolated sets
 * must not reach wasm as if they were this model's locals.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { GeometryProcessor, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { produceNativeGlb } from './native-glb.js';

afterEach(() => { mock.restoreAll(); });
beforeEach(() => { useViewerStore.getState().resetViewerState(); });

function geometry(ids: number[]): GeometryResult {
  const meshes = ids.map((expressId): MeshData => ({ expressId, positions: new Float32Array(9), normals: new Float32Array(9),
    indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] }));
  return { meshes, totalTriangles: meshes.length, totalVertices: meshes.length * 3, coordinateInfo: {} as GeometryResult['coordinateInfo'] };
}

it("#12215 from-bytes GLB in a federation passes only the exported model's local ids", async () => {
  const a = { ...fixtureModel('a', { idOffset: 0 }), maxExpressId: 3,
    sourceFile: new File(['unused by the mock'], 'a.ifc'), geometryResult: geometry([1, 2, 3]) };
  const b = { ...fixtureModel('b', { idOffset: 1000 }), maxExpressId: 3 };
  useViewerStore.setState({
    ...fixtureModels(a, b),
    // 1..3 are model a's; 1001..1003 are model b's locals 1..3.
    hiddenEntities: new Set([2, 1002]),
    classFilter: { ids: new Set([1, 3, 1001]), label: 'IfcWall' },
  });
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  if (typeof GeometryProcessor.prototype.ensureExtras === 'function') {
    mock.method(GeometryProcessor.prototype, 'ensureExtras', async () => undefined);
  }
  mock.method(GeometryProcessor.prototype, 'dispose', () => undefined);
  let hidden: number[] | undefined;
  let isolated: number[] | undefined;
  mock.method(GeometryProcessor.prototype, 'exportGlb', (_bytes: Uint8Array, _meta: boolean, h: Uint32Array, i: Uint32Array | undefined) => {
    hidden = [...h].sort((x, y) => x - y);
    isolated = i && [...i].sort((x, y) => x - y);
    return Uint8Array.of(1);
  });

  const out = await produceNativeGlb('a', a, { visibleOnly: true, includeMetadata: false, lit: true, colorSource: 'rendering' });

  assert.equal(out.fromSourceBytes, true, 'the from-bytes path must have run');
  assert.deepEqual(hidden, [2], "b's 1002 is not a local id of a");
  assert.deepEqual(isolated, [1, 3], "b's 1001 is not a local id of a");
});
