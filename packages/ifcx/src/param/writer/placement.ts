/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where an object stands. Whoever places and moves objects gives and reads positions in the frame of the storey. The
 * file states them in the frame of the parent, which can be another node of the storey, such as a space.
 */

import type { ParamPoint } from './draft-ops.js';
import { ParamWriteError } from './errors.js';
import type { DraftScene } from './draft-scene.js';
import { IDENTITY, type Matrix } from '../matrix.js';
import { composePlacement, pointBefore, rotated, rotationOf, rowsBefore, transformOf } from './transform.js';

export function parentOf(scene: DraftScene, path: string): string | undefined {
  const parents = [...scene.parentsOf(path)].filter(parent => scene.get(parent));
  if (parents.length > 1) throw new ParamWriteError(`${path} has multiple placements`, 'unsupported');
  return parents[0];
}

/** The storey a node is in, and the way there from its parent. `between` is undefined when the storey is the parent. */
export interface StoreyFrame {
  storey?: string;
  between?: Matrix;
}

/** Without a storey, `between` leads from the parent to the frame of the file. */
export function storeyFrame(scene: DraftScene, path: string): StoreyFrame {
  let between: Matrix | undefined;
  const seen = new Set([path]);
  for (let parent = parentOf(scene, path); parent !== undefined; parent = parentOf(scene, parent)) {
    if (seen.has(parent)) throw new ParamWriteError('The placement contains a cycle', 'unsupported');
    if (scene.classOf(parent) === 'IfcBuildingStorey') return { storey: parent, ...(between && { between }) };
    seen.add(parent);
    between = composePlacement(between ?? IDENTITY, transformOf(scene.get(parent)!.attributes));
  }
  return { ...(between && { between }) };
}

/** The placement of a node in the frame of its storey. */
export function inStorey(scene: DraftScene, path: string): StoreyFrame & { placement: Matrix } {
  const frame = storeyFrame(scene, path);
  const own = transformOf(scene.get(path)!.attributes);
  return { ...frame, placement: frame.between ? composePlacement(own, frame.between) : own };
}

function checked(position?: ParamPoint, rotation?: number): void {
  if (position !== undefined && !(Array.isArray(position) && position.length === 3 && [...position].every(Number.isFinite))) throw new ParamWriteError('A position is three numbers in metres');
  if (rotation !== undefined && !Number.isFinite(rotation)) throw new ParamWriteError('A rotation is a number of degrees');
}

function stored(rows: Matrix, origin: readonly number[]): Matrix {
  const matrix = [...rows.map(row => [row[0], row[1], row[2], 0]), [origin[0], origin[1], origin[2], 1]];
  if (!matrix.every(row => row.every(Number.isFinite))) throw new ParamWriteError('The placement is out of range');
  return matrix.map(row => row.map(value => value + 0)); // normalise negative zero
}

export function placedAt(position: ParamPoint, rotation = 0): Matrix {
  if (position === undefined) throw new ParamWriteError('An occurrence needs a position');
  checked(position, rotation);
  return stored(rotated(rotation), position);
}

/** Metres in the storey frame, Z up. Rotation in degrees counter-clockwise from above. */
export interface Move { position?: ParamPoint; rotation?: number; storey?: string }

/** The transform of `path` after a move, or undefined when it stays the same. What the move does not name is kept. */
export function movedTo(scene: DraftScene, path: string, { position, rotation, storey }: Move): Matrix | undefined {
  checked(position, rotation);
  const from = inStorey(scene, path);
  const { placement, between } = from;
  const upright = rotationOf(placement) !== undefined;
  if (from.storey === undefined && !(storey !== undefined && position && (rotation !== undefined || !upright))) {
    throw new ParamWriteError(`${path} is in no storey, so a move has to give ${upright ? 'a storey, a position and a rotation' : 'a storey and a position'}`, 'noStorey');
  }
  if (rotation !== undefined && !upright) {
    throw new ParamWriteError(`${path} is tilted, scaled or mirrored, so it has no angle about the vertical axis that could be changed`, 'unsupported');
  }
  // Below its new storey, the frame of the parent is that of the storey.
  if (storey !== undefined || !between) {
    if (!position && rotation === undefined && !between) return undefined;
    return stored(rotation === undefined ? placement.slice(0, 3) : rotated(rotation), position ?? placement[3]);
  }
  if (!position && rotation === undefined) return undefined;
  // The parent stays. What the move does not name keeps the numbers it has there.
  const own = transformOf(scene.get(path)!.attributes);
  const [rows, origin] = [rotation === undefined ? own.slice(0, 3) : rowsBefore(rotated(rotation), between), position ? pointBefore(position, between) : own[3]];
  if (!rows || !origin) throw new ParamWriteError(`Cannot invert the parent placement of ${path} to write its position or rotation in the storey`, 'unsupported');
  return stored(rows, origin);
}
