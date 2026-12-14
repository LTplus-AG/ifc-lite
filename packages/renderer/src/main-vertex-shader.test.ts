/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { mainShaderSource } from './shaders/main.wgsl.js';
import { texturedShaderSource } from './shaders/textured.wgsl.js';
import { opaqueFastShaderSource } from './shaders/main-opaque-fast.wgsl.js';
import { streamShaderSource } from './shaders/main-stream.wgsl.js';
import { LOD1_FIRST_INSTANCE, NORMAL_MODES_FIRST_INSTANCE } from './lod-parts.js';

describe('main shader vertex stage composition (#13378)', () => {
  it('composes invariant vertex output, entry points, and instance-index markers into mainShaderSource', () => {
    assert.match(mainShaderSource, /@invariant\s+@builtin\(position\)\s+position:\s*vec4<f32>/);
    assert.match(mainShaderSource, /\bstruct\s+VertexInput\b/);
    assert.match(mainShaderSource, /\bstruct\s+VertexOutput\b/);
    assert.match(mainShaderSource, /\bstruct\s+InstanceInput\b/);
    assert.match(mainShaderSource, /\bstruct\s+QuantizedVertexInput\b/);
    assert.match(mainShaderSource, /\bfn\s+octDecodeN\(/);
    assert.match(mainShaderSource, /\bfn\s+shadeFlatVertex\(/);
    assert.match(mainShaderSource, /\bfn\s+vs_main_quantized\(/);
    assert.match(mainShaderSource, /\bfn\s+vs_main\(/);
    assert.match(mainShaderSource, /\bfn\s+vs_instanced\(/);
    assert.match(mainShaderSource, new RegExp(`firstInstance\\s*==\\s*${NORMAL_MODES_FIRST_INSTANCE}u`));
    assert.match(mainShaderSource, new RegExp(`==\\s*${LOD1_FIRST_INSTANCE}u`));
  });

  it('preserves vertex-stage anchors required by texturedShaderSource', () => {
    assert.match(texturedShaderSource, /@location\(12\)\s+uv:\s*vec2<f32>/);
    assert.match(texturedShaderSource, /@location\(7\)\s+uv:\s*vec2<f32>/);
    assert.match(texturedShaderSource, /output\.uv\s*=\s*input\.uv;/);
  });

  it('retains vertex entry points in opaqueFastShaderSource while stripping fragment discards', () => {
    assert.match(opaqueFastShaderSource, /\bfn\s+vs_main\(/);
    assert.match(opaqueFastShaderSource, /\bfn\s+vs_main_quantized\(/);
    assert.match(opaqueFastShaderSource, /\bfn\s+vs_instanced\(/);
    assert.doesNotMatch(opaqueFastShaderSource, /sectionClipped\(fragmentPos,\s*input\.sectionEntityId\)/);
  });

  it('derives streamShaderSource with streamed vertex entry points and uniform rewrites', () => {
    const streamed = streamShaderSource(mainShaderSource);
    assert.match(streamed, /\bfn\s+vs_stream\(/);
    assert.match(streamed, /\bfn\s+vs_stream_quantized\(/);
    assert.match(streamed, /\bvar<storage,\s*read>\s+streamDraws:/);
    assert.match(streamed, /\bvar<uniform>\s+frameUniforms:\s*Uniforms;/);
  });
});
