// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { tsImport } from 'tsx/esm/api';
import { ScalarData, WgslExec, WgslParser } from 'wgsl_reflect/wgsl_reflect.module.js';

const dir = '../../packages/renderer/src/gpu-tessellation/';
const { wgslProfileHelpers } = await tsImport(dir + 'wgsl-profiles.ts', import.meta.url);
const { wgslCommonPrelude } = await tsImport(dir + 'wgsl-common.ts', import.meta.url);
const { MAX_PARAM_POLY_VERTS } = await tsImport(dir + 'types.ts', import.meta.url);

// #14387. Execute the production corner builder with the faulty vertical-axis
// result observed on Metal. Check geometry independently of the angle formula.
test('fillets meet both tangents when the backend returns zero for vertical atan2', () => {
  for (const sign of [-1, 1]) {
    const shader = `
      ${wgslCommonPrelude}
      ${wgslProfileHelpers}
      @group(0) @binding(0) var<storage, read_write> arc: array<vec2<f32>, 3>;
      @compute @workgroup_size(1) fn main() {
        var pts: array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>;
        var n = 0u;
        var overflow = false;
        roundCorner(&pts, &n, vec2<f32>(-2, 0), vec2<f32>(0, 0), vec2<f32>(0, ${2 * sign}),
                    1.0, 2u, &overflow);
        for (var i = 0u; i < 3u; i++) { arc[i] = pts[i]; }
      }`;
    const exec = new WgslExec(new WgslParser().parse(shader));
    const atan2 = exec.builtins.Atan2.bind(exec.builtins);
    exec.builtins.Atan2 = (call, context) => {
      const x = exec.evalExpression(call.args[1], context);
      return x.value === 0 ? new ScalarData(0, x.typeInfo) : atan2(call, context);
    };
    const arc = new Float32Array(6);
    exec.dispatchWorkgroups('main', 1, { 0: { 0: arc } });
    const inset = 1 - Math.SQRT1_2;
    const expected = [-1, 0, -inset, sign * inset, 0, sign];
    for (const [i, value] of arc.entries()) {
      assert.ok(Math.abs(value - expected[i]) < 1e-6, `turn ${sign}, coordinate ${i}: ${value} vs ${expected[i]}`);
    }
  }
});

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
