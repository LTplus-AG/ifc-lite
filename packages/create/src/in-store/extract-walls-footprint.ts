/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wall axis computation, body footprint projection, and perpendicular thickness calculation.
 */

import type { EntityExtractor, IfcDataStore, IfcAttributeValue } from '@ifc-lite/parser';
import type { Segment, Vec2 } from './auto-space-detect.js';
import {
  AXIS_EPS,
  applyFrame,
  frameInStoreyFrame,
  numericAttr,
  readEntity,
  readVec3,
  type OverlayWallReader,
} from './placement-frame.js';
import {
  readAxisRepresentationEndpoints,
  readCartesianPoint2D,
  readWallLength,
  resolveEntityTypeName,
  stringAttr,
} from './extract-walls-representations.js';

export type WallSkipReason =
  | 'no-source-bytes'
  | 'wall-not-parsed'
  | 'no-placement'
  | 'no-representation'
  | 'placement-not-resolvable'
  | 'no-axis-or-rect-profile'
  | 'zero-length-axis'
  | 'sloped-axis';

export type WallExtractLogger = (...args: unknown[]) => void;

export interface ExtractAttempt {
  segment: Segment | null;
  reason?: WallSkipReason;
}

/** Read the live body footprint and project perpendicular to the wall axis in metres. */
export function computeWallBodyThickness(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  id: number,
  segment: Segment,
  storeyChain: ReadonlyMap<number, number> | null,
  lengthUnitScale: number,
): number | undefined {
  // Read the live body: joined walls use arbitrary profiles, and authored
  // walls need not have a material layer set at all (#9296).
  const wall = readEntity(store, extractor, overlay, id);
  const rep = numericAttr(wall?.attributes[6]);
  const points = rep === null ? null : gatherBodyFootprintPoints(store, extractor, overlay, rep);
  if (!points?.length) return undefined;
  const placementId = numericAttr(wall?.attributes[5]);
  const frame = placementId === null ? null : frameInStoreyFrame(store, extractor, overlay, placementId, storeyChain);
  if (!frame) return undefined;
  const dx = segment.b[0] - segment.a[0], dy = segment.b[1] - segment.a[1];
  const length = Math.hypot(dx, dy);
  if (!(length > AXIS_EPS)) return undefined;
  // Both the footprint and axis must be in the storey frame. Project onto
  // the axis normal; a mesh need not run along the placement's local X.
  const origin = applyFrame(frame, points[0]);
  let min = Infinity, max = -Infinity;
  for (const p of points) {
    const q = applyFrame(frame, p);
    const perpendicular = ((q[0] - origin[0]) * -dy + (q[1] - origin[1]) * dx) / length;
    min = Math.min(min, perpendicular); max = Math.max(max, perpendicular);
  }
  const thickness = (max - min) * lengthUnitScale;
  return thickness > 0 && Number.isFinite(thickness) ? thickness : undefined;
}

/** Extract a wall's 2D axis segment in the storey frame across all supported shape strategies. */
export function extractWallAxisFromSource(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  wallId: number,
  storeyChain: ReadonlyMap<number, number> | null,
  log: WallExtractLogger,
): ExtractAttempt {
  const wall = readEntity(store, extractor, overlay, wallId);
  if (!wall) {
    log(`wall #${wallId}: effective entity missing`);
    return { segment: null, reason: 'wall-not-parsed' };
  }
  const placementId = numericAttr(wall.attributes[5]);
  const representationId = numericAttr(wall.attributes[6]);
  if (placementId === null) return { segment: null, reason: 'no-placement' };
  if (representationId === null) return { segment: null, reason: 'no-representation' };
  return computeWallSegment(store, extractor, placementId, representationId, overlay, wallId, storeyChain, log);
}

function computeWallSegment(
  store: IfcDataStore,
  extractor: EntityExtractor,
  placementId: number,
  representationId: number,
  overlay: OverlayWallReader | undefined,
  wallId: number,
  storeyChain: ReadonlyMap<number, number> | null,
  log: WallExtractLogger,
): ExtractAttempt {
  const frame = frameInStoreyFrame(store, extractor, overlay, placementId, storeyChain);
  if (!frame) {
    log(`wall #${wallId}: placement chain not resolvable (placement=#${placementId})`);
    return { segment: null, reason: 'placement-not-resolvable' };
  }

  // Strategy 1 — Axis representation (start, end of polyline). Walks
  // the wall's `Axis` representation and reads its first item if it's
  // a 2-vertex IfcPolyline. This matches the standard authoring-tool
  // convention so most imported IFC files succeed here.
  const axisEndpoints = readAxisRepresentationEndpoints(store, extractor, overlay, representationId);
  if (axisEndpoints) {
    const start = applyFrame(frame, axisEndpoints[0]);
    const end = applyFrame(frame, axisEndpoints[1]);
    return finaliseSegment(start, end, wallId, log, 'axis-rep');
  }

  // Strategy 2 — addWallToStore convention. Origin = Start, length =
  // IfcRectangleProfileDef.XDim, end = origin + axisX * length.
  const length = readWallLength(store, extractor, overlay, representationId);
  if (length !== null && length > AXIS_EPS) {
    const start: Vec2 = frame.origin;
    const end: Vec2 = [
      frame.origin[0] + frame.axisX[0] * length,
      frame.origin[1] + frame.axisX[1] * length,
    ];
    return finaliseSegment(start, end, wallId, log, 'rect-profile');
  }

  // Strategy 3 — body-footprint centreline. For walls with only a meshed
  // body (IfcTriangulatedFaceSet / IfcPolygonalFaceSet) and no Axis/rect
  // profile, project the body vertices to the local ground plane (drop the
  // local vertical Z) and take the principal axis of that footprint as the
  // wall centreline. Covers tessellated exports that the two shape-specific
  // strategies miss.
  const footprint = gatherBodyFootprintPoints(store, extractor, overlay, representationId);
  if (footprint && footprint.length >= 3) {
    const centreline = principalAxisCentreline(footprint);
    if (centreline) {
      const start = applyFrame(frame, centreline[0]);
      const end = applyFrame(frame, centreline[1]);
      return finaliseSegment(start, end, wallId, log, 'body-footprint');
    }
  }

  log(`wall #${wallId}: no Axis representation, no IfcRectangleProfileDef body, no meshed footprint — skipping`);
  return { segment: null, reason: 'no-axis-or-rect-profile' };
}

/**
 * Gather the wall body's ground-plane footprint points (local frame, raw
 * units) from a meshed representation. Reads the vertex list of every
 * `IfcTriangulatedFaceSet` / `IfcPolygonalFaceSet` item in a non-`Axis`
 * representation and drops the local vertical (Z), which is up in the
 * wall-local frame before placement. Returns null when there's no mesh body.
 */
function gatherBodyFootprintPoints(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  representationId: number,
): Vec2[] | null {
  const productShape = readEntity(store, extractor, overlay, representationId);
  if (!productShape) return null;
  const reps = productShape.attributes[2];
  if (!Array.isArray(reps)) return null;

  const pts: Vec2[] = [];
  for (const repRef of reps) {
    const repId = numericAttr(repRef);
    if (repId === null) continue;
    const rep = readEntity(store, extractor, overlay, repId);
    if (!rep) continue;
    const identifier = stringAttr(rep.attributes[1]);
    if (identifier && identifier.toLowerCase() === 'axis') continue; // handled by Strategy 1
    const items = rep.attributes[3];
    if (!Array.isArray(items)) continue;
    for (const itemRef of items) {
      const itemId = numericAttr(itemRef);
      if (itemId === null) continue;
      const item = readEntity(store, extractor, overlay, itemId);
      if (!item) continue;
      const itemType = resolveEntityTypeName(store, item, itemId);
      if (itemType === 'ifctriangulatedfaceset' || itemType === 'ifcpolygonalfaceset') {
        // Vertices live in an IfcCartesianPointList3D at attribute 0; its
        // attribute 0 is the flat list of [x, y, z] triples (rep frame).
        const coordId = numericAttr(item.attributes[0]);
        if (coordId === null) continue;
        const coordList = readEntity(store, extractor, overlay, coordId);
        if (!coordList || !Array.isArray(coordList.attributes[0])) continue;
        for (const p of coordList.attributes[0] as IfcAttributeValue[]) {
          const v = readVec3(p);
          if (v) pts.push([v[0], v[1]]);
        }
      } else if (itemType === 'ifcextrudedareasolid') {
        gatherExtrudedFootprint(store, extractor, overlay, item, pts);
      } else if (itemType === 'ifcfacetedbrep') {
        gatherBrepFootprint(store, extractor, overlay, item, pts);
      }
    }
  }
  return pts.length >= 3 ? pts : null;
}

/** 2D affine frame (XY of an IfcAxis2Placement2D/3D). */
interface Frame2 { o: Vec2; x: Vec2; y: Vec2 }
const IDENTITY2: Frame2 = { o: [0, 0], x: [1, 0], y: [0, 1] };
const apply2 = (f: Frame2, p: Vec2): Vec2 => [
  f.o[0] + f.x[0] * p[0] + f.y[0] * p[1],
  f.o[1] + f.x[1] * p[0] + f.y[1] * p[1],
];

/** Read an IfcAxis2Placement2D/3D into its XY affine frame (Z ignored). */
function readPlacement2(
  store: IfcDataStore, extractor: EntityExtractor, overlay: OverlayWallReader | undefined, ref: unknown,
): Frame2 {
  const id = numericAttr(ref as IfcAttributeValue);
  if (id === null) return IDENTITY2;
  const ent = readEntity(store, extractor, overlay, id);
  if (!ent) return IDENTITY2;
  const o = readCartesianPoint2D(store, extractor, overlay, ent.attributes[0]) ?? [0, 0];
  // RefDirection: attr 1 on the 2D placement, attr 2 on the 3D placement.
  const is3d = resolveEntityTypeName(store, ent, id) === 'ifcaxis2placement3d';
  const refDir = readCartesianPoint2D(store, extractor, overlay, ent.attributes[is3d ? 2 : 1]);
  let xx = 1, xy = 0;
  if (refDir) { const l = Math.hypot(refDir[0], refDir[1]) || 1; xx = refDir[0] / l; xy = refDir[1] / l; }
  return { o, x: [xx, xy], y: [-xy, xx] };
}

/**
 * Footprint of a vertically-extruded solid = its swept profile placed into the
 * rep frame. Handles rectangle and arbitrary-(polyline-)closed profiles; skips
 * non-vertical extrusions (the profile wouldn't be a plan footprint then).
 */
export function gatherExtrudedFootprint(
  store: IfcDataStore, extractor: EntityExtractor, overlay: OverlayWallReader | undefined,
  solid: { type?: string; attributes: IfcAttributeValue[] }, out: Vec2[],
): void {
  // IfcExtrudedAreaSolid = SweptArea(0), Position(1), ExtrudedDirection(2), Depth(3).
  // The swept profile is a *plan* footprint only when the extrusion ends up
  // world-vertical: ExtrudedDirection must be the solid's local Z AND the
  // solid's Position must keep that Z world-up. Multi-layer walls (e.g. #218)
  // extrude along their thickness via a Position rotated to a horizontal axis —
  // their profile is an elevation, not a footprint, so skip rather than emit a
  // bogus centreline.
  const dirId = numericAttr(solid.attributes[2]);
  if (dirId !== null) {
    const d = readVec3(readEntity(store, extractor, overlay, dirId)?.attributes[0]);
    if (d && Math.abs(d[2]) < 0.9) return;
  }
  const posId = numericAttr(solid.attributes[1]);
  if (posId !== null) {
    const posEnt = readEntity(store, extractor, overlay, posId);
    const axisId = posEnt ? numericAttr(posEnt.attributes[1]) : null;
    if (axisId !== null) {
      const az = readVec3(readEntity(store, extractor, overlay, axisId)?.attributes[0]);
      if (az && Math.abs(az[2]) < 0.9) return; // solid's local Z isn't world-up
    }
  }
  const solidPos = readPlacement2(store, extractor, overlay, solid.attributes[1]);
  const profileId = numericAttr(solid.attributes[0]);
  if (profileId === null) return;
  const profile = readEntity(store, extractor, overlay, profileId);
  if (!profile) return;
  const ptype = resolveEntityTypeName(store, profile, profileId);
  if (ptype === 'ifcrectangleprofiledef') {
    const ppos = readPlacement2(store, extractor, overlay, profile.attributes[2]);
    const xd = numericAttr(profile.attributes[3]) ?? 0;
    const yd = numericAttr(profile.attributes[4]) ?? 0;
    if (xd <= 0 || yd <= 0) return;
    const corners: Vec2[] = [[-xd / 2, -yd / 2], [xd / 2, -yd / 2], [xd / 2, yd / 2], [-xd / 2, yd / 2]];
    for (const c of corners) out.push(apply2(solidPos, apply2(ppos, c)));
  } else if (ptype === 'ifcarbitraryclosedprofiledef' || ptype === 'ifcarbitraryprofiledefwithvoids') {
    // OuterCurve at attr 2 for both; read its points as the footprint cloud
    // (PCA only needs the cloud, not edge order). Polyline or IndexedPolyCurve.
    const ocId = numericAttr(profile.attributes[2]);
    if (ocId === null) return;
    const oc = readEntity(store, extractor, overlay, ocId);
    if (!oc) return;
    const octype = resolveEntityTypeName(store, oc, ocId);
    if (octype === 'ifcpolyline' && Array.isArray(oc.attributes[0])) {
      for (const ptRef of oc.attributes[0]) {
        const v = readCartesianPoint2D(store, extractor, overlay, ptRef);
        if (v) out.push(apply2(solidPos, v));
      }
    } else if (octype === 'ifcindexedpolycurve') {
      // IfcIndexedPolyCurve.Points → IfcCartesianPointList2D (flat [x,y] list).
      const listId = numericAttr(oc.attributes[0]);
      if (listId === null) return;
      const list = readEntity(store, extractor, overlay, listId);
      if (!list || !Array.isArray(list.attributes[0])) return;
      for (const p of list.attributes[0] as IfcAttributeValue[]) {
        const v = readVec3(p);
        if (v) out.push(apply2(solidPos, [v[0], v[1]]));
      }
    }
  }
}

/**
 * Footprint of an IfcFacetedBrep = all its shell vertices projected to XY.
 * Walks Outer (IfcClosedShell) → faces → bounds → IfcPolyLoop → points. The
 * vertices are already in the rep frame, so no extra placement is needed.
 */
function gatherBrepFootprint(
  store: IfcDataStore, extractor: EntityExtractor, overlay: OverlayWallReader | undefined,
  brep: { type?: string; attributes: IfcAttributeValue[] }, out: Vec2[],
): void {
  const shellId = numericAttr(brep.attributes[0]);
  if (shellId === null) return;
  const shell = readEntity(store, extractor, overlay, shellId);
  if (!shell || !Array.isArray(shell.attributes[0])) return;
  for (const faceRef of shell.attributes[0]) {
    const faceId = numericAttr(faceRef);
    if (faceId === null) continue;
    const face = readEntity(store, extractor, overlay, faceId);
    if (!face || !Array.isArray(face.attributes[0])) continue;
    for (const boundRef of face.attributes[0]) {
      const boundId = numericAttr(boundRef);
      if (boundId === null) continue;
      const bound = readEntity(store, extractor, overlay, boundId);
      if (!bound) continue;
      const loopId = numericAttr(bound.attributes[0]);
      if (loopId === null) continue;
      const loop = readEntity(store, extractor, overlay, loopId);
      if (!loop || !Array.isArray(loop.attributes[0])) continue;
      for (const ptRef of loop.attributes[0]) {
        const v = readCartesianPoint2D(store, extractor, overlay, ptRef);
        if (v) out.push(v);
      }
    }
  }
}

/**
 * Principal-axis centreline of a 2D point cloud (PCA). A wall footprint is a
 * thin elongated rectangle, so the largest-eigenvalue direction is the wall's
 * length and the centroid sits on the centreline — exactly the axis we want.
 * Returns the centroid-anchored segment spanning the footprint's extent along
 * that axis, or null if it collapses to a point.
 */
function principalAxisCentreline(points: Vec2[]): [Vec2, Vec2] | null {
  const n = points.length;
  let cx = 0, cy = 0;
  for (const [x, y] of points) { cx += x; cy += y; }
  cx /= n; cy /= n;

  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of points) {
    const dx = x - cx, dy = y - cy;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
  }
  const tr = sxx + syy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - (sxx * syy - sxy * sxy)));
  const lambda = tr / 2 + disc; // largest eigenvalue
  let ex = sxy, ey = lambda - sxx;
  if (Math.hypot(ex, ey) < 1e-12) { ex = lambda - syy; ey = sxy; }
  const elen = Math.hypot(ex, ey);
  if (elen < 1e-12) return null;
  ex /= elen; ey /= elen;

  let tmin = Infinity, tmax = -Infinity;
  for (const [x, y] of points) {
    const t = (x - cx) * ex + (y - cy) * ey;
    if (t < tmin) tmin = t;
    if (t > tmax) tmax = t;
  }
  if (tmax - tmin < AXIS_EPS) return null;
  return [[cx + ex * tmin, cy + ey * tmin], [cx + ex * tmax, cy + ey * tmax]];
}

function finaliseSegment(start: Vec2, end: Vec2, wallId: number, log: WallExtractLogger, source: string): ExtractAttempt {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < AXIS_EPS) {
    log(`wall #${wallId}: degenerate axis length=${len.toExponential(2)} (source=${source})`);
    return { segment: null, reason: 'zero-length-axis' };
  }
  log(`wall #${wallId}: axis (${start[0].toFixed(3)},${start[1].toFixed(3)})→(${end[0].toFixed(3)},${end[1].toFixed(3)}) len=${len.toFixed(3)} source=${source}`);
  return { segment: { a: start, b: end } };
}
