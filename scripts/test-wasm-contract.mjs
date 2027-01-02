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
  { runPrepassClassBoundaryTests },
  { runShardRefusalBoundaryTests },
  { runClassToggleShardContract },
  { finishContractRun },
  { runEarlyContracts },
  { runScanOutlineContracts },
  pipelineContracts,
  { runCoreMeshContracts, runScanErrorAndResetContracts },
  { runSourceBatchContracts, runGpuParametricContract },
  { decodeGpuParametricBlob },
  { runExportAndGltfContracts },
  { runPrepassAndRtcContracts },
  { runMetadataAndSourceContracts },
  { runGeometryDiffContracts },
  { run2dAndZoneContracts },
] = await Promise.all([
  import('../packages/wasm/pkg/ifc-lite.js'),
  import('./lib/wasm-skip-voids-contracts.mjs'),
  import('./lib/wasm-cold-load-contracts.mjs'),
  import('./lib/prepass-class-boundary.mjs'),
  import('./lib/shard-refusal-boundary.mjs'),
  import('./lib/class-toggle-shard-contract.mjs'),
  import('./lib/wasm-landxml-contracts.mjs'),
  import('./lib/wasm-early-contracts.mjs'),
  import('./lib/wasm-scan-outline-contracts.mjs'),
  import('./lib/wasm-pipeline-diagnostics-contracts.mjs'),
  import('./wasm-contract/core-mesh-contracts.mjs'),
  import('./wasm-contract/source-batch-contracts.mjs'),
  import('../packages/renderer/dist/gpu-tessellation/decode-ifgp.js'),
  import('./wasm-contract/export-gltf-contracts.mjs'),
  import('./wasm-contract/prepass-rtc-contracts.mjs'),
  import('./wasm-contract/metadata-source-contracts.mjs'),
  import('./wasm-contract/geometry-diff-contracts.mjs'),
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

(await import('./wasm-contract/advanced-brep-seams.mjs')).runAdvancedBrepSeamContracts({ IfcAPI, test });
(await import('./wasm-contract/missing-parts.mjs')).runMissingPartsContracts({ IfcAPI, test });
runGpuParametricContract({ IfcAPI, test, decodeGpuParametricBlob });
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
await (await import('./lib/wasm-simplified-getters-contract.mjs')).runSimplifiedGettersContract(test, ROOT_DIR); // #14200, fixture-free
await (await import('./lib/wasm-room-corner-limit-contract.mjs')).runRoomCornerLimitContract(test, ROOT_DIR); // #14200, fixture-free
if (!COLUMN_AVAILABLE) {
  skip('IFC-backed WASM contracts', `column fixture missing — ${FIXTURES_HINT}`);
  const summary = await drainAndFinish({ api, minExecuted: 1, finish: finishContractRun });
  process.exit(summary.exitCode);
}
runCoreMeshContracts({ api, columnContent, test });

runSourceBatchContracts({
  api,
  columnContent,
  layeredAvailable: LAYERED_AVAILABLE,
  layeredIfc: LAYERED_IFC,
  fixturesHint: FIXTURES_HINT,
  test,
  skip,
});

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

runScanErrorAndResetContracts({ IfcAPI, api, columnContent, test });
runGeometryDiffContracts({ IfcAPI, columnContent, test });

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
