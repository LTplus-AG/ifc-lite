/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-local-memory WebGPU compute shader for analytic convex & annular IFC
 * parametric extrusions: Rectangle (0), Circle (3), CircleHollow (4),
 * Ellipse (5), Trapezium (13) — ~97.5% of parametric extrusions in real IFC
 * models. Uses ZERO `var<function>` arrays for peak GPU occupancy.
 */

import { GPU_TESS_WORKGROUP, PARAMETRIC_EXTRUSION_STRIDE_WORDS } from './types.js';
import { wgslCommonPrelude, wgslExtrusionTriangleCheck } from './wgsl-common.js';

export const extrusionFastWgsl = /* wgsl */ `
${wgslCommonPrelude}

struct DispatchUniform { count: u32, wx: u32, baseIdx: u32, _p1: u32, }

@group(0) @binding(0) var<uniform> U: DispatchUniform;
@group(0) @binding(1) var<storage, read> descs: array<u32>;
@group(0) @binding(2) var<storage, read_write> outVerts: array<u32>;
@group(0) @binding(3) var<storage, read_write> outIndices: array<u32>;
@group(0) @binding(4) var<storage, read_write> fallbackFlags: array<u32>;

const STRIDE: u32 = ${PARAMETRIC_EXTRUSION_STRIDE_WORDS}u;

${wgslExtrusionTriangleCheck}

fn emitQuadSide(
  p0: vec2<f32>, p1: vec2<f32>, n0: vec3<f32>, n1: vec3<f32>,
  depth: f32, m: Affine3x4, flip: bool, entityId: u32,
  vCur: ptr<function, u32>, iCur: ptr<function, u32>,
) {
  let vb = *vCur;
  writeVertex(vb + 0u, transformPos(m, vec3<f32>(p0.x, p0.y, 0.0)), n0, entityId);
  writeVertex(vb + 1u, transformPos(m, vec3<f32>(p1.x, p1.y, 0.0)), n1, entityId);
  writeVertex(vb + 2u, transformPos(m, vec3<f32>(p1.x, p1.y, depth)), n1, entityId);
  writeVertex(vb + 3u, transformPos(m, vec3<f32>(p0.x, p0.y, depth)), n0, entityId);
  *vCur = vb + 4u;
  let ib = *iCur;
  writeTri(ib + 0u, vb + 0u, vb + 1u, vb + 2u, flip);
  writeTri(ib + 3u, vb + 0u, vb + 2u, vb + 3u, flip);
  *iCur = ib + 6u;
}

@compute @workgroup_size(${GPU_TESS_WORKGROUP})
fn main(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let localIdx = (wg.y * U.wx + wg.x) * ${GPU_TESS_WORKGROUP}u + li;
  if (localIdx >= U.count) { return; }
  let idx = U.baseIdx + localIdx;
  let b = idx * STRIDE;
  let kind = descs[b + 0u]; let entityId = descs[b + 1u];
  let vStart = descs[b + 2u]; let iStart = descs[b + 3u];
  let vBudget = descs[b + 4u]; let iBudget = descs[b + 5u];
  let depth = bitcast<f32>(descs[b + 6u]);
  let p0 = bitcast<f32>(descs[b + 8u]); let p1 = bitcast<f32>(descs[b + 9u]);
  let p2 = bitcast<f32>(descs[b + 10u]); let p3 = bitcast<f32>(descs[b + 11u]);

  let m = loadAffine(b + 16u);
  let flip = affineDet(m) < 0.0;
  let nBot = transformNorm(m, vec3<f32>(0.0, 0.0, -1.0));
  let nTop = transformNorm(m, vec3<f32>(0.0, 0.0, 1.0));
  var vCur = vStart; var iCur = iStart;

  if (kind == 0u || kind == 13u) {
    var c0: vec2<f32>; var c1: vec2<f32>; var c2: vec2<f32>; var c3: vec2<f32>;
    if (kind == 0u) {
      let hx = p0 * 0.5; let hy = p1 * 0.5;
      c0 = vec2<f32>(-hx, -hy); c1 = vec2<f32>(hx, -hy); c2 = vec2<f32>(hx, hy); c3 = vec2<f32>(-hx, hy);
    } else {
      let hy = p2 * 0.5; let cx = (min(0.0, p3) + max(p0, p3 + p1)) * 0.5;
      c0 = vec2<f32>(-cx, -hy); c1 = vec2<f32>(p0 - cx, -hy); c2 = vec2<f32>(p3 + p1 - cx, hy); c3 = vec2<f32>(p3 - cx, hy);
    }
    let botB = vCur; let topB = botB + 4u;
    writeVertex(botB + 0u, transformPos(m, vec3<f32>(c0.x, c0.y, 0.0)), nBot, entityId);
    writeVertex(botB + 1u, transformPos(m, vec3<f32>(c1.x, c1.y, 0.0)), nBot, entityId);
    writeVertex(botB + 2u, transformPos(m, vec3<f32>(c2.x, c2.y, 0.0)), nBot, entityId);
    writeVertex(botB + 3u, transformPos(m, vec3<f32>(c3.x, c3.y, 0.0)), nBot, entityId);
    writeVertex(topB + 0u, transformPos(m, vec3<f32>(c0.x, c0.y, depth)), nTop, entityId);
    writeVertex(topB + 1u, transformPos(m, vec3<f32>(c1.x, c1.y, depth)), nTop, entityId);
    writeVertex(topB + 2u, transformPos(m, vec3<f32>(c2.x, c2.y, depth)), nTop, entityId);
    writeVertex(topB + 3u, transformPos(m, vec3<f32>(c3.x, c3.y, depth)), nTop, entityId);
    vCur = topB + 4u;
    writeTri(iCur + 0u, botB, botB + 2u, botB + 1u, flip); writeTri(iCur + 3u, botB, botB + 3u, botB + 2u, flip);
    writeTri(iCur + 6u, topB, topB + 1u, topB + 2u, flip); writeTri(iCur + 9u, topB, topB + 2u, topB + 3u, flip);
    iCur = iCur + 12u;
    let e0 = c1 - c0; let e1 = c2 - c1; let e2 = c3 - c2; let e3 = c0 - c3;
    let l0 = max(length(e0), 1e-12); let l1 = max(length(e1), 1e-12);
    let l2 = max(length(e2), 1e-12); let l3 = max(length(e3), 1e-12);
    let n0 = transformNorm(m, vec3<f32>(e0.y / l0, -e0.x / l0, 0.0));
    let n1 = transformNorm(m, vec3<f32>(e1.y / l1, -e1.x / l1, 0.0));
    let n2 = transformNorm(m, vec3<f32>(e2.y / l2, -e2.x / l2, 0.0));
    let n3 = transformNorm(m, vec3<f32>(e3.y / l3, -e3.x / l3, 0.0));
    emitQuadSide(c0, c1, n0, n0, depth, m, flip, entityId, &vCur, &iCur);
    emitQuadSide(c1, c2, n1, n1, depth, m, flip, entityId, &vCur, &iCur);
    emitQuadSide(c2, c3, n2, n2, depth, m, flip, entityId, &vCur, &iCur);
    emitQuadSide(c3, c0, n3, n3, depth, m, flip, entityId, &vCur, &iCur);
  } else if (kind == 3u || kind == 5u) {
    let isEllipse = (kind == 5u);
    let rx = p0; let ry = select(p0, p1, isEllipse);
    let rawN = select(p1, p2, isEllipse);
    let maxN = vBudget / 6u;
    let n = select(36u, u32(min(max(floor(rawN + 0.5), 3.0), 65535.0)), rawN >= 1.0);
    if (n < 3u || n > maxN || iBudget < (2u * (n - 2u) + 2u * n) * 3u) { fallbackFlags[idx] = 1u; } else {
    let botB = vCur; let topB = vCur + n;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let a = TAU * f32(i) / f32(n); let px = rx * cos(a); let py = ry * sin(a);
      writeVertex(botB + i, transformPos(m, vec3<f32>(px, py, 0.0)), nBot, entityId);
      writeVertex(topB + i, transformPos(m, vec3<f32>(px, py, depth)), nTop, entityId);
    }
    vCur = topB + n;
    for (var i: u32 = 1u; i + 1u < n; i = i + 1u) {
      writeTri(iCur + 0u, botB, botB + i + 1u, botB + i, flip);
      writeTri(iCur + 3u, topB, topB + i, topB + i + 1u, flip);
      iCur = iCur + 6u;
    }
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let j = select(i + 1u, 0u, i + 1u == n);
      let a0 = TAU * f32(i) / f32(n); let a1 = TAU * f32(j) / f32(n);
      let q0 = vec2<f32>(rx * cos(a0), ry * sin(a0)); let q1 = vec2<f32>(rx * cos(a1), ry * sin(a1));
      var n0: vec3<f32>; var n1: vec3<f32>;
      if (!isEllipse) {
        n0 = transformNorm(m, vec3<f32>(cos(a0), sin(a0), 0.0));
        n1 = transformNorm(m, vec3<f32>(cos(a1), sin(a1), 0.0));
      } else {
        let e = q1 - q0; let el = max(length(e), 1e-12);
        n0 = transformNorm(m, vec3<f32>(e.y / el, -e.x / el, 0.0)); n1 = n0;
      }
      emitQuadSide(q0, q1, n0, n1, depth, m, flip, entityId, &vCur, &iCur);
    }
    }
  } else if (kind == 4u) {
    let rOut = p0; let rIn = p0 - p1;
    let maxN = vBudget / 12u;
    let n = select(36u, u32(min(max(floor(p2 + 0.5), 3.0), 65535.0)), p2 >= 1.0);
    if (n < 3u || n > maxN || rIn <= 0.0 || iBudget < 24u * n) { fallbackFlags[idx] = 1u; } else {
    let botOutB = vCur; let botInB = vCur + n; let topOutB = vCur + 2u * n; let topInB = vCur + 3u * n;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let a = TAU * f32(i) / f32(n); let ca = cos(a); let sa = sin(a);
      writeVertex(botOutB + i, transformPos(m, vec3<f32>(rOut * ca, rOut * sa, 0.0)), nBot, entityId);
      writeVertex(botInB + i, transformPos(m, vec3<f32>(rIn * ca, rIn * sa, 0.0)), nBot, entityId);
      writeVertex(topOutB + i, transformPos(m, vec3<f32>(rOut * ca, rOut * sa, depth)), nTop, entityId);
      writeVertex(topInB + i, transformPos(m, vec3<f32>(rIn * ca, rIn * sa, depth)), nTop, entityId);
    }
    vCur = topInB + n;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let j = select(i + 1u, 0u, i + 1u == n);
      writeTri(iCur + 0u, botOutB + i, botInB + i, botOutB + j, flip);
      writeTri(iCur + 3u, botOutB + j, botInB + i, botInB + j, flip);
      writeTri(iCur + 6u, topOutB + i, topOutB + j, topInB + i, flip);
      writeTri(iCur + 9u, topOutB + j, topInB + j, topInB + i, flip);
      iCur = iCur + 12u;
    }
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let j = select(i + 1u, 0u, i + 1u == n);
      let a0 = TAU * f32(i) / f32(n); let a1 = TAU * f32(j) / f32(n);
      let c0 = cos(a0); let s0 = sin(a0); let c1 = cos(a1); let s1 = sin(a1);
      emitQuadSide(vec2<f32>(rOut * c0, rOut * s0), vec2<f32>(rOut * c1, rOut * s1), transformNorm(m, vec3<f32>(c0, s0, 0.0)), transformNorm(m, vec3<f32>(c1, s1, 0.0)), depth, m, flip, entityId, &vCur, &iCur);
      emitQuadSide(vec2<f32>(rIn * c0, rIn * s0), vec2<f32>(rIn * c1, rIn * s1), transformNorm(m, vec3<f32>(-c0, -s0, 0.0)), transformNorm(m, vec3<f32>(-c1, -s1, 0.0)), depth, m, !flip, entityId, &vCur, &iCur);
    }
    }
  } else {
    fallbackFlags[idx] = 1u;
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
