/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MAX_EXTRA_CLIP_PLANES } from '@ifc-lite/renderer/core';

export const MAX_PLANES = 1 + MAX_EXTRA_CLIP_PLANES;
export const BOX_MIN_WORD = 16 + MAX_PLANES * 4;
export const BOX_MAX_WORD = BOX_MIN_WORD + 4;
export const CLIP_FLAGS_WORD = BOX_MAX_WORD + 4;
export const FRAME_WORDS = CLIP_FLAGS_WORD + 4;
export const FACE_WORDS = 20;

export const overlayShader = /* wgsl */ `
override linearTarget: bool = false;

struct Frame {
  viewProjection: mat4x4f,
  planes: array<vec4f, ${MAX_PLANES}>,
  boxMin: vec4f,
  boxMax: vec4f,
  clipFlags: vec4u,
}
struct Face {
  origin: vec4f,
  u: vec4f,
  v: vec4f,
  normal: vec4f,
  grid: vec4u, // cell offset, columns, rows, section exemption
}
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) eye: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) face: u32,
  @location(3) @interpolate(flat) panel: u32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> faces: array<Face>;
@group(0) @binding(2) var<storage, read> cells: array<u32>;

@vertex fn vertex(@location(0) point: vec3f, @builtin(instance_index) index: u32) -> Vertex {
  let face = faces[index];
  let eye = face.origin.xyz + face.u.xyz * point.x + face.v.xyz * point.y;
  let raised = eye + face.normal.xyz * point.z;
  return Vertex(frame.viewProjection * vec4f(raised, 1), eye, point.xy, index, select(0u, 1u, point.z > 0.005));
}

@fragment fn fragment(input: Vertex) -> @location(0) vec4f {
  let face = faces[input.face];
  if (face.grid.w == 0u) {
    for (var i = 0u; i < frame.clipFlags.x; i++) {
      if (dot(frame.planes[i], vec4f(input.eye, 1)) > 0.0) { discard; }
    }
  }
  if (frame.clipFlags.y != 0u &&
      (any(input.eye < frame.boxMin.xyz) || any(input.eye > frame.boxMax.xyz))) { discard; }

  var rgb = vec3f(0.09, 0.16, 0.27);
  if (input.panel == 0u) {
    // Rasterize the original face triangles and sample the piecewise-constant UV
    // grid here so partial cells and holes follow the receiver's exact footprint.
    let maxCell = vec2u(face.grid.yz - vec2u(1u));
    let cell = min(vec2u(max(input.uv / face.u.w, vec2f(0))), maxCell);
    let packed = cells[face.grid.x + cell.y * face.grid.y + cell.x];
    if (packed == 0u) { discard; }
    rgb = vec3f(vec3u(packed, packed >> 8u, packed >> 16u) & vec3u(255u)) / 255.0;
  }
  if (linearTarget) {
    rgb = select(rgb / 12.92, pow((rgb + vec3f(0.055)) / 1.055, vec3f(2.4)), rgb > vec3f(0.04045));
  }
  return vec4f(rgb, 1);
}
`;
