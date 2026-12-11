/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The closest sample in the reverse-Z buffer represents the visible surface. */
export function temporalRasterShader(sampleCount: number): string {
  const depthType = sampleCount > 1 ? 'texture_depth_multisampled_2d' : 'texture_depth_2d';
  return `
struct History {
  previousClipFromCurrentClip: mat4x4f,
  valid: vec4u,
}
struct Output {
  @location(0) color: vec4f,
  @location(1) depth: f32,
}
@group(0) @binding(0) var currentColor: texture_2d<f32>;
@group(0) @binding(1) var currentDepth: ${depthType};
@group(0) @binding(2) var previousColor: texture_2d<f32>;
@group(0) @binding(3) var previousDepth: texture_2d<f32>;
@group(0) @binding(4) var<uniform> history: History;

@vertex fn vertex(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32(id & 1u), f32(id >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
}

fn depthAt(pixel: vec2i) -> f32 {
  var depth = textureLoad(currentDepth, pixel, 0);
  ${sampleCount > 1 ? `
  for (var i = 1; i < ${sampleCount}; i++) {
    depth = max(depth, textureLoad(currentDepth, pixel, i));
  }` : ''}
  return depth;
}

@fragment fn fragment(@builtin(position) position: vec4f) -> Output {
  let pixel = vec2i(position.xy);
  let dims = vec2i(textureDimensions(currentColor));
  let color = textureLoad(currentColor, pixel, 0);
  let depth = depthAt(pixel);
  var out = Output(color, depth);
  if (history.valid.x == 0u || depth == 0.0) { return out; }

  let ndc = position.xy / vec2f(dims) * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  let clip = history.previousClipFromCurrentClip * vec4f(ndc, depth, 1.0);
  if (clip.w <= 0.0) { return out; }
  let previous = clip.xyz / clip.w;
  let uv = previous.xy * vec2f(0.5, -0.5) + vec2f(0.5);
  if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0)) || previous.z <= 0.0 || previous.z > 1.0) {
    return out;
  }
  let prevPixel = vec2i(uv * vec2f(dims));
  let storedDepth = textureLoad(previousDepth, prevPixel, 0).r;
  if (storedDepth == 0.0 || abs(storedDepth - previous.z) > max(0.00001, abs(previous.z) * 0.01)) {
    return out;
  }

  var lo = color;
  var hi = color;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let tap = clamp(pixel + vec2i(x, y), vec2i(0), dims - 1);
      let c = textureLoad(currentColor, tap, 0);
      lo = min(lo, c);
      hi = max(hi, c);
    }
  }
  let clamped = clamp(textureLoad(previousColor, prevPixel, 0), lo, hi);
  out.color = vec4f(mix(color.rgb, clamped.rgb, 0.85), color.a);
  return out;
}
`;
}
