/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Mesh generators & STEP face-set formatters for `gen-clash-bench-ifc.mjs`. */

/** Closed box subdivided along its length into `segs` slices (4*segs + 4 tris, 4*(segs+1) verts). */
export function subdividedBox(x0, y0, z0, x1, y1, z1, segs, jitterAmp, rand) {
  const pts = [];
  const tris = [];
  const j = () => (jitterAmp > 0 ? (rand() - 0.5) * jitterAmp : 0);
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const x = x0 + (x1 - x0) * t;
    pts.push(
      [x, y0 + j(), z0 + j()],
      [x, y1 + j(), z0 + j()],
      [x, y1 + j(), z1 + j()],
      [x, y0 + j(), z1 + j()],
    );
  }
  tris.push([0, 2, 1], [0, 3, 2]);
  for (let s = 0; s < segs; s++) {
    const a = s * 4;
    const b = (s + 1) * 4;
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) & 3;
      tris.push([a + k, b + k, b + kn], [a + k, b + kn, a + kn]);
    }
  }
  const last = segs * 4;
  tris.push([last, last + 1, last + 2], [last, last + 2, last + 3]);
  return { pts, tris };
}

/** Closed circular tube between p0 and p1 with `radial` sides and `rings` length segments. */
export function tubeMesh(p0, p1, radius, radial, rings, jitterAmp = 0, rand = null) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const ax = dx / len, ay = dy / len, az = dz / len;
  const ref = Math.abs(az) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = ay * ref[2] - az * ref[1];
  let uy = az * ref[0] - ax * ref[2];
  let uz = ax * ref[1] - ay * ref[0];
  const ulen = Math.hypot(ux, uy, uz) || 1;
  ux /= ulen; uy /= ulen; uz /= ulen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  const pts = [p0.slice()];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const cx = p0[0] + dx * t, cy = p0[1] + dy * t, cz = p0[2] + dz * t;
    for (let k = 0; k < radial; k++) {
      const ang = (2 * Math.PI * k) / radial;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rad = radius * (1 + (jitterAmp && rand ? (rand() - 0.5) * jitterAmp : 0));
      pts.push([
        cx + rad * (ca * ux + sa * vx),
        cy + rad * (ca * uy + sa * vy),
        cz + rad * (ca * uz + sa * vz),
      ]);
    }
  }
  const endCenter = pts.length;
  pts.push(p1.slice());

  const ringIdx = (r, k) => 1 + r * radial + (k % radial);
  const tris = [];
  for (let k = 0; k < radial; k++) {
    tris.push([0, ringIdx(0, k + 1), ringIdx(0, k)]);
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < radial; k++) {
      const a = ringIdx(r, k), b = ringIdx(r, k + 1);
      const c = ringIdx(r + 1, k), d = ringIdx(r + 1, k + 1);
      tris.push([a, b, d], [a, d, c]);
    }
  }
  for (let k = 0; k < radial; k++) {
    tris.push([endCenter, ringIdx(rings, k), ringIdx(rings, k + 1)]);
  }
  return { pts, tris };
}

export function aabbOf(pts, tx = 0, ty = 0, tz = 0) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const [x, y, z] of pts) {
    const wx = x + tx, wy = y + ty, wz = z + tz;
    if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

export function boxesOverlap(a, b, margin = 0.002) {
  return (
    a[0] <= b[3] + margin && a[3] >= b[0] - margin &&
    a[1] <= b[4] + margin && a[4] >= b[1] - margin &&
    a[2] <= b[5] + margin && a[5] >= b[2] - margin
  );
}

/** Compact STEP real with 6 decimals; STEP requires the '.'. */
export function real6(x) {
  const s = x.toFixed(6);
  return s === '-0.000000' ? '0.0' : s;
}

/** Format an IfcTriangulatedFaceSet + point list. */
export function emitTfs(rec, pts, tris) {
  const pl = rec(`IFCCARTESIANPOINTLIST3D((${pts.map(([x, y, z]) => `(${real6(x)},${real6(y)},${real6(z)})`).join(',')}))`);
  return rec(`IFCTRIANGULATEDFACESET(#${pl},$,.T.,(${tris.map(([i, j, k]) => `(${i + 1},${j + 1},${k + 1})`).join(',')}),$)`);
}
