/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14582 at the real wasm boundary: a mirrored copy of a repeated type, drawn
 * from a shard and expanded by the renderer as export, zones and clash expand
 * it, has the oriented triangles and normals of its flat mesh. Held for the
 * per-batch plan and for the global one, because the renderer cannot tell them
 * apart: a reversal in either place alone would break the other.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeInstancedShard } from '../../packages/geometry/dist/packed-instanced-decoder.js';
import { materializeShardOccurrences } from '../../packages/renderer/dist/scene-instance-materialization.js';

const FIXTURE = 'rust/geometry/tests/fixtures/mirrored_instances_synthetic.ifc';

/** Sorted triangles in mm and hundredths of a normal, each from its smallest corner. */
function orientedTriangles({ positions: p, normals: n, indices, origin = [0, 0, 0] }, what) {
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const t = Array.from(indices.subarray(i, i + 3));
    const [u, v] = [t[1], t[2]].map((c) => [0, 1, 2].map((k) => p[c * 3 + k] - p[t[0] * 3 + k]));
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const corners = t.map((c) => {
      assert.ok(face[0] * n[c * 3] + face[1] * n[c * 3 + 1] + face[2] * n[c * 3 + 2] > 0,
        `${what}: a triangle faces against its normal`);
      return [0, 1, 2].map((k) => Math.round((origin[k] + p[c * 3 + k]) * 1000))
        .concat([0, 1, 2].map((k) => Math.round(n[c * 3 + k] * 100))).map((x) => x + 0).join(',');
    });
    const first = corners.indexOf([...corners].sort()[0]);
    triangles.push([0, 1, 2].map((k) => corners[(first + k) % 3]).join(' '));
  }
  return triangles.sort();
}

function addFlat(products, collection) {
  try {
    for (let i = 0; i < collection.length; i++) {
      const mesh = collection.get(i);
      try {
        products.set(mesh.expressId, orientedTriangles(mesh, `flat #${mesh.expressId}`));
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }
}

/** Every product's oriented triangles, and how many came from a shard. */
function run(IfcAPI, bytes, plan) {
  const events = [];
  const planner = new IfcAPI();
  try {
    planner.buildPrePassStreaming(bytes, (event) => events.push(event), 4096);
  } finally {
    planner.clearPrePassCache();
    planner.free();
  }
  const columns = events.find((e) => e.type === 'prepass-columns');
  const api = new IfcAPI();
  let result;
  try {
    const pre = api.buildPrePassOnce(bytes);
    const args = [bytes, pre.jobs, pre.unitScale, ...pre.rtcOffset, pre.needsShift,
      pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors];
    const products = new Map();
    if (plan === 'flat') {
      addFlat(products, api.processGeometryBatch(...args));
      return { products, instanced: 0 };
    }
    api.setMappedInstancePlan(columns.mappedInstancePlan);
    if (plan === 'global') api.setGlobalInstancePlan(columns.mappedInstancePlan, columns.mappedInstanceCounts);
    result = api.processGeometryBatchPartitioned(...args);
    addFlat(products, result.takeMeshes());
    const pieces = materializeShardOccurrences(decodeInstancedShard(result.takeShard()), 0, plan);
    for (const piece of pieces) {
      assert.ok(!products.has(piece.expressId), `#${piece.expressId} is drawn once`);
      products.set(piece.expressId, orientedTriangles(piece, `${plan} instance #${piece.expressId}`));
    }
    return { products, instanced: pieces.length };
  } finally {
    result?.free();
    api.clearPrePassCache();
    api.free();
  }
}

export function runMirroredInstancingContract(IfcAPI, test, root) {
  console.log('\n📋 #14582 mirrored copies expand to their flat meshes');
  const bytes = new Uint8Array(readFileSync(join(root, FIXTURE)));
  const sorted = (products) => [...products].sort(([a], [b]) => a - b);
  for (const plan of ['batch', 'global']) {
    test(`the ${plan} instance plan gives a mirrored copy the triangle direction of its flat mesh`, () => {
      const flat = run(IfcAPI, bytes, 'flat');
      const { products, instanced } = run(IfcAPI, bytes, plan);
      assert.equal(flat.products.size, 39);
      assert.ok(instanced >= 36, `both sides of both large groups are instanced: ${instanced}`);
      assert.deepEqual(sorted(products), sorted(flat.products));
    });
  }
}
