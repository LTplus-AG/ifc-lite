/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared WGSL 2D profile outline builders and side-wall emitters for complex parametric extrusions. */

import { MAX_PARAM_POLY_VERTS } from './types.js';

export const wgslProfileHelpers = /* wgsl */ `
const SEAM_TOL: f32 = 1e-6;
const MAX_PARAM_POLY: u32 = ${MAX_PARAM_POLY_VERTS}u;

fn pushDedup(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>, n: ptr<function, u32>, pt: vec2<f32>, overflow: ptr<function, bool>) {
  let cnt = *n;
  if (cnt > 0u) {
    let prev = (*pts)[cnt - 1u];
    if (abs(prev.x - pt.x) <= SEAM_TOL && abs(prev.y - pt.y) <= SEAM_TOL) { return; }
  }
  if (cnt >= MAX_PARAM_POLY) { *overflow = true; return; }
  (*pts)[cnt] = pt;
  *n = cnt + 1u;
}

fn pushArc(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>, n: ptr<function, u32>,
           cx: f32, cy: f32, r: f32, a0: f32, a1: f32, segs: u32, overflow: ptr<function, bool>) {
  let s = max(segs, 1u);
  for (var i: u32 = 0u; i <= s; i = i + 1u) {
    let t = f32(i) / f32(s);
    let a = a0 + (a1 - a0) * t;
    pushDedup(pts, n, vec2<f32>(cx + r * cos(a), cy + r * sin(a)), overflow);
  }
}

// Metal can return zero for atan2(±radius, 0) on a fillet tangent.
// Use the exact angle on the vertical axis so the arc follows the intended quadrant.
fn atan2Axis(y: f32, x: f32) -> f32 {
  if (x == 0.0 && y != 0.0) { return select(-HALF_PI, HALF_PI, y >= 0.0); }
  return atan2(y, x);
}

fn roundCorner(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>, n: ptr<function, u32>,
               prev: vec2<f32>, corner: vec2<f32>, next: vec2<f32>, r: f32, segs: u32, overflow: ptr<function, bool>) {
  if (r <= 1e-9) { pushDedup(pts, n, corner, overflow); return; }
  let ein = corner - prev;
  let eout = next - corner;
  let einN = length(ein);
  let eoutN = length(eout);
  if (einN <= 1e-12 || eoutN <= 1e-12 || einN < r || eoutN < r || abs(ein.x * eout.y - ein.y * eout.x) <= 1e-12 * einN * eoutN) {
    pushDedup(pts, n, corner, overflow); return;
  }
  let uin = ein / einN;
  let uout = eout / eoutN;
  let tIn = corner - uin * r;
  let tOut = corner + uout * r;
  let ctr = corner - uin * r + uout * r;
  let a0 = atan2Axis(tIn.y - ctr.y, tIn.x - ctr.x);
  var a1 = atan2Axis(tOut.y - ctr.y, tOut.x - ctr.x);
  if (a1 - a0 > PI) { a1 = a1 - TAU; }
  if (a0 - a1 > PI) { a1 = a1 + TAU; }
  pushArc(pts, n, ctr.x, ctr.y, r, a0, a1, segs, overflow);
}

fn buildRoundedRect(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>,
                    hx: f32, hy: f32, radius: f32, segs: u32, overflow: ptr<function, bool>) -> u32 {
  var n: u32 = 0u;
  if (radius <= 1e-9) {
    (*pts)[0u] = vec2<f32>(-hx, -hy);
    (*pts)[1u] = vec2<f32>(hx, -hy);
    (*pts)[2u] = vec2<f32>(hx, hy);
    (*pts)[3u] = vec2<f32>(-hx, hy);
    return 4u;
  }
  let r = min(radius, min(hx, hy));
  pushArc(pts, &n, hx - r, -hy + r, r, -HALF_PI, 0.0, segs, overflow);
  pushArc(pts, &n, hx - r, hy - r, r, 0.0, HALF_PI, segs, overflow);
  pushArc(pts, &n, -hx + r, hy - r, r, HALF_PI, PI, segs, overflow);
  pushArc(pts, &n, -hx + r, -hy + r, r, PI, PI + HALF_PI, segs, overflow);
  if (n >= 2u && abs((*pts)[0u].x - (*pts)[n - 1u].x) <= SEAM_TOL && abs((*pts)[0u].y - (*pts)[n - 1u].y) <= SEAM_TOL) {
    n = n - 1u;
  }
  return n;
}

fn centerAndEnsureCcw(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>, n: u32) -> f32 {
  if (n < 3u) { return 0.0; }
  var mn = (*pts)[0u];
  var mx = mn;
  for (var i: u32 = 1u; i < n; i = i + 1u) {
    mn = min(mn, (*pts)[i]);
    mx = max(mx, (*pts)[i]);
  }
  let ctr = (mn + mx) * 0.5;
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    (*pts)[i] = (*pts)[i] - ctr;
  }
  var area2: f32 = 0.0;
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    let j = select(i + 1u, 0u, i + 1u == n);
    area2 = area2 + ((*pts)[i].x * (*pts)[j].y - (*pts)[j].x * (*pts)[i].y);
  }
  if (area2 < 0.0) {
    for (var i: u32 = 0u; i < n / 2u; i = i + 1u) {
      let tmp = (*pts)[i];
      (*pts)[i] = (*pts)[n - 1u - i];
      (*pts)[n - 1u - i] = tmp;
    }
    area2 = -area2;
  }
  return area2;
}

fn emitSideRing(pts: ptr<function, array<vec2<f32>, ${MAX_PARAM_POLY_VERTS}>>, n: u32,
                bot: u32, top: u32, m: Affine3x4, flip: bool, entityId: u32,
                smoothRadial: bool, isHole: bool,
                vCur: ptr<function, u32>, iCur: ptr<function, u32>) {
  let signOut = select(1.0, -1.0, isHole);
  var cx: f32 = 0.0;
  var cy: f32 = 0.0;
  if (smoothRadial && n > 0u) {
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      cx = cx + (*pts)[i].x;
      cy = cy + (*pts)[i].y;
    }
    cx = cx / f32(n);
    cy = cy / f32(n);
  }
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    let j = select(i + 1u, 0u, i + 1u == n);
    let p0 = (*pts)[i];
    let p1 = (*pts)[j];
    let e = p1 - p0;
    let elen = length(e);
    var n0Loc = vec3<f32>(0.0, 0.0, 1.0);
    var n1Loc = n0Loc;
    if (smoothRadial) {
      let r0 = vec2<f32>(p0.x - cx, p0.y - cy);
      let r1 = vec2<f32>(p1.x - cx, p1.y - cy);
      let l0 = length(r0);
      let l1 = length(r1);
      n0Loc = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(r0.x / l0 * signOut, r0.y / l0 * signOut, 0.0), l0 > 1e-12);
      n1Loc = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(r1.x / l1 * signOut, r1.y / l1 * signOut, 0.0), l1 > 1e-12);
    } else if (elen > 1e-10) {
      n0Loc = vec3<f32>(e.y / elen * signOut, -e.x / elen * signOut, 0.0);
      n1Loc = n0Loc;
    }
    let n0 = transformNorm(m, n0Loc);
    let n1 = transformNorm(m, n1Loc);
    let vBase = *vCur;
    writeExtrusionSideFromCaps(vBase, bot, top, i, j, n0, n1, entityId);
    *vCur = vBase + 4u;
    let wFlip = flip != isHole;
    let iBase = *iCur;
    if (elen > 1e-10) {
      writeTri(iBase + 0u, vBase + 0u, vBase + 1u, vBase + 2u, wFlip);
      writeTri(iBase + 3u, vBase + 0u, vBase + 2u, vBase + 3u, wFlip);
    } else {
      writeTri(iBase + 0u, vBase, vBase, vBase, false);
      writeTri(iBase + 3u, vBase, vBase, vBase, false);
    }
    *iCur = iBase + 6u;
  }
}
`;
