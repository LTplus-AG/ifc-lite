/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Illustrative mesh helpers for the bake; coordinates rounded to 1 micrometre.

// An envelope box as a stored mesh.
export function envelopeMesh(e, ev) {
  const [x0, x1] = ev(e.x); const [y0, y1] = ev(e.y); const [z0, z1] = ev(e.z);
  return usdMesh(box(x0, x1, y0, y1, z0, z1));
}
const r6 = (v) => { const x = Math.round(v * 1e6) / 1e6; return x === 0 ? 0 : x; };
export function box(x0, x1, y0, y1, z0, z1) {
  return {
    points: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    faces: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
  };
}
export function merge(...ms) {
  const points = []; const faces = [];
  for (const m of ms) { const o = points.length; points.push(...m.points); faces.push(...m.faces.map((i) => i + o)); }
  return { points, faces };
}
export const translate = (m, dx, dy, dz) => ({ points: m.points.map(([x, y, z]) => [x + dx, y + dy, z + dz]), faces: m.faces });
// Vertical cylinder from z0 up to z1, centre (cx, cy), n segments, capped.
export function cylinderZ(cx, cy, z0, z1, r, n) {
  const points = []; const faces = [];
  for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z0]); }
  for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z1]); }
  const b = points.length; points.push([cx, cy, z0]); const t = points.length; points.push([cx, cy, z1]);
  for (let k = 0; k < n; k++) {
    const k1 = (k + 1) % n;
    faces.push(k, k1, n + k1, k, n + k1, n + k);
    faces.push(b, k1, k); faces.push(t, n + k, n + k1);
  }
  return { points, faces };
}
// Hollow torus segment about the Z axis through the origin: centre line radius R in the XY plane
// from angle 0 to a, tube radii ro > ri.
export function hollowBend(R, ro, ri, a, nSweep, nRing) {
  const points = []; const faces = [];
  const ring = (rr) => { const base = points.length;
    for (let j = 0; j <= nSweep; j++) { const t = (a * j) / nSweep;
      for (let k = 0; k < nRing; k++) { const p = (2 * Math.PI * k) / nRing; const rho = R + rr * Math.cos(p);
        points.push([rho * Math.cos(t), rho * Math.sin(t), rr * Math.sin(p)]); } }
    return base; };
  const O = ring(ro); const I = ring(ri);
  const id = (b, j, k) => b + j * nRing + (k % nRing);
  for (let j = 0; j < nSweep; j++) for (let k = 0; k < nRing; k++) {
    faces.push(id(O, j, k), id(O, j + 1, k), id(O, j + 1, k + 1), id(O, j, k), id(O, j + 1, k + 1), id(O, j, k + 1));
    faces.push(id(I, j, k), id(I, j + 1, k + 1), id(I, j + 1, k), id(I, j, k), id(I, j, k + 1), id(I, j + 1, k + 1));
  }
  for (let k = 0; k < nRing; k++) {
    faces.push(id(O, 0, k), id(O, 0, k + 1), id(I, 0, k + 1), id(O, 0, k), id(I, 0, k + 1), id(I, 0, k));
    faces.push(id(O, nSweep, k), id(I, nSweep, k + 1), id(O, nSweep, k + 1), id(O, nSweep, k), id(I, nSweep, k), id(I, nSweep, k + 1));
  }
  return { points, faces };
}
export function usdMesh(m) { return { faceVertexIndices: m.faces, points: m.points.map((p) => p.map(r6)) }; }
// Signed volume and bounding box of a stored usd mesh: a check that the bake matches the parameters.
export function stats(mesh) {
  const P = mesh.points; const F = mesh.faceVertexIndices; let v = 0;
  for (let i = 0; i < F.length; i += 3) { const [a, b, c] = [P[F[i]], P[F[i + 1]], P[F[i + 2]]];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
  const lo = [0, 1, 2].map((i) => Math.min(...P.map((p) => p[i]))); const hi = [0, 1, 2].map((i) => Math.max(...P.map((p) => p[i])));
  return { vertices: P.length, triangles: F.length / 3, volume: v, bbox: [lo, hi] };
}
