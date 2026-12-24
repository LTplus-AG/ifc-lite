/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Terrain is cut into tiles, each its own entity, and the edge pass draws a
 * line where the entity changes: a grid on the ground. These tests run the
 * shipped shaders' own code: the main pass's id output writes the texels, the
 * edge pass's fragment stage reads them.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { EDGE_UNIFORM_BYTES, packEdgeUniforms } from './edge-params.js';
import { edgeShaderSource } from './shaders/edges.wgsl.js';
import { ghostShaderSource } from './shaders/ghost.wgsl.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import type { Mat4 } from './types.js';

// The package types only its CommonJS entry, whose names Node cannot import.
const { WgslExec, WgslParser } = createRequire(import.meta.url)('wgsl_reflect') as typeof import('wgsl_reflect');

const SIZE = 12;

interface Surface { id: number; smooth?: boolean; lod1Face?: boolean; selected?: boolean; roughness?: number; depth?: number; override?: boolean; ghost?: boolean }

const TILE_A: Surface = { id: 4001, smooth: true, roughness: 0.94 };
const TILE_B: Surface = { id: 4002, smooth: true, roughness: 0.94 };
const WALL: Surface = { id: 77, roughness: 0.9 };
const SLAB: Surface = { id: 78, roughness: 0.9 };

/** The statements that fill the id attachment, cut from the shipped main or X-Ray ghost shader. */
function idOutputStatements(ghost: boolean): string {
  const [source, output] = ghost ? [ghostShaderSource, 'ghost'] : [mainShaderSource, 'out'];
  const from = source.indexOf(`${output}.objectIdEncoded = encodeId24(input.entityId);`);
  const to = source.indexOf(`return ${output};`, from);
  assert.ok(from > 0 && to > from, 'the shader still fills the id attachment');
  return source.slice(from, to);
}

function functionSource(name: string): string {
  const from = mainShaderSource.indexOf(`fn ${name}(`);
  return from < 0 ? '' : mainShaderSource.slice(from, mainShaderSource.indexOf('\n        }', from) + 10);
}

/** The rgba8 texel the main pass stores for a surface. */
function idTexel(surface: Surface, hdr: boolean): number[] {
  const output = surface.ghost ? 'ghost' : 'out';
  const code = `
    struct FragmentInput { entityId: u32 }
    struct FragmentOutput { objectIdEncoded: vec4<f32> }
    struct Uniforms { transmission: vec4<f32> }
    const rasterSceneLinear: bool = ${hdr};
    @group(0) @binding(0) var<storage, read_write> result: array<f32, 4>;
    ${functionSource('encodeId24')}
    ${functionSource('surfaceIdAlpha')}
    @compute @workgroup_size(1) fn main() {
      var input: FragmentInput;
      input.entityId = ${surface.id}u;
      var uniforms: Uniforms;
      uniforms.transmission = vec4<f32>(0.0, ${surface.smooth ? '1.0' : '0.0'}, 0.0, 0.0);
      let lod1Face = ${surface.lod1Face ?? false};
      let smoothN = uniforms.transmission.y > 0.5 && !lod1Face;
      let isSelected = ${surface.selected ?? false};
      let reflectionRoughness = ${(surface.selected ? 1 : surface.roughness ?? 0.9).toFixed(6)};
      let entityOverride = vec4<f32>(1.0, 0.0, 0.0, ${surface.override ? '1.0' : '-1.0'});
      var ${output}: FragmentOutput;
      ${idOutputStatements(surface.ghost ?? false)}
      let e = ${output}.objectIdEncoded;
      result[0] = e.r; result[1] = e.g; result[2] = e.b; result[3] = e.a;
    }`;
  const result = new Float32Array(4);
  new WgslExec(new WgslParser().parse(code)).dispatchWorkgroups('main', 1, { 0: { 0: result } });
  return [...result].map((v) => Math.round(v * 255));
}

/** Orthographic reverse-Z camera, 1 m per pixel: device depth 0.5 is 50 m away. */
const ORTHO = { m: new Float32Array([
  2 / SIZE, 0, 0, 0,
  0, 2 / SIZE, 0, 0,
  0, 0, 1 / 100, 0,
  0, 0, 1, 1,
]) } as unknown as Mat4;

/** How dark the edge pass makes the pixel left of the seam between two surfaces. */
function darkeningAtSeam(left: Surface, right: Surface, hdr = false): number {
  const texels = [idTexel(left, hdr), idTexel(right, hdr)];
  const ids = new Float32Array(SIZE * SIZE * 4);
  const depths = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const side = i % SIZE < SIZE / 2 ? 0 : 1;
    ids.set(texels[side].map((v) => v / 255), i * 4);
    depths[i] = [left, right][side].depth ?? 0.5;
  }
  const params = new Float32Array(EDGE_UNIFORM_BYTES / 4);
  packEdgeUniforms(params, { projection: ORTHO, width: SIZE, height: SIZE, quality: 'high', radiusPx: 1, intensity: 0.5 });
  // The interpreter runs compute stages and has no textures: read the
  // attachments from buffers and call the fragment stage from a compute one.
  const code = edgeShaderSource(false)
    .replace(/@group\(0\) @binding\(0\) var depthTex: \w+;/, `@group(0) @binding(0) var<storage, read> depths: array<f32, ${SIZE * SIZE}>;`)
    .replace(/@group\(0\) @binding\(1\) var idTex: [\w<>]+;/, `@group(0) @binding(1) var<storage, read> ids: array<vec4<f32>, ${SIZE * SIZE}>;`)
    .replaceAll('textureDimensions(depthTex)', `vec2<u32>(${SIZE}u, ${SIZE}u)`)
    .replace(/textureLoad\(depthTex, (clamp\(.*?dims - 1\)), \w+\)/g, `depths[at($1)]`)
    .replace(/textureLoad\(idTex, (\w+), \w+\)/g, 'ids[at($1)]')
    + `
    fn at(p: vec2<i32>) -> i32 { return p.y * ${SIZE} + p.x; }
    @group(0) @binding(3) var<storage, read_write> result: array<f32, 1>;
    @compute @workgroup_size(1) fn main() {
      result[0] = fs_edges(vec4<f32>(${SIZE / 2 - 0.5}, ${SIZE / 2 + 0.5}, 0.0, 1.0)).a;
    }`;
  assert.ok(!code.includes('textureLoad('), 'every attachment read goes to the test buffers');
  const result = new Float32Array(1);
  new WgslExec(new WgslParser().parse(code)).dispatchWorkgroups('main', 1, { 0: { 0: depths, 1: ids, 2: params, 3: result } });
  return result[0];
}

describe('edge pass at the seam between two entities', () => {
  for (const hdr of [false, true]) {
    const mode = hdr ? 'HDR' : 'SDR';
    it(`draws no line between two tiles of a terrain (${mode})`, () => {
      assert.equal(darkeningAtSeam(TILE_A, TILE_B, hdr), 0);
    });
    it(`outlines ordinary elements, and the model on the terrain (${mode})`, () => {
      assert.ok(darkeningAtSeam(WALL, SLAB, hdr) > 0.2, 'wall against slab');
      assert.ok(darkeningAtSeam(WALL, TILE_A, hdr) > 0.2, 'wall against terrain');
      assert.ok(darkeningAtSeam(TILE_A, WALL, hdr) > 0.2, 'terrain against wall');
    });
    it(`outlines two ordinary elements whatever their roughness (${mode})`, () => {
      for (const roughness of [0.05, 0.9, 253 / 255, 254 / 255, 1]) {
        assert.ok(darkeningAtSeam({ ...WALL, roughness }, { ...SLAB, roughness }, hdr) > 0.2, `roughness ${roughness}`);
      }
    });
  }

  it('draws no line between the simplified faces of distant tiles', () => {
    assert.equal(darkeningAtSeam({ ...TILE_A, lod1Face: true }, { ...TILE_B, lod1Face: true }), 0);
    assert.equal(darkeningAtSeam({ ...TILE_A, lod1Face: true }, TILE_B), 0, 'against a tile in full detail');
  });

  it('draws no line between tiles painted by a colour override', () => {
    assert.equal(darkeningAtSeam({ ...TILE_A, override: true }, { ...TILE_B, override: true }, true), 0);
  });

  it('keeps the line and the roughness of polished smooth surfaces in HDR, unless they are overridden', () => {
    const polished = (tile: Surface): Surface => ({ ...tile, roughness: 0.2 });
    assert.ok(darkeningAtSeam(polished(TILE_A), polished(TILE_B), true) > 0.2, 'two polished tiles');
    assert.equal(idTexel(polished(TILE_A), true)[3], Math.round(0.2 * 255), 'reflections still read the roughness');
    const overridden = (tile: Surface): Surface => ({ ...polished(tile), override: true });
    assert.equal(darkeningAtSeam(overridden(TILE_A), overridden(TILE_B), true), 0, 'under a colour override');
    assert.equal(darkeningAtSeam(polished(TILE_A), polished(TILE_B)), 0, 'SDR has no reflections');
  });

  it('treats the ghosts of the X-Ray view the same way', () => {
    assert.equal(darkeningAtSeam({ ...TILE_A, ghost: true }, { ...TILE_B, ghost: true }), 0, 'two ghosted tiles');
    assert.equal(darkeningAtSeam({ ...TILE_A, ghost: true }, TILE_B), 0, 'a ghosted tile against a solid one');
    assert.ok(darkeningAtSeam({ ...WALL, ghost: true }, { ...SLAB, ghost: true }) > 0.2, 'two ghosted elements');
  });

  it('keeps the line around a selected tile', () => {
    assert.ok(darkeningAtSeam({ ...TILE_A, selected: true }, TILE_B) > 0.2, 'selected tile against its neighbour');
  });

  it('keeps the line where one tile stands above the next', () => {
    assert.ok(darkeningAtSeam({ ...TILE_A, depth: 0.6 }, TILE_B) > 0.2, 'a step of 10 m seen from 50 m');
  });

  it('keeps every tile its own entity for the readers of the id', () => {
    const [r, g, b] = idTexel(TILE_B, false);
    assert.equal((r << 16) | (g << 8) | b, TILE_B.id);
  });
});
