/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Profiled structural element STEP emitters for `IfcCreator`:
 * circular/hollow columns and I/L/T/U/hollow-rectangle beams & members.
 */

import type { ElementAttributes, Point3D } from './types.js';
import {
  assertFinitePoint3, assertPositiveFinite, esc, vecNorm,
} from './ifc-creator-math.js';
import {
  type ElementEmitterContext,
  computeRefDirection,
  emitBodyProductShape,
  emitCircleHollowProfile,
  emitCircleProfile,
  emitExtrudedAreaSolid,
  emitIShapeProfile,
  emitLShapeProfile,
  emitLocalPlacement,
  emitRectangleHollowProfile,
  emitTShapeProfile,
  emitUShapeProfile,
  formatElementAttrs,
} from './ifc-creator-geometry.js';

export type CircularColumnParams = {
  Position: Point3D;
  Radius: number;
  Height: number;
} & ElementAttributes;

export type HollowCircularColumnParams = {
  Position: Point3D;
  Radius: number;
  WallThickness: number;
  Height: number;
} & ElementAttributes;

export type IShapeBeamParams = {
  Start: Point3D;
  End: Point3D;
  OverallWidth: number;
  OverallDepth: number;
  WebThickness: number;
  FlangeThickness: number;
  FilletRadius?: number;
} & ElementAttributes;

export type LShapeMemberParams = {
  Start: Point3D;
  End: Point3D;
  Depth: number;
  Width: number;
  Thickness: number;
  FilletRadius?: number;
} & ElementAttributes;

export type TShapeMemberParams = {
  Start: Point3D;
  End: Point3D;
  FlangeWidth: number;
  Depth: number;
  WebThickness: number;
  FlangeThickness: number;
  FilletRadius?: number;
} & ElementAttributes;

export type UShapeMemberParams = {
  Start: Point3D;
  End: Point3D;
  Depth: number;
  FlangeWidth: number;
  WebThickness: number;
  FlangeThickness: number;
  FilletRadius?: number;
} & ElementAttributes;

export type RectangleHollowBeamParams = {
  Start: Point3D;
  End: Point3D;
  XDim: number;
  YDim: number;
  WallThickness: number;
  InnerFilletRadius?: number;
  OuterFilletRadius?: number;
} & ElementAttributes;

/** Shared emitter for vertical profiled columns (`IFCCOLUMN` with `.COLUMN.`). */
function emitProfiledColumn(
  ctx: ElementEmitterContext,
  storeyId: number,
  position: Point3D,
  height: number,
  attrs: ElementAttributes,
  emitProfile: () => number,
): number {
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), { Location: position });
  const profileId = emitProfile();
  const solidId = emitExtrudedAreaSolid(ctx, profileId, height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = attrs.Name ?? 'Column';
  const { desc, objType, tag } = formatElementAttrs(attrs);

  const colId = ctx.emit(
    'IFCCOLUMN',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${ctx.ifc4Only('.COLUMN.')}`,
  );

  ctx.registerElement(storeyId, colId, 'IfcColumn', name, [solidId]);
  return colId;
}

/** Shared emitter for axis-aligned profiled beams and members. */
function emitAxisProfiledElement(
  ctx: ElementEmitterContext,
  storeyId: number,
  start: Point3D,
  end: Point3D,
  attrs: ElementAttributes,
  spec: { stepType: 'IFCBEAM' | 'IFCMEMBER'; typeName: 'IfcBeam' | 'IfcMember'; defaultName: string; predefined: string },
  emitProfile: () => number,
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: start,
    Axis: dir,
    RefDirection: computeRefDirection(dir),
  });

  const profileId = emitProfile();
  const solidId = emitExtrudedAreaSolid(ctx, profileId, length);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = attrs.Name ?? spec.defaultName;
  const { desc, objType, tag } = formatElementAttrs(attrs);

  const entityId = ctx.emit(
    spec.stepType,
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${ctx.ifc4Only(spec.predefined)}`,
  );

  ctx.registerElement(storeyId, entityId, spec.typeName, name, [solidId]);
  return entityId;
}

const BEAM_SPEC = { stepType: 'IFCBEAM', typeName: 'IfcBeam', defaultName: 'Beam', predefined: '.BEAM.' } as const;
const MEMBER_SPEC = { stepType: 'IFCMEMBER', typeName: 'IfcMember', defaultName: 'Member', predefined: '.NOTDEFINED.' } as const;

export function emitCircularColumn(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: CircularColumnParams,
): number {
  assertPositiveFinite({ Radius: params.Radius, Height: params.Height }, 'addIfcCircularColumn');
  return emitProfiledColumn(ctx, storeyId, params.Position, params.Height, params, () =>
    emitCircleProfile(ctx.emit, params.Radius),
  );
}

export function emitHollowCircularColumn(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: HollowCircularColumnParams,
): number {
  assertPositiveFinite(
    { Radius: params.Radius, WallThickness: params.WallThickness, Height: params.Height },
    'addIfcHollowCircularColumn',
  );
  return emitProfiledColumn(ctx, storeyId, params.Position, params.Height, params, () =>
    emitCircleHollowProfile(ctx.emit, params.Radius, params.WallThickness),
  );
}

export function emitIShapeBeam(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: IShapeBeamParams,
): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcIShapeBeam');
  assertPositiveFinite({
    OverallWidth: params.OverallWidth,
    OverallDepth: params.OverallDepth,
    WebThickness: params.WebThickness,
    FlangeThickness: params.FlangeThickness,
  }, 'addIfcIShapeBeam');
  if (params.FilletRadius !== undefined) {
    assertPositiveFinite({ FilletRadius: params.FilletRadius }, 'addIfcIShapeBeam');
  }
  return emitAxisProfiledElement(ctx, storeyId, params.Start, params.End, params, BEAM_SPEC, () =>
    emitIShapeProfile(
      ctx,
      params.OverallWidth,
      params.OverallDepth,
      params.WebThickness,
      params.FlangeThickness,
      params.FilletRadius,
    ),
  );
}

export function emitLShapeMember(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: LShapeMemberParams,
): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcLShapeMember');
  assertPositiveFinite(
    { Depth: params.Depth, Width: params.Width, Thickness: params.Thickness },
    'addIfcLShapeMember',
  );
  if (params.FilletRadius !== undefined) {
    assertPositiveFinite({ FilletRadius: params.FilletRadius }, 'addIfcLShapeMember');
  }
  return emitAxisProfiledElement(ctx, storeyId, params.Start, params.End, params, MEMBER_SPEC, () =>
    emitLShapeProfile(ctx, params.Depth, params.Width, params.Thickness, params.FilletRadius),
  );
}

export function emitTShapeMember(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: TShapeMemberParams,
): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcTShapeMember');
  assertPositiveFinite({
    FlangeWidth: params.FlangeWidth,
    Depth: params.Depth,
    WebThickness: params.WebThickness,
    FlangeThickness: params.FlangeThickness,
  }, 'addIfcTShapeMember');
  if (params.FilletRadius !== undefined) {
    assertPositiveFinite({ FilletRadius: params.FilletRadius }, 'addIfcTShapeMember');
  }
  return emitAxisProfiledElement(ctx, storeyId, params.Start, params.End, params, MEMBER_SPEC, () =>
    emitTShapeProfile(
      ctx,
      params.FlangeWidth,
      params.Depth,
      params.WebThickness,
      params.FlangeThickness,
      params.FilletRadius,
    ),
  );
}

export function emitUShapeMember(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: UShapeMemberParams,
): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcUShapeMember');
  assertPositiveFinite({
    Depth: params.Depth,
    FlangeWidth: params.FlangeWidth,
    WebThickness: params.WebThickness,
    FlangeThickness: params.FlangeThickness,
  }, 'addIfcUShapeMember');
  if (params.FilletRadius !== undefined) {
    assertPositiveFinite({ FilletRadius: params.FilletRadius }, 'addIfcUShapeMember');
  }
  return emitAxisProfiledElement(ctx, storeyId, params.Start, params.End, params, MEMBER_SPEC, () =>
    emitUShapeProfile(
      ctx,
      params.Depth,
      params.FlangeWidth,
      params.WebThickness,
      params.FlangeThickness,
      params.FilletRadius,
    ),
  );
}

export function emitRectangleHollowBeam(
  ctx: ElementEmitterContext,
  storeyId: number,
  params: RectangleHollowBeamParams,
): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcRectangleHollowBeam');
  assertPositiveFinite(
    { XDim: params.XDim, YDim: params.YDim, WallThickness: params.WallThickness },
    'addIfcRectangleHollowBeam',
  );
  if (params.InnerFilletRadius !== undefined) {
    assertPositiveFinite({ InnerFilletRadius: params.InnerFilletRadius }, 'addIfcRectangleHollowBeam');
  }
  if (params.OuterFilletRadius !== undefined) {
    assertPositiveFinite({ OuterFilletRadius: params.OuterFilletRadius }, 'addIfcRectangleHollowBeam');
  }
  return emitAxisProfiledElement(ctx, storeyId, params.Start, params.End, params, BEAM_SPEC, () =>
    emitRectangleHollowProfile(
      ctx.emit,
      params.XDim,
      params.YDim,
      params.WallThickness,
      params.InnerFilletRadius,
      params.OuterFilletRadius,
    ),
  );
}
