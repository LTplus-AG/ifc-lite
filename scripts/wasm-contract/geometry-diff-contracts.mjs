/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';

/**
 * Geometry-diff hashes, viewer-frame world AABBs (#1891), and per-entity
 * volume + closure flags (#1993) across the real WASM boundary.
 */
export function runGeometryDiffContracts({ IfcAPI, columnContent, test }) {
  console.log('\n📋 geometry-diff hashes + world AABB');

  function withHashedBatch(content, tolerance, fn) {
    const hashApi = new IfcAPI();
    hashApi.setComputeGeometryHashes(tolerance);
    const bytes = new TextEncoder().encode(content);
    try {
      const pre = hashApi.buildPrePassOnce(bytes);
      assert.ok(pre.totalJobs > 0, 'fixture must produce geometry jobs');
      const col = hashApi.processGeometryBatch(
        bytes, pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      );
      try {
        return fn(col);
      } finally {
        col.free();
      }
    } finally {
      hashApi.clearPrePassCache();
      hashApi.free();
    }
  }

  test('geometryAabbValues is a Float64Array of exactly 6 values per hashed id', () => {
    withHashedBatch(columnContent, 1e-3, (col) => {
      const ids = col.geometryHashIds;
      assert.ok(ids.length > 0, 'hashing on must fingerprint at least one entity');
      assert.equal(col.geometryHashCount, ids.length, 'count must match the id array');

      const aabb = col.geometryAabbValues;
      assert.ok(aabb instanceof Float64Array,
        `geometryAabbValues must be a Float64Array, got ${aabb && aabb.constructor && aabb.constructor.name}`);
      assert.equal(aabb.length, 6 * col.geometryHashCount,
        'six values per hashed id — a shorter array would mis-attribute every later box');
      assert.ok(aabb.every(Number.isFinite),
        'every hashed entity in this fixture produced real geometry, so no NaN spans');
      for (let i = 0; i < col.geometryHashCount; i++) {
        for (let k = 0; k < 3; k++) {
          assert.ok(aabb[6 * i + k] <= aabb[6 * i + 3 + k],
            `box ${i} axis ${k}: min ${aabb[6 * i + k]} must not exceed max ${aabb[6 * i + 3 + k]}`);
        }
      }
    });
  });

  test('geometryAabbValues is in the viewer frame and encloses its own meshes', () => {
    withHashedBatch(columnContent, 1e-3, (col) => {
      const ids = col.geometryHashIds;
      const aabb = col.geometryAabbValues;
      assert.ok(ids.length > 0, 'need at least one hashed entity to compare against');

      const rtc = [col.rtcOffsetX, col.rtcOffsetZ, -col.rtcOffsetY];
      const measured = new Map();
      for (let i = 0; i < col.length; i++) {
        const mesh = col.get(i);
        if (!mesh) continue;
        try {
          const o = mesh.origin;
          const p = mesh.positions;
          let box = measured.get(mesh.expressId);
          if (!box) {
            box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
            measured.set(mesh.expressId, box);
          }
          for (const vi of mesh.indices) {
            const base = vi * 3;
            if (base + 2 >= p.length) continue;
            for (let k = 0; k < 3; k++) {
              const w = p[base + k] + (o ? o[k] : 0) + rtc[k];
              if (w < box[k]) box[k] = w;
              if (w > box[3 + k]) box[3 + k] = w;
            }
          }
        } finally {
          mesh.free();
        }
      }

      let compared = 0;
      for (let i = 0; i < ids.length; i++) {
        const box = measured.get(ids[i]);
        if (!box) continue;
        compared++;
        const extent = Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2], 1);
        const eps = 1e-6 * extent;
        for (let k = 0; k < 3; k++) {
          assert.ok(aabb[6 * i + k] <= box[k] + eps,
            `id ${ids[i]} axis ${k}: exposed min ${aabb[6 * i + k]} must not cut into the mesh min ${box[k]}`);
          assert.ok(aabb[6 * i + 3 + k] >= box[3 + k] - eps,
            `id ${ids[i]} axis ${k}: exposed max ${aabb[6 * i + 3 + k]} must not cut into the mesh max ${box[3 + k]}`);
          assert.ok(Math.abs(aabb[6 * i + k] - box[k]) <= eps,
            `id ${ids[i]} axis ${k}: exposed min ${aabb[6 * i + k]} must equal the mesh min ${box[k]}`);
          assert.ok(Math.abs(aabb[6 * i + 3 + k] - box[3 + k]) <= eps,
            `id ${ids[i]} axis ${k}: exposed max ${aabb[6 * i + 3 + k]} must equal the mesh max ${box[3 + k]}`);
        }
      }
      assert.ok(compared > 0, 'at least one hashed id must have meshes in the collection to compare');
    });
  });

  test('geometryVolumeValues is a Float64Array of exactly one value per hashed id', () => {
    withHashedBatch(columnContent, 1e-3, (col) => {
      const volumes = col.geometryVolumeValues;
      assert.ok(volumes instanceof Float64Array,
        `geometryVolumeValues must be a Float64Array, got ${volumes && volumes.constructor && volumes.constructor.name}`);
      assert.equal(volumes.length, col.geometryHashCount,
        'one value per hashed id — a shorter array would mis-attribute every later volume');
      for (let i = 0; i < volumes.length; i++) {
        assert.ok(Number.isNaN(volumes[i]) || volumes[i] > 0,
          `volume ${i} is ${volumes[i]}: the only two legal states are a positive number and the NaN "not proved" sentinel`);
      }
    });
  });

  test('a volume is present exactly where geometryClosureFlags says 0x0F', () => {
    withHashedBatch(columnContent, 1e-3, (col) => {
      const volumes = col.geometryVolumeValues;
      const flags = col.geometryClosureFlags;
      assert.ok(flags instanceof Uint8Array, 'geometryClosureFlags must be a Uint8Array');
      assert.equal(flags.length, col.geometryHashCount, 'one byte per hashed id');
      for (let i = 0; i < volumes.length; i++) {
        assert.equal(!Number.isNaN(volumes[i]), flags[i] === 0x0f,
          `id ${col.geometryHashIds[i]}: volume ${volumes[i]} vs closure flags 0x${flags[i].toString(16)}`);
      }
    });
  });

  test('a proved volume never exceeds the volume of its own world box', () => {
    withHashedBatch(columnContent, 1e-3, (col) => {
      const volumes = col.geometryVolumeValues;
      const aabb = col.geometryAabbValues;
      let proved = 0;
      for (let i = 0; i < volumes.length; i++) {
        if (Number.isNaN(volumes[i])) continue;
        proved++;
        const boxVolume =
          (aabb[6 * i + 3] - aabb[6 * i]) *
          (aabb[6 * i + 4] - aabb[6 * i + 1]) *
          (aabb[6 * i + 5] - aabb[6 * i + 2]);
        assert.ok(volumes[i] <= boxVolume * (1 + 1e-9),
          `id ${col.geometryHashIds[i]}: volume ${volumes[i]} m³ exceeds its box volume ${boxVolume} m³`);
      }
      assert.ok(proved > 0,
        'this fixture is a closed extruded column — at least one entity must carry a proved volume, or the check above proved nothing');
    });
  });

  test('geometryVolumeValues is empty when setComputeGeometryHashes is off', () => {
    withHashedBatch(columnContent, null, (col) => {
      assert.equal(col.geometryVolumeValues.length, 0,
        'the volume rides the same switch as the hash and the box');
      assert.equal(col.geometryClosureFlags.length, 0,
        'and so does its justification');
    });
  });

  test('geometryAabbValues is empty when setComputeGeometryHashes is off', () => {
    withHashedBatch(columnContent, null, (col) => {
      assert.equal(col.geometryHashCount, 0, 'hashing off ⇒ no fingerprints');
      assert.equal(col.geometryAabbValues.length, 0,
        'the box rides the same switch — nothing is computed when the diff feature is off');
    });
  });
}
