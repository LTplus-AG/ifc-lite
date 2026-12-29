/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { colorKey } from './chunk-grid.js';
import { ENVIRONMENT_UNIFORM_SIZE, packEnvironmentUniforms, resolveEnvironment } from './environment.js';
import { packMeshMaterial } from './mesh-material.js';
import { MESH_UNIFORM_FLOATS, MESH_UNIFORM_OFFSET } from './mesh-rte-uniforms.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import { opaqueFastShaderSource } from './shaders/main-opaque-fast.wgsl.js';
import { streamShaderSource } from './shaders/main-stream.wgsl.js';
import { texturedShaderSource } from './shaders/textured.wgsl.js';

describe('smooth normals opt-in and atmospheric horizon fog', () => {
  it('packs smoothNormals flag into transmission.y without altering default flat meshes', () => {
    const flat = new Float32Array(MESH_UNIFORM_FLOATS);
    packMeshMaterial(flat, 1, { roughness: 0.84 });
    assert.equal(flat[MESH_UNIFORM_OFFSET.metallicRoughness + 3], 0);

    const smooth = new Float32Array(MESH_UNIFORM_FLOATS);
    packMeshMaterial(smooth, 1, { roughness: 0.94, smoothNormals: true });
    assert.equal(smooth[MESH_UNIFORM_OFFSET.metallicRoughness + 1], Math.fround(0.94));
    assert.equal(smooth[MESH_UNIFORM_OFFSET.metallicRoughness + 3], 1);
  });

  it('partitions smooth-normal meshes into separate batches while preserving flat colour keys', () => {
    const color: [number, number, number, number] = [0.8, 0.78, 0.72, 1];
    assert.equal(colorKey(color), '800|780|720|1000');
    assert.equal(colorKey(color, { roughness: 0.94 }), '800|780|720|1000||940');
    assert.notEqual(
      colorKey(color, { roughness: 0.94, smoothNormals: true }),
      colorKey(color, { roughness: 0.94 }),
    );
  });

  it('packs horizon fog only when skyEnabled is true', () => {
    assert.equal(ENVIRONMENT_UNIFORM_SIZE, 240);
    const noSky = packEnvironmentUniforms(resolveEnvironment({ skyEnabled: false }));
    assert.equal(noSky.length, 60);
    assert.equal(noSky[59], 0);

    const withSky = packEnvironmentUniforms(resolveEnvironment({
      skyEnabled: true,
      sky: { horizon: [0.6, 0.7, 0.8] },
    }));
    assert.ok(withSky[59] > 0);
    assert.ok(Math.abs(withSky[56] - 0.6) < 1e-6);
    assert.ok(Math.abs(withSky[57] - 0.7) < 1e-6);
    assert.ok(Math.abs(withSky[58] - 0.8) < 1e-6);
  });

  it('derives all main shader variants cleanly with smooth-normal and horizon fog support', () => {
    for (const source of [
      mainShaderSource,
      texturedShaderSource,
      opaqueFastShaderSource,
      streamShaderSource(mainShaderSource),
    ]) {
      assert.ok(source.includes('uniforms.transmission.y > 0.5'));
      assert.ok(source.includes('applyAtmosphereFog('));
      assert.ok(source.includes('fogDensity: f32'));
    }
  });
});
