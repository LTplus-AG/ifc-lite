/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-tier WebGPU compute shaders for arbitrary `IfcExtrudedAreaSolid` profiles.
 * Reads pre-oriented 2D contours directly from L1-cached `contourPts` storage
 * (ZERO `pts` local-memory copy!) with streaming cap emission (ZERO `capTris`),
 * Eberly `locallyInside` hole bridging, O(N) convex fan fast path, and
 * non-sliver O(N*R) ear clipping.
 */

import {
  ARBITRARY_EXTRUSION_STRIDE_WORDS,
  GPU_TESS_WORKGROUP,
  MAX_GPU_ARB_HOLES,
  MAX_GPU_POLY_VERTS,
  MAX_MED_ARB_VERTS,
  MAX_SMALL_ARB_VERTS,
  MAX_TINY_ARB_VERTS,
} from './types.js';
import { buildWgslExtrudeCapEarClip, wgslCommonPrelude } from './wgsl-common.js';

function buildArbitraryShader(maxPoly: number, withHoles: boolean): string {
  const holeFn = withHoles ? /* wgsl */ `
fn inCone(prev: vec2<f32>, curr: vec2<f32>, next: vec2<f32>, tgt: vec2<f32>) -> bool {
  let turn = cross2d(prev, curr, next);
  if (turn >= 0.0) {
    return cross2d(prev, curr, tgt) >= -1e-7 && cross2d(curr, next, tgt) >= -1e-7;
  }
  return !(cross2d(curr, next, tgt) <= 1e-7 && cross2d(prev, curr, tgt) <= 1e-7);
}

fn findBridgeIndex(
  ptBase: u32,
  ring: ptr<function, array<u32, ${maxPoly}>>,
  ringLen: u32,
  mPt: vec2<f32>,
) -> u32 {
  var bestX: f32 = 1e30;
  var bestEdgeIdx: u32 = 0u;
  var hitVertexIdx: u32 = 0xffffffffu;

  for (var i: u32 = 0u; i < ringLen; i = i + 1u) {
    let ip = select(i - 1u, ringLen - 1u, i == 0u);
    let j = select(i + 1u, 0u, i + 1u == ringLen);
    let a = contourPts[ptBase + (*ring)[i]];
    let b = contourPts[ptBase + (*ring)[j]];
    let pPrev = contourPts[ptBase + (*ring)[ip]];
    if (abs(a.y - mPt.y) <= 1e-6 && a.x >= mPt.x - 1e-6 && a.x < bestX) {
      if (inCone(pPrev, a, b, mPt)) { bestX = a.x; bestEdgeIdx = i; hitVertexIdx = i; }
    }
    if (a.y <= mPt.y && b.y > mPt.y) {
      let t = (mPt.y - a.y) / (b.y - a.y);
      let ix = a.x + t * (b.x - a.x);
      if (ix >= mPt.x - 1e-6 && ix < bestX) { bestX = ix; bestEdgeIdx = i; hitVertexIdx = 0xffffffffu; }
    }
  }
  if (hitVertexIdx != 0xffffffffu) { return hitVertexIdx; }
  if (bestX >= 1e29) { return 0xffffffffu; }

  let eNext = select(bestEdgeIdx + 1u, 0u, bestEdgeIdx + 1u == ringLen);
  let pa = contourPts[ptBase + (*ring)[bestEdgeIdx]];
  let pb = contourPts[ptBase + (*ring)[eNext]];
  let pIdx = select(eNext, bestEdgeIdx, pa.x >= pb.x);
  let pPt = contourPts[ptBase + (*ring)[pIdx]];
  let iPt = vec2<f32>(bestX, mPt.y);

  var tA = mPt; var tB = iPt; var tC = pPt;
  if (cross2d(tA, tB, tC) < 0.0) { tB = pPt; tC = iPt; }

  var bestAngle: f32 = 1e30;
  var bestDistSq: f32 = 1e30;
  var chosen = pIdx;
  for (var k: u32 = 0u; k < ringLen; k = k + 1u) {
    if (k == pIdx) { continue; }
    let kp = select(k - 1u, ringLen - 1u, k == 0u);
    let kn = select(k + 1u, 0u, k + 1u == ringLen);
    let rPt = contourPts[ptBase + (*ring)[k]];
    let rPrev = contourPts[ptBase + (*ring)[kp]];
    let rNext = contourPts[ptBase + (*ring)[kn]];
    if (cross2d(rPrev, rPt, rNext) >= 0.0) { continue; }
    if (rPt.x < mPt.x - 1e-6) { continue; }
    if (!inCone(rPrev, rPt, rNext, mPt)) { continue; }
    if (pointInTri2d(rPt, tA, tB, tC, 1e-6)) {
      let dx = max(rPt.x - mPt.x, 1e-9);
      let dy = abs(rPt.y - mPt.y);
      let ang = dy / dx;
      let d2 = dx * dx + dy * dy;
      if (ang < bestAngle - 1e-6 || (abs(ang - bestAngle) <= 1e-6 && d2 < bestDistSq)) {
        bestAngle = ang; bestDistSq = d2; chosen = k;
      }
    }
  }
  return chosen;
}
` : '';

  const holeMain = withHoles ? /* wgsl */ `
  var hStarts: array<u32, ${MAX_GPU_ARB_HOLES}>;
  var hCounts: array<u32, ${MAX_GPU_ARB_HOLES}>;
  var hMaxX: array<f32, ${MAX_GPU_ARB_HOLES}>;
  var hMaxV: array<u32, ${MAX_GPU_ARB_HOLES}>;
  var hOrder: array<u32, ${MAX_GPU_ARB_HOLES}>;
  let hc = select(0u, holeCount, !invalid);
  for (var h: u32 = 0u; h < hc; h = h + 1u) {
    let hm = holeMeta[holeMetaOffset + h];
    if (hm.y < 3u || hm.x < ptOffset) { invalid = true; break; }
    hStarts[h] = hm.x - ptOffset;
    hCounts[h] = hm.y;
    totalPts = totalPts + hm.y;
    var mx: f32 = -1e30; var mv: u32 = 0u;
    for (var i: u32 = 0u; i < hm.y; i = i + 1u) {
      let px = contourPts[hm.x + i].x;
      if (px > mx) { mx = px; mv = i; }
    }
    hMaxX[h] = mx; hMaxV[h] = mv; hOrder[h] = h;
  }
  for (var i: u32 = 1u; i < hc; i = i + 1u) {
    let key = hOrder[i]; let kx = hMaxX[key];
    var j: u32 = i;
    while (j > 0u && hMaxX[hOrder[j - 1u]] < kx) { hOrder[j] = hOrder[j - 1u]; j = j - 1u; }
    hOrder[j] = key;
  }
` : '';

  const holeBridge = withHoles ? /* wgsl */ `
    for (var hi: u32 = 0u; hi < hc; hi = hi + 1u) {
      let h = hOrder[hi];
      let hStart = hStarts[h]; let hCnt = hCounts[h]; let mv = hMaxV[h];
      let mPt = contourPts[ptOffset + hStart + mv];
      if (ringLen + hCnt + 2u > ${maxPoly}u) { failed = true; break; }
      let bIdx = findBridgeIndex(ptOffset, &ring, ringLen, mPt);
      if (bIdx == 0xffffffffu) { failed = true; break; }
      let shift = hCnt + 2u;
      for (var s: u32 = ringLen; s > bIdx; s = s - 1u) { ring[s - 1u + shift] = ring[s - 1u]; }
      var w = bIdx + 1u;
      for (var k: u32 = 0u; k < hCnt; k = k + 1u) { ring[w] = hStart + ((mv + k) % hCnt); w = w + 1u; }
      ring[w] = hStart + mv; w = w + 1u;
      ring[w] = ring[bIdx];
      ringLen = ringLen + shift;
    }
    if (!failed) {
      let triCnt = earClipEmitCaps(ptOffset, &ring, ringLen, botBase, topBase, flip, &iCur);
      if (triCnt + 2u != ringLen) { failed = true; }
    }
` : /* wgsl */ `
    let triCnt = earClipEmitCaps(ptOffset, &ring, ringLen, botBase, topBase, flip, &iCur);
    if (triCnt + 2u != ringLen) { failed = true; }
`;

  const holeSides = withHoles ? /* wgsl */ `
    for (var h: u32 = 0u; h < hc; h = h + 1u) {
      emitSideLoop(ptOffset + hStarts[h], hCounts[h], depth, m, flip, entityId, smoothRadial, true, &vCur, &iCur);
    }
` : '';

  const bindings = withHoles
    ? /* wgsl */ `
@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> contourPts: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> holeMeta: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(5) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(6) var<storage, read_write> fallbackFlags: array<u32>;`
    : /* wgsl */ `
@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read> contourPts: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(4) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(5) var<storage, read_write> fallbackFlags: array<u32>;`;

  return /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform {
  count: u32,
  wx: u32,
  baseIdx: u32,
  _p1: u32,
}

${bindings}

const STRIDE: u32 = ${ARBITRARY_EXTRUSION_STRIDE_WORDS}u;

${buildWgslExtrudeCapEarClip(maxPoly, true)}
${holeFn}

fn emitSideLoop(
  loopOff: u32, cnt: u32, depth: f32, m: Affine3x4, flip: bool, entityId: u32,
  smoothRadial: bool, isHole: bool,
  vCur: ptr<function, u32>, iCur: ptr<function, u32>,
) {
  var cx: f32 = 0.0; var cy: f32 = 0.0;
  if (smoothRadial && cnt > 0u) {
    for (var i: u32 = 0u; i < cnt; i = i + 1u) {
      let p = contourPts[loopOff + i];
      cx = cx + p.x; cy = cy + p.y;
    }
    cx = cx / f32(cnt); cy = cy / f32(cnt);
  }
  let radialSign = select(1.0, -1.0, isHole);
  for (var i: u32 = 0u; i < cnt; i = i + 1u) {
    let j = select(i + 1u, 0u, i + 1u == cnt);
    let p0 = contourPts[loopOff + i]; let p1 = contourPts[loopOff + j];
    let e = p1 - p0; let elen = length(e);
    var n0Loc = vec3<f32>(0.0, 0.0, 1.0); var n1Loc = n0Loc;
    if (smoothRadial) {
      let r0 = vec2<f32>(p0.x - cx, p0.y - cy); let r1 = vec2<f32>(p1.x - cx, p1.y - cy);
      let l0 = length(r0); let l1 = length(r1);
      n0Loc = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(r0.x / l0 * radialSign, r0.y / l0 * radialSign, 0.0), l0 > 1e-12);
      n1Loc = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(r1.x / l1 * radialSign, r1.y / l1 * radialSign, 0.0), l1 > 1e-12);
    } else if (elen > 1e-10) {
      n0Loc = vec3<f32>(e.y / elen, -e.x / elen, 0.0); n1Loc = n0Loc;
    }
    let n0 = transformNorm(m, n0Loc); let n1 = transformNorm(m, n1Loc);
    let vBase = *vCur;
    writeVertex(vBase + 0u, transformPos(m, vec3<f32>(p0.x, p0.y, 0.0)), n0, entityId);
    writeVertex(vBase + 1u, transformPos(m, vec3<f32>(p1.x, p1.y, 0.0)), n1, entityId);
    writeVertex(vBase + 2u, transformPos(m, vec3<f32>(p1.x, p1.y, depth)), n1, entityId);
    writeVertex(vBase + 3u, transformPos(m, vec3<f32>(p0.x, p0.y, depth)), n0, entityId);
    *vCur = vBase + 4u;
    let iBase = *iCur;
    if (elen > 1e-10) {
      writeTri(iBase + 0u, vBase + 0u, vBase + 1u, vBase + 2u, flip);
      writeTri(iBase + 3u, vBase + 0u, vBase + 2u, vBase + 3u, flip);
    } else {
      writeTri(iBase + 0u, vBase, vBase, vBase, false);
      writeTri(iBase + 3u, vBase, vBase, vBase, false);
    }
    *iCur = iBase + 6u;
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
  let vStart = descs[b + 5u];
  let iStart = descs[b + 6u];
  let vBudget = descs[b + 7u];
  let iBudget = descs[b + 8u];
  let flags = descs[b + 9u];
  let depth = bitcast<f32>(descs[b + 10u]);
  let skipCaps = (flags & 1u) != 0u;
  let smoothRadial = (flags & 2u) != 0u;

  let m = loadAffine(b + 12u);
  let flip = affineDet(m) < 0.0;
  let nBot = transformNorm(m, vec3<f32>(0.0, 0.0, -1.0));
  let nTop = transformNorm(m, vec3<f32>(0.0, 0.0, 1.0));

  var invalid = outerCount < 3u || outerCount > ${maxPoly}u || ${withHoles ? `holeCount > ${MAX_GPU_ARB_HOLES}u` : 'holeCount != 0u'};
  var totalPts = outerCount;
  ${holeMain}
  let bridgedPts = totalPts + 2u * ${withHoles ? 'hc' : '0u'};
  let needV = select(2u * totalPts, 0u, skipCaps) + 4u * totalPts;
  let needI = (select(2u * (bridgedPts - 2u), 0u, skipCaps) + 2u * totalPts) * 3u;
  if ((!skipCaps && bridgedPts > ${maxPoly}u) || needV > vBudget || needI > iBudget) { invalid = true; }

  var vCur = vStart;
  var iCur = iStart;

  if (invalid) {
    fallbackFlags[idx] = 1u;
  } else {
    var failed = false;
    if (!skipCaps) {
      let botBase = vCur;
      for (var i: u32 = 0u; i < totalPts; i = i + 1u) {
        let p = contourPts[ptOffset + i];
        writeVertex(vCur, transformPos(m, vec3<f32>(p.x, p.y, 0.0)), nBot, entityId);
        vCur = vCur + 1u;
      }
      let topBase = vCur;
      for (var i: u32 = 0u; i < totalPts; i = i + 1u) {
        let p = contourPts[ptOffset + i];
        writeVertex(vCur, transformPos(m, vec3<f32>(p.x, p.y, depth)), nTop, entityId);
        vCur = vCur + 1u;
      }
      var ring: array<u32, ${maxPoly}>;
      var ringLen = outerCount;
      for (var i: u32 = 0u; i < outerCount; i = i + 1u) { ring[i] = i; }
      ${holeBridge}
    }

    if (failed) {
      fallbackFlags[idx] = 1u;
      iCur = iStart;
    } else {
      emitSideLoop(ptOffset, outerCount, depth, m, flip, entityId, smoothRadial, false, &vCur, &iCur);
      ${holeSides}
    }
  }

  let iEnd = iStart + iBudget;
  while (iCur + 3u <= iEnd) { writeTri(iCur, vStart, vStart, vStart, false); iCur = iCur + 3u; }
  let vEnd = vStart + vBudget;
  let zeroP = transformPos(m, vec3<f32>(0.0));
  while (vCur < vEnd) { writeVertex(vCur, zeroP, nTop, entityId); vCur = vCur + 1u; }
}
`;
}

export const extrusionArbitraryTinyWgsl = buildArbitraryShader(MAX_TINY_ARB_VERTS, false);
export const extrusionArbitrarySmallWgsl = buildArbitraryShader(MAX_SMALL_ARB_VERTS, false);
export const extrusionArbitraryMedWgsl = buildArbitraryShader(MAX_MED_ARB_VERTS, true);
export const extrusionArbitraryWgsl = buildArbitraryShader(MAX_GPU_POLY_VERTS, true);
