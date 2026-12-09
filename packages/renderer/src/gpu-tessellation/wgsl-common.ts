/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared WGSL math, compensated double-single `Affine3x4`, signed-cofactor normal, and 28-byte vertex writer. */

import { GPU_VERTEX_WORDS } from './types.js';

export const wgslCommonPrelude = /* wgsl */ `
const TAU: f32 = 6.28318530717958647692;
const VERTEX_WORDS: u32 = ${GPU_VERTEX_WORDS}u;

struct Affine3x4 { r0: vec4<f32>, r1: vec4<f32>, r2: vec4<f32>, tLo: vec3<f32>, }

fn loadAffine(off: u32) -> Affine3x4 {
  return Affine3x4(
    vec4<f32>(bitcast<f32>(descs[off + 0u]), bitcast<f32>(descs[off + 1u]), bitcast<f32>(descs[off + 2u]), bitcast<f32>(descs[off + 3u])),
    vec4<f32>(bitcast<f32>(descs[off + 4u]), bitcast<f32>(descs[off + 5u]), bitcast<f32>(descs[off + 6u]), bitcast<f32>(descs[off + 7u])),
    vec4<f32>(bitcast<f32>(descs[off + 8u]), bitcast<f32>(descs[off + 9u]), bitcast<f32>(descs[off + 10u]), bitcast<f32>(descs[off + 11u])),
    vec3<f32>(bitcast<f32>(descs[off + 12u]), bitcast<f32>(descs[off + 13u]), bitcast<f32>(descs[off + 14u])),
  );
}

fn transformPos(m: Affine3x4, p: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    (dot(m.r0.xyz, p) + m.tLo.x) + m.r0.w,
    (dot(m.r1.xyz, p) + m.tLo.y) + m.r1.w,
    (dot(m.r2.xyz, p) + m.tLo.z) + m.r2.w,
  );
}

fn affineDet(m: Affine3x4) -> f32 {
  let c0 = vec3<f32>(m.r0.x, m.r1.x, m.r2.x);
  let c1 = vec3<f32>(m.r0.y, m.r1.y, m.r2.y);
  let c2 = vec3<f32>(m.r0.z, m.r1.z, m.r2.z);
  return dot(c0, cross(c1, c2));
}

// Signed cofactor normal transform: normalize(sign(det) * cof(M) * n) == normalize(M^-T * n).
fn transformNorm(m: Affine3x4, n: vec3<f32>) -> vec3<f32> {
  let c0 = vec3<f32>(m.r0.x, m.r1.x, m.r2.x);
  let c1 = vec3<f32>(m.r0.y, m.r1.y, m.r2.y);
  let c2 = vec3<f32>(m.r0.z, m.r1.z, m.r2.z);
  let cof0 = cross(c1, c2); let cof1 = cross(c2, c0); let cof2 = cross(c0, c1);
  let det = dot(c0, cof0);
  if (abs(det) < 1e-24) { return vec3<f32>(0.0); }
  let t = (cof0 * n.x + cof1 * n.y + cof2 * n.z) * select(1.0, -1.0, det < 0.0);
  let len = length(t);
  return select(vec3<f32>(0.0), t / len, len > 1e-20);
}

fn writeVertex(vIdx: u32, p: vec3<f32>, n: vec3<f32>, entityId: u32) {
  let o = vIdx * VERTEX_WORDS;
  outVerts[o + 0u] = bitcast<u32>(p.x); outVerts[o + 1u] = bitcast<u32>(p.y); outVerts[o + 2u] = bitcast<u32>(p.z);
  outVerts[o + 3u] = bitcast<u32>(n.x); outVerts[o + 4u] = bitcast<u32>(n.y); outVerts[o + 5u] = bitcast<u32>(n.z);
  outVerts[o + 6u] = entityId & 0x00FFFFFFu;
}

fn writeTri(iOff: u32, a: u32, b: u32, c: u32, flip: bool) {
  outIndices[iOff + 0u] = a;
  outIndices[iOff + 1u] = select(b, c, flip);
  outIndices[iOff + 2u] = select(c, b, flip);
}
`;
