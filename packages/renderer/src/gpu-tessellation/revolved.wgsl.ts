/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute shader for `IfcRevolvedAreaSolid` (full 360° and partial-arc
 * revolutions of any 2D profile region with optional holes).
 *
 * Matches `rust/geometry/src/processors/swept/revolved.rs`:
 * - Half-angle Rodrigues rotation about `(axisLocation, axisDirection)`
 * - Flat-shaded output (exact per-triangle face normals)
 * - Outward winding derived from `sense = turn * sum((k x v).z)`
 * - GPU ear-clipped start & end caps for partial revolutions.
 */

import {
  GPU_TESS_WORKGROUP,
  MAX_SWEEP_HOLES,
  MAX_SWEEP_POLY_VERTS,
  REVOLVED_STRIDE_WORDS,
} from './types.js';
import { buildWgslSweepEarClip, wgslCommonPrelude } from './wgsl-common.js';
import { buildWgslHoleBridge } from './wgsl-hole-bridge.js';

export const revolvedWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform {
  count: u32,
  wx: u32,
  baseIdx: u32,
  _p1: u32,
}

@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> contourPts: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> holeMeta: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(5) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(6) var<storage, read_write> fallbackFlags: array<u32>;

const STRIDE: u32 = ${REVOLVED_STRIDE_WORDS}u;
const MAX_REV_POLY: u32 = ${MAX_SWEEP_POLY_VERTS}u;
const MAX_HOLES: u32 = ${MAX_SWEEP_HOLES}u;

${buildWgslHoleBridge(MAX_SWEEP_POLY_VERTS, MAX_SWEEP_HOLES, false)}
${buildWgslSweepEarClip(MAX_SWEEP_POLY_VERTS)}

fn sinPrecise(t: f32) -> f32 {
  if (abs(t) > TAU) { return sin(t); }
  // The WGSL sin accuracy allowance can move a revolved extremum past
  // the mesh bounds tolerance (observed on SwiftShader, #12952).
  // Fold a turn to [-pi/2, pi/2] before evaluating the degree-11 sine.
  let a = t - TAU * round(t / TAU);
  let x = select(a, sign(a) * (0.5 * TAU - abs(a)), abs(a) > 0.25 * TAU);
  let x2 = x * x;
  return x * (1.0 + x2 * (-0.1666666667 + x2 * (0.0083333333 + x2 *
    (-0.0001984127 + x2 * (0.0000027557 - x2 * 0.0000000251)))));
}

fn revolvePt(p2: vec2<f32>, axisLoc: vec3<f32>, k: vec3<f32>, sinT: f32, oneMinusCosT: f32) -> vec3<f32> {
  let p = vec3<f32>(p2.x, p2.y, 0.0);
  let v = p - axisLoc;
  let dv = cross(k, v) * sinT + (k * dot(k, v) - v) * oneMinusCosT;
  return p + dv;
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
  let segments = descs[b + 5u];
  let flags = descs[b + 6u]; // bit 0: fullCircle
  let vStart = descs[b + 7u];
  let iStart = descs[b + 8u];
  let vBudget = descs[b + 9u];
  let iBudget = descs[b + 10u];
  let angle = bitcast<f32>(descs[b + 11u]);

  let axisLoc = vec3<f32>(bitcast<f32>(descs[b + 12u]), bitcast<f32>(descs[b + 13u]), bitcast<f32>(descs[b + 14u]));
  let k = vec3<f32>(bitcast<f32>(descs[b + 16u]), bitcast<f32>(descs[b + 17u]), bitcast<f32>(descs[b + 18u]));
  let m = loadAffine(b + 20u);
  let flip = affineDet(m) < 0.0;
  let fullCircle = (flags & 1u) != 0u;

  var invalid = outerCount < 3u || outerCount > MAX_REV_POLY || holeCount > MAX_HOLES || segments < 3u;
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
    if (hm.y < 3u || totalPts + hm.y > MAX_REV_POLY) { invalid = true; break; }
    hStarts[h] = totalPts;
    hCounts[h] = hm.y;
    for (var i: u32 = 0u; i < hm.y; i = i + 1u) {
      pts[totalPts] = contourPts[hm.x + i];
      totalPts = totalPts + 1u;
    }
    if (signedArea2(&pts, hStarts[h], hm.y) > 0.0) { reverseRange(&pts, hStarts[h], hm.y); }
  }

  let bridgedPts = totalPts + select(2u * hc, 0u, fullCircle);
  if (!invalid && !fullCircle && bridgedPts > MAX_REV_POLY) { invalid = true; }
  let capTriPair = select(0u, 2u * (bridgedPts - 2u), !fullCircle && bridgedPts >= 3u);
  let needTris = segments * totalPts * 2u + capTriPair;
  if (invalid || needTris * 3u > vBudget || needTris * 3u > iBudget) { invalid = true; }

  var vCur = vStart;
  var iCur = iStart;

  if (invalid) {
    fallbackFlags[idx] = 1u;
  } else {
    let turn = select(select(-1.0, 1.0, angle >= 0.0), 1.0, fullCircle);
    var senseSum: f32 = 0.0;
    for (var i: u32 = 0u; i < outerCount; i = i + 1u) {
      let vx = pts[i].x - axisLoc.x;
      let vy = pts[i].y - axisLoc.y;
      senseSum = senseSum + (k.x * vy - k.y * vx);
    }
    let alongZ = (turn * senseSum) >= 0.0;
    let totalRings = 1u + hc;

    for (var step: u32 = 0u; step < segments; step = step + 1u) {
      let t0 = select(angle * f32(step) / f32(segments), TAU * f32(step) / f32(segments), fullCircle);
      let nextStep = select(step + 1u, (step + 1u) % segments, fullCircle);
      let t1 = select(angle * f32(nextStep) / f32(segments), TAU * f32(nextStep) / f32(segments), fullCircle);
      let s0 = sinPrecise(t0); let sh0 = sinPrecise(t0 * 0.5); let omc0 = 2.0 * sh0 * sh0;
      let s1 = sinPrecise(t1); let sh1 = sinPrecise(t1 * 0.5); let omc1 = 2.0 * sh1 * sh1;

      for (var rIdx: u32 = 0u; rIdx < totalRings; rIdx = rIdx + 1u) {
        var rStart: u32 = 0u;
        var rCnt: u32 = outerCount;
        if (rIdx > 0u) {
          rStart = hStarts[rIdx - 1u];
          rCnt = hCounts[rIdx - 1u];
        }
        let wFlip = flip != (!alongZ);
        for (var j: u32 = 0u; j < rCnt; j = j + 1u) {
          let jn = select(j + 1u, 0u, j + 1u == rCnt);
          let q0 = pts[rStart + j];
          let q1 = pts[rStart + jn];
          if (dot(q1 - q0, q1 - q0) <= 1e-18) { continue; }
          let p00 = revolvePt(q0, axisLoc, k, s0, omc0);
          let p10 = revolvePt(q1, axisLoc, k, s0, omc0);
          let p11 = revolvePt(q1, axisLoc, k, s1, omc1);
          let p01 = revolvePt(q0, axisLoc, k, s1, omc1);
          emitFlatTri(p00, p10, p11, m, wFlip, entityId, &vCur, &iCur);
          emitFlatTri(p00, p11, p01, m, wFlip, entityId, &vCur, &iCur);
        }
      }
    }

    if (!fullCircle) {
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
        let sEnd = sinPrecise(angle); let shEnd = sinPrecise(angle * 0.5); let omcEnd = 2.0 * shEnd * shEnd;
        for (var t: u32 = 0u; t < triCnt; t = t + 1u) {
          let a = pts[capTris[t * 3u + 0u]];
          let c1 = pts[capTris[t * 3u + 1u]];
          let c2 = pts[capTris[t * 3u + 2u]];
          let sA = vec3<f32>(a.x, a.y, 0.0);
          let sB = vec3<f32>(c1.x, c1.y, 0.0);
          let sC = vec3<f32>(c2.x, c2.y, 0.0);
          let eA = revolvePt(a, axisLoc, k, sEnd, omcEnd);
          let eB = revolvePt(c1, axisLoc, k, sEnd, omcEnd);
          let eC = revolvePt(c2, axisLoc, k, sEnd, omcEnd);
          emitFlatTri(sA, sC, sB, m, flip != (!alongZ), entityId, &vCur, &iCur);
          emitFlatTri(eA, eB, eC, m, flip != (!alongZ), entityId, &vCur, &iCur);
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
