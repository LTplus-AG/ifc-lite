// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

// The CPU descriptor is correct even when a Metal device computes the wrong
// quadrant. Only actual shader execution and readback witness this regression.
test('a filleted I-beam on the GPU has the CPU volume and orientation', {
  skip: !process.env.GPU_CHROME && !process.env.IFC_GPU_CDP_URL
    ? 'Hardware test requires GPU_CHROME or IFC_GPU_CDP_URL and the built WASM and parser' : false,
}, () => {
  const dir = 'tests/benchmark/gpu-tessellation';
  const run = spawnSync(process.execPath, [`${dir}/run.mjs`, `${dir}/filleted-beam.ifc`], {
    cwd: new URL('../../', import.meta.url), encoding: 'utf8', timeout: 90_000,
  });
  if (run.error) throw run.error;
  const report = JSON.parse(run.stdout);
  assert.deepEqual(report.modelErrors, [], run.stderr);
  const extrusions = report.classes.IfcExtrudedAreaSolid;
  assert.equal(extrusions.accepted, 1, run.stderr);
  assert.equal(extrusions.passed, 1, JSON.stringify(report.failures));
  assert.equal(run.status, 0, run.stderr);
});
