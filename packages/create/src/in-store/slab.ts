/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchored builder for IfcSlab — emits a floor slab into a `StoreEditor`
 * overlay. Two profile modes:
 *
 *   - **Rectangle (default)**: placement origin at `Position` (the
 *     minimum corner); profile = rectangle(Width × Depth) centred at
 *     (Width/2, Depth/2) so the slab spans `[Position … Position+(W,D,0)]`.
 *
 *   - **Polygon**: pass `OuterCurve` as a closed list of 2D points in
 *     storey-local coordinates. Emits an IfcArbitraryClosedProfileDef
 *     backed by an IfcPolyline. Placement origin sits at `Position`
 *     (defaults to `[0, 0, 0]`); the points are interpreted relative
 *     to that origin. The polyline is closed automatically — duplicate
 *     last-point-of-first-point is appended only if the input doesn't
 *     already end where it started.
 *
 * Both modes extrude by `Thickness` along `ExtrudedDirection`: local +Z
 * unless the caller asks for -Z, which hangs the slab from `Position` so its
 * top stays there when the depth changes. Pure: no I/O, no parser access.
 */

import { generateIfcGuid } from '@ifc-lite/encoding';
import type { StoreEditor } from '@ifc-lite/mutations';
import { assertFinitePoint3 } from '../ifc-creator-math.js';
import { toNativeLength, toNativePoint2, toNativePoint3, type SpatialAnchor } from './anchor.js';
import { assertPositiveFinite, ownerHistoryRef, productGuid, stepText } from './_emit-helpers.js';

export type SlabInStoreParams = SlabRectangleParams | SlabPolygonParams;

interface SlabExtrusionParams {
  /**
   * IfcExtrudedAreaSolid.ExtrudedDirection. Defaults to `[0, 0, 1]`: the slab
   * sits on `Position`. `[0, 0, -1]` hangs it from `Position`.
   */
  ExtrudedDirection?: [0, 0, 1] | [0, 0, -1];
}

export interface SlabRectangleParams extends SlabExtrusionParams {
  Position: [number, number, number];
  Width: number;
  Depth: number;
  Thickness: number;
  /** Discriminator — omit (or `'rectangle'`) to use the rectangle path. */
  Profile?: 'rectangle';
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

export interface SlabPolygonParams extends SlabExtrusionParams {
  /** `'polygon'` discriminator selects the IfcArbitraryClosedProfileDef path. */
  Profile: 'polygon';
  /**
   * Closed outline as a list of 2D storey-local points. Must contain at
   * least 3 points. The polyline is auto-closed: if the last point
   * doesn't equal the first, a closing edge back to the first point is
   * inserted at emit time (matches the IfcPolyline convention).
   */
  OuterCurve: Array<[number, number]>;
  /** Local placement origin (metres). Defaults to `[0, 0, 0]`. */
  Position?: [number, number, number];
  Thickness: number;
  Name?: string;
  Description?: string;
  ObjectType?: string;
  Tag?: string;
  /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
  GlobalId?: string;
}

export interface SlabBuildResult {
  slabId: number;
  placementId: number;
  profileId: number;
  solidId: number;
  shapeRepId: number;
  productShapeId: number;
  relContainedId: number;
}

const POINT_EPSILON = 1e-6;

function isPolygonParams(p: SlabInStoreParams): p is SlabPolygonParams {
  return p.Profile === 'polygon';
}

/** Emit the rectangle profile + return its expressId. */
function emitRectangleProfile(editor: StoreEditor, width: number, depth: number): number {
  const profileOriginPt = editor.addEntity('IfcCartesianPoint', [[width / 2, depth / 2]]).expressId;
  const profilePos = editor.addEntity('IfcAxis2Placement2D', [`#${profileOriginPt}`, null]).expressId;
  return editor.addEntity('IfcRectangleProfileDef', [
    '.AREA.',
    null,
    `#${profilePos}`,
    width,
    depth,
  ]).expressId;
}

/**
 * Emit an `IfcArbitraryClosedProfileDef` from a 2D outer curve. Handles
 * auto-closure (appends the first point if the input doesn't already
 * end where it started — IFC requires the polyline to be closed).
 */
function emitPolygonProfile(editor: StoreEditor, curve: Array<[number, number]>): number {
  if (curve.length < 3) {
    throw new Error('addSlabToStore: polygon OuterCurve needs at least 3 points');
  }
  const first = curve[0];
  const last = curve[curve.length - 1];
  const closed =
    Math.abs(first[0] - last[0]) < POINT_EPSILON &&
    Math.abs(first[1] - last[1]) < POINT_EPSILON;
  const sequence = closed ? curve : [...curve, first];

  const pointIds = sequence.map((pt) => editor.addEntity('IfcCartesianPoint', [pt]).expressId);
  const polylineId = editor.addEntity('IfcPolyline', [pointIds.map((id) => `#${id}`)]).expressId;
  return editor.addEntity('IfcArbitraryClosedProfileDef', [
    '.AREA.',
    null,
    `#${polylineId}`,
  ]).expressId;
}

export function addSlabToStore(
  editor: StoreEditor,
  anchor: SpatialAnchor,
  params: SlabInStoreParams,
): SlabBuildResult {
  const { ownerHistoryId, bodyContextId, storeyId, storeyPlacementId } = anchor;

  assertPositiveFinite([params.Thickness], 'addSlabToStore: Thickness must be positive');
  if (params.Position !== undefined) {
    assertFinitePoint3({ Position: params.Position }, 'addSlabToStore');
  }
  const direction = params.ExtrudedDirection;
  if (direction && !(direction[0] === 0 && direction[1] === 0 && Math.abs(direction[2]) === 1)) {
    throw new Error('addSlabToStore: ExtrudedDirection must be [0, 0, 1] or [0, 0, -1]');
  }
  if (!isPolygonParams(params)) {
    assertPositiveFinite(
      [params.Width, params.Depth],
      'addSlabToStore: Width and Depth must be positive',
    );
  }
  // Params are metres; convert dimensioned fields to the file's native
  // length unit before emit (see SpatialAnchor.lengthUnitScale). A new
  // `const` binding (not a `params` reassignment) keeps TS's aliased
  // discriminator narrowing intact for the union type.
  const p: SlabInStoreParams = isPolygonParams(params)
    ? {
        ...params,
        OuterCurve: params.OuterCurve.map((pt) => toNativePoint2(anchor, pt)),
        Position: params.Position ? toNativePoint3(anchor, params.Position) : params.Position,
        Thickness: toNativeLength(anchor, params.Thickness),
      }
    : {
        ...params,
        Position: toNativePoint3(anchor, params.Position),
        Width: toNativeLength(anchor, params.Width),
        Depth: toNativeLength(anchor, params.Depth),
        Thickness: toNativeLength(anchor, params.Thickness),
      };
  const placementOrigin: [number, number, number] = isPolygonParams(p)
    ? p.Position ?? [0, 0, 0]
    : p.Position;

  // Placement at the chosen origin (no rotation).
  const slabOriginPt = editor.addEntity('IfcCartesianPoint', [placementOrigin]).expressId;
  const slabAxis = editor.addEntity('IfcAxis2Placement3D', [
    `#${slabOriginPt}`,
    null,
    null,
  ]).expressId;
  const placementId = editor.addEntity('IfcLocalPlacement', [
    `#${storeyPlacementId}`,
    `#${slabAxis}`,
  ]).expressId;

  const profileId = isPolygonParams(p)
    ? emitPolygonProfile(editor, p.OuterCurve)
    : emitRectangleProfile(editor, p.Width, p.Depth);

  // Extruded along ExtrudedDirection by Thickness.
  const solidOriginPt = editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  const solidAxis = editor.addEntity('IfcAxis2Placement3D', [`#${solidOriginPt}`, null, null]).expressId;
  const extrudeDirection = editor.addEntity('IfcDirection', [params.ExtrudedDirection ?? [0, 0, 1]]).expressId;
  const solidId = editor.addEntity('IfcExtrudedAreaSolid', [
    `#${profileId}`,
    `#${solidAxis}`,
    `#${extrudeDirection}`,
    p.Thickness,
  ]).expressId;

  const shapeRepId = editor.addEntity('IfcShapeRepresentation', [
    `#${bodyContextId}`,
    'Body',
    'SweptSolid',
    [`#${solidId}`],
  ]).expressId;
  const productShapeId = editor.addEntity('IfcProductDefinitionShape', [
    null,
    null,
    [`#${shapeRepId}`],
  ]).expressId;

  const slabAttrs: Array<unknown> = [
    productGuid(params, anchor.guidRandom),
    ownerHistoryRef(ownerHistoryId),
    stepText(params.Name ?? 'Slab'),
    stepText(params.Description),
    stepText(params.ObjectType),
    `#${placementId}`,
    `#${productShapeId}`,
    stepText(params.Tag),
    '.FLOOR.',
  ];
  const slabId = editor.addEntity('IfcSlab', slabAttrs as Parameters<StoreEditor['addEntity']>[1]).expressId;

  const relContainedId = editor.addEntity('IfcRelContainedInSpatialStructure', [
    generateIfcGuid(anchor.guidRandom),
    ownerHistoryRef(ownerHistoryId),
    null,
    null,
    [`#${slabId}`],
    `#${storeyId}`,
  ]).expressId;

  return {
    slabId,
    placementId,
    profileId,
    solidId,
    shapeRepId,
    productShapeId,
    relContainedId,
  };
}
