/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute shaders for `IfcSweptDiskSolid` / `IfcSweptDiskSolidPolygonal`.
 *
 * Two-stage GPU pipeline:
 * 1. `buildFrames` (1 thread per sweep): computes Bishop rotation-minimising
 *    frames (RMF) along the 3D directrix when `hasPrecomputedFrames == 0`.
 * 2. `tessellateTube` (1 thread per ring vertex across ALL sweeps): evaluates
 *    ring position `P + U*(r*cos) + V*(r*sin)`, exact area-weighted smooth normal
 *    from adjacent quad/cap triangles (zero atomics), transforms by 3x4 affine +
 *    cofactor normal matrix, and emits strip + disc/annular cap indices directly
 *    into the renderer's 28-byte vertex buffer + u32 index buffer.
 */

import { GPU_TESS_WORKGROUP, SWEPT_DISK_STRIDE_WORDS } from './types.js';
import { wgslCommonPrelude } from './wgsl-common.js';

export const sweptDiskWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform {
  sweepCount: u32,
  totalRingWork: u32,
  wxFrames: u32,
  wxRing: u32,
}

// 48 bytes per station: pos (vec4), uAxis (vec4), vAxis (vec4).
struct StationFrame {
  pos: vec4<f32>,
  u: vec4<f32>,
  v: vec4<f32>,
}

@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read_write> stations: array<StationFrame>;
@group(0) @binding(3) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(4) var<storage, read_write> outIndices: array<u32>;

const STRIDE: u32 = ${SWEPT_DISK_STRIDE_WORDS}u;

fn safeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l = length(v);
  return select(fallback, v / l, l > 1e-12);
}

// Pass 1: compute Bishop RMF frames in-place for sweeps without precomputed miter axes.
@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn buildFrames(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let sIdx = (wg.y * U.wxFrames + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (sIdx >= U.sweepCount) { return; }
  let b = sIdx * STRIDE;
  let flags = descs[b + 8u];
  if ((flags & 2u) != 0u) { return; }

  let closed = (flags & 1u) != 0u;
  let stOff = descs[b + 1u];
  let n = descs[b + 2u];
  if (n < 2u || (closed && n < 3u)) { return; }

  let tOut0 = safeNorm(stations[stOff + 1u].pos.xyz - stations[stOff].pos.xyz, vec3<f32>(0.0, 0.0, 1.0));
  var prevT = tOut0;
  if (closed) {
    let tIn0 = safeNorm(stations[stOff].pos.xyz - stations[stOff + n - 1u].pos.xyz, tOut0);
    prevT = safeNorm(tIn0 + tOut0, tOut0);
  }
  let refV = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(prevT.z) >= 0.9);
  var curU = safeNorm(cross(prevT, refV), vec3<f32>(1.0, 0.0, 0.0));
  var curV = cross(prevT, curU);
  stations[stOff].u = vec4<f32>(curU, 0.0);
  stations[stOff].v = vec4<f32>(curV, 0.0);

  for (var i: u32 = 1u; i < n; i = i + 1u) {
    var t: vec3<f32>;
    if (i + 1u < n || closed) {
      let iNext = select(i + 1u, 0u, i + 1u == n);
      let t0 = safeNorm(stations[stOff + i].pos.xyz - stations[stOff + i - 1u].pos.xyz, prevT);
      let t1 = safeNorm(stations[stOff + iNext].pos.xyz - stations[stOff + i].pos.xyz, prevT);
      t = safeNorm(t0 + t1, t0);
    } else {
      t = safeNorm(stations[stOff + i].pos.xyz - stations[stOff + i - 1u].pos.xyz, prevT);
    }
    let axis = cross(prevT, t);
    let axLen = length(axis);
    if (axLen > 1e-6) {
      let k = axis / axLen;
      let cosA = clamp(dot(prevT, t), -1.0, 1.0);
      let sinA = sqrt(max(0.0, 1.0 - cosA * cosA));
      curU = curU * cosA + cross(k, curU) * sinA + k * dot(k, curU) * (1.0 - cosA);
    }
    curU = safeNorm(curU - t * dot(curU, t), curU);
    curV = cross(t, curU);
    stations[stOff + i].u = vec4<f32>(curU, 0.0);
    stations[stOff + i].v = vec4<f32>(curV, 0.0);
    prevT = t;
  }
}

fn ringPoint(stOff: u32, stIdx: u32, seg: u32, j: u32, r: f32) -> vec3<f32> {
  let sf = stations[stOff + stIdx];
  let a = TAU * f32(j) / f32(seg);
  return sf.pos.xyz + sf.u.xyz * (r * cos(a)) + sf.v.xyz * (r * sin(a));
}

fn findSweepForWork(workIdx: u32) -> u32 {
  var lo: u32 = 0u;
  var hi: u32 = U.sweepCount;
  while (lo + 1u < hi) {
    let mid = (lo + hi) >> 1u;
    let midOff = descs[mid * STRIDE + 9u];
    if (midOff <= workIdx) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

// Pass 2: 1 thread per (station, segment) vertex across all sweeps.
@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn tessellateTube(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let gid = (wg.y * U.wxRing + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (gid >= U.totalRingWork || U.sweepCount == 0u) { return; }

  let sIdx = findSweepForWork(gid);
  let b = sIdx * STRIDE;
  let entityId = descs[b + 0u];
  let stOff = descs[b + 1u];
  let n = descs[b + 2u];
  let seg = descs[b + 3u];
  let vStart = descs[b + 4u];
  let iStart = descs[b + 5u];
  let radius = bitcast<f32>(descs[b + 6u]);
  let innerRadius = bitcast<f32>(descs[b + 7u]);
  let flags = descs[b + 8u];
  let workOff = descs[b + 9u];
  let closed = (flags & 1u) != 0u;
  let hollow = (flags & 4u) != 0u;
  let walls = select(1u, 2u, hollow);
  if (n < 2u || (closed && n < 3u) || seg < 3u || gid < workOff || (hollow && innerRadius <= 0.0)) { return; }

  let local = gid - workOff;
  let wallVerts = n * seg;
  let wallIdx = local / wallVerts;
  let rem = local - wallIdx * wallVerts;
  let st = rem / seg;
  let j = rem - st * seg;
  if (wallIdx >= walls || st >= n || j >= seg) { return; }

  let m = loadAffine(b + 12u);
  let flip = affineDet(m) < 0.0;
  let r = select(radius, innerRadius, wallIdx == 1u);
  let outward = (wallIdx == 0u);
  let jPrev = select(j - 1u, seg - 1u, j == 0u);
  let jNext = select(j + 1u, 0u, j + 1u == seg);

  let pC = ringPoint(stOff, st, seg, j, r);
  let pL = ringPoint(stOff, st, seg, jPrev, r);
  let pR = ringPoint(stOff, st, seg, jNext, r);

  var nAccum = vec3<f32>(0.0);
  let hasPrev = closed || (st > 0u);
  let hasNext = closed || (st + 1u < n);
  let stPrev = select(st - 1u, n - 1u, st == 0u);
  let stNext = select(st + 1u, 0u, st + 1u == n);

  if (hasPrev) {
    let pP = ringPoint(stOff, stPrev, seg, j, r);
    let pPL = ringPoint(stOff, stPrev, seg, jPrev, r);
    let t1 = cross(pC - pPL, pL - pPL);
    let t2 = cross(pP - pPL, pC - pPL);
    let t3 = cross(pR - pP, pC - pP);
    let sgn = select(-1.0, 1.0, outward);
    nAccum = nAccum + (t1 + t2 + t3) * sgn;
  }
  if (hasNext) {
    let pN = ringPoint(stOff, stNext, seg, j, r);
    let pNR = ringPoint(stOff, stNext, seg, jNext, r);
    let t4 = cross(pC - pL, pN - pL);
    let t5 = cross(pNR - pC, pN - pC);
    let t6 = cross(pR - pC, pNR - pC);
    let sgn = select(-1.0, 1.0, outward);
    nAccum = nAccum + (t4 + t5 + t6) * sgn;
  }

  if (!closed && (st == 0u || st + 1u == n)) {
    let atStart = (st == 0u);
    if (!hollow) {
      let ctr = stations[stOff + st].pos.xyz;
      if (atStart) {
        nAccum = nAccum + cross(pR - ctr, pC - ctr) + cross(pC - ctr, pL - ctr);
      } else {
        nAccum = nAccum + cross(pC - ctr, pR - ctr) + cross(pL - ctr, pC - ctr);
      }
    } else {
      let rOther = select(innerRadius, radius, wallIdx == 1u);
      let qC = ringPoint(stOff, st, seg, j, rOther);
      let qL = ringPoint(stOff, st, seg, jPrev, rOther);
      let qR = ringPoint(stOff, st, seg, jNext, rOther);
      let capSgn = select(-1.0, 1.0, atStart);
      if (outward) {
        let capN = cross(qC - pC, qR - pC) + cross(qR - pC, pR - pC) + cross(qC - pL, pC - pL);
        nAccum = nAccum + capN * capSgn;
      } else {
        let capN = cross(pC - qC, pR - qC) + cross(pL - qL, pC - qL) + cross(pC - qL, qC - qL);
        nAccum = nAccum + capN * capSgn;
      }
    }
  }

  let nLocal = safeNorm(nAccum, vec3<f32>(0.0, 0.0, 1.0));
  let vIdx = vStart + wallIdx * wallVerts + st * seg + j;
  writeVertex(vIdx, transformPos(m, pC), transformNorm(m, nLocal), entityId);

  let strips = select(n - 1u, n, closed);
  let stripTrisPerWall = strips * seg * 6u;
  if (st < strips) {
    let a = vStart + wallIdx * wallVerts + st * seg;
    let bRing = vStart + wallIdx * wallVerts + ((st + 1u) % n) * seg;
    let iOff = iStart + wallIdx * stripTrisPerWall + (st * seg + j) * 6u;
    let wFlip = flip != (!outward);
    writeTri(iOff + 0u, a + j, bRing + jNext, bRing + j, wFlip);
    writeTri(iOff + 3u, a + j, a + jNext, bRing + jNext, wFlip);
  }

  if (!closed && wallIdx == 0u) {
    let capBaseI = iStart + walls * stripTrisPerWall;
    if (!hollow) {
      let c0 = vStart + n * seg;
      let c1 = c0 + 1u;
      if (st == 0u) {
        if (j == 0u) {
          let p0 = stations[stOff].pos.xyz;
          let p1 = stations[stOff + 1u].pos.xyz;
          let nCap = safeNorm(p0 - p1, vec3<f32>(0.0, 0.0, -1.0));
          writeVertex(c0, transformPos(m, p0), transformNorm(m, nCap), entityId);
        }
        writeTri(capBaseI + j * 3u, c0, vStart + jNext, vStart + j, flip);
      } else if (st + 1u == n) {
        if (j == 0u) {
          let p0 = stations[stOff + n - 2u].pos.xyz;
          let p1 = stations[stOff + n - 1u].pos.xyz;
          let nCap = safeNorm(p1 - p0, vec3<f32>(0.0, 0.0, 1.0));
          writeVertex(c1, transformPos(m, p1), transformNorm(m, nCap), entityId);
        }
        let o1 = vStart + (n - 1u) * seg;
        writeTri(capBaseI + seg * 3u + j * 3u, c1, o1 + j, o1 + jNext, flip);
      }
    } else {
      if (st == 0u) {
        let o0 = vStart;
        let b0 = vStart + wallVerts;
        let iOff = capBaseI + j * 6u;
        writeTri(iOff + 0u, o0 + j, b0 + j, b0 + jNext, flip);
        writeTri(iOff + 3u, o0 + j, b0 + jNext, o0 + jNext, flip);
      } else if (st + 1u == n) {
        let o1 = vStart + (n - 1u) * seg;
        let b1 = vStart + wallVerts + (n - 1u) * seg;
        let iOff = capBaseI + seg * 6u + j * 6u;
        writeTri(iOff + 0u, o1 + j, b1 + jNext, b1 + j, flip);
        writeTri(iOff + 3u, o1 + j, o1 + jNext, b1 + jNext, flip);
      }
    }
  }
}
`;
