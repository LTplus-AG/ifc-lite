/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { instanceNormalMatrix, type InstanceLinear } from './instance-normal-matrix.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import { UNBOUNDED_INSTANCED_WGSL } from './unbounded/unbounded-shaders.js';

// The package types only its CommonJS entry, whose names Node cannot import.
const { WgslExec, WgslParser } = createRequire(import.meta.url)('wgsl_reflect') as typeof import('wgsl_reflect');

const f = (v: number) => v.toFixed(6);

/** Runs a shipped vertex stage once: `body` fills its inputs and leaves the output in `o`. */
function normalOf(shader: string, body: string): number[] {
  const code = `${shader}
    @group(3) @binding(9) var<storage, read_write> result: array<f32>;
    @compute @workgroup_size(1) fn read_normal() {
      ${body}
      result[0] = o.normal.x; result[1] = o.normal.y; result[2] = o.normal.z;
    }`;
  const result = new Float32Array(3);
  // Every buffer the vertex stages read is zero: only the instance matrix and the normal are under test.
  const zero = () => new Float32Array(1024);
  new WgslExec(new WgslParser().parse(code)).dispatchWorkgroups('read_normal', 1, { 0: { 0: zero() }, 1: { 0: zero(), 5: new Uint32Array(1024) }, 3: { 9: result } });
  return [...result];
}

/** The streamed tiles: the matrix arrives as rows, the normal in octahedral form. */
function tileNormal(m: InstanceLinear, n: readonly number[]): number[] {
  const row = (r: number) => `vec4<f32>(${f(m[r])}, ${f(m[r + 3])}, ${f(m[r + 6])}, 0.0)`;
  const sum = n.reduce((all, v) => all + Math.abs(v), 0); // octahedral, upper half: n.z >= 0
  const oct = n.slice(0, 2).map((v) => Math.round((v / sum) * 32767) & 0xffff);
  return normalOf(UNBOUNDED_INSTANCED_WGSL, `
      var v: VsIn;
      v.pos = vec3<f32>(0.0, 0.0, 0.0);
      v.octNorm = ${(oct[0] | (oct[1] << 16)) >>> 0}u;
      v.row0 = ${row(0)}; v.row1 = ${row(1)}; v.row2 = ${row(2)};
      v.rgba8 = 0u; v.expressId = 1u; v.instFlags = 0u;
      let o = vs_main(v);`);
}

/** The ordinary viewport: the matrix arrives as columns. */
function viewportNormal(m: InstanceLinear, n: readonly number[]): number[] {
  const column = (c: number) => `vec4<f32>(${f(m[3 * c])}, ${f(m[3 * c + 1])}, ${f(m[3 * c + 2])}, 0.0)`;
  return normalOf(mainShaderSource, `
      var v: VertexInput;
      v.position = vec3<f32>(0.0, 0.0, 0.0);
      v.normal = vec3<f32>(${n.map(f).join(', ')});
      v.entityId = 1u;
      var inst: InstanceInput;
      inst.m0 = ${column(0)}; inst.m1 = ${column(1)}; inst.m2 = ${column(2)};
      inst.m3 = vec4<f32>(0.0, 0.0, 0.0, 1.0);
      inst.instEntityId = 1u;
      inst.instColor = vec4<f32>(1.0, 1.0, 1.0, 1.0);
      inst.instSelected = 0u;
      inst.anchorHigh = vec4<f32>(0.0, 0.0, 0.0, 0.0);
      inst.anchorLow = vec4<f32>(0.0, 0.0, 0.0, 0.0);
      let o = vs_instanced(v, inst);`);
}

describe('the normal of a repeated part (#14909)', () => {
  const h = Math.SQRT1_2;
  const cases: Array<[string, InstanceLinear, number[]]> = [
    ['stretched 2 x 1 x 1', [2, 0, 0, 0, 1, 0, 0, 0, 1], [h, h, 0]],
    ['stretched 3 x 0.2 x 1', [3, 0, 0, 0, 0.2, 0, 0, 0, 1], [h, h, 0]],
    ['turned and stretched', [0, 2, 0, -1, 0, 0, 0, 0, 0.5], [0.6, 0, 0.8]],
    ['mirrored', [-1, 0, 0, 0, 1, 0, 0, 0, 1], [h, h, 0]],
    ['in millimetres', [0.001, 0, 0, 0, 0.001, 0, 0, 0, 0.001], [h, h, 0]],
  ];
  for (const [shader, normal] of [['a streamed tile', tileNormal], ['the ordinary viewport', viewportNormal]] as const) for (const [name, m, n] of cases) {
    it(`${shader}, ${name}: square to the face, outward and of length 1`, () => {
      const [a, b, c, d, e, g, i, j, k] = instanceNormalMatrix(m);
      const want = [a * n[0] + d * n[1] + i * n[2], b * n[0] + e * n[1] + j * n[2], c * n[0] + g * n[1] + k * n[2]];
      const length = Math.hypot(...want), got = normal(m, n);
      got.forEach((v, axis) => assert.ok(Math.abs(v - want[axis] / length) < 1e-3, `${got} instead of ${want.map((w) => w / length)}`));
    });
  }
});
