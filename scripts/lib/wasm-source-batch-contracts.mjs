/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

/**
 * Byte-identical fingerprint of a MeshCollection: per-mesh identity + full
 * geometry arrays, in collection order. Copies out of wasm memory and frees
 * each MeshDataJs handle so the caller can free() the collection right after.
 */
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

/** The 15-argument pre-pass tail both partitioned exports take, spelled ONCE. */
function partitionedArgs(pre) {
  return [
    pre.jobs, pre.unitScale,
    pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
    pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
    pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
  ];
}

/**
 * Cold-load `setSourceBytes + *FromSource` byte-identity contracts and the
 * #2985 instanced item-id wire contract.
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

  const callPartitioned = (data, pre) => api.processGeometryBatchPartitioned(data, ...partitionedArgs(pre));

  test('processGeometryBatchFromSource is byte-identical to processGeometryBatch', () => {
    const bytes = new TextEncoder().encode(columnContent);

    let ref;
    try {
      const preRef = api.buildPrePassOnce(bytes);
      const col = api.processGeometryBatch(
        bytes, preRef.jobs, preRef.unitScale,
        preRef.rtcOffset[0], preRef.rtcOffset[1], preRef.rtcOffset[2], preRef.needsShift,
        preRef.voidKeys, preRef.voidCounts, preRef.voidValues, preRef.styleIds, preRef.styleColors,
        preRef.planeAngleToRadians, preRef.materialElementIds, preRef.materialColorCounts, preRef.materialColors,
      );
      try { ref = meshFingerprint(col); } finally { col.free(); }
    } finally {
      api.clearPrePassCache();
    }
    assert.ok(ref.length > 0, 'reference batch must produce meshes');

    let got;
    try {
      const pre = api.buildPrePassOnce(bytes);
      api.setSourceBytes(bytes);
      const col = api.processGeometryBatchFromSource(
        pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
        pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
      );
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

    let refFlat;
    let refShard;
    let refOcc;
    try {
      const preRef = api.buildPrePassOnce(bytes);
      const p = callPartitioned(bytes, preRef);
      try {
        refOcc = p.instancedOccurrences;
        refShard = Array.from(p.takeShard());
        const flat = p.takeMeshes();
        try {
          refFlat = flat ? meshFingerprint(flat) : [];
        } finally {
          if (flat) flat.free();
        }
      } finally {
        p.free?.();
      }
    } finally {
      api.clearPrePassCache();
    }

    let gotFlat;
    let gotShard;
    let gotOcc;
    try {
      const pre = api.buildPrePassOnce(bytes);
      api.setSourceBytes(bytes);
      const p = api.processGeometryBatchPartitionedFromSource(...partitionedArgs(pre));
      try {
        gotOcc = p.instancedOccurrences;
        gotShard = Array.from(p.takeShard());
        const flat = p.takeMeshes();
        try {
          gotFlat = flat ? meshFingerprint(flat) : [];
        } finally {
          if (flat) flat.free();
        }
      } finally {
        p.free?.();
      }
    } finally {
      api.clearPrePassCache();
    }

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
      assert.equal(dv.getUint32(4, true), 2, 'the shipped encoder writes wire version 2');
      const stride = dv.getUint32(28, true);
      assert.equal(stride, 92, 'header word 7 must declare the 92-byte item-id stride');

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
