/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute shader tessellating complex IFC parametric profile kinds
 * (`RectangleHollow`, `RoundedRectangle`, `IShape`, `AsymmetricIShape`,
 * `LShape`, `UShape`, `TShape`, `CShape`, `ZShape`) using a compact 64-vertex
 * register-friendly working buffer and streaming cap ear-clipping (zero `capTris`).
 */

import {
  GPU_TESS_WORKGROUP,
  MAX_PARAM_POLY_VERTS,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS,
} from './types.js';
import { buildWgslExtrudeCapEarClip, wgslCommonPrelude } from './wgsl-common.js';
import { wgslProfileHelpers } from './wgsl-profiles.js';

export const extrusionParametricWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform {
  count: u32,
  wx: u32,
  baseIdx: u32,
  _p1: u32,
}

@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(3) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(4) var<storage, read_write> fallbackFlags: array<u32>;

const STRIDE: u32 = ${PARAMETRIC_EXTRUSION_STRIDE_WORDS}u;

${buildWgslExtrudeCapEarClip(MAX_PARAM_POLY_VERTS)}
${wgslProfileHelpers}

fn roundSegs(raw: f32) -> u32 {
  let r = select(6.0, raw, raw >= 0.5);
  return u32(min(max(floor(r + 0.5), 1.0), f32(MAX_PARAM_POLY)));
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let localIdx = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (localIdx >= U.count) { return; }
  let idx = U.baseIdx + localIdx;

  let b = idx * STRIDE;
  let kind = descs[b + 0u];
  let entityId = descs[b + 1u];
  let vStart = descs[b + 2u];
  let iStart = descs[b + 3u];
  let vBudget = descs[b + 4u];
  let iBudget = descs[b + 5u];
  let depth = bitcast<f32>(descs[b + 6u]);
  let flags = descs[b + 7u];
  let p0 = bitcast<f32>(descs[b + 8u]);
  let p1 = bitcast<f32>(descs[b + 9u]);
  let p2 = bitcast<f32>(descs[b + 10u]);
  let p3 = bitcast<f32>(descs[b + 11u]);
  let p4 = bitcast<f32>(descs[b + 12u]);
  let p5 = bitcast<f32>(descs[b + 13u]);
  let p6 = bitcast<f32>(descs[b + 14u]);
  let p7 = bitcast<f32>(descs[b + 15u]);

  let m = loadAffine(b + 16u);
  let flip = affineDet(m) < 0.0;
  let nBot = transformNorm(m, vec3<f32>(0.0, 0.0, -1.0));
  let nTop = transformNorm(m, vec3<f32>(0.0, 0.0, 1.0));

  var vCur = vStart;
  var iCur = iStart;
  var pts: array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>;
  var innerPts: array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>;
  var n: u32 = 0u;
  var nInner: u32 = 0u;
  var isConvex = false;
  var overflow = false;
  let smoothRadial = (flags & 1u) != 0u;

  if (kind == 1u) {
    let hx = p0 * 0.5; let hy = p1 * 0.5;
    let ihx = hx - p2; let ihy = hy - p2;
    let segs = roundSegs(p5);
    let rOut = min(max(p4, 0.0), min(hx, hy));
    let rIn = min(max(p3, 0.0), min(ihx, ihy));
    if (ihx <= 1e-12 || ihy <= 1e-12) {
      overflow = true;
    } else if (rOut <= 1e-9 && rIn <= 1e-9) {
      pts[0u] = vec2<f32>(-hx, -hy); pts[1u] = vec2<f32>(hx, -hy);
      pts[2u] = vec2<f32>(hx, hy);   pts[3u] = vec2<f32>(-hx, hy);
      innerPts[0u] = vec2<f32>(-ihx, -ihy); innerPts[1u] = vec2<f32>(ihx, -ihy);
      innerPts[2u] = vec2<f32>(ihx, ihy);   innerPts[3u] = vec2<f32>(-ihx, ihy);
      n = 4u; nInner = 4u;
    } else if (4u * (segs + 1u) > MAX_PARAM_POLY) {
      overflow = true;
    } else {
      var k: u32 = 0u;
      for (var c: u32 = 0u; c < 4u; c = c + 1u) {
        let a0 = -HALF_PI + f32(c) * HALF_PI;
        let sx = select(-1.0, 1.0, c == 0u || c == 1u);
        let sy = select(-1.0, 1.0, c == 1u || c == 2u);
        let ocx = sx * (hx - rOut); let ocy = sy * (hy - rOut);
        let icx = sx * (ihx - rIn); let icy = sy * (ihy - rIn);
        for (var s: u32 = 0u; s <= segs; s = s + 1u) {
          let a = a0 + HALF_PI * (f32(s) / f32(segs));
          pts[k] = vec2<f32>(ocx + rOut * cos(a), ocy + rOut * sin(a));
          innerPts[k] = vec2<f32>(icx + rIn * cos(a), icy + rIn * sin(a));
          k = k + 1u;
        }
      }
      n = k; nInner = k;
    }
  } else if (kind == 2u) {
    n = buildRoundedRect(&pts, p0 * 0.5, p1 * 0.5, p2, roundSegs(p3), &overflow);
    isConvex = true;
  } else if (kind == 6u) {
    let hw = p0 * 0.5; let hd = p1 * 0.5; let hweb = p2 * 0.5;
    let fb = -hd + p3; let ft = hd - p3;
    var sharp: array<vec2<f32>, 12> = array<vec2<f32>, 12>(
      vec2<f32>(-hw, -hd), vec2<f32>(hw, -hd), vec2<f32>(hw, fb), vec2<f32>(hweb, fb),
      vec2<f32>(hweb, ft), vec2<f32>(hw, ft),  vec2<f32>(hw, hd), vec2<f32>(-hw, hd),
      vec2<f32>(-hw, ft),  vec2<f32>(-hweb, ft), vec2<f32>(-hweb, fb), vec2<f32>(-hw, fb),
    );
    let segs = roundSegs(p5);
    for (var i: u32 = 0u; i < 12u; i = i + 1u) {
      let r = select(0.0, p4, i == 3u || i == 4u || i == 9u || i == 10u);
      roundCorner(&pts, &n, sharp[(i + 11u) % 12u], sharp[i], sharp[(i + 1u) % 12u], r, segs, &overflow);
    }
    if (n > 1u && abs(pts[0u].x - pts[n - 1u].x) <= SEAM_TOL && abs(pts[0u].y - pts[n - 1u].y) <= SEAM_TOL) { n = n - 1u; }
  } else if (kind == 7u) {
    let hb = p0 * 0.5; let hd = p1 * 0.5; let hweb = p2 * 0.5; let ht = p4 * 0.5;
    let fb = -hd + p3; let ft = hd - p5;
    pts[0u] = vec2<f32>(-hb, -hd); pts[1u] = vec2<f32>(hb, -hd); pts[2u] = vec2<f32>(hb, fb);
    pts[3u] = vec2<f32>(hweb, fb); pts[4u] = vec2<f32>(hweb, ft); pts[5u] = vec2<f32>(ht, ft);
    pts[6u] = vec2<f32>(ht, hd);   pts[7u] = vec2<f32>(-ht, hd); pts[8u] = vec2<f32>(-ht, ft);
    pts[9u] = vec2<f32>(-hweb, ft); pts[10u] = vec2<f32>(-hweb, fb); pts[11u] = vec2<f32>(-hb, fb);
    n = 12u;
  } else if (kind == 8u) {
    let d = p0; let w = p1; let t = p2; let rf = p3; let re = p4; let segs = roundSegs(p5);
    pushDedup(&pts, &n, vec2<f32>(0.0, 0.0), &overflow);
    pushDedup(&pts, &n, vec2<f32>(w, 0.0), &overflow);
    if (re > 1e-9) { pushArc(&pts, &n, w - re, t - re, re, 0.0, HALF_PI, segs, &overflow); } else { pushDedup(&pts, &n, vec2<f32>(w, t), &overflow); }
    if (rf > 1e-9) { pushArc(&pts, &n, t + rf, t + rf, rf, 1.5 * PI, PI, segs, &overflow); } else { pushDedup(&pts, &n, vec2<f32>(t, t), &overflow); }
    if (re > 1e-9) { pushArc(&pts, &n, t - re, d - re, re, 0.0, HALF_PI, segs, &overflow); } else { pushDedup(&pts, &n, vec2<f32>(t, d), &overflow); }
    pushDedup(&pts, &n, vec2<f32>(0.0, d), &overflow);
    if (centerAndEnsureCcw(&pts, n) <= 1e-12) { overflow = true; }
  } else if (kind == 9u) {
    let hd = p0 * 0.5; let fw = p1; let wt = p2; let ft = p3; let rf = p4; let re = p5; let segs = roundSegs(p6);
    var sharp: array<vec2<f32>, 8> = array<vec2<f32>, 8>(
      vec2<f32>(0.0, -hd), vec2<f32>(fw, -hd), vec2<f32>(fw, -hd + ft), vec2<f32>(wt, -hd + ft),
      vec2<f32>(wt, hd - ft), vec2<f32>(fw, hd - ft), vec2<f32>(fw, hd), vec2<f32>(0.0, hd),
    );
    for (var i: u32 = 0u; i < 8u; i = i + 1u) {
      let r = select(select(0.0, rf, i == 3u || i == 4u), re, i == 2u || i == 5u);
      roundCorner(&pts, &n, sharp[(i + 7u) % 8u], sharp[i], sharp[(i + 1u) % 8u], r, segs, &overflow);
    }
    if (n > 1u && abs(pts[0u].x - pts[n - 1u].x) <= SEAM_TOL && abs(pts[0u].y - pts[n - 1u].y) <= SEAM_TOL) { n = n - 1u; }
    if (centerAndEnsureCcw(&pts, n) <= 1e-12) { overflow = true; }
  } else if (kind == 10u) {
    let d = p0; let hf = p1 * 0.5; let hw = p2 * 0.5; let ftf = d - p3; let segs = roundSegs(p7);
    var sharp: array<vec2<f32>, 8> = array<vec2<f32>, 8>(
      vec2<f32>(-hw, 0.0), vec2<f32>(-hw, ftf), vec2<f32>(-hf, ftf), vec2<f32>(-hf, d),
      vec2<f32>(hf, d),    vec2<f32>(hf, ftf),  vec2<f32>(hw, ftf),  vec2<f32>(hw, 0.0),
    );
    for (var i: u32 = 0u; i < 8u; i = i + 1u) {
      var r = 0.0;
      if (i == 0u || i == 7u) { r = p6; }
      else if (i == 1u || i == 6u) { r = p4; }
      else if (i == 2u || i == 5u) { r = p5; }
      roundCorner(&pts, &n, sharp[(i + 7u) % 8u], sharp[i], sharp[(i + 1u) % 8u], r, segs, &overflow);
    }
    if (n > 1u && abs(pts[0u].x - pts[n - 1u].x) <= SEAM_TOL && abs(pts[0u].y - pts[n - 1u].y) <= SEAM_TOL) { n = n - 1u; }
    if (centerAndEnsureCcw(&pts, n) <= 1e-12) { overflow = true; }
  } else if (kind == 11u) {
    let hd = p0 * 0.5; let w = p1; let t = p2; let g = p3;
    pts[0u] = vec2<f32>(0.0, -hd);       pts[1u] = vec2<f32>(w, -hd);         pts[2u] = vec2<f32>(w, -hd + g);
    pts[3u] = vec2<f32>(w - t, -hd + g); pts[4u] = vec2<f32>(w - t, -hd + t); pts[5u] = vec2<f32>(t, -hd + t);
    pts[6u] = vec2<f32>(t, hd - t);      pts[7u] = vec2<f32>(w - t, hd - t);  pts[8u] = vec2<f32>(w - t, hd - g);
    pts[9u] = vec2<f32>(w, hd - g);      pts[10u] = vec2<f32>(w, hd);         pts[11u] = vec2<f32>(0.0, hd);
    n = 12u;
    if (centerAndEnsureCcw(&pts, n) <= 1e-12) { overflow = true; }
  } else if (kind == 12u) {
    let hd = p0 * 0.5; let fw = p1; let hw = p2 * 0.5; let ft = p3;
    pts[0u] = vec2<f32>(-hw - fw, -hd);      pts[1u] = vec2<f32>(hw, -hd);
    pts[2u] = vec2<f32>(hw, hd - ft);        pts[3u] = vec2<f32>(hw + fw, hd - ft);
    pts[4u] = vec2<f32>(hw + fw, hd);        pts[5u] = vec2<f32>(-hw, hd);
    pts[6u] = vec2<f32>(-hw, -hd + ft);      pts[7u] = vec2<f32>(-hw - fw, -hd + ft);
    n = 8u;
    if (centerAndEnsureCcw(&pts, n) <= 1e-12) { overflow = true; }
  } else {
    overflow = true;
  }

  let budgetOk = select(
    n >= 3u && 6u * n <= vBudget && (2u * (n - 2u) + 2u * n) * 3u <= iBudget,
    n >= 3u && nInner == n && 12u * n <= vBudget && 24u * n <= iBudget,
    nInner > 0u,
  );

  if (overflow || !budgetOk) {
    fallbackFlags[idx] = 1u;
  } else if (nInner > 0u) {
    let botOutBase = vCur;
    for (var i: u32 = 0u; i < n; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(pts[i].x, pts[i].y, 0.0)), nBot, entityId); vCur = vCur + 1u; }
    let botInBase = vCur;
    for (var i: u32 = 0u; i < nInner; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(innerPts[i].x, innerPts[i].y, 0.0)), nBot, entityId); vCur = vCur + 1u; }
    let topOutBase = vCur;
    for (var i: u32 = 0u; i < n; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(pts[i].x, pts[i].y, depth)), nTop, entityId); vCur = vCur + 1u; }
    let topInBase = vCur;
    for (var i: u32 = 0u; i < nInner; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(innerPts[i].x, innerPts[i].y, depth)), nTop, entityId); vCur = vCur + 1u; }
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let j = select(i + 1u, 0u, i + 1u == n);
      writeTri(iCur, botOutBase + i, botInBase + i, botOutBase + j, flip); iCur = iCur + 3u;
      writeTri(iCur, botOutBase + j, botInBase + i, botInBase + j, flip);  iCur = iCur + 3u;
      writeTri(iCur, topOutBase + i, topOutBase + j, topInBase + i, flip); iCur = iCur + 3u;
      writeTri(iCur, topOutBase + j, topInBase + j, topInBase + i, flip);  iCur = iCur + 3u;
    }
    emitSideRing(&pts, n, botOutBase, topOutBase, m, flip, entityId, smoothRadial, false, &vCur, &iCur);
    emitSideRing(&innerPts, nInner, botInBase, topInBase, m, flip, entityId, smoothRadial, true, &vCur, &iCur);
  } else {
    let botBase = vCur;
    for (var i: u32 = 0u; i < n; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(pts[i].x, pts[i].y, 0.0)), nBot, entityId); vCur = vCur + 1u; }
    let topBase = vCur;
    for (var i: u32 = 0u; i < n; i = i + 1u) { writeVertex(vCur, transformPos(m, vec3<f32>(pts[i].x, pts[i].y, depth)), nTop, entityId); vCur = vCur + 1u; }
    var capOk = true;
    if (isConvex) {
      for (var i: u32 = 1u; i + 1u < n; i = i + 1u) {
        writeTri(iCur, botBase, botBase + i + 1u, botBase + i, flip); iCur = iCur + 3u;
        writeTri(iCur, topBase, topBase + i, topBase + i + 1u, flip); iCur = iCur + 3u;
      }
    } else {
      var ring: array<u32, ${MAX_PARAM_POLY_VERTS}>;
      for (var i: u32 = 0u; i < n; i = i + 1u) { ring[i] = i; }
      let triCnt = earClipEmitCaps(&pts, &ring, n, botBase, topBase, flip, &iCur);
      if (triCnt + 2u != n) { capOk = false; fallbackFlags[idx] = 1u; iCur = iStart; }
    }
    if (capOk) {
      emitSideRing(&pts, n, botBase, topBase, m, flip, entityId, smoothRadial, false, &vCur, &iCur);
    }
  }

  if (!extrusionTrianglesFaceForward(iStart, iCur)) {
    fallbackFlags[idx] = 1u;
    iCur = iStart;
  }
  let iEnd = iStart + iBudget;
  while (iCur + 3u <= iEnd) { writeTri(iCur, vStart, vStart, vStart, false); iCur = iCur + 3u; }
  let vEnd = vStart + vBudget;
  let zeroP = transformPos(m, vec3<f32>(0.0));
  while (vCur < vEnd) { writeVertex(vCur, zeroP, nTop, entityId); vCur = vCur + 1u; }
}
`;
