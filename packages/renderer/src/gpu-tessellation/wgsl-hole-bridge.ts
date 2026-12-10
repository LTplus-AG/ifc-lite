/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared WGSL Eberly `locallyInside` hole-to-outer bridge helpers used by
 * arbitrary extrusions, partial revolved solids, and open surface-curve sweeps.
 */

export function buildWgslHoleBridge(maxPoly: number, maxHoles: number, storagePts: boolean): string {
  const ptsParam = storagePts ? `ptBase: u32,` : `pts: ptr<function, array<vec2<f32>, ${maxPoly}>>,`;
  const ptsArg = storagePts ? `ptBase` : `pts`;
  const readPt = (idxExpr: string) => storagePts ? `contourPts[ptBase + ${idxExpr}]` : `(*pts)[${idxExpr}]`;
  return /* wgsl */ `
fn inCone(prev: vec2<f32>, curr: vec2<f32>, next: vec2<f32>, tgt: vec2<f32>) -> bool {
  let turn = cross2d(prev, curr, next);
  if (turn >= 0.0) {
    return cross2d(prev, curr, tgt) >= -1e-7 && cross2d(curr, next, tgt) >= -1e-7;
  }
  return !(cross2d(curr, next, tgt) <= 1e-7 && cross2d(prev, curr, tgt) <= 1e-7);
}

fn findBridgeIndex(
  ${ptsParam}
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
    let a = ${readPt('(*ring)[i]')};
    let b = ${readPt('(*ring)[j]')};
    let pPrev = ${readPt('(*ring)[ip]')};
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
  let pa = ${readPt('(*ring)[bestEdgeIdx]')};
  let pb = ${readPt('(*ring)[eNext]')};
  let pIdx = select(eNext, bestEdgeIdx, pa.x >= pb.x);
  let pPt = ${readPt('(*ring)[pIdx]')};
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
    let rPt = ${readPt('(*ring)[k]')};
    let rPrev = ${readPt('(*ring)[kp]')};
    let rNext = ${readPt('(*ring)[kn]')};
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

fn bridgeHolesIntoRing(
  ${ptsParam}
  ring: ptr<function, array<u32, ${maxPoly}>>,
  ringLenPtr: ptr<function, u32>,
  hStarts: ptr<function, array<u32, ${maxHoles}>>,
  hCounts: ptr<function, array<u32, ${maxHoles}>>,
  hc: u32,
) -> bool {
  if (hc == 0u) { return true; }
  var hMaxX: array<f32, ${maxHoles}>;
  var hMaxV: array<u32, ${maxHoles}>;
  var hOrder: array<u32, ${maxHoles}>;
  for (var h: u32 = 0u; h < hc; h = h + 1u) {
    let hs = (*hStarts)[h]; let cnt = (*hCounts)[h];
    var mx: f32 = -1e30; var mv: u32 = 0u;
    for (var i: u32 = 0u; i < cnt; i = i + 1u) {
      let px = ${readPt('hs + i')}.x;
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
  var ringLen = *ringLenPtr;
  for (var hi: u32 = 0u; hi < hc; hi = hi + 1u) {
    let h = hOrder[hi];
    let hStart = (*hStarts)[h]; let hCnt = (*hCounts)[h]; let mv = hMaxV[h];
    let mPt = ${readPt('hStart + mv')};
    if (ringLen + hCnt + 2u > ${maxPoly}u) { return false; }
    let bIdx = findBridgeIndex(${ptsArg}, ring, ringLen, mPt);
    if (bIdx == 0xffffffffu) { return false; }
    let shift = hCnt + 2u;
    for (var s: u32 = ringLen; s > bIdx; s = s - 1u) { (*ring)[s - 1u + shift] = (*ring)[s - 1u]; }
    var w = bIdx + 1u;
    for (var k: u32 = 0u; k < hCnt; k = k + 1u) { (*ring)[w] = hStart + ((mv + k) % hCnt); w = w + 1u; }
    (*ring)[w] = hStart + mv; w = w + 1u;
    (*ring)[w] = (*ring)[bIdx];
    ringLen = ringLen + shift;
  }
  *ringLenPtr = ringLen;
  return true;
}
`;
}
