/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening, door, window, ramp, and railing STEP emitters for `IfcCreator`.
 */

import type {
  DoorParams, Point3D, RailingParams, RampParams, RectangularOpening,
  WallDoorParams, WallWindowParams, WindowParams,
} from './types.js';
import {
  assertFinitePoint3, assertPositiveFinite, esc, num, vecNorm,
} from './ifc-creator-math.js';
import {
  type ElementEmitterContext,
  computeRefDirection,
  emitAxis2Placement3D,
  emitBodyProductShape,
  emitCartesianPoint,
  emitDirection,
  emitExtrudedAreaSolid,
  emitLocalPlacement,
  emitRectangleProfile,
  formatElementAttrs,
} from './ifc-creator-geometry.js';

/**
 * Add an opening in a wall.
 * Opening Position: [distance_along_wall, 0, sill_height]
 * The opening extrudes through the wall perpendicular to its face (local Y).
 */
export function emitWallOpening(
  ctx: ElementEmitterContext,
  hostId: number,
  hostPlacementId: number,
  opening: RectangularOpening,
  wallThickness: number,
): number {
  // In wall local CS: X = along wall, Y = thickness, Z = up.
  // Flip Axis = [0,-1,0] so local X = [1,0,0], local Y = [0,0,1] (up), local Z = [0,-1,0] (through wall).
  const openingOriginId = emitCartesianPoint(ctx.emit, [
    opening.Position[0],
    wallThickness / 2 + 0.05,
    opening.Position[2],
  ]);
  const openingAxisId = emitDirection(ctx.emit, [0, -1, 0]);
  const openingRefDirId = emitDirection(ctx.emit, [1, 0, 0]);
  const openingAxis2Id = emitAxis2Placement3D(ctx.emit, openingOriginId, openingAxisId, openingRefDirId);
  const openingPlacementId = ctx.emit('IFCLOCALPLACEMENT', `#${hostPlacementId},#${openingAxis2Id}`);

  const profileId = emitRectangleProfile(ctx.emit, opening.Width, opening.Height, [0, opening.Height / 2]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, wallThickness + 0.1);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = opening.Name ?? 'Opening';
  const openingId = ctx.emit(
    'IFCOPENINGELEMENT',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',$,$,#${openingPlacementId},#${prodShapeId},$${ctx.ifc4Only('.OPENING.')}`,
  );

  const relGlobalId = ctx.newGlobalId();
  ctx.emit('IFCRELVOIDSELEMENT', `'${relGlobalId}',${ctx.ownerRef},$,$,#${hostId},#${openingId}`);
  ctx.pushEntity(openingId, 'IfcOpeningElement', name);
  return openingId;
}

/**
 * Add an opening in a slab.
 * Opening Position: [x_offset, y_offset, 0] relative to slab placement.
 * The opening extrudes through the slab along Z.
 */
export function emitSlabOpening(
  ctx: ElementEmitterContext,
  hostId: number,
  hostPlacementId: number,
  opening: RectangularOpening,
  slabThickness: number,
): number {
  const placementId = emitLocalPlacement(ctx.emit, hostPlacementId, { Location: opening.Position });
  const profileId = emitRectangleProfile(ctx.emit, opening.Width, opening.Height);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, slabThickness + 0.1);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = opening.Name ?? 'Opening';
  const openingId = ctx.emit(
    'IFCOPENINGELEMENT',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',$,$,#${placementId},#${prodShapeId},$${ctx.ifc4Only('.OPENING.')}`,
  );

  const relGlobalId = ctx.newGlobalId();
  ctx.emit('IFCRELVOIDSELEMENT', `'${relGlobalId}',${ctx.ownerRef},$,$,#${hostId},#${openingId}`);
  ctx.pushEntity(openingId, 'IfcOpeningElement', name);
  return openingId;
}

function emitHostedWallFillPlacement(
  ctx: ElementEmitterContext,
  hostPlacementId: number,
  position: Point3D,
  wallThickness: number,
): number {
  const originId = emitCartesianPoint(ctx.emit, [position[0], wallThickness / 2, position[2]]);
  const axisId = emitDirection(ctx.emit, [0, -1, 0]);
  const refDirId = emitDirection(ctx.emit, [1, 0, 0]);
  const axis2Id = emitAxis2Placement3D(ctx.emit, originId, axisId, refDirId);
  return ctx.emit('IFCLOCALPLACEMENT', `#${hostPlacementId},#${axis2Id}`);
}

/** Create a door hosted in a wall opening and aligned to the host wall. */
export function emitWallDoor(ctx: ElementEmitterContext, wallId: number, params: WallDoorParams): number {
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcWallDoor');
  const { storeyId, placementId, wallThickness } = ctx.getHostedWallInfo(wallId);
  const thickness = params.Thickness ?? wallThickness;
  assertPositiveFinite({ Thickness: thickness }, 'addIfcWallDoor');

  const openingId = emitWallOpening(
    ctx,
    wallId,
    placementId,
    {
      Name: params.Name ? `${params.Name} Opening` : 'Door Opening',
      Width: params.Width,
      Height: params.Height,
      Position: params.Position,
    },
    wallThickness,
  );

  const doorPlacementId = emitHostedWallFillPlacement(ctx, placementId, params.Position, wallThickness);
  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Height, [0, params.Height / 2]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Door';
  const { desc, objType, tag } = formatElementAttrs(params);
  const opType = params.OperationType ?? 'SINGLE_SWING_LEFT';
  const predType = params.PredefinedType ?? 'NOTDEFINED';

  const doorId = ctx.emit(
    'IFCDOOR',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${doorPlacementId},#${prodShapeId},${tag},${num(params.Height)},${num(params.Width)}${ctx.ifc4Only(`.${predType}.,.${opType}.,$`)}`,
  );

  ctx.addRelFillsElement(openingId, doorId);
  ctx.registerElement(storeyId, doorId, 'IfcDoor', name, [solidId]);
  return doorId;
}

/** Create a window hosted in a wall opening and aligned to the host wall. */
export function emitWallWindow(ctx: ElementEmitterContext, wallId: number, params: WallWindowParams): number {
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcWallWindow');
  const { storeyId, placementId, wallThickness } = ctx.getHostedWallInfo(wallId);
  const thickness = params.Thickness ?? wallThickness;
  assertPositiveFinite({ Thickness: thickness }, 'addIfcWallWindow');

  const openingId = emitWallOpening(
    ctx,
    wallId,
    placementId,
    {
      Name: params.Name ? `${params.Name} Opening` : 'Window Opening',
      Width: params.Width,
      Height: params.Height,
      Position: params.Position,
    },
    wallThickness,
  );

  const windowPlacementId = emitHostedWallFillPlacement(ctx, placementId, params.Position, wallThickness);
  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Height, [0, params.Height / 2]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Window';
  const { desc, objType, tag } = formatElementAttrs(params);
  const partType = params.PartitioningType ?? 'SINGLE_PANEL';

  const windowId = ctx.emit(
    'IFCWINDOW',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${windowPlacementId},#${prodShapeId},${tag},${num(params.Height)},${num(params.Width)}${ctx.ifc4Only(`.NOTDEFINED.,.${partType}.,$`)}`,
  );

  ctx.addRelFillsElement(openingId, windowId);
  ctx.registerElement(storeyId, windowId, 'IfcWindow', name, [solidId]);
  return windowId;
}

/** Create a standalone door element. */
export function emitDoor(ctx: ElementEmitterContext, storeyId: number, params: DoorParams): number {
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcDoor');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), { Location: params.Position });

  const thickness = params.Thickness ?? 0.05;
  assertPositiveFinite({ Thickness: thickness }, 'addIfcDoor');
  const profileId = emitRectangleProfile(ctx.emit, params.Width, thickness);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Door';
  const { desc, objType, tag } = formatElementAttrs(params);
  const opType = params.OperationType ?? 'SINGLE_SWING_LEFT';
  const predType = params.PredefinedType ?? 'NOTDEFINED';

  const doorId = ctx.emit(
    'IFCDOOR',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},${num(params.Height)},${num(params.Width)}${ctx.ifc4Only(`.${predType}.,.${opType}.,$`)}`,
  );

  ctx.registerElement(storeyId, doorId, 'IfcDoor', name, [solidId]);
  return doorId;
}

/** Create a standalone window element. */
export function emitWindow(ctx: ElementEmitterContext, storeyId: number, params: WindowParams): number {
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcWindow');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), { Location: params.Position });

  const thickness = params.Thickness ?? 0.05;
  assertPositiveFinite({ Thickness: thickness }, 'addIfcWindow');
  const profileId = emitRectangleProfile(ctx.emit, params.Width, thickness);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Window';
  const { desc, objType, tag } = formatElementAttrs(params);
  const partType = params.PartitioningType ?? 'SINGLE_PANEL';

  const windowId = ctx.emit(
    'IFCWINDOW',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},${num(params.Height)},${num(params.Width)}${ctx.ifc4Only(`.NOTDEFINED.,.${partType}.,$`)}`,
  );

  ctx.registerElement(storeyId, windowId, 'IfcWindow', name, [solidId]);
  return windowId;
}

/** Create a ramp. Position is the low end; Rise optionally inclines the ramp. */
export function emitRamp(ctx: ElementEmitterContext, storeyId: number, params: RampParams): number {
  assertPositiveFinite({ Width: params.Width, Length: params.Length, Thickness: params.Thickness }, 'addIfcRamp');
  const rise = params.Rise ?? 0;
  if (!Number.isFinite(rise)) throw new Error('addIfcRamp: Rise must be a finite number');
  let axis: Point3D = [0, 0, 1];
  let refDir: Point3D = [1, 0, 0];
  if (rise > 0) {
    const slopeAngle = Math.atan2(rise, params.Length);
    axis = [Math.sin(slopeAngle), 0, Math.cos(slopeAngle)];
    refDir = [Math.cos(slopeAngle), 0, -Math.sin(slopeAngle)];
  }

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
    Axis: axis,
    RefDirection: refDir,
  });

  const profileId = emitRectangleProfile(
    ctx.emit,
    params.Length,
    params.Width,
    [params.Length / 2, params.Width / 2],
  );
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Ramp';
  const { desc, objType, tag } = formatElementAttrs(params);

  const rampId = ctx.emit(
    'IFCRAMP',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.STRAIGHT_RUN_RAMP.`,
  );

  ctx.registerElement(storeyId, rampId, 'IfcRamp', name, [solidId]);
  return rampId;
}

/** Create a railing from Start to End with given Height. */
export function emitRailing(ctx: ElementEmitterContext, storeyId: number, params: RailingParams): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcRailing');
  assertPositiveFinite({ Height: params.Height }, 'addIfcRailing');
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const railLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  // Use identity orientation so posts can extrude vertically along world Z
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
  });

  const railWidth = params.Width ?? 0.05;
  assertPositiveFinite({ Width: railWidth }, 'addIfcRailing');

  // Rail solid — extrude along the rail direction (dir) at rail Height
  const railProfileId = emitRectangleProfile(ctx.emit, railWidth, railWidth);
  const railOriginId = emitCartesianPoint(ctx.emit, [0, 0, params.Height]);
  const railAxisId = emitDirection(ctx.emit, dir);
  const railRefId = emitDirection(ctx.emit, computeRefDirection(dir));
  const railAxis2Id = emitAxis2Placement3D(ctx.emit, railOriginId, railAxisId, railRefId);
  const railSolidId = ctx.emit('IFCEXTRUDEDAREASOLID', `#${railProfileId},#${railAxis2Id},#${ctx.dirZ},${num(railLen)}`);

  const solids: number[] = [railSolidId];

  // Vertical posts at start and end
  const postProfile = emitRectangleProfile(ctx.emit, railWidth, railWidth);

  const startPostOriginId = emitCartesianPoint(ctx.emit, [0, 0, 0]);
  const startPostAxis2Id = emitAxis2Placement3D(ctx.emit, startPostOriginId);
  const startPostId = ctx.emit('IFCEXTRUDEDAREASOLID', `#${postProfile},#${startPostAxis2Id},#${ctx.dirZ},${num(params.Height)}`);
  solids.push(startPostId);

  const endPostOriginId = emitCartesianPoint(ctx.emit, [dx, dy, dz]);
  const endPostAxis2Id = emitAxis2Placement3D(ctx.emit, endPostOriginId);
  const endPostProfile = emitRectangleProfile(ctx.emit, railWidth, railWidth);
  const endPostId = ctx.emit('IFCEXTRUDEDAREASOLID', `#${endPostProfile},#${endPostAxis2Id},#${ctx.dirZ},${num(params.Height)}`);
  solids.push(endPostId);

  const prodShapeId = emitBodyProductShape(ctx, solids);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Railing';
  const { desc, objType, tag } = formatElementAttrs(params);

  const railingId = ctx.emit(
    'IFCRAILING',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.HANDRAIL.`,
  );

  ctx.registerElement(storeyId, railingId, 'IfcRailing', name, solids);
  return railingId;
}
