/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { instanceNormalMatrix, type SceneInstancedPiece } from '@ifc-lite/renderer';

/** Transform template-local positions and normals directly into a merged group buffer (#12881). */
export function* copyInstancedPiece(
  md: SceneInstancedPiece,
  positions: Float32Array | Float64Array,
  normals: Float32Array,
  vOffset: number,
  dx: number,
  dy: number,
  dz: number,
  bounds: [number, number, number, number, number, number],
  wordsPerStep: number,
): Generator<void> {
  const [m0, m1, m2, m4, m5, m6, m8, m9, m10] = md.linear;
  const [n0, n1, n2, n4, n5, n6, n8, n9, n10] = instanceNormalMatrix(md.linear);
  const src = md.positions;
  const srcNorm = md.normals;
  for (let start = 0; start < src.length; start += wordsPerStep) {
    const end = Math.min(start + wordsPerStep, src.length);
    for (let k = start; k < end; k += 3) {
      const lx = src[k], ly = src[k + 1], lz = src[k + 2];
      const x = m0 * lx + m4 * ly + m8 * lz + dx;
      const y = m1 * lx + m5 * ly + m9 * lz + dy;
      const z = m2 * lx + m6 * ly + m10 * lz + dz;
      positions[vOffset + k] = x;
      positions[vOffset + k + 1] = y;
      positions[vOffset + k + 2] = z;
      if (x < bounds[0]) bounds[0] = x;
      if (x > bounds[3]) bounds[3] = x;
      if (y < bounds[1]) bounds[1] = y;
      if (y > bounds[4]) bounds[4] = y;
      if (z < bounds[2]) bounds[2] = z;
      if (z > bounds[5]) bounds[5] = z;
      const nx = srcNorm[k], ny = srcNorm[k + 1], nz = srcNorm[k + 2];
      const rx = n0 * nx + n4 * ny + n8 * nz;
      const ry = n1 * nx + n5 * ny + n9 * nz;
      const rz = n2 * nx + n6 * ny + n10 * nz;
      const len = Math.hypot(rx, ry, rz) || 1;
      normals[vOffset + k] = rx / len;
      normals[vOffset + k + 1] = ry / len;
      normals[vOffset + k + 2] = rz / len;
    }
    if (end < src.length) yield;
  }
}

/** World-space sample of an instanced piece's first vertex for anchor calculation. */
export function instancedAnchorSample(piece: SceneInstancedPiece): [number, number, number] {
  const [m0, m1, m2, m4, m5, m6, m8, m9, m10] = piece.linear;
  const x0 = piece.positions[0], y0 = piece.positions[1], z0 = piece.positions[2];
  return [
    piece.origin[0] + m0 * x0 + m4 * y0 + m8 * z0,
    piece.origin[1] + m1 * x0 + m5 * y0 + m9 * z0,
    piece.origin[2] + m2 * x0 + m6 * y0 + m10 * z0,
  ];
}
