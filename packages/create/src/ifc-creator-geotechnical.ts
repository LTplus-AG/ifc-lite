/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geotechnical IFC4X3 emitters for `IfcCreator` (`IfcBorehole`,
 * `IfcGeotechnicalStratum`, and their `IfcRelAggregates` decomposition).
 *
 * Mirrors `ifc-creator-terrain.ts`: the creator keeps the spatial spine,
 * express-id allocator, styling, materials, and STEP serializer, and hands
 * this module a narrow context.
 *
 * Coordinate contract:
 * - Borehole `Location` is `(easting, northing, elevation)` in metres in the
 *   model's local engineering frame (placed relative to the site placement).
 * - Stratum `TopDepth` and `BaseDepth` are positive downward from the
 *   borehole collar (`0 <= TopDepth < BaseDepth`). Each stratum is placed
 *   relative to its parent borehole at `(0, 0, -BaseDepth)` and extruded
 *   upward along `+Z` by `BaseDepth - TopDepth` so it spans
 *   `[-BaseDepth, -TopDepth]` relative to the collar with outward normals.
 */

import { assertFinitePoint3, assertPositiveFinite, esc, optStr } from './ifc-creator-math.js';
import {
  emitAxis2Placement3D,
  emitBodyProductShape,
  emitCartesianPoint,
  emitCircleProfile,
  emitExtrudedAreaSolid,
  emitLocalPlacement,
  emitProductDefinitionShape,
  type GeometryContext,
} from './ifc-creator-geometry.js';

/** IFC4X3 `IfcGeotechnicalStratumTypeEnum` values. */
export type GeotechnicalStratumPredefinedType =
  | 'SOLID'
  | 'VOID'
  | 'WATER'
  | 'USERDEFINED'
  | 'NOTDEFINED';

const VALID_STRATUM_TYPES: ReadonlySet<string> = new Set([
  'SOLID',
  'VOID',
  'WATER',
  'USERDEFINED',
  'NOTDEFINED',
]);

/** Parameters for creating an IFC4X3 `IfcBorehole`. */
export interface BoreholeParams {
  Name: string;
  Description?: string | null;
  ObjectType?: string | null;
  Tag?: string | null;
  GlobalId?: string;
  /** Borehole collar `(easting, northing, elevation)` in metres, relative to site. */
  Location: readonly [number, number, number];
  /** Total drilled depth downward from collar in metres (positive when known). */
  Depth?: number;
  /** Borehole diameter in metres (used when emitting a body cylinder solid). */
  Diameter?: number;
  /**
   * When true and both `Depth` and `Diameter` are positive, also emits a
   * cylindrical `Body` (`SweptSolid`) representation on the borehole itself
   * (useful for boreholes with no `IfcGeotechnicalStratum` layers).
   */
  EmitBodySolid?: boolean;
}

export interface BoreholeResult {
  boreholeId: number;
  placementId: number;
  globalId: string;
  axisPolylineId?: number;
  solidId?: number;
}

/** Parameters for creating an IFC4X3 `IfcGeotechnicalStratum`. */
export interface GeotechnicalStratumParams {
  Name: string;
  Description?: string | null;
  ObjectType?: string | null;
  Tag?: string | null;
  GlobalId?: string;
  /** Depth to top of stratum downward from borehole collar, metres (`>= 0`). */
  TopDepth: number;
  /** Depth to base of stratum downward from borehole collar, metres (`> TopDepth`). */
  BaseDepth: number;
  /** Cylinder diameter in metres (positive finite). */
  Diameter: number;
  /** IFC4X3 `IfcGeotechnicalStratumTypeEnum`; defaults to `'SOLID'`. */
  PredefinedType?: GeotechnicalStratumPredefinedType;
}

export interface GeotechnicalStratumResult {
  stratumId: number;
  placementId: number;
  solidId: number;
  globalId: string;
}

/** Narrow creator hooks required by geotechnical emitters. */
export interface GeotechnicalContext {
  emit: (type: string, attrs: string) => number;
  newGlobalId: () => string;
  resolveGlobalId: (explicit?: string) => string;
  ownerRef: string;
  sitePlacementId: number;
  geometryContext: GeometryContext;
  assertSchema: (feature: string) => void;
}

/** Host state mutations delegated back to `IfcCreatorState`. */
export interface GeotechnicalWriterHost {
  siteId: () => number;
  trackSiteProduct: (expressId: number, type: string, name: string | undefined) => void;
  trackPartProduct: (expressId: number, type: string, name: string | undefined, solids: number[]) => void;
  trackBoreholeSolids: (expressId: number, solids: number[]) => void;
}

/** Geotechnical authoring surface reached via `IfcCreator.geotechnical()`. */
export interface GeotechnicalWriter {
  /** The `IfcSite` that contains the boreholes. */
  readonly siteId: number;
  /** Add an `IfcBorehole` contained in `IfcSite`. */
  addBorehole(params: BoreholeParams): BoreholeResult;
  /**
   * Add an `IfcGeotechnicalStratum` placed relative to `boreholePlacementId`.
   * Call `aggregateStrata(boreholeId, stratumIds)` to bind the decomposition link.
   */
  addStratum(boreholePlacementId: number, params: GeotechnicalStratumParams): GeotechnicalStratumResult;
  /** Bind `IfcGeotechnicalStratum` parts to their parent `IfcBorehole` via `IfcRelAggregates`. */
  aggregateStrata(boreholeId: number, stratumIds: readonly number[]): number;
}

function emitAxisPolylineRepresentation(
  ctx: GeotechnicalContext,
  depth: number,
): { repId: number; polylineId: number } {
  const topPtId = emitCartesianPoint(ctx.emit, [0, 0, 0]);
  const bottomPtId = emitCartesianPoint(ctx.emit, [0, 0, -depth]);
  const polylineId = ctx.emit('IFCPOLYLINE', `(#${topPtId},#${bottomPtId})`);
  const repId = ctx.emit(
    'IFCSHAPEREPRESENTATION',
    `#${ctx.geometryContext.subContextAxis},'Axis','Curve3D',(#${polylineId})`,
  );
  return { repId, polylineId };
}

function emitBorehole(
  params: BoreholeParams,
  ctx: GeotechnicalContext,
): BoreholeResult {
  ctx.assertSchema('addBorehole');
  assertFinitePoint3({ Location: [params.Location[0], params.Location[1], params.Location[2]] }, 'addBorehole');

  const depth = params.Depth;
  if (depth !== undefined) {
    assertPositiveFinite({ Depth: depth }, 'addBorehole');
  }
  const diameter = params.Diameter;
  if (diameter !== undefined) {
    assertPositiveFinite({ Diameter: diameter }, 'addBorehole');
  }

  const globalId = ctx.resolveGlobalId(params.GlobalId);
  const placementId = emitLocalPlacement(ctx.emit, ctx.sitePlacementId, {
    Location: [params.Location[0], params.Location[1], params.Location[2]],
  });

  const repIds: number[] = [];
  let axisPolylineId: number | undefined;
  let solidId: number | undefined;

  if (depth !== undefined) {
    const axis = emitAxisPolylineRepresentation(ctx, depth);
    repIds.push(axis.repId);
    axisPolylineId = axis.polylineId;

    if (params.EmitBodySolid && diameter !== undefined) {
      const profileId = emitCircleProfile(ctx.emit, diameter / 2);
      const bottomOriginId = emitCartesianPoint(ctx.emit, [0, 0, -depth]);
      const solidPosId = emitAxis2Placement3D(ctx.emit, bottomOriginId);
      solidId = emitExtrudedAreaSolid(ctx.geometryContext, profileId, depth, undefined, solidPosId);
      const bodyRepId = ctx.emit(
        'IFCSHAPEREPRESENTATION',
        `#${ctx.geometryContext.subContextBody},'Body','SweptSolid',(#${solidId})`,
      );
      repIds.push(bodyRepId);
    }
  }

  const shapeRef = repIds.length > 0 ? `#${emitProductDefinitionShape(ctx.emit, repIds)}` : '$';

  // IFC4X3 IfcBorehole: GlobalId, OwnerHistory, Name, Description, ObjectType,
  // ObjectPlacement, Representation, Tag (8 attributes).
  const boreholeId = ctx.emit(
    'IFCBOREHOLE',
    `'${globalId}',${ctx.ownerRef},'${esc(params.Name)}',${optStr(params.Description)},`
    + `${optStr(params.ObjectType)},#${placementId},${shapeRef},${optStr(params.Tag)}`,
  );

  return { boreholeId, placementId, globalId, axisPolylineId, solidId };
}

function emitStratum(
  boreholePlacementId: number,
  params: GeotechnicalStratumParams,
  ctx: GeotechnicalContext,
): GeotechnicalStratumResult {
  ctx.assertSchema('addStratum');
  if (!Number.isFinite(params.TopDepth) || params.TopDepth < 0) {
    throw new Error(`addStratum: TopDepth must be a non-negative finite number (got ${String(params.TopDepth)})`);
  }
  if (!Number.isFinite(params.BaseDepth) || params.BaseDepth <= params.TopDepth) {
    throw new Error(
      `addStratum: BaseDepth (${String(params.BaseDepth)}) must be strictly greater than TopDepth (${String(params.TopDepth)})`,
    );
  }
  assertPositiveFinite({ Diameter: params.Diameter }, 'addStratum');

  const predefinedType = params.PredefinedType ?? 'SOLID';
  if (!VALID_STRATUM_TYPES.has(predefinedType)) {
    throw new Error(`addStratum: unsupported PredefinedType '${String(predefinedType)}'`);
  }
  if (predefinedType === 'USERDEFINED' && (!params.ObjectType || params.ObjectType.trim() === '')) {
    throw new Error('addStratum: ObjectType is required when PredefinedType is USERDEFINED (CorrectPredefinedType)');
  }

  const globalId = ctx.resolveGlobalId(params.GlobalId);
  const thickness = params.BaseDepth - params.TopDepth;
  const placementId = emitLocalPlacement(ctx.emit, boreholePlacementId, {
    Location: [0, 0, -params.BaseDepth],
  });

  const profileId = emitCircleProfile(ctx.emit, params.Diameter / 2);
  const solidId = emitExtrudedAreaSolid(ctx.geometryContext, profileId, thickness);
  const shapeId = emitBodyProductShape(ctx.geometryContext, [solidId]);

  // IFC4X3 IfcGeotechnicalStratum: GlobalId, OwnerHistory, Name, Description,
  // ObjectType, ObjectPlacement, Representation, Tag, PredefinedType (9 attributes).
  const stratumId = ctx.emit(
    'IFCGEOTECHNICALSTRATUM',
    `'${globalId}',${ctx.ownerRef},'${esc(params.Name)}',${optStr(params.Description)},`
    + `${optStr(params.ObjectType)},#${placementId},#${shapeId},${optStr(params.Tag)},.${predefinedType}.`,
  );

  return { stratumId, placementId, solidId, globalId };
}

function emitAggregateStrata(
  boreholeId: number,
  stratumIds: readonly number[],
  ctx: GeotechnicalContext,
): number {
  ctx.assertSchema('aggregateStrata');
  if (stratumIds.length === 0) {
    throw new Error('aggregateStrata: stratumIds must not be empty — IfcRelAggregates.RelatedObjects is SET [1:?]');
  }
  const seen = new Set<number>();
  for (const id of stratumIds) {
    if (id === boreholeId) {
      throw new Error(`aggregateStrata: borehole #${boreholeId} cannot aggregate itself (NoSelfReference)`);
    }
    if (seen.has(id)) {
      throw new Error(`aggregateStrata: duplicate stratum id #${id}`);
    }
    seen.add(id);
  }
  const refs = stratumIds.map((id) => `#${id}`).join(',');
  return ctx.emit(
    'IFCRELAGGREGATES',
    `'${ctx.newGlobalId()}',${ctx.ownerRef},$,$,#${boreholeId},(${refs})`,
  );
}

export function createGeotechnicalWriter(
  ctx: GeotechnicalContext,
  host: GeotechnicalWriterHost,
): GeotechnicalWriter {
  return {
    siteId: host.siteId(),
    addBorehole(params) {
      const result = emitBorehole(params, ctx);
      host.trackSiteProduct(result.boreholeId, 'IfcBorehole', params.Name);
      if (result.solidId !== undefined) {
        host.trackBoreholeSolids(result.boreholeId, [result.solidId]);
      }
      return result;
    },
    addStratum(boreholePlacementId, params) {
      const result = emitStratum(boreholePlacementId, params, ctx);
      host.trackPartProduct(result.stratumId, 'IfcGeotechnicalStratum', params.Name, [result.solidId]);
      return result;
    },
    aggregateStrata(boreholeId, stratumIds) {
      return emitAggregateStrata(boreholeId, stratumIds, ctx);
    },
  };
}
