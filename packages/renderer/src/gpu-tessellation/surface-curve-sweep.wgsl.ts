/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute shader for `IfcSurfaceCurveSweptAreaSolid` and
 * `IfcFixedReferenceSweptAreaSolid`.
 *
 * Sweeps a 2D profile region along 3D directrix station frames `(pos, perp1, perp2)`
 * with ISO 10303-42 reference roll or Bishop RMF, emitting flat-shaded side quads
 * and GPU ear-clipped start/end caps directly into the renderer's 28-byte vertex
 * buffer + u32 index buffer.
 */

import {
  GPU_TESS_WORKGROUP,
  MAX_SWEEP_HOLES,
  MAX_SWEEP_POLY_VERTS,
  SURFACE_SWEEP_STRIDE_WORDS,
} from './types.js';
import { buildWgslSweepEarClip, wgslCommonPrelude } from './wgsl-common.js';
import { buildWgslHoleBridge } from './wgsl-hole-bridge.js';

export const surfaceCurveSweepWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform {
  count: u32,
  wx: u32,
  baseIdx: u32,
  _p1: u32,
}

struct SweepFrame3D {
  pos: vec4<f32>,
  perp1: vec4<f32>,
  perp2: vec4<f32>,
}

@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> contourPts: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> holeMeta: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read> frames: array<SweepFrame3D>;
@group(0) @binding(5) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(6) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(7) var<storage, read_write> fallbackFlags: array<u32>;

const STRIDE: u32 = ${SURFACE_SWEEP_STRIDE_WORDS}u;
const MAX_SWEEP_POLY: u32 = ${MAX_SWEEP_POLY_VERTS}u;
const MAX_HOLES: u32 = ${MAX_SWEEP_HOLES}u;

${buildWgslHoleBridge(MAX_SWEEP_POLY_VERTS, MAX_SWEEP_HOLES, false)}
${buildWgslSweepEarClip(MAX_SWEEP_POLY_VERTS)}

fn evalStation(frameOff: u32, st: u32, p2: vec2<f32>) -> vec3<f32> {
  let f = frames[frameOff + st];
  return f.pos.xyz + f.perp1.xyz * p2.x + f.perp2.xyz * p2.y;
}

fn emitFlatTri(
  p0: vec3<f32>, p1: vec3<f32>, p2: vec3<f32>,
  m: Affine3x4, flip: bool, entityId: u32,
  vCur: ptr<function, u32>, iCur: ptr<function, u32>,
) {
  let w0 = transformPos(m, p0);
  let w1 = transformPos(m, p1);
  let w2 = transformPos(m, p2);
  let a = w0;
  let b = select(w1, w2, flip);
  let c = select(w2, w1, flip);
  let cr = cross(b - a, c - a);
  let l = length(cr);
  let n = select(vec3<f32>(0.0, 0.0, 1.0), cr / l, l > 1e-18);
  let vb = *vCur;
  writeVertex(vb + 0u, a, n, entityId);
  writeVertex(vb + 1u, b, n, entityId);
  writeVertex(vb + 2u, c, n, entityId);
  *vCur = vb + 3u;
  let ib = *iCur;
  outIndices[ib + 0u] = vb + 0u;
  outIndices[ib + 1u] = vb + 1u;
  outIndices[ib + 2u] = vb + 2u;
  *iCur = ib + 3u;
}

fn signedArea2(pts: ptr<function, array<vec2<f32>, ${MAX_SWEEP_POLY_VERTS}>>, start: u32, cnt: u32) -> f32 {
  var a: f32 = 0.0;
  for (var i: u32 = 0u; i < cnt; i = i + 1u) {
    let j = select(i + 1u, 0u, i + 1u == cnt);
    let p0 = (*pts)[start + i];
    let p1 = (*pts)[start + j];
    a = a + (p0.x * p1.y - p1.x * p0.y);
  }
  return a;
}

fn reverseRange(pts: ptr<function, array<vec2<f32>, ${MAX_SWEEP_POLY_VERTS}>>, start: u32, cnt: u32) {
  for (var i: u32 = 0u; i < cnt / 2u; i = i + 1u) {
    let tmp = (*pts)[start + i];
    (*pts)[start + i] = (*pts)[start + cnt - 1u - i];
    (*pts)[start + cnt - 1u - i] = tmp;
  }
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let localIdx = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (localIdx >= U.count) { return; }
  let idx = U.baseIdx + localIdx;

  let b = idx * STRIDE;
  let entityId = descs[b + 0u];
  let ptOffset = descs[b + 1u];
  let outerCount = descs[b + 2u];
  let holeMetaOffset = descs[b + 3u];
  let holeCount = descs[b + 4u];
  let frameOffset = descs[b + 5u];
  let frameCount = descs[b + 6u];
  let vStart = descs[b + 7u];
  let iStart = descs[b + 8u];
  let vBudget = descs[b + 9u];
  let iBudget = descs[b + 10u];
  let flags = descs[b + 11u]; // bit 0: closed directrix
  let closed = (flags & 1u) != 0u;

  let m = loadAffine(b + 16u);
  let flip = affineDet(m) < 0.0;

  var invalid = outerCount < 3u || outerCount > MAX_SWEEP_POLY || holeCount > MAX_HOLES || frameCount < 2u || (closed && frameCount < 3u);
  var pts: array<vec2<f32>, ${MAX_SWEEP_POLY_VERTS}>;
  var totalPts: u32 = 0u;
  if (!invalid) {
    for (var i: u32 = 0u; i < outerCount; i = i + 1u) {
      pts[totalPts] = contourPts[ptOffset + i];
      totalPts = totalPts + 1u;
    }
    if (signedArea2(&pts, 0u, outerCount) < 0.0) { reverseRange(&pts, 0u, outerCount); }
  }

  var hStarts: array<u32, ${MAX_SWEEP_HOLES}>;
  var hCounts: array<u32, ${MAX_SWEEP_HOLES}>;
  let hc = select(0u, holeCount, !invalid);
  for (var h: u32 = 0u; h < hc; h = h + 1u) {
    let hm = holeMeta[holeMetaOffset + h];
    if (hm.y < 3u || totalPts + hm.y > MAX_SWEEP_POLY) { invalid = true; break; }
    hStarts[h] = totalPts;
    hCounts[h] = hm.y;
    for (var i: u32 = 0u; i < hm.y; i = i + 1u) {
      pts[totalPts] = contourPts[hm.x + i];
      totalPts = totalPts + 1u;
    }
    if (signedArea2(&pts, hStarts[h], hm.y) > 0.0) { reverseRange(&pts, hStarts[h], hm.y); }
  }

  let strips = select(frameCount - 1u, frameCount, closed);
  let bridgedPts = totalPts + select(2u * hc, 0u, closed);
  if (!invalid && !closed && bridgedPts > MAX_SWEEP_POLY) { invalid = true; }
  let capTriPair = select(0u, 2u * (bridgedPts - 2u), !closed && bridgedPts >= 3u);
  let needTris = strips * totalPts * 2u + capTriPair;
  if (invalid || needTris * 3u > vBudget || needTris * 3u > iBudget) { invalid = true; }

  var vCur = vStart;
  var iCur = iStart;

  if (invalid) {
    fallbackFlags[idx] = 1u;
  } else {
    let totalRings = 1u + hc;
    for (var st: u32 = 0u; st < strips; st = st + 1u) {
      let stNext = (st + 1u) % frameCount;
      for (var rIdx: u32 = 0u; rIdx < totalRings; rIdx = rIdx + 1u) {
        var rStart: u32 = 0u;
        var rCnt: u32 = outerCount;
        if (rIdx > 0u) {
          rStart = hStarts[rIdx - 1u];
          rCnt = hCounts[rIdx - 1u];
        }
        for (var j: u32 = 0u; j < rCnt; j = j + 1u) {
          let jn = select(j + 1u, 0u, j + 1u == rCnt);
          let q0 = pts[rStart + j];
          let q1 = pts[rStart + jn];
          if (dot(q1 - q0, q1 - q0) <= 1e-18) { continue; }
          let p00 = evalStation(frameOffset, st, q0);
          let p10 = evalStation(frameOffset, st, q1);
          let p11 = evalStation(frameOffset, stNext, q1);
          let p01 = evalStation(frameOffset, stNext, q0);
          emitFlatTri(p00, p10, p11, m, flip, entityId, &vCur, &iCur);
          emitFlatTri(p00, p11, p01, m, flip, entityId, &vCur, &iCur);
        }
      }
    }

    if (!closed) {
      var ring: array<u32, ${MAX_SWEEP_POLY_VERTS}>;
      for (var i: u32 = 0u; i < outerCount; i = i + 1u) { ring[i] = i; }
      var ringLen = outerCount;
      var capTris: array<u32, ${MAX_SWEEP_POLY_VERTS * 3}>;
      var capOk = bridgeHolesIntoRing(&pts, &ring, &ringLen, &hStarts, &hCounts, hc);
      var triCnt: u32 = 0u;
      if (capOk) {
        triCnt = earClipCcw(&pts, &ring, ringLen, &capTris);
        capOk = (triCnt + 2u == ringLen);
      }
      if (!capOk) {
        fallbackFlags[idx] = 1u;
        vCur = vStart;
        iCur = iStart;
      } else {
        for (var t: u32 = 0u; t < triCnt; t = t + 1u) {
          let a = pts[capTris[t * 3u + 0u]];
          let c1 = pts[capTris[t * 3u + 1u]];
          let c2 = pts[capTris[t * 3u + 2u]];
          let s0 = evalStation(frameOffset, 0u, a);
          let s1 = evalStation(frameOffset, 0u, c1);
          let s2 = evalStation(frameOffset, 0u, c2);
          let e0 = evalStation(frameOffset, frameCount - 1u, a);
          let e1 = evalStation(frameOffset, frameCount - 1u, c1);
          let e2 = evalStation(frameOffset, frameCount - 1u, c2);
          emitFlatTri(s0, s2, s1, m, flip, entityId, &vCur, &iCur);
          emitFlatTri(e0, e1, e2, m, flip, entityId, &vCur, &iCur);
        }
      }
    }
  }

  let iEnd = iStart + iBudget;
  while (iCur + 3u <= iEnd) {
    writeTri(iCur, vStart, vStart, vStart, false);
    iCur = iCur + 3u;
  }
  let vEnd = vStart + vBudget;
  let zeroP = transformPos(m, vec3<f32>(0.0));
  while (vCur < vEnd) {
    writeVertex(vCur, zeroP, vec3<f32>(0.0, 0.0, 1.0), entityId);
    vCur = vCur + 1u;
  }
}
`;
