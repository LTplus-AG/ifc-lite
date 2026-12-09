/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared WGSL math, compensated double-single `Affine3x4`, signed-cofactor normal,
 * 28-byte vertex writer, and streaming O(N) convex + O(N*R) reflex-only 2D ear-clipper.
 */

import { GPU_VERTEX_WORDS } from './types.js';

export const wgslCommonPrelude = /* wgsl */ `
const PI: f32 = 3.14159265358979323846;
const TAU: f32 = 6.28318530717958647692;
const HALF_PI: f32 = 1.57079632679489661923;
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

fn cross2d(a: vec2<f32>, b: vec2<f32>, c: vec2<f32>) -> f32 {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

fn pointInTri2d(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>, c: vec2<f32>, eps: f32) -> bool {
  return cross2d(a, b, p) >= -eps && cross2d(b, c, p) >= -eps && cross2d(c, a, p) >= -eps;
}

fn pointStrictlyInTri2d(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>, c: vec2<f32>, eps: f32) -> bool {
  return cross2d(a, b, p) > eps && cross2d(b, c, p) > eps && cross2d(c, a, p) > eps;
}
`;

/**
 * Streaming ear-clipper for extrusions: emits bottom & top cap triangles directly
 * into `outIndices` with ZERO `capTris` local-memory buffer.
 * Uses an O(N) convex fan fast path, O(N*R) reflex-only ear testing, and optimal
 * quad-diagonal selection at `rem == 4` so 3 collinear vertices never become a
 * zero-area final triangle.
 */
export function buildWgslExtrudeCapEarClip(maxPoly: number, storagePts = false): string {
  const ptsParam = storagePts ? `ptBase: u32,` : `pts: ptr<function, array<vec2<f32>, ${maxPoly}>>,`;
  const readPt = (idxExpr: string) => storagePts ? `contourPts[ptBase + ${idxExpr}]` : `(*pts)[${idxExpr}]`;
  return /* wgsl */ `
fn earClipEmitCaps(
  ${ptsParam}
  ring: ptr<function, array<u32, ${maxPoly}>>,
  countIn: u32,
  vBot: u32,
  vTop: u32,
  flip: bool,
  iCur: ptr<function, u32>,
) -> u32 {
  var rem = countIn;
  if (rem < 3u) { return 0u; }
  var minP = ${readPt('(*ring)[0u]')};
  var maxP = minP;
  for (var i: u32 = 1u; i < rem; i = i + 1u) {
    let q = ${readPt('(*ring)[i]')};
    minP = min(minP, q);
    maxP = max(maxP, q);
  }
  let span = max(maxP.x - minP.x, maxP.y - minP.y);
  let eps = max(1e-12, span * span * 1e-10);
  let ptEpsSq = max(1e-12, span * span * 1e-11);

  var reflex: array<u32, ${maxPoly}>;
  var rCnt: u32 = 0u;
  var xTurns: u32 = 0u;
  var yTurns: u32 = 0u;
  var firstDx: f32 = 0.0;
  var firstDy: f32 = 0.0;
  var prevDx: f32 = 0.0;
  var prevDy: f32 = 0.0;
  let dEps = max(1e-12, span * 1e-6);
  for (var i: u32 = 0u; i < rem; i = i + 1u) {
    let ip = select(i - 1u, rem - 1u, i == 0u);
    let inx = select(i + 1u, 0u, i + 1u == rem);
    let va = (*ring)[ip]; let vb = (*ring)[i]; let vc = (*ring)[inx];
    let pa = ${readPt('va')}; let pb = ${readPt('vb')}; let pc = ${readPt('vc')};
    if (cross2d(pa, pb, pc) < -eps) {
      reflex[rCnt] = vb;
      rCnt = rCnt + 1u;
    }
    let dx = pc.x - pb.x;
    let dy = pc.y - pb.y;
    if (abs(dx) > dEps) {
      if (firstDx == 0.0) { firstDx = dx; }
      else if ((dx > 0.0) != (prevDx > 0.0)) { xTurns = xTurns + 1u; }
      prevDx = dx;
    }
    if (abs(dy) > dEps) {
      if (firstDy == 0.0) { firstDy = dy; }
      else if ((dy > 0.0) != (prevDy > 0.0)) { yTurns = yTurns + 1u; }
      prevDy = dy;
    }
  }
  if (firstDx != 0.0 && (firstDx > 0.0) != (prevDx > 0.0)) { xTurns = xTurns + 1u; }
  if (firstDy != 0.0 && (firstDy > 0.0) != (prevDy > 0.0)) { yTurns = yTurns + 1u; }
  if (rCnt == 0u) {
    if (xTurns > 2u || yTurns > 2u) { return 0u; }
    if (rem != 4u) {
      let v0 = (*ring)[0u];
      for (var i: u32 = 1u; i + 1u < rem; i = i + 1u) {
        let v1 = (*ring)[i]; let v2 = (*ring)[i + 1u];
        writeTri(*iCur, vBot + v0, vBot + v2, vBot + v1, flip);
        writeTri(*iCur + 3u, vTop + v0, vTop + v1, vTop + v2, flip);
        *iCur = *iCur + 6u;
      }
      return rem - 2u;
    }
  }

  var triOut: u32 = 0u;
  var cursor: u32 = 0u;
  var guard: u32 = 0u;
  let maxGuard = rem * 2u + 16u;
  while (rem > 4u && guard < maxGuard) {
    guard = guard + 1u;
    var found: u32 = 0xffffffffu;
    for (var step: u32 = 0u; step < rem; step = step + 1u) {
      let i = (cursor + step) % rem;
      let ip = select(i - 1u, rem - 1u, i == 0u);
      let inx = select(i + 1u, 0u, i + 1u == rem);
      let va = (*ring)[ip]; let vb = (*ring)[i]; let vc = (*ring)[inx];
      let a = ${readPt('va')}; let b = ${readPt('vb')}; let c = ${readPt('vc')};
      let maxEdgeSq = max(dot(b - a, b - a), max(dot(c - b, c - b), dot(a - c, a - c)));
      let minArea = max(eps, maxEdgeSq * 1e-5);
      if (cross2d(a, b, c) <= minArea) { continue; }
      let triMin = min(a, min(b, c)) - vec2<f32>(span * 1e-5);
      let triMax = max(a, max(b, c)) + vec2<f32>(span * 1e-5);
      var blocked = false;
      for (var r: u32 = 0u; r < rCnt; r = r + 1u) {
        let vk = reflex[r];
        if (vk == va || vk == vb || vk == vc) { continue; }
        let pk = ${readPt('vk')};
        if (pk.x < triMin.x || pk.x > triMax.x || pk.y < triMin.y || pk.y > triMax.y) { continue; }
        if (dot(pk - a, pk - a) < ptEpsSq || dot(pk - b, pk - b) < ptEpsSq || dot(pk - c, pk - c) < ptEpsSq) { continue; }
        if (pointInTri2d(pk, a, b, c, eps)) { blocked = true; break; }
      }
      if (!blocked) { found = i; break; }
    }
    if (found == 0xffffffffu) {
      for (var i: u32 = 0u; i < rem; i = i + 1u) {
        let ip = select(i - 1u, rem - 1u, i == 0u);
        let inx = select(i + 1u, 0u, i + 1u == rem);
        let va = (*ring)[ip]; let vb = (*ring)[i]; let vc = (*ring)[inx];
        let a = ${readPt('va')}; let b = ${readPt('vb')}; let c = ${readPt('vc')};
        if (cross2d(a, b, c) > eps) {
          var blocked = false;
          for (var r: u32 = 0u; r < rCnt; r = r + 1u) {
            let vk = reflex[r];
            if (vk == va || vk == vb || vk == vc) { continue; }
            let pk = ${readPt('vk')};
            if (dot(pk - a, pk - a) < ptEpsSq || dot(pk - b, pk - b) < ptEpsSq || dot(pk - c, pk - c) < ptEpsSq) { continue; }
            if (pointStrictlyInTri2d(pk, a, b, c, eps)) { blocked = true; break; }
          }
          if (!blocked) { found = i; break; }
        }
      }
    }
    if (found == 0xffffffffu) { break; }
    let ip = select(found - 1u, rem - 1u, found == 0u);
    let inx = select(found + 1u, 0u, found + 1u == rem);
    let va = (*ring)[ip]; let vb = (*ring)[found]; let vc = (*ring)[inx];
    writeTri(*iCur, vBot + va, vBot + vc, vBot + vb, flip);
    writeTri(*iCur + 3u, vTop + va, vTop + vb, vTop + vc, flip);
    *iCur = *iCur + 6u;
    triOut = triOut + 1u;
    for (var j: u32 = found; j + 1u < rem; j = j + 1u) { (*ring)[j] = (*ring)[j + 1u]; }
    rem = rem - 1u;
    cursor = found % rem;
  }
  if (rem == 4u) {
    let v0 = (*ring)[0u]; let v1 = (*ring)[1u]; let v2 = (*ring)[2u]; let v3 = (*ring)[3u];
    let p0 = ${readPt('v0')}; let p1 = ${readPt('v1')}; let p2 = ${readPt('v2')}; let p3 = ${readPt('v3')};
    let m02 = min(cross2d(p0, p1, p2), cross2d(p0, p2, p3));
    let m13 = min(cross2d(p1, p2, p3), cross2d(p1, p3, p0));
    if (max(m02, m13) < -eps) { return 0u; }
    if (m02 >= m13) {
      writeTri(*iCur + 0u, vBot + v0, vBot + v2, vBot + v1, flip);
      writeTri(*iCur + 3u, vTop + v0, vTop + v1, vTop + v2, flip);
      writeTri(*iCur + 6u, vBot + v0, vBot + v3, vBot + v2, flip);
      writeTri(*iCur + 9u, vTop + v0, vTop + v2, vTop + v3, flip);
    } else {
      writeTri(*iCur + 0u, vBot + v1, vBot + v3, vBot + v2, flip);
      writeTri(*iCur + 3u, vTop + v1, vTop + v2, vTop + v3, flip);
      writeTri(*iCur + 6u, vBot + v1, vBot + v0, vBot + v3, flip);
      writeTri(*iCur + 9u, vTop + v1, vTop + v3, vTop + v0, flip);
    }
    *iCur = *iCur + 12u;
    triOut = triOut + 2u;
  } else if (rem == 3u) {
    let va = (*ring)[0u]; let vb = (*ring)[1u]; let vc = (*ring)[2u];
    let pa = ${readPt('va')}; let pb = ${readPt('vb')}; let pc = ${readPt('vc')};
    if (cross2d(pa, pb, pc) < -eps) { return 0u; }
    writeTri(*iCur, vBot + va, vBot + vc, vBot + vb, flip);
    writeTri(*iCur + 3u, vTop + va, vTop + vb, vTop + vc, flip);
    *iCur = *iCur + 6u;
    triOut = triOut + 1u;
  }
  return triOut;
}
`;
}

/** Ear-clipper returning local triangle index list for small sweep/revolved caps (`maxPoly <= 64`). */
export function buildWgslSweepEarClip(maxPoly: number): string {
  return /* wgsl */ `
fn earClipCcw(
  pts: ptr<function, array<vec2<f32>, ${maxPoly}>>,
  ring: ptr<function, array<u32, ${maxPoly}>>,
  countIn: u32,
  outTris: ptr<function, array<u32, ${maxPoly * 3}>>,
) -> u32 {
  var rem = countIn;
  if (rem < 3u) { return 0u; }
  var minP = (*pts)[(*ring)[0u]];
  var maxP = minP;
  for (var i: u32 = 1u; i < rem; i = i + 1u) {
    let q = (*pts)[(*ring)[i]];
    minP = min(minP, q);
    maxP = max(maxP, q);
  }
  let span = max(maxP.x - minP.x, maxP.y - minP.y);
  let eps = max(1e-12, span * span * 1e-10);
  let ptEpsSq = max(1e-12, span * span * 1e-11);
  let dEps = max(1e-12, span * 1e-6);

  var reflex: array<u32, ${maxPoly}>;
  var rCnt: u32 = 0u;
  var xTurns: u32 = 0u;
  var yTurns: u32 = 0u;
  var firstDx: f32 = 0.0;
  var firstDy: f32 = 0.0;
  var prevDx: f32 = 0.0;
  var prevDy: f32 = 0.0;
  for (var i: u32 = 0u; i < rem; i = i + 1u) {
    let ip = select(i - 1u, rem - 1u, i == 0u);
    let inx = select(i + 1u, 0u, i + 1u == rem);
    let vb = (*ring)[i];
    let pa = (*pts)[(*ring)[ip]]; let pb = (*pts)[vb]; let pc = (*pts)[(*ring)[inx]];
    if (cross2d(pa, pb, pc) < -eps) { reflex[rCnt] = vb; rCnt = rCnt + 1u; }
    let dx = pc.x - pb.x;
    let dy = pc.y - pb.y;
    if (abs(dx) > dEps) {
      if (firstDx == 0.0) { firstDx = dx; } else if ((dx > 0.0) != (prevDx > 0.0)) { xTurns = xTurns + 1u; }
      prevDx = dx;
    }
    if (abs(dy) > dEps) {
      if (firstDy == 0.0) { firstDy = dy; } else if ((dy > 0.0) != (prevDy > 0.0)) { yTurns = yTurns + 1u; }
      prevDy = dy;
    }
  }
  if (firstDx != 0.0 && (firstDx > 0.0) != (prevDx > 0.0)) { xTurns = xTurns + 1u; }
  if (firstDy != 0.0 && (firstDy > 0.0) != (prevDy > 0.0)) { yTurns = yTurns + 1u; }
  if (rCnt == 0u) {
    if (xTurns > 2u || yTurns > 2u) { return 0u; }
    if (rem != 4u) {
      let v0 = (*ring)[0u];
      for (var i: u32 = 1u; i + 1u < rem; i = i + 1u) {
        let t = i - 1u;
        (*outTris)[t * 3u + 0u] = v0; (*outTris)[t * 3u + 1u] = (*ring)[i]; (*outTris)[t * 3u + 2u] = (*ring)[i + 1u];
      }
      return rem - 2u;
    }
  }

  var triOut: u32 = 0u;
  var cursor: u32 = 0u;
  var guard: u32 = 0u;
  let maxGuard = rem * 2u + 16u;
  while (rem > 4u && guard < maxGuard) {
    guard = guard + 1u;
    var found: u32 = 0xffffffffu;
    for (var step: u32 = 0u; step < rem; step = step + 1u) {
      let i = (cursor + step) % rem;
      let ip = select(i - 1u, rem - 1u, i == 0u);
      let inx = select(i + 1u, 0u, i + 1u == rem);
      let va = (*ring)[ip]; let vb = (*ring)[i]; let vc = (*ring)[inx];
      let a = (*pts)[va]; let b = (*pts)[vb]; let c = (*pts)[vc];
      let maxEdgeSq = max(dot(b - a, b - a), max(dot(c - b, c - b), dot(a - c, a - c)));
      if (cross2d(a, b, c) <= max(eps, maxEdgeSq * 1e-5)) { continue; }
      var blocked = false;
      for (var r: u32 = 0u; r < rCnt; r = r + 1u) {
        let vk = reflex[r];
        if (vk == va || vk == vb || vk == vc) { continue; }
        let pk = (*pts)[vk];
        if (dot(pk - a, pk - a) < ptEpsSq || dot(pk - b, pk - b) < ptEpsSq || dot(pk - c, pk - c) < ptEpsSq) { continue; }
        if (pointInTri2d(pk, a, b, c, eps)) { blocked = true; break; }
      }
      if (!blocked) { found = i; break; }
    }
    if (found == 0xffffffffu) {
      for (var i: u32 = 0u; i < rem; i = i + 1u) {
        let ip = select(i - 1u, rem - 1u, i == 0u);
        let inx = select(i + 1u, 0u, i + 1u == rem);
        let va = (*ring)[ip]; let vb = (*ring)[i]; let vc = (*ring)[inx];
        let a = (*pts)[va]; let b = (*pts)[vb]; let c = (*pts)[vc];
        if (cross2d(a, b, c) > eps) {
          var blocked = false;
          for (var r: u32 = 0u; r < rCnt; r = r + 1u) {
            let vk = reflex[r];
            if (vk == va || vk == vb || vk == vc) { continue; }
            let pk = (*pts)[vk];
            if (dot(pk - a, pk - a) < ptEpsSq || dot(pk - b, pk - b) < ptEpsSq || dot(pk - c, pk - c) < ptEpsSq) { continue; }
            if (pointStrictlyInTri2d(pk, a, b, c, eps)) { blocked = true; break; }
          }
          if (!blocked) { found = i; break; }
        }
      }
    }
    if (found == 0xffffffffu) { break; }
    let ip = select(found - 1u, rem - 1u, found == 0u);
    let inx = select(found + 1u, 0u, found + 1u == rem);
    (*outTris)[triOut * 3u + 0u] = (*ring)[ip]; (*outTris)[triOut * 3u + 1u] = (*ring)[found]; (*outTris)[triOut * 3u + 2u] = (*ring)[inx];
    triOut = triOut + 1u;
    for (var j: u32 = found; j + 1u < rem; j = j + 1u) { (*ring)[j] = (*ring)[j + 1u]; }
    rem = rem - 1u;
    cursor = found % rem;
  }
  if (rem == 4u) {
    let v0 = (*ring)[0u]; let v1 = (*ring)[1u]; let v2 = (*ring)[2u]; let v3 = (*ring)[3u];
    let p0 = (*pts)[v0]; let p1 = (*pts)[v1]; let p2 = (*pts)[v2]; let p3 = (*pts)[v3];
    let m02 = min(cross2d(p0, p1, p2), cross2d(p0, p2, p3));
    let m13 = min(cross2d(p1, p2, p3), cross2d(p1, p3, p0));
    if (max(m02, m13) < -eps) { return 0u; }
    if (m02 >= m13) {
      (*outTris)[triOut * 3u + 0u] = v0; (*outTris)[triOut * 3u + 1u] = v1; (*outTris)[triOut * 3u + 2u] = v2;
      (*outTris)[(triOut + 1u) * 3u + 0u] = v0; (*outTris)[(triOut + 1u) * 3u + 1u] = v2; (*outTris)[(triOut + 1u) * 3u + 2u] = v3;
    } else {
      (*outTris)[triOut * 3u + 0u] = v1; (*outTris)[triOut * 3u + 1u] = v2; (*outTris)[triOut * 3u + 2u] = v3;
      (*outTris)[(triOut + 1u) * 3u + 0u] = v1; (*outTris)[(triOut + 1u) * 3u + 1u] = v3; (*outTris)[(triOut + 1u) * 3u + 2u] = v0;
    }
    triOut = triOut + 2u;
  } else if (rem == 3u) {
    let v0 = (*ring)[0u]; let v1 = (*ring)[1u]; let v2 = (*ring)[2u];
    if (cross2d((*pts)[v0], (*pts)[v1], (*pts)[v2]) < -eps) { return 0u; }
    (*outTris)[triOut * 3u + 0u] = v0; (*outTris)[triOut * 3u + 1u] = v1; (*outTris)[triOut * 3u + 2u] = v2;
    triOut = triOut + 1u;
  }
  return triOut;
}
`;
}
