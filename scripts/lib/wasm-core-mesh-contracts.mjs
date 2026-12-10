/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { parseMeshesViaPrePass } from './mesh-via-prepass.mjs';
import { runOverlayFrameContracts } from './wasm-overlay-frame-contracts.mjs';

/**
 * Core IfcAPI lifecycle, parseMeshes structural invariants, scanEntitiesFast,
 * malformed-input graceful handling, and setEntityIndex reset contracts.
 */
export function runCoreMeshContracts({ api, columnContent, test }) {
  // ===== IfcAPI initialization =====
  console.log('📋 IfcAPI initialization');

  test('should be ready after construction', () => {
    assert.equal(api.is_ready, true);
  });

  test('should have a version string', () => {
    assert.equal(typeof api.version, 'string');
    assert.ok(api.version.length > 0);
  });

  runOverlayFrameContracts(api, test);

  // ===== parseMeshes =====
  console.log('\n📋 parseMeshes');

  test('should return a MeshCollection', () => {
    const collection = parseMeshesViaPrePass(api, columnContent);
    try {
      assert.ok(collection, 'Collection should exist');
      assert.equal(typeof collection.length, 'number');
      assert.ok(collection.length > 0, 'Should have at least one mesh');
    } finally {
      collection.free();
    }
  });

  test('should produce meshes with valid structure', () => {
    const collection = parseMeshesViaPrePass(api, columnContent);
    try {
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        assert.ok(mesh, `Mesh ${i} should exist`);
        try {
          assert.equal(typeof mesh.expressId, 'number');
          assert.ok(mesh.expressId > 0, 'Express ID should be positive');

          assert.ok(mesh.positions instanceof Float32Array);
          assert.ok(mesh.normals instanceof Float32Array);
          assert.ok(mesh.indices instanceof Uint32Array);
          assert.ok(mesh.color instanceof Float32Array);

          assert.equal(mesh.positions.length % 3, 0, 'Positions must be triplets');
          assert.equal(mesh.normals.length, mesh.positions.length, 'Normals must match positions');

          const vertexCount = mesh.positions.length / 3;
          for (let j = 0; j < mesh.indices.length; j++) {
            assert.ok(mesh.indices[j] < vertexCount, `Index ${j} out of range`);
          }

          assert.equal(mesh.color.length, 4, 'Color must be RGBA');
          assert.equal(typeof mesh.ifcType, 'string');
          assert.ok(mesh.ifcType.length > 0, 'IFC type should not be empty');
        } finally {
          mesh.free();
        }
      }
    } finally {
      collection.free();
    }
  });

  test('should have consistent vertex/triangle counts', () => {
    const collection = parseMeshesViaPrePass(api, columnContent);
    try {
      let totalVertices = 0;
      let totalTriangles = 0;

      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        try {
          totalVertices += mesh.vertexCount;
          totalTriangles += mesh.triangleCount;
        } finally {
          mesh.free();
        }
      }

      assert.equal(collection.totalVertices, totalVertices);
      assert.equal(collection.totalTriangles, totalTriangles);
    } finally {
      collection.free();
    }
  });

  test('should handle empty/minimal IFC content gracefully', () => {
    const minimalIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),'','','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
ENDSEC;
END-ISO-10303-21;`;

    const collection = parseMeshesViaPrePass(api, minimalIfc);
    try {
      assert.equal(collection.length, 0, 'Empty IFC should produce no meshes');
    } finally {
      collection.free();
    }
  });

  test('issue #1023: raw byte geometry and scans accept non-UTF-8 string bytes', () => {
    const bytes = new TextEncoder().encode(columnContent);
    const marker = new TextEncoder().encode('Column #1');
    const markerStart = bytes.findIndex((_, index) =>
      marker.every((byte, offset) => bytes[index + offset] === byte));
    assert.ok(markerStart >= 0, 'fixture marker must exist');
    bytes[markerStart] = 0xe9;

    const refs = api.scanEntitiesFastBytes(bytes);
    assert.ok(refs.length > 0, 'byte scan must still find entities');

    try {
      const pre = api.buildPrePassOnce(bytes);
      assert.ok(pre.totalJobs > 0, 'pre-pass must still produce geometry jobs');
      const collection = api.processGeometryBatch(
        bytes, pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      );
      try {
        assert.ok(collection.length > 0, 'geometry batch must still produce meshes');
      } finally {
        collection.free();
      }
    } finally {
      api.clearPrePassCache();
    }
  });
}

export function runScanErrorAndResetContracts({ IfcAPI, api, columnContent, test }) {
  // ===== scanEntitiesFast =====
  console.log('\n📋 scanEntitiesFast');

  test('should return entity scan results', () => {
    const result = api.scanEntitiesFast(columnContent);
    assert.ok(result, 'Scan result should exist');
    assert.ok(Array.isArray(result) || typeof result === 'object');
  });

  // ===== Error handling =====
  // Assertions sit OUTSIDE try/catch so a failing assertion can never be
  // swallowed as an expected parser rejection.
  console.log('\n📋 Error handling');

  test('should handle completely invalid content gracefully', () => {
    let threw = false;
    let meshCount = null;
    try {
      const collection = parseMeshesViaPrePass(api, 'not valid ifc content at all');
      try {
        meshCount = collection.length;
      } finally {
        collection.free();
      }
    } catch {
      // swallow-ok: throwing a JS error on invalid IFC is an accepted contract outcome
      threw = true;
    }
    if (!threw) {
      assert.equal(meshCount, 0, 'Invalid content should produce empty collection');
    }
  });

  test('should handle truncated IFC content gracefully', () => {
    const truncated = columnContent.substring(0, 100);
    let threw = false;
    let lengthType = null;
    try {
      const collection = parseMeshesViaPrePass(api, truncated);
      try {
        lengthType = typeof collection.length;
      } finally {
        collection.free();
      }
    } catch {
      // swallow-ok: throwing a JS error on truncated IFC is an accepted contract outcome
      threw = true;
    }
    if (!threw) {
      assert.equal(lengthType, 'number');
    }
  });

  // ===== setEntityIndex (production load-start reset path, #1551) =====
  test('setEntityIndex resets pipeline diagnostics like a fresh load, and installs a working entity-index cache', () => {
    const entityIdxApi = new IfcAPI();
    const bytes = new TextEncoder().encode(columnContent);
    try {
      const pre = entityIdxApi.buildPrePassOnce(bytes);
      assert.ok(pre.totalJobs > 0, 'fixture must produce geometry jobs');
      const first = entityIdxApi.processGeometryBatch(
        bytes, pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      );
      try {
        assert.ok(first.length > 0, 'first-load batch must produce meshes');
      } finally {
        first.free();
      }
      const before = entityIdxApi.getPipelineDiagnostics();
      assert.ok(before && before.batches === 1, 'diagnostics must be populated before setEntityIndex');

      const refs = entityIdxApi.scanEntitiesFastBytes(bytes);
      assert.ok(Array.isArray(refs) && refs.length > 0, 'scan must find entities');
      const ids = Uint32Array.from(refs.map((r) => r.expressId));
      const starts = Uint32Array.from(refs.map((r) => r.byteOffset));
      const lengths = Uint32Array.from(refs.map((r) => r.byteLength));

      entityIdxApi.setEntityIndex(ids, starts, lengths);
      assert.equal(entityIdxApi.getPipelineDiagnostics(), undefined,
        'setEntityIndex must reset pipeline diagnostics like a fresh load');

      const collection = entityIdxApi.processGeometryBatch(
        bytes, pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      );
      try {
        assert.ok(collection.length > 0, 'batch after setEntityIndex must still produce meshes');
      } finally {
        collection.free();
      }
      const after = entityIdxApi.getPipelineDiagnostics();
      assert.ok(after && after.batches === 1,
        'the post-setEntityIndex batch must start a fresh accumulator at 1, not accumulate onto the prior load');
    } finally {
      entityIdxApi.clearPrePassCache();
      entityIdxApi.free();
    }
  });
}
