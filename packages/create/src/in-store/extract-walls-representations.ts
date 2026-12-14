/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level IFC representation and attribute readers for wall centreline extraction.
 */

import type { EntityExtractor, IfcDataStore, IfcAttributeValue } from '@ifc-lite/parser';
import type { Vec2 } from './auto-space-detect.js';
import { numericAttr, readEntity, readVec3, type OverlayWallReader } from './placement-frame.js';

/**
 * Walk the wall's representations, looking for the standard `Axis`
 * representation. Returns the first two vertices of the first
 * `IfcPolyline` item found, in storey-local 2D. Most authoring tools
 * emit this as a 2-point polyline along the wall centreline.
 */
export function readAxisRepresentationEndpoints(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  representationId: number,
): [Vec2, Vec2] | null {
  const productShape = readEntity(store, extractor, overlay, representationId);
  if (!productShape) return null;
  const reps = productShape.attributes[2];
  if (!Array.isArray(reps)) return null;
  for (const repRef of reps) {
    const repId = numericAttr(repRef);
    if (repId === null) continue;
    const rep = readEntity(store, extractor, overlay, repId);
    if (!rep) continue;
    // IfcShapeRepresentation: [ContextOfItems, RepresentationIdentifier, RepresentationType, Items]
    const identifier = stringAttr(rep.attributes[1]);
    if (!identifier || identifier.toLowerCase() !== 'axis') continue;
    const items = rep.attributes[3];
    if (!Array.isArray(items)) continue;
    for (const itemRef of items) {
      const itemId = numericAttr(itemRef);
      if (itemId === null) continue;
      const item = readEntity(store, extractor, overlay, itemId);
      if (!item) continue;
      const itemType = resolveEntityTypeName(store, item, itemId);
      if (itemType !== 'ifcpolyline') continue;
      // IfcPolyline.Points = list of IfcCartesianPoint refs (attribute 0).
      const pointsRefs = item.attributes[0];
      if (!Array.isArray(pointsRefs) || pointsRefs.length < 2) continue;
      const a = readCartesianPoint2D(store, extractor, overlay, pointsRefs[0]);
      const b = readCartesianPoint2D(store, extractor, overlay, pointsRefs[pointsRefs.length - 1]);
      if (a && b) return [a, b];
    }
  }
  return null;
}

/** Read the XY coordinates of a referenced `IfcCartesianPoint` entity. */
export function readCartesianPoint2D(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  ref: unknown,
): Vec2 | null {
  const id = numericAttr(ref as IfcAttributeValue);
  if (id === null) return null;
  const ent = readEntity(store, extractor, overlay, id);
  if (!ent) return null;
  const coords = readVec3(ent.attributes[0]);
  if (!coords) return null;
  return [coords[0], coords[1]];
}

/** Read a wall's length from an extruded `IfcRectangleProfileDef.XDim` fallback body. */
export function readWallLength(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  representationId: number,
): number | null {
  // IfcWall.Representation → IfcProductDefinitionShape.Representations[]
  // → IfcShapeRepresentation.Items[] → IfcExtrudedAreaSolid → SweptArea
  // → IfcRectangleProfileDef.XDim
  const productShape = readEntity(store, extractor, overlay, representationId);
  if (!productShape) return null;
  const reps = productShape.attributes[2];
  if (!Array.isArray(reps)) return null;
  for (const repRef of reps) {
    const repId = numericAttr(repRef);
    if (repId === null) continue;
    const rep = readEntity(store, extractor, overlay, repId);
    if (!rep) continue;
    const items = rep.attributes[3];
    if (!Array.isArray(items)) continue;
    for (const itemRef of items) {
      const itemId = numericAttr(itemRef);
      if (itemId === null) continue;
      const item = readEntity(store, extractor, overlay, itemId);
      if (!item) continue;
      // IfcExtrudedAreaSolid: attribute 0 = SweptArea (profile)
      const profileId = numericAttr(item.attributes[0]);
      if (profileId === null) continue;
      const profile = readEntity(store, extractor, overlay, profileId);
      if (!profile) continue;
      const profileType = resolveEntityTypeName(store, profile, profileId);
      if (profileType !== 'ifcrectangleprofiledef') continue;
      // IfcRectangleProfileDef.XDim = attribute index 3.
      const xdim = numericAttr(profile.attributes[3]);
      if (xdim !== null && xdim > 0) return xdim;
    }
  }
  return null;
}

/**
 * Robust IFC type-name for an entity read from source. The columnar entity
 * table only indexes products/named entities, so `getTypeName` returns
 * `'Unknown'` for geometry primitives (IfcPolyline, IfcCartesianPoint,
 * profiles, solids). The extractor's `entity.type` is always reliable — so
 * prefer the table only when it actually resolved, otherwise fall back to the
 * extractor type. (Reading the table's `'Unknown'` literally was what made
 * every `Curve2D` Axis polyline — e.g. all of AC20-FZK-Haus — get skipped.)
 */
export function resolveEntityTypeName(
  store: IfcDataStore,
  entity: { type?: string },
  entityId: number,
): string {
  const fromTable = store.entities.getTypeName(entityId);
  const name = (fromTable && fromTable !== 'Unknown' ? fromTable : entity.type) ?? '';
  return name.toLowerCase();
}

/** Strip outer STEP single quotes from string attribute values when present. */
export function stringAttr(v: IfcAttributeValue | undefined): string | null {
  if (typeof v === 'string') {
    // Strip STEP single quotes if present (parser sometimes returns them, sometimes not).
    if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
    return v;
  }
  return null;
}
