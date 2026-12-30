/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import { paramRecord } from './inputs-hash.js';

/** Row-vector 4x4 as `usd::xformop` stores it: rows 0 to 2 are the images of x, y and z, row 3 is the translation. */
export type Matrix = readonly (readonly number[])[];

export const IDENTITY: Matrix = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

/** The node's own transform, the identity without one, `undefined` when the stored value is no affine matrix. */
export function localMatrix(node: ComposedNode): Matrix | undefined {
  if (!node.attributes.has(ATTR.TRANSFORM)) return IDENTITY;
  return affineMatrix(node.attributes.get(ATTR.TRANSFORM));
}

/** Shared by composed nodes and the draft's stored attributes. */
export function affineMatrix(value: unknown): Matrix | undefined {
  const rows = paramRecord(value)?.transform;
  if (!Array.isArray(rows) || rows.length !== 4) return undefined;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 4) return undefined;
    for (const entry of row) if (!Number.isFinite(entry)) return undefined;
  }
  return rows.every((row, i) => row[3] === (i === 3 ? 1 : 0)) ? rows : undefined;
}

/** `local` placed in `parent`. An identity operand returns the other as it is, so stored numbers stay exact. */
export function multiply(local: Matrix, parent: Matrix): Matrix | undefined {
  if (parent === IDENTITY) return local;
  if (local === IDENTITY) return parent;
  const result = local.map(row => [0, 1, 2, 3].map(c => row[0] * parent[0][c] + row[1] * parent[1][c] + row[2] * parent[2][c] + row[3] * parent[3][c]));
  return result.every(row => row.every(Number.isFinite)) ? result : undefined;
}

export function determinant(m: Matrix): number {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

export function transformPoint(p: readonly number[], m: Matrix): number[] {
  return [0, 1, 2].map(c => p[0] * m[0][c] + p[1] * m[1][c] + p[2] * m[2][c] + m[3][c]);
}
