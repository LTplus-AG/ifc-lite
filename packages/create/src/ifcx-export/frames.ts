/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Matrix } from '@ifc-lite/ifcx';
import { list, real, type StepRecords, type StepToken } from './step-records.js';

const ORTHONORMAL = 1e-9;

const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): number[] =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A transform as an IFC placement can hold it. */
export interface Frame {
  matrix: Matrix;
  /**
   * The transform mirrors, which no placement can. The placement then has the z axis turned round, and whatever
   * stands in it, points and children, has its z negated.
   */
  mirrored: boolean;
}

/** `undefined` when the axes are not perpendicular or not of length 1. */
export function frameOf(matrix: Matrix | undefined): Frame | undefined {
  if (!matrix) return undefined;
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= ORTHONORMAL;
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) if (!near(dot(matrix[i], matrix[j]), i === j ? 1 : 0)) return undefined;
  return { matrix, mirrored: dot(cross(matrix[0], matrix[1]), matrix[2]) < 0 };
}

/** The transform of a child whose parent is mirrored, relative to the placement that parent got. */
export function inMirroredParent(matrix: Matrix | undefined): Matrix | undefined {
  return matrix?.map(([x, y, z, w]) => [x, y, -z, w]);
}

const triple = (values: readonly number[]): StepToken => list(values.slice(0, 3).map(real));

/** Placements, with the unmoved one written once. */
export class Placements {
  private origin: StepToken | undefined;

  constructor(private readonly records: StepRecords) {}

  /** The axes of the world, and of the frame of every representation map. */
  get identity(): StepToken {
    return this.origin ??= this.records.add('IfcAxis2Placement3D', {
      Location: this.records.add('IfcCartesianPoint', { Coordinates: triple([0, 0, 0]) }),
    });
  }

  /** A local placement relative to another, or to the world without one. */
  local(relativeTo: StepToken | undefined, matrix?: Matrix): StepToken {
    return this.records.add('IfcLocalPlacement', {
      PlacementRelTo: relativeTo,
      RelativePlacement: matrix?.some((row, i) => row.some((value, j) => value !== (i === j ? 1 : 0))) ? this.axes(matrix[3], cross(matrix[0], matrix[1]), matrix[0]) : this.identity,
    });
  }

  /** A local placement with its axes given, both of length 1. */
  at(relativeTo: StepToken | undefined, origin: readonly number[], z: readonly number[], x: readonly number[]): StepToken {
    return this.records.add('IfcLocalPlacement', { PlacementRelTo: relativeTo, RelativePlacement: this.axes(origin, z, x) });
  }

  /** Axes for a placement or a solid, both of length 1. */
  axes(origin: readonly number[], z: readonly number[], x: readonly number[]): StepToken {
    const { records } = this;
    return records.add('IfcAxis2Placement3D', {
      Location: records.add('IfcCartesianPoint', { Coordinates: triple(origin) }),
      Axis: records.add('IfcDirection', { DirectionRatios: triple(z) }),
      RefDirection: records.add('IfcDirection', { DirectionRatios: triple(x) }),
    });
  }
}
