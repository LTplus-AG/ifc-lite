#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * WASM API Contract Tests
 *
 * Tests the public API contract of the WASM bindings.
 * Focus on structural invariants, not exact values.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  MIN_FULL_CONTRACT_TESTS,
  checkWasmRuntimePreflight,
  createContractRunner,
  fixtureAvailable,
} from './wasm-contract/harness.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');
const FIXTURES_DIR = join(ROOT_DIR, 'tests/models');

// Test fixtures - small IFC files for fast tests
const COLUMN_IFC = join(FIXTURES_DIR, 'buildingsmart/column-straight-rectangle-tessellation.ifc');
const GEOREF_IFC = join(FIXTURES_DIR, 'ifc5/Georeferencing_georeferenced-bridge-deck.ifc');
// Carries IfcSpace volumes, so the energy-model exporters have something to emit.
const SPACES_IFC = join(FIXTURES_DIR, 'buildingsmart/Building-Architecture.ifc');
// Carries IfcMaterialLayerSetUsage on its walls, so the layer-slice branch of
// `produce_element_geometry` actually runs and tags meshes GEOM_CLASS_LAYER_SLICE.
// None of the fixtures above has a multi-layer wall: the two Building-* models
// have no IFCMATERIALLAYERSET at all, and wall-with-opening-and-window.ifc has a
// single-layer set, which Rust classifies NotSliceable on purpose.
const LAYERED_IFC = join(FIXTURES_DIR, 'ara3d/duplex.ifc');
/** Spelled once: every skip below points at the command that undoes it. */
const FIXTURES_HINT = 'run `pnpm fixtures`';

console.log('🧪 WASM API Contract Tests\n');

// Per AGENTS.md §Test fixtures: skip cleanly (exit 0) BEFORE importing the
// wasm package or any suite module that depends on built dist/ outputs.
const preflight = checkWasmRuntimePreflight(ROOT_DIR);
if (!preflight.ready) {
  console.log(preflight.message);
  process.exit(0);
}

const [
  wasmMod,
  { runSkipVoidsContracts },
  { runColdLoadContracts },
  { parseMeshesViaPrePass },
  { runPrepassClassBoundaryTests },
  { runShardRefusalBoundaryTests },
  { runClassToggleShardContract },
  { runOverlayFrameContracts },
  { finishContractRun },
  { runEarlyContracts },
  { runScanOutlineContracts },
  pipelineContracts,
  { runExportAndGltfContracts },
  { runPrepassAndRtcContracts },
  { runMetadataAndSourceContracts },
  { run2dAndZoneContracts },
] = await Promise.all([
  import('../packages/wasm/pkg/ifc-lite.js'),
  import('./lib/wasm-skip-voids-contracts.mjs'),
  import('./lib/wasm-cold-load-contracts.mjs'),
  import('./lib/mesh-via-prepass.mjs'),
  import('./lib/prepass-class-boundary.mjs'),
  import('./lib/shard-refusal-boundary.mjs'),
  import('./lib/class-toggle-shard-contract.mjs'),
  import('./lib/wasm-overlay-frame-contracts.mjs'),
  import('./lib/wasm-landxml-contracts.mjs'),
  import('./lib/wasm-early-contracts.mjs'),
  import('./lib/wasm-scan-outline-contracts.mjs'),
  import('./lib/wasm-pipeline-diagnostics-contracts.mjs'),
  import('./wasm-contract/export-gltf-contracts.mjs'),
  import('./wasm-contract/prepass-rtc-contracts.mjs'),
  import('./wasm-contract/metadata-source-contracts.mjs'),
  import('./wasm-contract/2d-zone-contracts.mjs'),
]);

const {
  initSync,
  IfcAPI,
  ClashChunkWorker,
  Contours2D,
  union2d,
  difference2d,
  intersection2d,
  resolve2d,
  meshOutline2d,
  splitMeshByZones,
} = wasmMod;

const COLUMN_AVAILABLE = existsSync(COLUMN_IFC);
const GEOREF_AVAILABLE = fixtureAvailable(GEOREF_IFC, 'georef', 'Georef tests');
const LAYERED_AVAILABLE = fixtureAvailable(LAYERED_IFC, 'layered-wall', 'geometryClass pin');
const SPACES_AVAILABLE = fixtureAvailable(SPACES_IFC, 'spaces', 'Energy-model tests');

console.log('📦 Loading WASM...');
const wasmBuffer = readFileSync(preflight.wasmBin);
const ownershipWasmExports = initSync(wasmBuffer);
console.log('✅ WASM initialized\n');

const columnContent = COLUMN_AVAILABLE ? readFileSync(COLUMN_IFC, 'utf-8') : '';
const api = new IfcAPI();
const { test, skip, drainAndFinish } = createContractRunner();

runSkipVoidsContracts({ test, skip, IfcAPI });
assert.equal(typeof pipelineContracts.runBudgetRefusalContract, 'function', '#9268 budget WASM contract exists');
pipelineContracts.runBudgetRefusalContract({ IfcAPI, test });
runEarlyContracts({ IfcAPI, api, test, skip, root: ROOT_DIR });
runScanOutlineContracts({ test }); // #6871, fixture-free
(await import('./lib/wasm-clash-worker-contracts.mjs')).runClashWorkerContracts({ ClashChunkWorker, test }); // #13222, fixture-free
(await import('./lib/wasm-step-page-contracts.mjs')).runStepPageContracts(api, test); // #7540, fixture-free: must precede unrelated fixture early-exit.
(await import('./lib/wasm-stray-apostrophe-contracts.mjs')).runStrayApostropheContracts(api, test); // #7541, fixture-free
await (await import('./lib/wasm-scan-refusal-contracts.mjs')).runScanRefusalContracts(api, test); // #7393, fixture-free
await (await import('./lib/wasm-extrusion-bridge-contracts.mjs')).runExtrusionBridgeContracts(test, ROOT_DIR); // #6306
await (await import('./lib/rhino-export-contract.mjs')).runRhinoExportContracts(api, test, skip, ROOT_DIR); // Rhino .3dm, hello-wall
(await import('./lib/usd-export-contract.mjs')).runUsdExportContracts(api, test, skip, ROOT_DIR);
if (!COLUMN_AVAILABLE) {
  skip('IFC-backed WASM contracts', `column fixture missing — ${FIXTURES_HINT}`);
  const summary = await drainAndFinish({ api, minExecuted: 1, finish: finishContractRun });
  process.exit(summary.exitCode);
}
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
  assert.ok(collection, 'Collection should exist');
  assert.equal(typeof collection.length, 'number');
  assert.ok(collection.length > 0, 'Should have at least one mesh');
  collection.free();
});

test('should produce meshes with valid structure', () => {
  const collection = parseMeshesViaPrePass(api, columnContent);

  for (let i = 0; i < collection.length; i++) {
    const mesh = collection.get(i);
    assert.ok(mesh, `Mesh ${i} should exist`);

    // Structural invariants
    assert.equal(typeof mesh.expressId, 'number');
    assert.ok(mesh.expressId > 0, 'Express ID should be positive');

    assert.ok(mesh.positions instanceof Float32Array);
    assert.ok(mesh.normals instanceof Float32Array);
    assert.ok(mesh.indices instanceof Uint32Array);
    assert.ok(mesh.color instanceof Float32Array);

    // Positions must be triplets (x, y, z)
    assert.equal(mesh.positions.length % 3, 0, 'Positions must be triplets');

    // Normals must match position count
    assert.equal(mesh.normals.length, mesh.positions.length, 'Normals must match positions');

    // Indices must be valid (within vertex range)
    const vertexCount = mesh.positions.length / 3;
    for (let j = 0; j < mesh.indices.length; j++) {
      assert.ok(mesh.indices[j] < vertexCount, `Index ${j} out of range`);
    }

    // Color must be RGBA
    assert.equal(mesh.color.length, 4, 'Color must be RGBA');

    // IFC type should be a non-empty string
    assert.equal(typeof mesh.ifcType, 'string');
    assert.ok(mesh.ifcType.length > 0, 'IFC type should not be empty');

    mesh.free();
  }

  collection.free();
});

test('should have consistent vertex/triangle counts', () => {
  const collection = parseMeshesViaPrePass(api, columnContent);

  let totalVertices = 0;
  let totalTriangles = 0;

  for (let i = 0; i < collection.length; i++) {
    const mesh = collection.get(i);
    totalVertices += mesh.vertexCount;
    totalTriangles += mesh.triangleCount;
    mesh.free();
  }

  assert.equal(collection.totalVertices, totalVertices);
  assert.equal(collection.totalTriangles, totalTriangles);

  collection.free();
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
  assert.equal(collection.length, 0, 'Empty IFC should produce no meshes');
  collection.free();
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

// ===== setSourceBytes + *FromSource (cold-load lever 1c) =====
// The whole file was memcpy'd into the wasm heap on EVERY processGeometryBatch*
// call (the wasm-bindgen `data: &[u8]` arg). setSourceBytes holds it ONCE and
// the *FromSource variants read it, so a huge model no longer pays 600+ full
// file copies/worker. The HARD gate is byte-identical output: the meshing reads
// the exact same bytes whether copied once or per call. These tests prove that
// at the real wasm boundary (mocked TS tests can't).
console.log('\n📋 setSourceBytes + *FromSource batch (byte-identical)');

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

test('processGeometryBatchFromSource is byte-identical to processGeometryBatch', () => {
  const bytes = new TextEncoder().encode(columnContent);

  // Reference: the legacy per-call `data`-taking path.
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

  // Candidate: hold the source ONCE, run the no-`data` variant.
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

/** The 15-argument pre-pass tail both partitioned exports take, spelled ONCE.
 *  Three call sites carried a literal copy each, so a pre-pass field added or
 *  reordered had to be threaded through all three by hand and a miss would read
 *  as a geometry bug rather than a call-site bug. `pre` is a `buildPrePassOnce`
 *  result. The two exports stay separate calls on purpose — the test below
 *  exists to compare them. */
function partitionedArgs(pre) {
  return [
    pre.jobs, pre.unitScale,
    pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
    pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
    pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
  ];
}

/** `processGeometryBatchPartitioned` over a per-call `data` buffer. */
function callPartitioned(data, pre) {
  return api.processGeometryBatchPartitioned(data, ...partitionedArgs(pre));
}

test('processGeometryBatchPartitionedFromSource matches processGeometryBatchPartitioned', () => {
  if (typeof api.processGeometryBatchPartitioned !== 'function'
    || typeof api.processGeometryBatchPartitionedFromSource !== 'function') {
    throw new Error('partitioned exports missing from the built wasm');
  }
  const bytes = new TextEncoder().encode(columnContent);

  // Reference partitioned (legacy per-call data).
  let refFlat, refShard, refOcc;
  try {
    const preRef = api.buildPrePassOnce(bytes);
    const p = callPartitioned(bytes, preRef);
    try {
      refOcc = p.instancedOccurrences;
      refShard = Array.from(p.takeShard());
      const flat = p.takeMeshes();
      refFlat = flat ? meshFingerprint(flat) : [];
      if (flat) flat.free();
    } finally {
      p.free?.();
    }
  } finally {
    api.clearPrePassCache();
  }

  // Candidate partitioned FromSource (source held once).
  let gotFlat, gotShard, gotOcc;
  try {
    const pre = api.buildPrePassOnce(bytes);
    api.setSourceBytes(bytes);
    const p = api.processGeometryBatchPartitionedFromSource(...partitionedArgs(pre));
    try {
      gotOcc = p.instancedOccurrences;
      gotShard = Array.from(p.takeShard());
      const flat = p.takeMeshes();
      gotFlat = flat ? meshFingerprint(flat) : [];
      if (flat) flat.free();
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

// #2985: the item id at the REAL wasm boundary.
//
// The Rust-side coverage builds its `InstanceMeshRef`s by MIRRORING what
// `process_geometry_batch_partitioned` does, because that export is
// wasm_bindgen-only and cannot run natively — so a mirror can stay green while
// the production wiring one file over is wrong. This runs the real export
// against a real model and reads the ids straight out of the shard bytes, which
// is the only place the two can be compared without a mirror.
//
// Duplex is chosen because it HAS repeated mapped geometry: eight identical
// windows, each a multi-item source, so several templates share one product set
// and each template's item id is the thing that tells them apart. The
// instance-count assertion is what stops this going vacuous if a routing change
// empties the shard — zero instances would otherwise satisfy every `for` below.
if (LAYERED_AVAILABLE) {
  console.log('\n📋 #2985 instanced item id (wasm → wire)');

  test('the partitioned shard carries each occurrence\'s representation item', () => {
    const bytes = readFileSync(LAYERED_IFC);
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
      // The two are different questions; equal means one is wired to the other.
      assert.notEqual(itemId, entityId, `occurrence ${i}'s item id is its own express id`);
      const seen = perTemplate.get(templateIndex);
      if (seen === undefined) perTemplate.set(templateIndex, itemId);
      else assert.equal(seen, itemId,
        `template ${templateIndex} reports two different item ids (${seen} vs ${itemId})`);
    }
    // Distinct templates come from distinct source items — that is what makes
    // the id worth carrying rather than derivable from the product.
    //
    // The equality below is VACUOUS on a one-template shard: a single entry is
    // trivially distinct from itself. Duplex's eight windows are multi-item, so
    // a collapse to one template is a regression, not a fixture quirk.
    assert.ok(perTemplate.size > 1,
      `need >1 template to prove ids differ ACROSS templates, got ${perTemplate.size}`);
    assert.equal(new Set(perTemplate.values()).size, perTemplate.size,
      'two templates share an item id; the id is not per representation item');
  });
} else {
  skip('#2985 instanced item id (wasm \u2192 wire)',
    `${LAYERED_IFC} missing \u2014 ${FIXTURES_HINT}`);
}

await runColdLoadContracts({
  IfcAPI, ownershipWasmExports, columnContent, FIXTURES_DIR, FIXTURES_HINT, SPACES_AVAILABLE, SPACES_IFC, test, skip
});

runPrepassAndRtcContracts({
  api,
  columnContent,
  georefAvailable: GEOREF_AVAILABLE,
  georefIfc: GEOREF_IFC,
  fixturesHint: FIXTURES_HINT,
  test,
  skip,
});

// ===== scanEntitiesFast =====
console.log('\n📋 scanEntitiesFast');

test('should return entity scan results', () => {
  const result = api.scanEntitiesFast(columnContent);
  assert.ok(result, 'Scan result should exist');
  assert.ok(Array.isArray(result) || typeof result === 'object');
});

// ===== Error handling =====
console.log('\n📋 Error handling');

test('should handle completely invalid content gracefully', () => {
  // Parser is graceful - returns empty collection rather than throwing
  try {
    const collection = parseMeshesViaPrePass(api, 'not valid ifc content at all');
    assert.equal(collection.length, 0, 'Invalid content should produce empty collection');
    collection.free();
  } catch {
    // Throwing is also acceptable
  }
});

test('should handle truncated IFC content gracefully', () => {
  const truncated = columnContent.substring(0, 100);

  // Should either throw or return empty/partial result
  try {
    const collection = parseMeshesViaPrePass(api, truncated);
    assert.equal(typeof collection.length, 'number');
    collection.free();
  } catch {
    // Throwing is also acceptable
  }
});

await runExportAndGltfContracts({
  api,
  columnContent,
  rootDir: ROOT_DIR,
  spacesAvailable: SPACES_AVAILABLE,
  spacesIfc: SPACES_IFC,
  fixturesHint: FIXTURES_HINT,
  test,
  skip,
});

runMetadataAndSourceContracts({
  api,
  columnContent,
  layeredAvailable: LAYERED_AVAILABLE,
  layeredIfc: LAYERED_IFC,
  fixturesHint: FIXTURES_HINT,
  test,
  skip,
});

await pipelineContracts.runPipelineDiagnosticsContracts({ IfcAPI, test, root: ROOT_DIR, columnContent });

// ===== setEntityIndex (production load-start reset path, #1551) =====
// The `getPipelineDiagnostics` test above only exercises the buildPrePassOnce
// reset. `setEntityIndex` is the OTHER load-start reset path: the geometry
// PROCESS worker (packages/geometry/src/geometry.worker.ts) is a separate
// wasm realm from the pre-pass worker, so it never calls buildPrePassOnce
// itself — it receives an already-built entity index over SAB and installs
// it via setEntityIndex before its first processGeometryBatch. Nothing
// previously asserted that this path resets load-scoped state the same way.
test('setEntityIndex resets pipeline diagnostics like a fresh load, and installs a working entity-index cache', () => {
  const entityIdxApi = new IfcAPI();
  const bytes = new TextEncoder().encode(columnContent);
  try {
    // First "load", via the normal buildPrePassOnce + processGeometryBatch
    // path, to put this IfcAPI into a NON-fresh state (diagnostics
    // populated) — the state setEntityIndex must reset on the next load.
    const pre = entityIdxApi.buildPrePassOnce(bytes);
    assert.ok(pre.totalJobs > 0, 'fixture must produce geometry jobs');
    const runBatch = () => {
      const c = entityIdxApi.processGeometryBatch(
        bytes, pre.jobs, pre.unitScale,
        pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2], pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      );
      try {
        assert.ok(c.length > 0, 'first-load batch must produce meshes');
      } finally {
        c.free();
      }
    };
    runBatch();
    const before = entityIdxApi.getPipelineDiagnostics();
    assert.ok(before && before.batches === 1, 'diagnostics must be populated before setEntityIndex');

    // Build the (ids, starts, lengths) columns the worker realm would receive
    // over SAB, the same way scanEntitiesFastBytes already exposes them.
    const refs = entityIdxApi.scanEntitiesFastBytes(bytes);
    assert.ok(Array.isArray(refs) && refs.length > 0, 'scan must find entities');
    const ids = Uint32Array.from(refs.map((r) => r.expressId));
    const starts = Uint32Array.from(refs.map((r) => r.byteOffset));
    const lengths = Uint32Array.from(refs.map((r) => r.byteLength));

    entityIdxApi.setEntityIndex(ids, starts, lengths);

    // (a) setEntityIndex is a load-START reset, same contract as
    // buildPrePassOnce (rust/wasm-bindings/src/api/mod.rs set_entity_index ->
    // reset_pipeline_diagnostics): the PREVIOUS load's diagnostics must not
    // leak into the next one on a reused IfcAPI.
    assert.equal(entityIdxApi.getPipelineDiagnostics(), undefined,
      'setEntityIndex must reset pipeline diagnostics like a fresh load');

    // (b) Functional correctness of the installed cache: a subsequent
    // processGeometryBatch must still produce valid meshes by reusing the
    // Arc<EntityIndex> setEntityIndex populated, not a silently empty/corrupt
    // one that would make every job fail to decode.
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

// ===== geometry-diff hashes + world AABB (issue #1891) =====
// Mocked-wasm tests cannot see any of this: the JS member name, the typed-array
// type, the 6-per-id stride, and above all the COORDINATE FRAME are all facts
// about the real binding. The hasher accumulates in the producer's IFC Z-up
// frame while every mesh crossing this boundary is Y-up, so a box that skipped
// the swap would look perfectly well-formed and simply fail to contain its own
// element's vertices.
console.log('\n📋 geometry-diff hashes + world AABB');

/**
 * Run one hashed batch over `content` and hand the caller the live collection.
 * `tolerance` is the geometry-hash quantization grid in metres; passing null
 * disables hashing (which is what makes the "off ⇒ empty" case testable).
 */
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
    // clearPrePassCache drops the load-scoped caches; free() drops the wasm
    // instance itself. Only the second one reclaims the linear-memory the
    // IfcAPI holds, and this helper builds a fresh one per invocation.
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

// THE frame assertion. The exposed box is absolute world in the viewer's Y-up
// frame; mesh positions are RTC-relative and local-frame-relative in that same
// frame. So world = origin + position + S(rtcOffset), where S is the same
// Z-up→Y-up swap (x, y, z) -> (x, z, -y) the RTC offset itself has NOT had
// applied (it is reported in the IFC frame, see coordinate-handler.ts).
// Skipping the swap on the box makes this fail: a Z-up box has the element's
// height on its Z axis while the Y-up mesh carries it on Y.
test('geometryAabbValues is in the viewer frame and encloses its own meshes', () => {
  withHashedBatch(columnContent, 1e-3, (col) => {
    const ids = col.geometryHashIds;
    const aabb = col.geometryAabbValues;
    assert.ok(ids.length > 0, 'need at least one hashed entity to compare against');

    // Y-up RTC: the collection reports it in IFC Z-up, like the mesher consumed it.
    const rtc = [col.rtcOffsetX, col.rtcOffsetZ, -col.rtcOffsetY];

    // Measured extent of every mesh, per express id, in world Y-up.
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
        // Only INDEXED vertices, because that is exactly the corner set the
        // hasher walked (it iterates triangles, not the position buffer).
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
      if (!box) continue; // hashed but not in this collection's flat meshes
      compared++;
      const extent = Math.max(
        box[3] - box[0], box[4] - box[1], box[5] - box[2], 1,
      );
      // f32 vertices reconstructed to f64 by both sides with the same terms, so
      // the only slack is f64 summation order.
      const eps = 1e-6 * extent;
      for (let k = 0; k < 3; k++) {
        assert.ok(aabb[6 * i + k] <= box[k] + eps,
          `id ${ids[i]} axis ${k}: exposed min ${aabb[6 * i + k]} must not cut into the mesh min ${box[k]}`);
        assert.ok(aabb[6 * i + 3 + k] >= box[3 + k] - eps,
          `id ${ids[i]} axis ${k}: exposed max ${aabb[6 * i + 3 + k]} must not cut into the mesh max ${box[3 + k]}`);
      }
      // Tight, not merely enclosing: the hasher sees exactly these vertices, so
      // a box inflated by a bad conversion (or by mixing frames) is also wrong.
      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(aabb[6 * i + k] - box[k]) <= eps,
          `id ${ids[i]} axis ${k}: exposed min ${aabb[6 * i + k]} must equal the mesh min ${box[k]}`);
        assert.ok(Math.abs(aabb[6 * i + 3 + k] - box[3 + k]) <= eps,
          `id ${ids[i]} axis ${k}: exposed max ${aabb[6 * i + 3 + k]} must equal the mesh max ${box[3 + k]}`);
      }
    }
    assert.ok(compared > 0, 'at least one hashed id must have meshes in the collection to compare');
  });
});

// ===== Per-entity volume + closure (#1993), consumed by the split/merge
// detector in @ifc-lite/diff. The contract that matters downstream is not the
// number itself but WHEN there is one: a value exists exactly where the mesher
// proved a single closed orientable solid, and `NaN` means "not proved", never
// "zero".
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
    assert.ok(flags instanceof Uint8Array,
      'geometryClosureFlags must be a Uint8Array');
    assert.equal(flags.length, col.geometryHashCount, 'one byte per hashed id');
    for (let i = 0; i < volumes.length; i++) {
      // The two arrays are the claim and its justification. If they can come
      // apart, a consumer reading a volume has no way to know it was proved.
      assert.equal(!Number.isNaN(volumes[i]), flags[i] === 0x0f,
        `id ${col.geometryHashIds[i]}: volume ${volumes[i]} vs closure flags 0x${flags[i].toString(16)}`);
    }
  });
});

test('a proved volume never exceeds the volume of its own world box', () => {
  // Cross-checks the two channels against each other, which is what makes a
  // unit slip (mm³ read as m³ is 1e9 too large) or a swapped index visible:
  // a closed solid cannot enclose more than its own bounding box.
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

run2dAndZoneContracts({
  Contours2D,
  union2d,
  difference2d,
  intersection2d,
  resolve2d,
  meshOutline2d,
  splitMeshByZones,
  test,
});

// ===== Prepass class column across the real WASM boundary (#2088) =====
// Self-contained suite in its own module (this file is already several times
// the size guideline); it owns its fixture and its own IfcAPI handles.
await runPrepassClassBoundaryTests(api, test);

// ===== The #3395 refusal count across the real WASM boundary =====
// A refused record is absent from the entity-index columns, so these two
// wasm outputs are the only evidence of it that reaches the host — and the
// host reads both through a `??` fallback, which turns a boundary regression
// into "this file refused nothing". Same module split, same reason.
await runShardRefusalBoundaryTests(api, test);

// ===== Shard routing: class-toggled classes (#5409), multi-colour sources (EDGE-WASM-5, #7691) =====
// #5409's fixture is built from the viewer's class-toggle table: a class added there and not to Rust fails.
await runClassToggleShardContract(IfcAPI, test);
(await import('./lib/indexed-colour-instancing-contract.mjs')).runIndexedColourInstancingContract(IfcAPI, test);
(await import('./lib/global-instancing-contract.mjs')).runGlobalInstancingContract(IfcAPI, test, skip, ROOT_DIR);
await (await import('./lib/wasm-remesh-contracts.mjs')).runRemeshContracts({ IfcAPI, FIXTURES_DIR, FIXTURES_HINT, test, skip }); // #6232
const summary = await drainAndFinish({
  api,
  minExecuted: MIN_FULL_CONTRACT_TESTS,
  finish: finishContractRun,
});
if (summary.exitCode !== 0) {
  process.exit(summary.exitCode);
}
