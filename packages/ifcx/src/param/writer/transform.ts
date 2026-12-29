/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stored placements: four rows of four, a point as a row before the matrix. */

import { ATTR } from '../../types.js';
import { affineMatrix, IDENTITY, multiply, type Matrix } from '../matrix.js';
import { ParamWriteError } from './errors.js';

export function transformOf(attributes: Readonly<Record<string, unknown>>): Matrix {
  const value = attributes[ATTR.TRANSFORM];
  if (value == null) return IDENTITY;
  const matrix = affineMatrix(value);
  if (!matrix) throw new ParamWriteError('The placement is not a finite affine matrix', 'unsupported');
  return matrix;
}

/** An overflowing placement must never look like an absent parent transform. */
export function composePlacement(local: Matrix, parent: Matrix): Matrix {
  const result = multiply(local, parent);
  if (!result) throw new ParamWriteError('The composed placement is not finite', 'unsupported');
  return result;
}

/** The rows of a rotation about Z. A quarter turn is exact. */
export function rotated(degrees: number): Matrix {
  const turn = ((degrees % 360) + 360) % 360;
  const [cos, sin] = turn % 90 === 0
    ? [[1, 0], [0, 1], [-1, 0], [0, -1]][turn / 90]
    : [Math.cos(turn * Math.PI / 180), Math.sin(turn * Math.PI / 180)];
  return [[cos, sin, 0, 0], [0 - sin, cos, 0, 0], [0, 0, 1, 0]];
}

/** Room for a file that states its rows with six decimals or in single precision, also below another such node. */
const ROUNDING = 5e-6;

/** Degrees from 0 to 360 when the matrix turns about Z and does nothing else. */
export function rotationOf(matrix: Matrix): number | undefined {
  const [cos, sin] = matrix[0];
  const degrees = Math.round(Math.atan2(sin, cos) * 180 / Math.PI * 1e9) / 1e9;
  const turned = rotated(degrees);
  const isTurn = turned.every((row, i) => row.every((value, j) => Math.abs(value - matrix[i][j]) < ROUNDING));
  return isTurn ? (degrees + 360) % 360 : undefined;
}

/** The rows that `matrix` takes to `rows`. Undefined when the inverse calculation is out of range or singular. */
export function rowsBefore(rows: Matrix, matrix: Matrix): Matrix | undefined {
  const [x, y, z] = matrix;
  const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const against = [cross(y, z), cross(z, x), cross(x, y)];
  const volume = dot(x, against[0]);
  // Dividing finite cofactors by an infinite determinant would silently produce zeros.
  if (!Number.isFinite(volume) || volume === 0) return undefined;
  const found = rows.map(row => [...against.map(axis => dot(row, axis) / volume), 0]);
  return found.every(row => row.every(Number.isFinite)) ? found : undefined;
}

/** The point that `matrix` takes to `point`. */
export function pointBefore(point: readonly number[], matrix: Matrix): readonly number[] | undefined {
  return rowsBefore([[0, 1, 2].map(axis => point[axis] - matrix[3][axis])], matrix)?.[0];
}
