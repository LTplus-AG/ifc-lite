/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dominant-load WebGPU compute pass: GPU mesh placement, precomputed signed-cofactor
 * normal transform, winding flip (for mirrored placements), index rebasing, and 28-byte
 * `MESH_VERTEX_BUFFERS` vertex interleaving for BReps, SurfaceModels,
 * TessellatedFaceSets, and MappedItem occurrences.
 *
 * Precomputes the signed cofactor 3x3 normal matrix and determinant flip flag ONCE
 * per occurrence in the descriptor (hoisted out of per-vertex / per-triangle kernels).
 */

import { GPU_TESS_WORKGROUP } from './types.js';
import { wgslCommonPrelude } from './wgsl-common.js';

/** 36 u32/f32 words (144 bytes = 9 x vec4) per mesh placement descriptor (includes hoisted normal 3x3 + flip). */
export const MESH_PLACEMENT_STRIDE_WORDS = 36;

export const meshPlacementWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct PlacementUniform {
  descCount: u32,
  totalVerts: u32,
  totalTris: u32,
  wx: u32,
}

@group(0) @binding(0) var<uniform> U: PlacementUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> srcPos: array<f32>;
@group(0) @binding(3) var<storage, read> srcNorm: array<f32>;
@group(0) @binding(4) var<storage, read> srcIdx: array<u32>;
@group(0) @binding(5) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(6) var<storage, read_write> outIndices: array<u32>;

const STRIDE: u32 = ${MESH_PLACEMENT_STRIDE_WORDS}u;

fn findDescByVert(gv: u32) -> u32 {
  var lo: u32 = 0u;
  var hi: u32 = U.descCount;
  while (lo + 1u < hi) {
    let mid = (lo + hi) >> 1u;
    if (descs[mid * STRIDE + 4u] <= gv) { lo = mid; } else { hi = mid; }
  }
  return lo;
}

fn findDescByTri(gt: u32) -> u32 {
  var lo: u32 = 0u;
  var hi: u32 = U.descCount;
  while (lo + 1u < hi) {
    let mid = (lo + hi) >> 1u;
    if (descs[mid * STRIDE + 6u] <= gt) { lo = mid; } else { hi = mid; }
  }
  return lo;
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn placeVertices(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let gv = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (gv >= U.totalVerts || U.descCount == 0u) { return; }

  let dIdx = findDescByVert(gv);
  let b = dIdx * STRIDE;
  let entityId = descs[b + 0u];
  let srcVertOff = descs[b + 1u];
  let outVertOff = descs[b + 4u];
  let localV = gv - outVertOff;
  let sv = (srcVertOff + localV) * 3u;

  let m = loadAffine(b + 8u);
  let p = vec3<f32>(srcPos[sv + 0u], srcPos[sv + 1u], srcPos[sv + 2u]);
  let n = vec3<f32>(srcNorm[sv + 0u], srcNorm[sv + 1u], srcNorm[sv + 2u]);
  // Hoisted signed-cofactor normal matrix rows at words b+24..b+35.
  let nr0 = vec3<f32>(bitcast<f32>(descs[b + 24u]), bitcast<f32>(descs[b + 25u]), bitcast<f32>(descs[b + 26u]));
  let nr1 = vec3<f32>(bitcast<f32>(descs[b + 28u]), bitcast<f32>(descs[b + 29u]), bitcast<f32>(descs[b + 30u]));
  let nr2 = vec3<f32>(bitcast<f32>(descs[b + 32u]), bitcast<f32>(descs[b + 33u]), bitcast<f32>(descs[b + 34u]));
  let tn = vec3<f32>(dot(nr0, n), dot(nr1, n), dot(nr2, n));
  let nLen = length(tn);
  let nOut = select(vec3<f32>(0.0), tn / nLen, nLen > 1e-20);
  writeVertex(gv, transformPos(m, p), nOut, entityId);
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn placeTriangles(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let gt = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (gt >= U.totalTris || U.descCount == 0u) { return; }

  let dIdx = findDescByTri(gt);
  let b = dIdx * STRIDE;
  let srcIdxOff = descs[b + 2u];
  let outVertOff = descs[b + 4u];
  let outTriOff = descs[b + 6u];
  let flip = (descs[b + 7u] & 1u) != 0u;
  let localT = gt - outTriOff;
  let si = srcIdxOff + localT * 3u;

  let a = outVertOff + srcIdx[si + 0u];
  let bV = outVertOff + srcIdx[si + 1u];
  let c = outVertOff + srcIdx[si + 2u];
  writeTri(gt * 3u, a, bV, c, flip);
}
`;
