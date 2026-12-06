/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute shaders for `IfcSweptDiskSolid` / `IfcSweptDiskSolidPolygonal`.
 *
 * Two-stage GPU pipeline:
 * 1. `buildFrames` (1 thread per sweep): computes Bishop rotation-minimising
 *    frames (RMF) along the 3D directrix when `hasPrecomputedFrames == 0`
 *    (mirrors `build_tube_rmf` in `rust/geometry/src/processors/swept/disk.rs`).
 *    Pre-mitered rebar runs pass their elliptical miter axes `(U, V)` directly
 *    and skip stage 1.
 * 2. `tessellateTube` (1 thread per ring vertex across ALL sweeps — massive
 *    GPU parallelism): evaluates ring position `P + U*(r*cos) + V*(r*sin)`,
 *    exact area-weighted smooth normal from adjacent quad/cap triangles (zero
 *    atomics, matches `calculate_normals`), transforms by 3x4 affine + cofactor
 *    normal matrix, and emits strip + disc/annular cap indices directly into
 *    the renderer's 28-byte vertex buffer + u32 index buffer.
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
// Per-work-item mapping: (sweepIdx, localStationIdx, segIdx, wallIdx) packed as 4 x u32?
// Even better: zero work-item table! Binary search sweepIdx from global work index via
// prefix-summed \`workOffset\` stored directly inside each 96-byte SweptDiskDesc!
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
  // bit 1 = precomputed U/V axes (mitered rebar or evaluated tangents)
  if ((flags & 2u) != 0u) { return; }

  let stOff = descs[b + 1u];
  let n = descs[b + 2u];
  if (n < 2u) { return; }

  // First tangent & initial perpendicular frame.
  var prevT = safeNorm(stations[stOff + 1u].pos.xyz - stations[stOff].pos.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let refV = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(prevT.z) >= 0.9);
  var curU = safeNorm(cross(prevT, refV), vec3<f32>(1.0, 0.0, 0.0));
  var curV = cross(prevT, curU);
  stations[stOff].u = vec4<f32>(curU, 0.0);
  stations[stOff].v = vec4<f32>(curV, 0.0);

  for (var i: u32 = 1u; i < n; i = i + 1u) {
    var t: vec3<f32>;
    if (i + 1u < n) {
      let t0 = safeNorm(stations[stOff + i].pos.xyz - stations[stOff + i - 1u].pos.xyz, prevT);
      let t1 = safeNorm(stations[stOff + i + 1u].pos.xyz - stations[stOff + i].pos.xyz, prevT);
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
  if (gid >= U.totalRingWork) { return; }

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
  let hollow = innerRadius > 0.0;
  let walls = select(1u, 2u, hollow);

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

  // Exact area-weighted vertex normal matching CPU calculate_normals (sum of adjacent triangle cross products).
  var nAccum = vec3<f32>(0.0);
  let hasPrev = closed || (st > 0u);
  let hasNext = closed || (st + 1u < n);
  let stPrev = select(st - 1u, n - 1u, st == 0u);
  let stNext = select(st + 1u, 0u, st + 1u == n);

  if (hasPrev) {
    let pP = ringPoint(stOff, stPrev, seg, j, r);
    let pPL = ringPoint(stOff, stPrev, seg, jPrev, r);
    // Strip (stPrev -> st): tris touching (st, j) are:
    //   quad(jPrev): (pPL, pC, pP) & (pPL, pL, pC) -> outward sign
    //   quad(j):     (pP, pR, pC) -> Wait: match disk_mesh.rs winding:
    //   outward: (a+j, b+jn, b+j) and (a+j, a+jn, b+jn) where a=stPrev, b=st
    let t1 = cross(pC - pPL, pL - pPL); // (a+jPrev, b+j, b+jPrev)
    let t2 = cross(pP - pPL, pC - pPL); // (a+jPrev, a+j, b+j)
    let t3 = cross(pR - pP, pC - pP);   // (a+j, b+jn, b+j)
    let sgn = select(-1.0, 1.0, outward);
    nAccum = nAccum + (t1 + t2 + t3) * sgn;
  }
  if (hasNext) {
    let pN = ringPoint(stOff, stNext, seg, j, r);
    let pNR = ringPoint(stOff, stNext, seg, jNext, r);
    // Strip (st -> stNext): a=st, b=stNext
    //   quad(jPrev): (a+jPrev, a+j, b+j) -> (pL, pC, pN)
    //   quad(j):     (a+j, b+jn, b+j) -> (pC, pNR, pN) & (a+j, a+jn, b+jn) -> (pC, pR, pNR)
    let t4 = cross(pC - pL, pN - pL);
    let t5 = cross(pNR - pC, pN - pC);
    let t6 = cross(pR - pC, pNR - pC);
    let sgn = select(-1.0, 1.0, outward);
    nAccum = nAccum + (t4 + t5 + t6) * sgn;
  }

  // Include cap contribution at open ends to match calculate_normals identically.
  if (!closed && (st == 0u || st + 1u == n)) {
    let atStart = (st == 0u);
    if (!hollow) {
      let ctr = stations[stOff + st].pos.xyz;
      if (atStart) {
        // start cap: (c0, o0+jn, o0+j) -> triangles touching j are (ctr, pR, pC) & (ctr, pC, pL)
        nAccum = nAccum + cross(pR - ctr, pC - ctr) + cross(pC - ctr, pL - ctr);
      } else {
        // end cap: (c1, o1+j, o1+jn) -> triangles touching j are (ctr, pC, pR) & (ctr, pL, pC)
        nAccum = nAccum + cross(pC - ctr, pR - ctr) + cross(pL - ctr, pC - ctr);
      }
    } else {
      let rOther = select(innerRadius, radius, wallIdx == 1u);
      let qC = ringPoint(stOff, st, seg, j, rOther);
      let qL = ringPoint(stOff, st, seg, jPrev, rOther);
      let qR = ringPoint(stOff, st, seg, jNext, rOther);
      // Exact 3 cap triangles touching (st, j) at start cap (reversed at end cap):
      // Start cap tris: (o+j, b+j, b+jn), (o+j, b+jn, o+jn) -> face normal along -tangent.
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

  // Emit strip indices (2 tris per (st, j) for st < strips).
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

  // Emit end caps when open (handled by wallIdx == 0, st == 0 and st == n - 1).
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
