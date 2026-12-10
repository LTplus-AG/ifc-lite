/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 3D directrix station deduplication, polyline corner mitre frames (matching
 * `rust/geometry/src/processors/swept/surface_mitre.rs`), and far-world f32
 * precision checks for GPU sweep packers.
 */

import type { SurfaceCurveSweepInput } from './types.js';

type V3 = [number, number, number];
const MAX_MITRE_STRETCH = 4.0;
const CURVE_JUNCTION_EPS = 1e-6;
const ANGLE_EPS = 1e-4;

const norm3 = (x: number, y: number, z: number, fx: number, fy: number, fz: number): V3 => {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : [fx, fy, fz];
};
const tryNorm3 = (x: number, y: number, z: number): V3 | null => {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : null;
};
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Strip a closing duplicate station on closed directrices and validate minimum station count. */
export function resolveStationCount3d(points: readonly number[], closed: boolean): number | null {
  if (points.length % 3 !== 0) return null;
  let n = points.length / 3;
  if (closed && n >= 4) {
    const last = (n - 1) * 3;
    if (
      Math.abs(points[last]! - points[0]!) < CURVE_JUNCTION_EPS
      && Math.abs(points[last + 1]! - points[1]!) < CURVE_JUNCTION_EPS
      && Math.abs(points[last + 2]! - points[2]!) < CURVE_JUNCTION_EPS
    ) {
      n -= 1;
    }
  }
  if (closed ? n < 3 : n < 2) return null;
  return n;
}

/** Reject un-rebased far-world solids where 28-byte f32 vertex ULP exceeds 1% of minor extent. */
export function farWorldExceedsF32Tolerance(
  bMin: readonly [number, number, number], bMax: readonly [number, number, number],
): boolean {
  const minExt = Math.min(bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]);
  if (!(minExt > 0)) return false;
  const maxAbs = Math.max(
    Math.abs(bMin[0]), Math.abs(bMax[0]),
    Math.abs(bMin[1]), Math.abs(bMax[1]),
    Math.abs(bMin[2]), Math.abs(bMax[2]),
  );
  return maxAbs * 1.1920928955078125e-7 > minExt * 0.01;
}

interface Mitre3d { tangent: V3; across: V3; stretch: number; legs: [V3, V3]; }

function stretchMitreAxis(m: Mitre3d, axis: V3): V3 {
  const s = dot3(m.across, axis) * (m.stretch - 1.0);
  return [axis[0] + m.across[0] * s, axis[1] + m.across[1] * s, axis[2] + m.across[2] * s];
}

function mitreLegsAgree(m: Mitre3d, axis1Along: (leg: V3) => V3 | null): boolean {
  const turnLeg = (leg: V3): V3 | null => {
    const a1 = axis1Along(leg);
    if (!a1) return null;
    const trn = cross3(leg, m.tangent);
    const sinA = Math.hypot(trn[0], trn[1], trn[2]);
    const cosA = dot3(leg, m.tangent);
    const k = tryNorm3(trn[0], trn[1], trn[2]);
    if (!k) return a1;
    const ka = cross3(k, a1);
    const kda = dot3(k, a1) * (1 - cosA);
    return [a1[0] * cosA + ka[0] * sinA + k[0] * kda, a1[1] * cosA + ka[1] * sinA + k[1] * kda, a1[2] * cosA + ka[2] * sinA + k[2] * kda];
  };
  const inc = turnLeg(m.legs[0]), out = turnLeg(m.legs[1]);
  if (!inc || !out) return false;
  return Math.hypot(inc[0] - out[0], inc[1] - out[1], inc[2] - out[2]) < ANGLE_EPS;
}

function computeCornerMitres(points: readonly number[], n: number, closed: boolean, reach: number): (Mitre3d | null)[] {
  const leg = (a: number, b: number): [V3, number] | null => {
    const dx = points[b * 3]! - points[a * 3]!;
    const dy = points[b * 3 + 1]! - points[a * 3 + 1]!;
    const dz = points[b * 3 + 2]! - points[a * 3 + 2]!;
    const l = Math.hypot(dx, dy, dz);
    return l > 1e-12 ? [[dx / l, dy / l, dz / l], l] : null;
  };
  const out: (Mitre3d | null)[] = [];
  for (let i = 0; i < n; i++) {
    const inc = i === 0 ? (closed ? leg(n - 1, 0) : null) : leg(i - 1, i);
    const outg = i + 1 === n ? (closed ? leg(n - 1, 0) : null) : leg(i, i + 1);
    if (!inc || !outg) { out.push(null); continue; }
    const [u0, l0] = inc, [u1, l1] = outg;
    const bx = u0[0] + u1[0], by = u0[1] + u1[1], bz = u0[2] + u1[2];
    const cosHalf = Math.hypot(bx, by, bz) * 0.5;
    const sinHalf = Math.hypot(u1[0] - u0[0], u1[1] - u0[1], u1[2] - u0[2]) * 0.5;
    if (cosHalf * MAX_MITRE_STRETCH <= 1.0 || reach * sinHalf >= 0.5 * Math.min(l0, l1) * cosHalf) {
      out.push(null); continue;
    }
    const across = tryNorm3(u1[0] - u0[0], u1[1] - u0[1], u1[2] - u0[2]);
    if (!across) { out.push(null); continue; }
    out.push({ tangent: [bx / (2 * cosHalf), by / (2 * cosHalf), bz / (2 * cosHalf)], across, stretch: 1 / cosHalf, legs: [u0, u1] });
  }
  return out;
}

/** Build `n * 12` float32 frames `(pos, perp1, perp2)` plus conservative axis reach multiplier. */
export function buildSweepFrames3d(
  inp: SurfaceCurveSweepInput, n: number, closed: boolean, maxProfR: number,
): { frames3d: Float32Array; maxAxisReach: number } {
  const out = new Float32Array(n * 12);
  if (inp.uAxes && inp.vAxes && inp.uAxes.length >= n * 3 && inp.vAxes.length >= n * 3) {
    let maxAxisReach = 1;
    for (let i = 0; i < n; i++) {
      const o = i * 12;
      const ux = inp.uAxes[i * 3]!, uy = inp.uAxes[i * 3 + 1]!, uz = inp.uAxes[i * 3 + 2]!;
      const vx = inp.vAxes[i * 3]!, vy = inp.vAxes[i * 3 + 1]!, vz = inp.vAxes[i * 3 + 2]!;
      out[o + 0] = inp.points[i * 3]!; out[o + 1] = inp.points[i * 3 + 1]!; out[o + 2] = inp.points[i * 3 + 2]!; out[o + 3] = 0;
      out[o + 4] = ux; out[o + 5] = uy; out[o + 6] = uz; out[o + 7] = 0;
      out[o + 8] = vx; out[o + 9] = vy; out[o + 10] = vz; out[o + 11] = 0;
      const reach = Math.hypot(ux, uy, uz) + Math.hypot(vx, vy, vz);
      if (reach > maxAxisReach) maxAxisReach = reach;
    }
    return { frames3d: out, maxAxisReach };
  }

  const hasTangents = Boolean(inp.tangents && inp.tangents.length >= n * 3);
  const baseMitres: (Mitre3d | null)[] = (!hasTangents && inp.mitreCorners !== false)
    ? computeCornerMitres(inp.points, n, closed, maxProfR)
    : Array.from({ length: n }, () => null);

  const buildTangents = (mitres: readonly (Mitre3d | null)[]): V3[] => {
    const tangents: V3[] = [];
    if (hasTangents) {
      for (let i = 0; i < n; i++) tangents.push(norm3(inp.tangents![i * 3]!, inp.tangents![i * 3 + 1]!, inp.tangents![i * 3 + 2]!, 0, 0, 1));
      return tangents;
    }
    for (let i = 0; i < n; i++) {
      if (mitres[i]) { tangents.push(mitres[i]!.tangent); continue; }
      const i0 = closed ? (i + n - 1) % n : Math.max(0, i - 1);
      const i1 = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      tangents.push(norm3(
        inp.points[i1 * 3]! - inp.points[i0 * 3]!,
        inp.points[i1 * 3 + 1]! - inp.points[i0 * 3 + 1]!,
        inp.points[i1 * 3 + 2]! - inp.points[i0 * 3 + 2]!, 0, 0, 1,
      ));
    }
    return tangents;
  };

  let activeMitres = baseMitres;
  let p1s: V3[] | null = null;
  let p2s: V3[] | null = null;
  const projectRef = (getRef: (i: number) => V3) => {
    const filtered = baseMitres.map((m, i) => {
      if (!m) return null;
      const r = getRef(i);
      return mitreLegsAgree(m, (leg) => {
        const d = dot3(r, leg);
        return tryNorm3(r[0] - leg[0] * d, r[1] - leg[1] * d, r[2] - leg[2] * d);
      }) ? m : null;
    });
    const tangents = buildTangents(filtered);
    const a1: V3[] = [], a2: V3[] = [];
    for (let i = 0; i < n; i++) {
      const t = tangents[i]!, r = getRef(i), d = dot3(r, t);
      const u = tryNorm3(r[0] - t[0] * d, r[1] - t[1] * d, r[2] - t[2] * d);
      if (!u) return false;
      const c = cross3(t, u);
      a1.push(u); a2.push(norm3(c[0], c[1], c[2], 0, 1, 0));
    }
    activeMitres = filtered;
    p1s = a1; p2s = a2;
    return true;
  };
  if (inp.rollMode === 'projected' && inp.rollVector) {
    const rv = inp.rollVector;
    projectRef(() => [rv[0], rv[1], rv[2]]);
  } else if (inp.rollMode === 'normals' && inp.rollNormals && inp.rollNormals.length >= n * 3) {
    const rn = inp.rollNormals;
    projectRef((i) => [rn[i * 3]!, rn[i * 3 + 1]!, rn[i * 3 + 2]!]);
  }

  if (!p1s || !p2s) {
    const tangents = buildTangents(baseMitres);
    const a1: V3[] = [], a2: V3[] = [];
    let prevT = tangents[0]!;
    const ref: V3 = Math.abs(prevT[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let curU = norm3(...cross3(prevT, ref), 1, 0, 0);
    a1.push(curU); a2.push(cross3(prevT, curU));
    for (let i = 1; i < n; i++) {
      const t = tangents[i]!;
      const ax = cross3(prevT, t);
      const axL = Math.hypot(ax[0], ax[1], ax[2]);
      if (axL > 1e-6) {
        const k: V3 = [ax[0] / axL, ax[1] / axL, ax[2] / axL];
        const cosA = Math.max(-1, Math.min(1, dot3(prevT, t)));
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const ku = cross3(k, curU), kdu = dot3(k, curU) * (1 - cosA);
        curU = [curU[0] * cosA + ku[0] * sinA + k[0] * kdu, curU[1] * cosA + ku[1] * sinA + k[1] * kdu, curU[2] * cosA + ku[2] * sinA + k[2] * kdu];
      }
      const d = dot3(curU, t);
      curU = norm3(curU[0] - t[0] * d, curU[1] - t[1] * d, curU[2] - t[2] * d, curU[0], curU[1], curU[2]);
      a1.push(curU); a2.push(cross3(t, curU));
      prevT = t;
    }
    p1s = a1; p2s = a2;
  }

  let maxAxisReach = 1;
  for (let i = 0; i < n; i++) {
    const m = activeMitres[i];
    const u = m ? stretchMitreAxis(m, p1s[i]!) : p1s[i]!;
    const v = m ? stretchMitreAxis(m, p2s[i]!) : p2s[i]!;
    const o = i * 12;
    out[o + 0] = inp.points[i * 3]!; out[o + 1] = inp.points[i * 3 + 1]!; out[o + 2] = inp.points[i * 3 + 2]!; out[o + 3] = 0;
    out[o + 4] = u[0]; out[o + 5] = u[1]; out[o + 6] = u[2]; out[o + 7] = 0;
    out[o + 8] = v[0]; out[o + 9] = v[1]; out[o + 10] = v[2]; out[o + 11] = 0;
    const reach = Math.hypot(u[0], u[1], u[2]) + Math.hypot(v[0], v[1], v[2]);
    if (reach > maxAxisReach) maxAxisReach = reach;
  }
  return { frames3d: out, maxAxisReach };
}
