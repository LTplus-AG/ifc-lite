/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dominant-load WebGPU compute pass: GPU mesh placement, hoisted signed-cofactor
 * 3x3 normal transform, mirrored-placement winding flip, index rebasing, and
 * 28-byte `MESH_VERTEX_BUFFERS` interleaving (masked 24-bit entity lane).
 */

import { GPU_TESS_WORKGROUP } from './types.js';
import { wgslCommonPrelude } from './wgsl-common.js';

/** 36 u32/f32 words (144 bytes = 9 x vec4) per mesh placement descriptor (hoisted normal 3x3 + flip). */
export const MESH_PLACEMENT_STRIDE_WORDS = 36;

export const meshPlacementWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct PlacementUniform { descCount: u32, totalVerts: u32, totalTris: u32, wx: u32, }

@group(0) @binding(0) var<uniform> U: PlacementUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> srcPos: array<f32>;
@group(0) @binding(3) var<storage, read> srcNorm: array<f32>;
@group(0) @binding(4) var<storage, read> srcIdx: array<u32>;
@group(0) @binding(5) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(6) var<storage, read_write> outIndices: array<u32>;

const STRIDE: u32 = ${MESH_PLACEMENT_STRIDE_WORDS}u;

fn findDesc(g: u32, fieldOff: u32) -> u32 {
  var lo: u32 = 0u;
  var hi: u32 = U.descCount;
  while (lo + 1u < hi) {
    let mid = (lo + hi) >> 1u;
    if (descs[mid * STRIDE + fieldOff] <= g) { lo = mid; } else { hi = mid; }
  }
  return lo;
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn placeVertices(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let gv = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (gv >= U.totalVerts || U.descCount == 0u) { return; }

  let b = findDesc(gv, 4u) * STRIDE;
  let entityId = descs[b + 0u];
  let sv = (descs[b + 1u] + (gv - descs[b + 4u])) * 3u;

  let m = loadAffine(b + 8u);
  let p = vec3<f32>(srcPos[sv], srcPos[sv + 1u], srcPos[sv + 2u]);
  let n = vec3<f32>(srcNorm[sv], srcNorm[sv + 1u], srcNorm[sv + 2u]);
  // Hoisted signed-cofactor 3x3 normal matrix rows at words b+24..b+35.
  let nr0 = vec3<f32>(bitcast<f32>(descs[b + 24u]), bitcast<f32>(descs[b + 25u]), bitcast<f32>(descs[b + 26u]));
  let nr1 = vec3<f32>(bitcast<f32>(descs[b + 28u]), bitcast<f32>(descs[b + 29u]), bitcast<f32>(descs[b + 30u]));
  let nr2 = vec3<f32>(bitcast<f32>(descs[b + 32u]), bitcast<f32>(descs[b + 33u]), bitcast<f32>(descs[b + 34u]));
  let tn = vec3<f32>(dot(nr0, n), dot(nr1, n), dot(nr2, n));
  let nLen = length(tn);
  let safeN = tn / max(nLen, 1e-20);
  writeVertex(gv, transformPos(m, p), select(vec3<f32>(0.0), safeN, nLen > 1e-20), entityId);
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn placeTriangles(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let gt = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (gt >= U.totalTris || U.descCount == 0u) { return; }

  let b = findDesc(gt, 6u) * STRIDE;
  let outVertOff = descs[b + 4u];
  let maxLocalV = max(descs[b + 3u], 1u) - 1u;
  let flip = (descs[b + 7u] & 1u) != 0u;
  let si = descs[b + 2u] + (gt - descs[b + 6u]) * 3u;
  writeTri(
    gt * 3u,
    outVertOff + min(srcIdx[si], maxLocalV),
    outVertOff + min(srcIdx[si + 1u], maxLocalV),
    outVertOff + min(srcIdx[si + 2u], maxLocalV),
    flip,
  );
}
`;
