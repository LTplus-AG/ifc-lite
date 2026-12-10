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

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');
const FIXTURES_DIR = join(ROOT_DIR, 'tests/models');

const COLUMN_IFC = join(FIXTURES_DIR, 'buildingsmart/column-straight-rectangle-tessellation.ifc');
const GEOREF_IFC = join(FIXTURES_DIR, 'ifc5/Georeferencing_georeferenced-bridge-deck.ifc');
const SPACES_IFC = join(FIXTURES_DIR, 'buildingsmart/Building-Architecture.ifc');
const LAYERED_IFC = join(FIXTURES_DIR, 'ara3d/duplex.ifc');
const FIXTURES_HINT = 'run `pnpm fixtures`';
/** Minimum executed tests when the core column fixture is present (guards silent suite dropouts). */
const MIN_FULL_CONTRACT_TESTS = 40;

console.log('🧪 WASM API Contract Tests\n');

// Preflight BOTH the wasm binary and generated JS glue BEFORE importing the
// wasm package or any suite module that depends on built dist/ outputs, so a
// wasm-free checkout skips cleanly (exit 0) instead of crashing at module load.
const WASM_BIN = join(ROOT_DIR, 'packages/wasm/pkg/ifc-lite_bg.wasm');
const WASM_JS = join(ROOT_DIR, 'packages/wasm/pkg/ifc-lite.js');
if (!existsSync(WASM_BIN) || !existsSync(WASM_JS)) {
  console.log('⚠️  wasm runtime missing — run `bash scripts/build-wasm.sh`. Skipping.');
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
  { runSourceBatchContracts },
  { runPrepassAndRtcContracts },
  { runExportAndGltfContracts },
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
  import('./lib/wasm-core-mesh-contracts.mjs'),
  import('./lib/wasm-source-batch-contracts.mjs'),
  import('./lib/wasm-prepass-rtc-contracts.mjs'),
  import('./lib/wasm-export-gltf-contracts.mjs'),
  import('./lib/wasm-metadata-source-contracts.mjs'),
  import('./lib/wasm-geometry-diff-contracts.mjs'),
  import('./lib/wasm-2d-zone-contracts.mjs'),
]);

const {
  initSync,
  IfcAPI,
  Contours2D,
  union2d,
  difference2d,
  intersection2d,
  resolve2d,
  meshOutline2d,
  splitMeshByZones,
} = wasmMod;

function fixtureAvailable(path, what, skippedLabel) {
  if (existsSync(path)) return true;
  console.log(`⚠️  ${what} fixture missing — run \`pnpm fixtures\`. ${skippedLabel} will be skipped.`);
  return false;
}

const COLUMN_AVAILABLE = existsSync(COLUMN_IFC);
const GEOREF_AVAILABLE = fixtureAvailable(GEOREF_IFC, 'georef', 'Georef tests');
const LAYERED_AVAILABLE = fixtureAvailable(LAYERED_IFC, 'layered-wall', 'geometryClass pin');
const SPACES_AVAILABLE = fixtureAvailable(SPACES_IFC, 'spaces', 'Energy-model tests');

console.log('📦 Loading WASM...');
const wasmBuffer = readFileSync(WASM_BIN);
const ownershipWasmExports = initSync(wasmBuffer);
console.log('✅ WASM initialized\n');

const columnContent = COLUMN_AVAILABLE ? readFileSync(COLUMN_IFC, 'utf-8') : '';
const api = new IfcAPI();
let passed = 0;
let failed = 0;
let skipped = 0;
const pendingAsyncTests = [];

function skip(name, reason) {
  console.log(`  \u23ed\ufe0f  SKIP ${name}`);
  console.log(`     ${reason}`);
  skipped++;
}

function recordPass(name) {
  console.log(`  ✅ ${name}`);
  passed++;
}

function recordFail(name, error) {
  console.log(`  ❌ ${name}`);
  console.log(`     ${error instanceof Error ? error.message : String(error)}`);
  failed++;
}

/**
 * Supports both synchronous and async contract tests; async tests are tracked
 * and drained before finishContractRun even if a caller does not await test().
 */
function test(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      const tracked = Promise.resolve(out).then(
        () => recordPass(name),
        (error) => recordFail(name, error),
      );
      pendingAsyncTests.push(tracked);
      return tracked;
    }
    recordPass(name);
  } catch (error) {
    recordFail(name, error);
  }
  return undefined;
}

async function drainAndFinish(minExecuted) {
  if (pendingAsyncTests.length > 0) {
    await Promise.all(pendingAsyncTests.splice(0));
  }
  const executed = passed + failed;
  if (executed < minExecuted) {
    console.error(`❌ Contract floor violated: executed ${executed} test(s), expected at least ${minExecuted}`);
    failed++;
  }
  finishContractRun(api, passed, failed, skipped);
  if (failed > 0) process.exit(1);
}

runSkipVoidsContracts({ test, skip, IfcAPI });
assert.equal(typeof pipelineContracts.runBudgetRefusalContract, 'function', '#9268 budget WASM contract exists');
pipelineContracts.runBudgetRefusalContract({ IfcAPI, test });

runEarlyContracts({ IfcAPI, api, test, skip, root: ROOT_DIR });
runScanOutlineContracts({ test });
(await import('./lib/wasm-step-page-contracts.mjs')).runStepPageContracts(api, test);
(await import('./lib/wasm-stray-apostrophe-contracts.mjs')).runStrayApostropheContracts(api, test);
await (await import('./lib/wasm-scan-refusal-contracts.mjs')).runScanRefusalContracts(api, test);
await (await import('./lib/wasm-extrusion-bridge-contracts.mjs')).runExtrusionBridgeContracts(test, ROOT_DIR);
await (await import('./lib/rhino-export-contract.mjs')).runRhinoExportContracts(api, test, skip, ROOT_DIR);
(await import('./lib/usd-export-contract.mjs')).runUsdExportContracts(api, test, skip, ROOT_DIR);

if (!COLUMN_AVAILABLE) {
  skip('IFC-backed WASM contracts', `column fixture missing — ${FIXTURES_HINT}`);
  await drainAndFinish(1);
  process.exit(0);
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
  IfcAPI, ownershipWasmExports, columnContent, FIXTURES_DIR, FIXTURES_HINT, SPACES_AVAILABLE, SPACES_IFC, test, skip,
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
  Contours2D, union2d, difference2d, intersection2d, resolve2d, meshOutline2d, splitMeshByZones, test,
});
await runPrepassClassBoundaryTests(api, test);
await runShardRefusalBoundaryTests(api, test);
await runClassToggleShardContract(IfcAPI, test);
(await import('./lib/indexed-colour-instancing-contract.mjs')).runIndexedColourInstancingContract(IfcAPI, test);
(await import('./lib/global-instancing-contract.mjs')).runGlobalInstancingContract(IfcAPI, test);
await (await import('./lib/wasm-remesh-contracts.mjs')).runRemeshContracts({
  IfcAPI, FIXTURES_DIR, FIXTURES_HINT, test, skip,
});

await drainAndFinish(MIN_FULL_CONTRACT_TESTS);
