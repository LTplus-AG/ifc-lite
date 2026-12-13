/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Primary architectural/structural element STEP emitters for `IfcCreator`:
 * walls, slabs, columns, beams, stairs, flat/mono-pitch roofs, and gable roofs.
 */

import type {
  BeamParams, ColumnParams, GableRoofParams, Point3D, RoofParams,
  SlabParams, StairParams, WallParams,
} from './types.js';
import {
  assertFinitePoint3, assertPositiveFinite, esc, num, vecCross, vecNorm,
} from './ifc-creator-math.js';
import {
  type ElementEmitterContext,
  computeRefDirection,
  emitAxis2Placement3D,
  emitArbitraryProfile,
  emitBodyProductShape,
  emitCartesianPoint,
  emitDirection,
  emitExtrudedAreaSolid,
  emitLocalPlacement,
  emitRectangleProfile,
  formatElementAttrs,
} from './ifc-creator-geometry.js';
import { emitSlabOpening, emitWallOpening } from './ifc-creator-openings.js';

/** Create a wall from Start to End with given Thickness and Height. */
export function emitWall(ctx: ElementEmitterContext, storeyId: number, params: WallParams): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcWall');
  assertPositiveFinite({ Thickness: params.Thickness, Height: params.Height }, 'addIfcWall');
  const predefined = ctx.classified('IfcWall', 'addIfcWall', params, 'NOTDEFINED');
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const wallLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
    RefDirection: dir,
  });

  const profileId = emitRectangleProfile(ctx.emit, wallLen, params.Thickness, [wallLen / 2, 0]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Wall';
  const { desc, objType, tag } = formatElementAttrs(params);

  const wallId = ctx.emit(
    'IFCWALL',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${predefined}`,
  );

  ctx.registerElement(storeyId, wallId, 'IfcWall', name, [solidId]);
  ctx.registerWall(wallId, placementId, params.Thickness);

  if (params.Openings) {
    for (const opening of params.Openings) {
      emitWallOpening(ctx, wallId, placementId, opening, params.Thickness);
    }
  }

  return wallId;
}

/** Create a slab. Position is the minimum corner. */
export function emitSlab(ctx: ElementEmitterContext, storeyId: number, params: SlabParams): number {
  assertPositiveFinite({ Thickness: params.Thickness }, 'addIfcSlab');
  const predefined = ctx.classified('IfcSlab', 'addIfcSlab', params, 'FLOOR');
  if (params.Width !== undefined) assertPositiveFinite({ Width: params.Width }, 'addIfcSlab');
  if (params.Depth !== undefined) assertPositiveFinite({ Depth: params.Depth }, 'addIfcSlab');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  let profileId: number;
  if (params.Profile && params.Profile.length >= 3) {
    profileId = emitArbitraryProfile(ctx.emit, params.Profile);
  } else {
    const w = params.Width ?? 5;
    const d = params.Depth ?? 5;
    profileId = emitRectangleProfile(ctx.emit, w, d, [w / 2, d / 2]);
  }

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Slab';
  const { desc, objType, tag } = formatElementAttrs(params);

  const slabId = ctx.emit(
    'IFCSLAB',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${predefined}`,
  );

  ctx.registerElement(storeyId, slabId, 'IfcSlab', name, [solidId]);

  if (params.Openings) {
    for (const opening of params.Openings) {
      emitSlabOpening(ctx, slabId, placementId, opening, params.Thickness);
    }
  }

  return slabId;
}

/** Build a rectangular column (shared by validated and unvalidated column constructors). */
export function emitColumn(ctx: ElementEmitterContext, storeyId: number, params: ColumnParams): number {
  const predefined = ctx.classified('IfcColumn', 'addIfcColumn', params, 'COLUMN');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Column';
  const { desc, objType, tag } = formatElementAttrs(params);

  const colId = ctx.emit(
    'IFCCOLUMN',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${predefined}`,
  );

  ctx.registerElement(storeyId, colId, 'IfcColumn', name, [solidId]);
  return colId;
}

/** Create a rectangular beam from Start to End. */
export function emitBeam(ctx: ElementEmitterContext, storeyId: number, params: BeamParams): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcBeam');
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcBeam');
  const predefined = ctx.classified('IfcBeam', 'addIfcBeam', params, 'BEAM');
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const beamLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
    Axis: dir,
    RefDirection: computeRefDirection(dir),
  });

  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Height);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, beamLen);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Beam';
  const { desc, objType, tag } = formatElementAttrs(params);

  const beamId = ctx.emit(
    'IFCBEAM',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${predefined}`,
  );

  ctx.registerElement(storeyId, beamId, 'IfcBeam', name, [solidId]);
  return beamId;
}

/** Create a straight-run stair. */
export function emitStair(ctx: ElementEmitterContext, storeyId: number, params: StairParams): number {
  assertPositiveFinite({
    NumberOfRisers: params.NumberOfRisers,
    RiserHeight: params.RiserHeight,
    TreadLength: params.TreadLength,
    Width: params.Width,
  }, 'addStair');

  const direction = params.Direction ?? 0;
  if (!Number.isFinite(direction)) throw new Error('addStair: Direction must be a finite number');

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
    RefDirection: direction !== 0 ? [Math.cos(direction), Math.sin(direction), 0] : undefined,
  });

  const stepSolids: number[] = [];
  for (let i = 0; i < params.NumberOfRisers; i++) {
    const stepOriginId = emitCartesianPoint(ctx.emit, [
      i * params.TreadLength,
      0,
      i * params.RiserHeight,
    ]);
    const stepAxis2Id = emitAxis2Placement3D(ctx.emit, stepOriginId);
    const profileId = emitRectangleProfile(
      ctx.emit,
      params.TreadLength,
      params.Width,
      [params.TreadLength / 2, params.Width / 2],
    );
    const solidId = ctx.emit(
      'IFCEXTRUDEDAREASOLID',
      `#${profileId},#${stepAxis2Id},#${ctx.dirZ},${num(params.RiserHeight)}`,
    );
    stepSolids.push(solidId);
  }

  const prodShapeId = emitBodyProductShape(ctx, stepSolids);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Stair';
  const { desc, objType, tag } = formatElementAttrs(params);

  const stairId = ctx.emit(
    'IFCSTAIR',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.STRAIGHT_RUN_STAIR.`,
  );

  ctx.registerElement(storeyId, stairId, 'IfcStair', name, [...stepSolids]);
  return stairId;
}

/** Create a flat or mono-pitch roof slab. */
export function emitRoof(ctx: ElementEmitterContext, storeyId: number, params: RoofParams): number {
  assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Thickness: params.Thickness }, 'addIfcRoof');
  const slope = params.Slope ?? 0;
  if (!Number.isFinite(slope) || slope < 0 || slope >= Math.PI / 2) {
    throw new Error('addIfcRoof: Slope must be in radians between 0 and π/2 (e.g. Math.PI / 12 for 15°)');
  }

  let axis: Point3D = [0, 0, 1];
  let refDir: Point3D = [1, 0, 0];
  if (slope > 0) {
    axis = [Math.sin(slope), 0, Math.cos(slope)];
    refDir = [Math.cos(slope), 0, -Math.sin(slope)];
  }

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
    Axis: axis,
    RefDirection: refDir,
  });

  const profileId = emitRectangleProfile(
    ctx.emit,
    params.Width,
    params.Depth,
    [params.Width / 2, params.Depth / 2],
  );
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Roof';
  const { desc, objType, tag } = formatElementAttrs(params);

  const roofId = ctx.emit(
    'IFCROOF',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.FLAT_ROOF.`,
  );

  ctx.registerElement(storeyId, roofId, 'IfcRoof', name, [solidId]);
  return roofId;
}

/** Create a standard dual-pitch gable roof from a rectangular footprint. */
export function emitGableRoof(ctx: ElementEmitterContext, storeyId: number, params: GableRoofParams): number {
  assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Thickness: params.Thickness }, 'addIfcGableRoof');
  if (!Number.isFinite(params.Slope) || params.Slope <= 0 || params.Slope >= Math.PI / 2) {
    throw new Error('addIfcGableRoof: Slope must be in radians between 0 and π/2 (e.g. Math.PI / 12 for 15°)');
  }

  const overhang = params.Overhang ?? 0;
  if (!Number.isFinite(overhang) || overhang < 0) {
    throw new Error('addIfcGableRoof: Overhang must be a finite number >= 0');
  }

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  const cosSlope = Math.cos(params.Slope);
  const sinSlope = Math.sin(params.Slope);
  const ridgeAlongX = params.Width >= params.Depth;
  const span = ridgeAlongX ? params.Depth : params.Width;
  const ridgeLength = (ridgeAlongX ? params.Width : params.Depth) + (overhang * 2);
  const run = (span / 2) + overhang;
  const rise = run * Math.tan(params.Slope);
  const slopedRun = run / cosSlope;

  const createRoofPlane = (center: Point3D, runDir: Point3D, ridgeDir: Point3D): number => {
    const originId = emitCartesianPoint(ctx.emit, center);
    const axisId = emitDirection(ctx.emit, vecNorm(vecCross(runDir, ridgeDir)));
    const refDirId = emitDirection(ctx.emit, runDir);
    const axis2Id = emitAxis2Placement3D(ctx.emit, originId, axisId, refDirId);
    const profileId = emitRectangleProfile(ctx.emit, slopedRun, ridgeLength);
    return emitExtrudedAreaSolid(ctx, profileId, params.Thickness, undefined, axis2Id);
  };

  const solids = ridgeAlongX
    ? [
        createRoofPlane(
          [params.Width / 2, (params.Depth / 4) - (overhang / 2), rise / 2],
          [0, -cosSlope, -sinSlope],
          [1, 0, 0],
        ),
        createRoofPlane(
          [params.Width / 2, ((params.Depth * 3) / 4) + (overhang / 2), rise / 2],
          [0, cosSlope, -sinSlope],
          [-1, 0, 0],
        ),
      ]
    : [
        createRoofPlane(
          [(params.Width / 4) - (overhang / 2), params.Depth / 2, rise / 2],
          [-cosSlope, 0, -sinSlope],
          [0, -1, 0],
        ),
        createRoofPlane(
          [((params.Width * 3) / 4) + (overhang / 2), params.Depth / 2, rise / 2],
          [cosSlope, 0, -sinSlope],
          [0, 1, 0],
        ),
      ];

  const prodShapeId = emitBodyProductShape(ctx, solids);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Gable Roof';
  const { desc, objType, tag } = formatElementAttrs(params);

  const roofId = ctx.emit(
    'IFCROOF',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.GABLE_ROOF.`,
  );

  ctx.registerElement(storeyId, roofId, 'IfcRoof', name, solids);
  return roofId;
}
