/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { remeshOnApi } from '../../packages/geometry/dist/remesh/remesh-core.js';
import { extractGeometryFingerprints } from '../../packages/geometry/dist/geometry-fingerprints.js';

function meshFingerprint(collection) {
  const meshes = [];
  for (let i = 0; i < collection.length; i++) {
    const m = collection.get(i);
    if (!m) continue;
    try {
      meshes.push({
        expressId: m.expressId,
        ifcType: m.ifcType,
        geometryClass: m.geometryClass,
        color: Array.from(m.color),
        origin: Array.from(m.origin),
        positions: Array.from(m.positions),
        normals: Array.from(m.normals),
        indices: Array.from(m.indices),
      });
    } finally {
      m.free();
    }
  }
  return meshes;
}

function partitionedArgs(pre) {
  return [
    pre.jobs, pre.unitScale,
    pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
    pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
    pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
  ];
}

/** #13176: exercise the generated JS bindings and the viewer's actual wire reader. */
export function runGpuParametricContract({ IfcAPI, test, decodeGpuParametricBlob }) {
  test('#13176: a GPU batch transfers the extrusion once and disabling restores CPU geometry', () => {
    const bytes = new Uint8Array(readFileSync(new URL(
      '../../tests/fixtures/synthetic-retained/f-c-extrusion.ifc', import.meta.url)));
    const api = new IfcAPI();
    try {
      const args = [bytes, ...partitionedArgs(api.buildPrePassOnce(bytes))];
      const flat = () => {
        const meshes = api.processGeometryBatch(...args);
        try {
          const blob = meshes.takeGpuParametric();
          assert.equal(meshes.takeGpuParametric().length, 0);
          return { blob, meshes: meshFingerprint(meshes), fingerprints: extractGeometryFingerprints(meshes) };
        } finally {
          meshes.free();
        }
      };
      const baseline = flat();
      assert.equal(baseline.blob.length, 0);
      assert.deepEqual(baseline.meshes.map(mesh => mesh.expressId), [27]);
      api.setGpuParametricClassMask(1 << 3); // Only revolved solids; this extrusion stays in the CPU load batch.
      assert.deepEqual(flat(), baseline);
      api.setGpuParametricClassMask(1); // Analytic extrusions only.
      assert.equal(flat().meshes.length, 0);
      api.setGpuParametricEnabled(true);
      const enabled = flat();
      assert.equal(enabled.meshes.length, 0);
      const buckets = decodeGpuParametricBlob(enabled.blob);
      assert.equal(buckets.length, 1);
      const [box] = buckets[0].parametric;
      assert.equal(buckets[0].parametric.length, 1);
      assert.equal(box.entityId, 27);
      assert.deepEqual(box.params.slice(0, 2), [2, 1]);
      assert.equal(box.depth, 3);
      const batch = api.processGeometryBatchPartitioned(...args);
      try {
        assert.deepEqual(batch.takeGpuParametric(), enabled.blob);
        assert.equal(batch.takeGpuParametric().length, 0);
        const meshes = batch.takeMeshes();
        try { assert.equal(meshes.length, 0); } finally { meshes?.free(); }
      } finally {
        batch.free();
      }
      api.setGpuParametricEnabled(false);
      assert.deepEqual(flat(), baseline);

      api.setComputeGeometryHashes(1e-3);
      api.setGpuParametricEnabled(true);
      const eager = flat();
      assert.equal(eager.blob.length, 0, 'callers that requested eager fingerprints keep the CPU path');
      assert.ok(eager.fingerprints.has(27));

      api.setGpuParametricClassMask(1 | (1 << 5));
      const deferred = flat();
      assert.deepEqual(deferred.blob, enabled.blob, 'the viewer can defer the CPU fingerprint and dispatch the solid');
      assert.equal(deferred.fingerprints.size, 0);
      api.setGpuParametricEnabled(false);
      const [, , , x, y, z, needsShift] = args;
      const target = {
        buffer: bytes, targets: Uint32Array.of(27), frame: { x, y, z, needsShift },
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      };
      const evidence = remeshOnApi(api, { ...target, geometryEvidence: 'only' });
      assert.deepEqual(evidence.meshes, []);
      assert.deepEqual(evidence.fingerprints, eager.fingerprints, 'Compare receives canonical CPU evidence');
      const framed = remeshOnApi(api, { ...target, geometryEvidence: 'source-meshes' });
      assert.deepEqual(framed.meshes.map((mesh) => ({ hash: mesh.geometryHash, aabb: mesh.geometryAabb, volume: mesh.geometryVolume })),
        [eager.fingerprints.get(27)], 'federated Compare receives the eager evidence with vertices for tight aligned bounds');
      assert.ok(framed.meshes[0].positions.length > 0);
    } finally {
      api.clearPrePassCache();
      api.free();
    }
  });
}

/**
 * setSourceBytes + *FromSource byte-identity and #2985 partitioned shard
 * representation-item ID wire contracts.
 */
export function runSourceBatchContracts({
  api,
  columnContent,
  layeredAvailable,
  layeredIfc,
  fixturesHint,
  test,
  skip,
}) {
  console.log('\n📋 setSourceBytes + *FromSource batch (byte-identical)');

  const callPartitioned = (data, pre) =>
    api.processGeometryBatchPartitioned(data, ...partitionedArgs(pre));

  test('processGeometryBatchFromSource is byte-identical to processGeometryBatch', () => {
    const bytes = new TextEncoder().encode(columnContent);

    let ref;
    try {
      const preRef = api.buildPrePassOnce(bytes);
      const col = api.processGeometryBatch(bytes, ...partitionedArgs(preRef));
      try { ref = meshFingerprint(col); } finally { col.free(); }
    } finally {
      api.clearPrePassCache();
    }
    assert.ok(ref.length > 0, 'reference batch must produce meshes');

    let got;
    try {
      const pre = api.buildPrePassOnce(bytes);
      api.setSourceBytes(bytes);
      const col = api.processGeometryBatchFromSource(...partitionedArgs(pre));
      try { got = meshFingerprint(col); } finally { col.free(); }
    } finally {
      api.clearPrePassCache();
    }

    assert.deepEqual(got, ref,
      'processGeometryBatchFromSource must be byte-for-byte identical to processGeometryBatch');
  });

  test('processGeometryBatchPartitionedFromSource matches processGeometryBatchPartitioned', () => {
    if (typeof api.processGeometryBatchPartitioned !== 'function'
      || typeof api.processGeometryBatchPartitionedFromSource !== 'function') {
      throw new Error('partitioned exports missing from the built wasm');
    }
    const bytes = new TextEncoder().encode(columnContent);

    let refFlat, refShard, refOcc;
    try {
      const preRef = api.buildPrePassOnce(bytes);
      const p = callPartitioned(bytes, preRef);
      try {
        refOcc = p.instancedOccurrences;
        refShard = Array.from(p.takeShard());
        const flat = p.takeMeshes();
        try { refFlat = flat ? meshFingerprint(flat) : []; } finally { if (flat) flat.free(); }
      } finally { p.free?.(); }
    } finally { api.clearPrePassCache(); }

    let gotFlat, gotShard, gotOcc;
    try {
      const pre = api.buildPrePassOnce(bytes);
      api.setSourceBytes(bytes);
      const p = api.processGeometryBatchPartitionedFromSource(...partitionedArgs(pre));
      try {
        gotOcc = p.instancedOccurrences;
        gotShard = Array.from(p.takeShard());
        const flat = p.takeMeshes();
        try { gotFlat = flat ? meshFingerprint(flat) : []; } finally { if (flat) flat.free(); }
      } finally { p.free?.(); }
    } finally { api.clearPrePassCache(); }

    assert.equal(gotOcc, refOcc, 'instanced occurrence count must match');
    assert.deepEqual(gotShard, refShard, 'IFNS instancing shard bytes must be identical');
    assert.deepEqual(gotFlat, refFlat, 'flat MeshCollection must be byte-identical');
  });

  if (layeredAvailable) {
    console.log('\n📋 #2985 instanced item id (wasm → wire)');

    test("the partitioned shard carries each occurrence's representation item", () => {
      const bytes = readFileSync(layeredIfc);
      let shard;
      try {
        const pre = api.buildPrePassOnce(bytes);
        const p = callPartitioned(bytes, pre);
        try {
          shard = p.takeShard();
          const flat = p.takeMeshes();
          if (flat) flat.free();
        } finally {
          p.free?.();
        }
      } finally {
        api.clearPrePassCache();
      }

      assert.ok(shard.length >= 32, 'the shard must at least carry a header');
      const dv = new DataView(shard.buffer, shard.byteOffset, shard.byteLength);
      assert.ok(dv.getUint32(4, true) >= 2, 'representation item IDs require an extended record');
      // Newer records may append fields after the item ID. Its offset is fixed;
      // the header declares the stride between successive occurrences.
      const stride = dv.getUint32(28, true);
      assert.ok(stride >= 92 && stride % 4 === 0, 'the record must have room for the item ID');

      const templateCount = dv.getUint32(8, true);
      const instanceCount = dv.getUint32(12, true);
      assert.ok(instanceCount > 0, 'duplex must still produce instanced occurrences');
      const instanceTable = 32 + templateCount * 48;

      const perTemplate = new Map();
      for (let i = 0; i < instanceCount; i++) {
        const base = instanceTable + i * stride;
        const templateIndex = dv.getUint32(base, true);
        const entityId = dv.getUint32(base + 4, true);
        const itemId = dv.getUint32(base + 88, true);
        assert.notEqual(itemId, 0, `occurrence ${i} (#${entityId}) reports no item id`);
        assert.notEqual(itemId, entityId, `occurrence ${i}'s item id is its own express id`);
        const seen = perTemplate.get(templateIndex);
        if (seen === undefined) perTemplate.set(templateIndex, itemId);
        else assert.equal(seen, itemId,
          `template ${templateIndex} reports two different item ids (${seen} vs ${itemId})`);
      }
      assert.ok(perTemplate.size > 1,
        `need >1 template to prove ids differ ACROSS templates, got ${perTemplate.size}`);
      assert.equal(new Set(perTemplate.values()).size, perTemplate.size,
        'two templates share an item id; the id is not per representation item');
    });
  } else {
    skip('#2985 instanced item id (wasm \u2192 wire)', `${layeredIfc} missing \u2014 ${fixturesHint}`);
  }
}
