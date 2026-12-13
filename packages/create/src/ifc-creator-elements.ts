/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Secondary architectural/foundation/generic element STEP emitters for `IfcCreator`:
 * plates, members, footings, piles, spaces, curtain walls, furnishings, proxies,
 * and generic / axis-extruded products.
 */

import type {
  AxisElementParams, CurtainWallParams, FootingParams, FurnishingParams,
  GenericElementParams, MemberParams, PileParams, PlateParams, Point3D,
  ProxyParams, SpaceParams,
} from './types.js';
import {
  assertFinitePoint3, assertPositiveFinite, esc, vecCross, vecLen, vecNorm,
} from './ifc-creator-math.js';
import { genericProductTail } from './ifc-creator-predefined-type.js';
import {
  type ElementEmitterContext,
  computeRefDirection,
  emitArbitraryProfile,
  emitBodyProductShape,
  emitCircleProfile,
  emitDirection,
  emitExtrudedAreaSolid,
  emitLocalPlacement,
  emitProfileDef,
  emitRectangleProfile,
  formatElementAttrs,
} from './ifc-creator-geometry.js';

/** Create a plate (thin flat element, e.g. steel plate). */
export function emitPlate(ctx: ElementEmitterContext, storeyId: number, params: PlateParams): number {
  assertPositiveFinite({ Thickness: params.Thickness }, 'addIfcPlate');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  let profileId: number;
  if (params.Profile && params.Profile.length >= 3) {
    profileId = emitArbitraryProfile(ctx.emit, params.Profile);
  } else {
    assertPositiveFinite({ Width: params.Width, Depth: params.Depth }, 'addIfcPlate');
    profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth, [params.Width / 2, params.Depth / 2]);
  }

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Thickness);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Plate';
  const { desc, objType, tag } = formatElementAttrs(params);

  const plateId = ctx.emit(
    'IFCPLATE',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${ctx.ifc4Only('.NOTDEFINED.')}`,
  );

  ctx.registerElement(storeyId, plateId, 'IfcPlate', name, [solidId]);
  return plateId;
}

/** Create a structural member (brace, strut, etc.) from Start to End. */
export function emitMember(ctx: ElementEmitterContext, storeyId: number, params: MemberParams): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcMember');
  assertPositiveFinite({ Width: params.Width, Height: params.Height }, 'addIfcMember');
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const memberLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
    Axis: dir,
    RefDirection: computeRefDirection(dir),
  });

  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Height);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, memberLen);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Member';
  const { desc, objType, tag } = formatElementAttrs(params);

  const memberId = ctx.emit(
    'IFCMEMBER',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${ctx.ifc4Only('.NOTDEFINED.')}`,
  );

  ctx.registerElement(storeyId, memberId, 'IfcMember', name, [solidId]);
  return memberId;
}

/** Create a footing (foundation). Position is top centre, Height extends downward. */
export function emitFooting(ctx: ElementEmitterContext, storeyId: number, params: FootingParams): number {
  assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Height: params.Height }, 'addIfcFooting');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: [params.Position[0], params.Position[1], params.Position[2] - params.Height],
  });

  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Footing';
  const { desc, objType, tag } = formatElementAttrs(params);
  const predefined = params.PredefinedType ?? 'PAD_FOOTING';

  const footingId = ctx.emit(
    'IFCFOOTING',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},.${predefined}.`,
  );

  ctx.registerElement(storeyId, footingId, 'IfcFooting', name, [solidId]);
  return footingId;
}

/** Create a pile (deep foundation). Position is top, Length extends downward. */
export function emitPile(ctx: ElementEmitterContext, storeyId: number, params: PileParams): number {
  assertPositiveFinite({ Length: params.Length, Diameter: params.Diameter }, 'addIfcPile');
  if (params.RectangularDepth !== undefined) {
    assertPositiveFinite({ RectangularDepth: params.RectangularDepth }, 'addIfcPile');
  }
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: [params.Position[0], params.Position[1], params.Position[2] - params.Length],
  });

  let profileId: number;
  if (params.IsRectangular) {
    const depth = params.RectangularDepth ?? params.Diameter;
    profileId = emitRectangleProfile(ctx.emit, params.Diameter, depth);
  } else {
    profileId = emitCircleProfile(ctx.emit, params.Diameter / 2);
  }

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Length);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Pile';
  const { desc, objType, tag } = formatElementAttrs(params);

  const pileId = ctx.emit(
    'IFCPILE',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag},${ctx.schema === 'IFC2X3' ? '.NOTDEFINED.' : '.DRIVEN.'},$`,
  );

  ctx.registerElement(storeyId, pileId, 'IfcPile', name, [solidId]);
  return pileId;
}

/** Create a space (room volume). */
export function emitSpace(ctx: ElementEmitterContext, storeyId: number, params: SpaceParams): number {
  assertPositiveFinite({ Height: params.Height }, 'addIfcSpace');
  const predefined = ctx.classified(
    'IfcSpace',
    'addIfcSpace',
    params,
    'INTERNAL',
    ctx.schema === 'IFC2X3' ? 'InteriorOrExteriorSpace' : undefined,
  );
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  let profileId: number;
  if (params.Profile && params.Profile.length >= 3) {
    profileId = emitArbitraryProfile(ctx.emit, params.Profile);
  } else {
    assertPositiveFinite({ Width: params.Width, Depth: params.Depth }, 'addIfcSpace');
    profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth, [params.Width / 2, params.Depth / 2]);
  }

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Space';
  const desc = params.Description ? `'${esc(params.Description)}'` : '$';
  const objType = params.ObjectType ? `'${esc(params.ObjectType)}'` : '$';
  const longName = params.LongName ? `'${esc(params.LongName)}'` : '$';

  const spaceId = ctx.emit(
    'IFCSPACE',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${longName},.ELEMENT.${predefined},$`,
  );

  ctx.registerElement(storeyId, spaceId, 'IfcSpace', name, [solidId]);
  return spaceId;
}

/** Create a curtain wall. Thin panel from Start to End, extruded by Height. */
export function emitCurtainWall(ctx: ElementEmitterContext, storeyId: number, params: CurtainWallParams): number {
  assertFinitePoint3({ Start: params.Start, End: params.End }, 'addIfcCurtainWall');
  assertPositiveFinite({ Height: params.Height }, 'addIfcCurtainWall');
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const wallLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);
  const thickness = params.Thickness ?? 0.05;
  assertPositiveFinite({ Thickness: thickness }, 'addIfcCurtainWall');

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
    RefDirection: dir,
  });

  const profileId = emitRectangleProfile(ctx.emit, wallLen, thickness, [wallLen / 2, 0]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Curtain Wall';
  const { desc, objType, tag } = formatElementAttrs(params);

  const cwId = ctx.emit(
    'IFCCURTAINWALL',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}${ctx.ifc4Only('.NOTDEFINED.')}`,
  );

  ctx.registerElement(storeyId, cwId, 'IfcCurtainWall', name, [solidId]);
  return cwId;
}

/** Create a furnishing element (furniture/equipment bounding box). */
export function emitFurnishingElement(ctx: ElementEmitterContext, storeyId: number, params: FurnishingParams): number {
  assertPositiveFinite({ Width: params.Width, Depth: params.Depth, Height: params.Height }, 'addIfcFurnishingElement');
  const direction = params.Direction ?? 0;
  if (!Number.isFinite(direction)) throw new Error('addIfcFurnishingElement: Direction must be a finite number');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
    RefDirection: direction !== 0 ? [Math.cos(direction), Math.sin(direction), 0] : undefined,
  });

  const profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth, [params.Width / 2, params.Depth / 2]);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Furnishing';
  const { desc, objType, tag } = formatElementAttrs(params);

  const furnId = ctx.emit(
    'IFCFURNISHINGELEMENT',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId},${tag}`,
  );

  ctx.registerElement(storeyId, furnId, 'IfcFurnishingElement', name, [solidId]);
  return furnId;
}

/** Create a proxy element (generic element for custom/unclassified objects). */
export function emitBuildingElementProxy(ctx: ElementEmitterContext, storeyId: number, params: ProxyParams): number {
  assertPositiveFinite({ Height: params.Height }, 'addIfcBuildingElementProxy');
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Position,
  });

  let profileId: number;
  if (params.Profile && params.Profile.length >= 3) {
    profileId = emitArbitraryProfile(ctx.emit, params.Profile);
  } else {
    assertPositiveFinite({ Width: params.Width, Depth: params.Depth }, 'addIfcBuildingElementProxy');
    profileId = emitRectangleProfile(ctx.emit, params.Width, params.Depth, [params.Width / 2, params.Depth / 2]);
  }

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Height);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? 'Proxy';
  const desc = params.Description ? `'${esc(params.Description)}'` : '$';
  const objType = params.ObjectType ?? params.ProxyType ?? '';
  const objTypeStr = objType ? `'${esc(objType)}'` : '$';
  const tag = params.Tag ? `'${esc(params.Tag)}'` : '$';

  // IFC2X3 slot is CompositionType (no NOTDEFINED)
  const proxyId = ctx.emit(
    'IFCBUILDINGELEMENTPROXY',
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objTypeStr},#${placementId},#${prodShapeId},${tag},${ctx.schema === 'IFC2X3' ? '$' : '.NOTDEFINED.'}`,
  );

  ctx.registerElement(storeyId, proxyId, 'IfcBuildingElementProxy', name, [solidId]);
  return proxyId;
}

/** Create any IFC product a storey can hold with an extruded profile at a placement. */
export function emitGenericElement(ctx: ElementEmitterContext, storeyId: number, params: GenericElementParams): number {
  const tag = params.Tag ? `'${esc(params.Tag)}'` : '$';
  const ifcType = params.IfcType.toUpperCase();
  const tail = genericProductTail(ctx.schema, ifcType, 'addElement', tag, params.PredefinedType, params.ObjectType);
  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), params.Placement);
  const profileId = emitProfileDef(ctx, params.Profile);

  const extrusionDirId = params.ExtrusionDirection
    ? emitDirection(ctx.emit, params.ExtrusionDirection)
    : undefined;

  const solidId = emitExtrudedAreaSolid(ctx, profileId, params.Depth, extrusionDirId);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? params.IfcType;
  const desc = params.Description ? `'${esc(params.Description)}'` : '$';
  const objType = params.ObjectType ? `'${esc(params.ObjectType)}'` : '$';

  // The STEP keyword is upper case whatever the caller's spelling (#11577).
  const elementId = ctx.emit(
    ifcType,
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId}${tail}`,
  );

  ctx.registerElement(storeyId, elementId, params.IfcType, name, [solidId]);
  return elementId;
}

/** Create any IFC product a storey can hold extruded along an axis (Start → End). */
export function emitAxisElement(ctx: ElementEmitterContext, storeyId: number, params: AxisElementParams): number {
  const tag = params.Tag ? `'${esc(params.Tag)}'` : '$';
  const ifcType = params.IfcType.toUpperCase();
  const tail = genericProductTail(ctx.schema, ifcType, 'addAxisElement', tag, params.PredefinedType, params.ObjectType);
  const dx = params.End[0] - params.Start[0];
  const dy = params.End[1] - params.Start[1];
  const dz = params.End[2] - params.Start[2];
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const dir: Point3D = vecNorm([dx, dy, dz]);

  let perp: Point3D = vecCross(dir, [0, 0, 1]);
  if (vecLen(perp) < 1e-6) {
    perp = vecCross(dir, [1, 0, 0]);
  }
  perp = vecNorm(perp);

  const placementId = emitLocalPlacement(ctx.emit, ctx.getStoreyPlacement(storeyId), {
    Location: params.Start,
    Axis: dir,
    RefDirection: perp,
  });

  const profileId = emitProfileDef(ctx, params.Profile);
  const solidId = emitExtrudedAreaSolid(ctx, profileId, length);
  const prodShapeId = emitBodyProductShape(ctx, [solidId]);

  const globalId = ctx.newGlobalId();
  const name = params.Name ?? params.IfcType;
  const desc = params.Description ? `'${esc(params.Description)}'` : '$';
  const objType = params.ObjectType ? `'${esc(params.ObjectType)}'` : '$';

  const elementId = ctx.emit(
    ifcType,
    `'${globalId}',${ctx.ownerRef},'${esc(name)}',${desc},${objType},#${placementId},#${prodShapeId}${tail}`,
  );

  ctx.registerElement(storeyId, elementId, params.IfcType, name, [solidId]);
  return elementId;
}
