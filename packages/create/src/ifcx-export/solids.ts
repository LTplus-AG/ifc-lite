/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Swept solids of evaluated records. Their profiles are arbitrary ones with exact arcs: the parameterised profiles
 * and circles of IFC are outside the Reference View, which the files declare.
 */

import type { ExportOutline, ExportSolid } from '@ifc-lite/ifcx';
import type { Placements } from './frames.js';
import { enumeration, int, list, real, typed, type StepRecords, type StepToken } from './step-records.js';

type Vector = readonly number[];

export class SolidWriter {
  constructor(private readonly records: StepRecords, private readonly placements: Placements) {}

  /** @param mirrored the element has a mirrored placement, so that the solid is written with its z negated. */
  write(solid: ExportSolid, mirrored: boolean): StepToken {
    const { records } = this;
    const { matrix: [x, , z, origin] } = solid;
    const [inX, inZ, inOrigin] = [x, z, origin].map(mirrored ? ([a, b, c]: Vector) => [a, b, -c] : (v: Vector) => v);
    const SweptArea = this.profile(solid.outlines);
    if (solid.kind === 'extrusion') {
      const { depth } = solid;
      // The mirror image of the solid seen from its other end, since a placement cannot mirror.
      const position = mirrored ? this.placements.axes(inOrigin.map((c, i) => c + inZ[i] * depth), inZ.map(c => -c), inX) : this.placements.axes(inOrigin, inZ, inX);
      return records.add('IfcExtrudedAreaSolid', { SweptArea, Position: position, ExtrudedDirection: this.direction([0, 0, 1]), Depth: real(depth) });
    }
    return records.add('IfcRevolvedAreaSolid', {
      SweptArea, Position: this.placements.axes(inOrigin, mirrored ? inZ.map(c => -c) : inZ, inX),
      // The mirror image turns the other way.
      Axis: records.add('IfcAxis1Placement', { Location: records.add('IfcCartesianPoint', { Coordinates: list([0, 0, 0].map(real)) }), Axis: this.direction([0, mirrored ? -1 : 1, 0]) }),
      Angle: real(solid.angle),
    });
  }

  private direction(ratios: Vector): StepToken {
    return this.records.add('IfcDirection', { DirectionRatios: list(ratios.map(real)) });
  }

  private profile([outer, ...inner]: readonly ExportOutline[]): StepToken {
    const common = { ProfileType: enumeration('AREA'), OuterCurve: this.curve(outer) };
    return inner.length
      ? this.records.add('IfcArbitraryProfileDefWithVoids', { ...common, InnerCurves: list(inner.map(outline => this.curve(outline))) })
      : this.records.add('IfcArbitraryClosedProfileDef', common);
  }

  private curve(outline: ExportOutline): StepToken {
    let points: readonly Vector[];
    let segments: StepToken[];
    const index = (type: string, at: number[]): StepToken => typed(type, list(at.map(int)));
    if (outline.kind === 'circle') {
      const { center: [u, v], start } = outline;
      const [a, b] = [start[0] - u, start[1] - v];
      points = [start, [u - b, v + a], [u - a, v - b], [u + b, v - a]];
      segments = [index('IfcArcIndex', [1, 2, 3]), index('IfcArcIndex', [3, 4, 1])];
    } else {
      ({ points } = outline);
      segments = [index('IfcLineIndex', points.map((_, i) => i + 1).concat(1))];
    }
    return this.records.add('IfcIndexedPolyCurve', {
      Points: this.records.add('IfcCartesianPointList2D', { CoordList: list(points.map(point => list(point.map(real)))) }),
      Segments: list(segments),
    });
  }
}
