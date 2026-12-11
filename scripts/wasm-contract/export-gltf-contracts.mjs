/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import gltfValidator from 'gltf-validator';
import { runGlbElementNodeContracts } from '../lib/wasm-glb-element-node-contracts.mjs';

async function validateGlb(bytes, uri) {
  return gltfValidator.validateBytes(new Uint8Array(bytes), {
    uri,
    maxIssues: 100,
    externalResourceFunction: (u) =>
      Promise.reject(new Error(`unexpected external resource request: ${u}`)),
  });
}

/** Fail on ERROR (severity 0) *and* WARNING (severity 1), quoting the validator verbatim. */
function assertClean(report, label) {
  const { numErrors, numWarnings, messages } = report.issues;
  const detail = messages
    .filter((m) => m.severity <= 1)
    .map((m) => `\n       [${m.severity === 0 ? 'ERROR' : 'WARNING'}] ${m.code} ${m.pointer} :: ${m.message}`)
    .join('');
  assert.equal(
    numErrors + numWarnings,
    0,
    `${label}: glTF-Validator reported ${numErrors} error(s), ${numWarnings} warning(s):${detail}`,
  );
}

/**
 * GLB export, Khronos glTF-Validator conformance, energy-model (DFJSON/HBJSON),
 * and IFCX export boundary contracts.
 */
export async function runExportAndGltfContracts({
  api,
  columnContent,
  rootDir,
  spacesAvailable,
  spacesIfc,
  fixturesHint,
  test,
  skip,
}) {
  // ===== export boundary (Rust ifc-lite-export) =====
  console.log('\n📋 export (exportGlb)');

  const glbBytes = api.exportGlb(new TextEncoder().encode(columnContent), false, new Uint32Array(), undefined, '');
  test('exportGlb: an empty isolation array is an ACTIVE filter and fails closed (NO_RENDER_GEOMETRY), not "no filter"', () =>
    assert.throws(() => api.exportGlb(new TextEncoder().encode(columnContent), false, new Uint32Array(), new Uint32Array(), ''), /NO_RENDER_GEOMETRY/));

  test('exportGlb returns a binary glTF (GLB magic "glTF") with real meshes', () => {
    assert.ok(glbBytes instanceof Uint8Array, 'GLB should be a Uint8Array');
    assert.ok(glbBytes.length > 20, 'GLB should be non-trivial');
    assert.deepEqual(Array.from(glbBytes.slice(0, 4)), [0x67, 0x6c, 0x54, 0x46]);
    const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
    const jsonLen = dv.getUint32(12, true);
    const gltf = JSON.parse(Buffer.from(glbBytes.buffer, glbBytes.byteOffset + 20, jsonLen).toString('utf-8'));
    assert.ok(Array.isArray(gltf.meshes) && gltf.meshes.length > 0, 'GLB should declare meshes');
  });

  runGlbElementNodeContracts(api, test, assert, columnContent, glbBytes);

  const fromMeshesGlb = api.exportGlbFromMeshes(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    new Uint32Array([0, 1, 2]),
    new Uint32Array([3]), new Uint32Array([3]),
    new Float32Array([0.5, 0.5, 0.5, 1]), new Float64Array([0, 0, 0]), new Uint32Array([1]),
    false, true, false,
  );

  test('exportGlbFromMeshes returns a GLB for valid flattened meshes', () => {
    assert.ok(fromMeshesGlb instanceof Uint8Array && fromMeshesGlb.length > 20, 'valid meshes produce a GLB');
    assert.deepEqual(Array.from(fromMeshesGlb.slice(0, 4)), [0x67, 0x6c, 0x54, 0x46]);
  });

  test('exportGlbFromMeshes fails closed on malformed inputs (MALFORMED_MESH_INPUT)', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const fullNormals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const indices = new Uint32Array([0, 1, 2]);
    const vc = new Uint32Array([3]);
    const color = new Float32Array([0.5, 0.5, 0.5, 1]);
    const origin = new Float64Array([0, 0, 0]);
    const ids = new Uint32Array([1]);
    const startsWithMalformed = (e) => e instanceof Error && e.message.startsWith('MALFORMED_MESH_INPUT');

    assert.throws(
      () => api.exportGlbFromMeshes(
        positions, new Float32Array([0, 0, 1, 0, 0, 1]), indices, vc, new Uint32Array([3]),
        color, origin, ids, false, true, false,
      ),
      startsWithMalformed,
      'short normals must throw MALFORMED_MESH_INPUT',
    );

    assert.throws(
      () => api.exportGlbFromMeshes(
        positions, fullNormals, indices, vc, new Uint32Array([]),
        color, origin, ids, false, true, false,
      ),
      startsWithMalformed,
      'missing index_counts must throw MALFORMED_MESH_INPUT',
    );
  });

  // ===== glTF spec conformance (Khronos glTF-Validator) =====
  console.log('\n📋 glTF conformance (Khronos glTF-Validator)');

  const glbReport = await validateGlb(glbBytes, 'exportGlb.glb');
  const fromMeshesReport = await validateGlb(fromMeshesGlb, 'exportGlbFromMeshes.glb');

  test('exportGlb output is spec-conformant glTF 2.0 (0 errors, 0 warnings)', () => {
    assertClean(glbReport, 'exportGlb');
  });

  test('the validator saw real geometry, not a vacuously clean empty GLB', () => {
    assert.equal(glbReport.info.version, '2.0', 'asset.version');
    assert.ok(glbReport.info.drawCallCount > 0, `drawCallCount was ${glbReport.info.drawCallCount}`);
    assert.ok(
      glbReport.info.totalTriangleCount > 0,
      `totalTriangleCount was ${glbReport.info.totalTriangleCount}`,
    );
    assert.ok(
      glbReport.info.totalVertexCount >= 3,
      `totalVertexCount was ${glbReport.info.totalVertexCount}`,
    );
  });

  test('exportGlbFromMeshes output is spec-conformant glTF 2.0 (0 errors, 0 warnings)', () => {
    assertClean(fromMeshesReport, 'exportGlbFromMeshes');
    assert.equal(fromMeshesReport.info.totalTriangleCount, 1, 'the one triangle handed in');
  });

  // ===== energy-model boundary (exportHbjson / exportDfjson) =====
  if (spacesAvailable) {
    console.log('\n📋 energy model (exportHbjson / exportDfjson)');
    const spacesBytes = new Uint8Array(readFileSync(spacesIfc));

    test('exportDfjson returns a Dragonfly Model JSON string across the real boundary', () => {
      const raw = api.exportDfjson(spacesBytes, 'contract-df');
      assert.equal(typeof raw, 'string', 'DFJSON should cross the boundary as a string');
      const model = JSON.parse(raw);
      assert.equal(model.type, 'Model', 'top-level type discriminator');
      assert.equal(model.units, 'Meters');
      assert.equal(model.identifier, 'contract-df', 'the supplied name rides through');
      assert.ok(Array.isArray(model.buildings), 'buildings must be an array');
      const room2ds = model.buildings.flatMap((b) => (b.unique_stories ?? []).flatMap((s) => s.room_2ds ?? []));
      assert.ok(room2ds.length > 0, 'the spaces fixture must yield Room2Ds, else the per-room checks below are vacuous');
      assert.ok(typeof model.version === 'string' && model.version.length > 0);
      for (const b of model.buildings) {
        for (const s of b.unique_stories ?? []) {
          assert.equal(s.type, 'Story');
          for (const r of s.room_2ds ?? []) {
            assert.equal(r.type, 'Room2D');
            assert.ok(Array.isArray(r.floor_boundary) && r.floor_boundary.length >= 3);
            assert.ok(Number.isFinite(r.floor_height), 'floor_height must be finite');
            assert.ok(Number.isFinite(r.floor_to_ceiling_height) && r.floor_to_ceiling_height > 0);
          }
        }
      }
    });

    test('exportHbjson returns Honeybee JSON bytes across the real boundary', () => {
      const out = api.exportHbjson(spacesBytes, 'contract-hb');
      assert.ok(out instanceof Uint8Array, 'HBJSON should cross the boundary as bytes');
      const model = JSON.parse(new TextDecoder().decode(out));
      assert.ok(Array.isArray(model.rooms), 'Honeybee model must declare a rooms array');
    });
  } else {
    skip('energy model (exportHbjson / exportDfjson)', `${spacesIfc} missing — ${fixturesHint}`);
  }

  // ===== IFCX export boundary (git-tracked hello-wall) =====
  const helloWall = join(rootDir, 'apps/landing/samples/hello-wall.ifc');
  if (existsSync(helloWall)) {
    const wallBytes = new Uint8Array(readFileSync(helloWall));
    test('exportIfcx stamps the agreed header.ifcxVersion (pins Rust to the TS constant)', () => {
      const ifcxBytes = api.exportIfcx(wallBytes);
      assert.ok(ifcxBytes instanceof Uint8Array, 'IFCX should be a Uint8Array');
      const header = JSON.parse(new TextDecoder().decode(ifcxBytes)).header;
      assert.equal(header.ifcxVersion, 'ifcx_alpha', 'Rust exporter and @ifc-lite/data must agree');
      assert.ok(!('version' in header), 'the pre-#2556 `version` key must not come back');
    });
  } else {
    skip('export contracts (IFCX) over hello-wall', `apps/landing/samples/hello-wall.ifc missing — ${fixturesHint}`);
  }
}
