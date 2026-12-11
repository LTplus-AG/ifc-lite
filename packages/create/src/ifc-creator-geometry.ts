/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level STEP geometry, placement, profile, and solid emitters for `IfcCreator`,
 * plus the shared `ElementEmitterContext` used by building-element domain writers.
 */

import type {
  Point2D, Point3D, Placement3D, ProfileDef, ElementAttributes,
} from './types.js';
import type { EmitEntity } from './ifc-creator-cost.js';
import {
  esc, num, vecNorm, vecCross, assertFinitePoint3, completePlacementAxes,
} from './ifc-creator-math.js';

/** Low-level STEP geometry callbacks & shared context refs owned by `IfcCreator`. */
export interface GeometryContext {
  emit: EmitEntity;
  dirZ: number;
  subContextBody: number;
  subContextAxis: number;
  ifc4Only: (value: string) => string;
  ifc2x3Only: (value: string) => string;
}

/** Narrow creator surface shared by building-element domain emitters. */
export interface ElementEmitterContext extends GeometryContext {
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  ownerRef: string;
  newGlobalId: () => string;
  getStoreyPlacement: (storeyId: number) => number;
  classified: (
    entity: string,
    op: string,
    params: { PredefinedType?: string; ObjectType?: string },
    fallback: string,
    attribute?: string,
  ) => string;
  registerElement: (
    storeyId: number,
    elementId: number,
    type: string,
    name: string,
    solids: number[],
  ) => void;
  registerWall: (wallId: number, placementId: number, thickness: number) => void;
  getHostedWallInfo: (wallId: number) => { storeyId: number; placementId: number; wallThickness: number };
  addRelFillsElement: (openingId: number, fillingId: number) => void;
  pushEntity: (expressId: number, type: string, name: string) => void;
}

/** Format standard optional STEP string fields (`Description`, `ObjectType`, `Tag`). */
export function formatElementAttrs(params: ElementAttributes): { desc: string; objType: string; tag: string } {
  return {
    desc: params.Description ? `'${esc(params.Description)}'` : '$',
    objType: params.ObjectType ? `'${esc(params.ObjectType)}'` : '$',
    tag: params.Tag ? `'${esc(params.Tag)}'` : '$',
  };
}

/** Compute a stable RefDirection perpendicular to a given Axis. */
export function computeRefDirection(axis: Point3D): Point3D {
  const up: Point3D = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return vecNorm(vecCross(up, axis));
}

// Every builder's Position/Start/opening point is written here (#5217).
export function emitCartesianPoint(emit: EmitEntity, p: Point3D): number {
  assertFinitePoint3({ IfcCartesianPoint: p }, 'IfcCreator');
  return emit('IFCCARTESIANPOINT', `(${num(p[0])},${num(p[1])},${num(p[2])})`);
}

export function emitCartesianPoint2D(emit: EmitEntity, p: Point2D): number {
  if (!p.every(Number.isFinite)) {
    throw new Error('IfcCreator: IfcCartesianPoint must have finite coordinates');
  }
  return emit('IFCCARTESIANPOINT', `(${num(p[0])},${num(p[1])})`);
}

export function emitDirection(emit: EmitEntity, d: Point3D): number {
  return emit('IFCDIRECTION', `(${num(d[0])},${num(d[1])},${num(d[2])})`);
}

export function emitAxis2Placement3D(
  emit: EmitEntity,
  originId: number,
  axisId?: number,
  refDirId?: number,
): number {
  const axis = axisId ? `#${axisId}` : '$';
  const refDir = refDirId ? `#${refDirId}` : '$';
  return emit('IFCAXIS2PLACEMENT3D', `#${originId},${axis},${refDir}`);
}

export function emitLocalPlacement(emit: EmitEntity, relativeTo: number, placement: Placement3D): number {
  const originId = emitCartesianPoint(emit, placement.Location);
  const axes = completePlacementAxes(placement.Axis, placement.RefDirection); // both or neither (#5469)
  const axis2Id = emitAxis2Placement3D(
    emit,
    originId,
    axes && emitDirection(emit, axes.Axis),
    axes && emitDirection(emit, axes.RefDirection),
  );
  return emit('IFCLOCALPLACEMENT', `#${relativeTo},#${axis2Id}`);
}

function emitAxis2Placement2D(emit: EmitEntity, center: Point2D = [0, 0]): number {
  const profileOriginId = emitCartesianPoint2D(emit, center);
  return emit('IFCAXIS2PLACEMENT2D', `#${profileOriginId},$`);
}

export function emitRectangleProfile(
  emit: EmitEntity,
  xDim: number,
  yDim: number,
  center?: Point2D,
): number {
  const profileAxis2dId = emitAxis2Placement2D(emit, [center?.[0] ?? 0, center?.[1] ?? 0]);
  return emit('IFCRECTANGLEPROFILEDEF', `.AREA.,$,#${profileAxis2dId},${num(xDim)},${num(yDim)}`);
}

export function emitCircleProfile(emit: EmitEntity, radius: number): number {
  const profileAxis2dId = emitAxis2Placement2D(emit);
  return emit('IFCCIRCLEPROFILEDEF', `.AREA.,$,#${profileAxis2dId},${num(radius)}`);
}

export function emitCircleHollowProfile(
  emit: EmitEntity,
  radius: number,
  wallThickness: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(emit);
  return emit('IFCCIRCLEHOLLOWPROFILEDEF', `.AREA.,$,#${profileAxis2dId},${num(radius)},${num(wallThickness)}`);
}

export function emitIShapeProfile(
  ctx: GeometryContext,
  overallWidth: number,
  overallDepth: number,
  webThickness: number,
  flangeThickness: number,
  filletRadius?: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(ctx.emit);
  const fillet = filletRadius !== undefined ? num(filletRadius) : '$';
  return ctx.emit(
    'IFCISHAPEPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(overallWidth)},${num(overallDepth)},${num(webThickness)},${num(flangeThickness)},${fillet}${ctx.ifc4Only('$,$')}`,
  );
}

export function emitLShapeProfile(
  ctx: GeometryContext,
  depth: number,
  width: number,
  thickness: number,
  filletRadius?: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(ctx.emit);
  const fillet = filletRadius !== undefined ? num(filletRadius) : '$';
  return ctx.emit(
    'IFCLSHAPEPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(depth)},${num(width)},${num(thickness)},${fillet},$,$${ctx.ifc2x3Only('$,$')}`,
  );
}

export function emitTShapeProfile(
  ctx: GeometryContext,
  flangeWidth: number,
  depth: number,
  webThickness: number,
  flangeThickness: number,
  filletRadius?: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(ctx.emit);
  const fillet = filletRadius !== undefined ? num(filletRadius) : '$';
  return ctx.emit(
    'IFCTSHAPEPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(depth)},${num(flangeWidth)},${num(webThickness)},${num(flangeThickness)},${fillet},$,$,$,$${ctx.ifc2x3Only('$')}`,
  );
}

export function emitUShapeProfile(
  ctx: GeometryContext,
  depth: number,
  flangeWidth: number,
  webThickness: number,
  flangeThickness: number,
  filletRadius?: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(ctx.emit);
  const fillet = filletRadius !== undefined ? num(filletRadius) : '$';
  return ctx.emit(
    'IFCUSHAPEPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(depth)},${num(flangeWidth)},${num(webThickness)},${num(flangeThickness)},${fillet},$,$${ctx.ifc2x3Only('$')}`,
  );
}

export function emitCShapeProfile(
  ctx: GeometryContext,
  depth: number,
  width: number,
  wallThickness: number,
  girth: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(ctx.emit);
  return ctx.emit(
    'IFCCSHAPEPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(depth)},${num(width)},${num(wallThickness)},${num(girth)},$${ctx.ifc2x3Only('$')}`,
  );
}

export function emitRectangleHollowProfile(
  emit: EmitEntity,
  xDim: number,
  yDim: number,
  wallThickness: number,
  innerFilletRadius?: number,
  outerFilletRadius?: number,
): number {
  const profileAxis2dId = emitAxis2Placement2D(emit);
  const inner = innerFilletRadius !== undefined ? num(innerFilletRadius) : '$';
  const outer = outerFilletRadius !== undefined ? num(outerFilletRadius) : '$';
  return emit(
    'IFCRECTANGLEHOLLOWPROFILEDEF',
    `.AREA.,$,#${profileAxis2dId},${num(xDim)},${num(yDim)},${num(wallThickness)},${inner},${outer}`,
  );
}

export function emitArbitraryProfile(emit: EmitEntity, points: Point2D[]): number {
  const pointIds = points.map(p => emitCartesianPoint2D(emit, p));
  if (points.length > 0) {
    pointIds.push(pointIds[0]); // close the polyline
  }
  const refs = pointIds.map(id => `#${id}`).join(',');
  const polylineId = emit('IFCPOLYLINE', `(${refs})`);
  return emit('IFCARBITRARYCLOSEDPROFILEDEF', `.AREA.,$,#${polylineId}`);
}

export function emitExtrudedAreaSolid(
  ctx: GeometryContext,
  profileId: number,
  depth: number,
  extrusionDir?: number,
  positionId?: number,
): number {
  const axis2Id = positionId ?? (() => {
    const originId = emitCartesianPoint(ctx.emit, [0, 0, 0]);
    return emitAxis2Placement3D(ctx.emit, originId);
  })();
  const dirRef = extrusionDir ?? ctx.dirZ;
  return ctx.emit('IFCEXTRUDEDAREASOLID', `#${profileId},#${axis2Id},#${dirRef},${num(depth)}`);
}

export function emitShapeRepresentation(
  ctx: GeometryContext,
  repType: string,
  itemIds: number[],
): number {
  const contextRef = repType === 'Axis' ? ctx.subContextAxis : ctx.subContextBody;
  const refs = itemIds.map(id => `#${id}`).join(',');
  const repIdentifier = repType === 'Axis' ? 'Axis' : 'Body';
  const repTypeName = itemIds.length > 1 ? 'SolidModel' : 'SweptSolid';
  return ctx.emit('IFCSHAPEREPRESENTATION', `#${contextRef},'${repIdentifier}','${repTypeName}',(${refs})`);
}

export function emitProductDefinitionShape(emit: EmitEntity, repIds: number[]): number {
  const refs = repIds.map(id => `#${id}`).join(',');
  return emit('IFCPRODUCTDEFINITIONSHAPE', `$,$,(${refs})`);
}

/** Wrap one or more body solids into an IfcShapeRepresentation + IfcProductDefinitionShape. */
export function emitBodyProductShape(ctx: GeometryContext, solidIds: number[]): number {
  const shapeId = emitShapeRepresentation(ctx, 'Body', solidIds);
  return emitProductDefinitionShape(ctx.emit, [shapeId]);
}

/** Dispatch a `ProfileDef` union to the matching STEP profile emitter. */
export function emitProfileDef(ctx: GeometryContext, profile: ProfileDef): number {
  if ('OuterCurve' in profile) {
    return emitArbitraryProfile(ctx.emit, profile.OuterCurve);
  }
  if ('Radius' in profile && 'WallThickness' in profile) {
    return emitCircleHollowProfile(ctx.emit, profile.Radius, profile.WallThickness);
  }
  if ('Radius' in profile) {
    return emitCircleProfile(ctx.emit, profile.Radius);
  }
  if ('OverallWidth' in profile && 'WebThickness' in profile) {
    return emitIShapeProfile(
      ctx,
      profile.OverallWidth,
      profile.OverallDepth,
      profile.WebThickness,
      profile.FlangeThickness,
      profile.FilletRadius,
    );
  }
  // T-shape and U-shape are structurally identical — use Shape discriminator
  if ('Shape' in profile && (profile as { Shape: string }).Shape === 'IfcTShapeProfileDef') {
    const p = profile as { FlangeWidth: number; Depth: number; WebThickness: number; FlangeThickness: number; FilletRadius?: number };
    return emitTShapeProfile(ctx, p.FlangeWidth, p.Depth, p.WebThickness, p.FlangeThickness, p.FilletRadius);
  }
  if ('Shape' in profile && (profile as { Shape: string }).Shape === 'IfcUShapeProfileDef') {
    const p = profile as { Depth: number; FlangeWidth: number; WebThickness: number; FlangeThickness: number; FilletRadius?: number };
    return emitUShapeProfile(ctx, p.Depth, p.FlangeWidth, p.WebThickness, p.FlangeThickness, p.FilletRadius);
  }
  if ('Girth' in profile) {
    const p = profile as { Depth: number; Width: number; WallThickness: number; Girth: number };
    return emitCShapeProfile(ctx, p.Depth, p.Width, p.WallThickness, p.Girth);
  }
  if ('XDim' in profile && 'YDim' in profile && 'WallThickness' in profile) {
    const p = profile as { XDim: number; YDim: number; WallThickness: number; InnerFilletRadius?: number; OuterFilletRadius?: number };
    return emitRectangleHollowProfile(ctx.emit, p.XDim, p.YDim, p.WallThickness, p.InnerFilletRadius, p.OuterFilletRadius);
  }
  if ('XDim' in profile && 'YDim' in profile) {
    return emitRectangleProfile(ctx.emit, profile.XDim, profile.YDim);
  }
  if ('Depth' in profile && 'Width' in profile && 'Thickness' in profile) {
    const p = profile as { Depth: number; Width: number; Thickness: number; FilletRadius?: number };
    return emitLShapeProfile(ctx, p.Depth, p.Width, p.Thickness, p.FilletRadius);
  }
  throw new Error('Unrecognized profile shape — ensure ProfileType is "AREA" and required fields are set');
}
