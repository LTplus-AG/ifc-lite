/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `Axis` representation of a rectangle wall (#6232 B2): `addWallToStore`
 * writes one beside the Body, a `Curve2D` IfcPolyline from the wall's Start to
 * its End in the wall's own frame. A resize that moves the wall by its
 * placement and profile alone has to move this polyline too, or the centreline
 * that `extractWallSegmentsForStorey` and the snap engine prefer is left behind.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { asExpressIdRef, readAttributes } from './placement-core.js';
import { ensureOwnedRecord } from './record-ownership.js';

export interface WallAxisParts {
  readonly productShapeId: number;
  readonly axisRepId: number;
  readonly polylineId: number;
  readonly startPointId: number;
  readonly endPointId: number;
}

/**
 * Resolve the `Axis` representation chain of a wall (`addWallToStore` writes a
 * 2-point `Curve2D` IfcPolyline, Start -> End in the wall's frame), or null.
 */
export function wallAxisParts(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
): WallAxisParts | null {
  const productShapeId = asExpressIdRef(readAttributes(dataStore, view, editor, expressId)?.[6]);
  const reps = productShapeId === null ? null : readAttributes(dataStore, view, editor, productShapeId)?.[2];
  if (!Array.isArray(reps)) return null;
  for (const ref of reps) {
    const axisRepId = asExpressIdRef(ref);
    const rep = axisRepId === null ? null : readAttributes(dataStore, view, editor, axisRepId);
    // IfcShapeRepresentation: [1] RepresentationIdentifier, [3] Items.
    if (!rep || rep[1] !== 'Axis' || !Array.isArray(rep[3])) continue;
    const polylineId = asExpressIdRef(rep[3][0]);
    const points = polylineId === null ? null : readAttributes(dataStore, view, editor, polylineId)?.[0];
    if (!Array.isArray(points) || points.length !== 2) return null;
    const startPointId = asExpressIdRef(points[0]);
    const endPointId = asExpressIdRef(points[1]);
    if (startPointId !== null && endPointId !== null) {
      return { productShapeId: productShapeId!, axisRepId: axisRepId!, polylineId: polylineId!, startPointId, endPointId };
    }
    return null;
  }
  return null;
}

/**
 * Point the wall's `Axis` polyline at `[0, 0]` .. `[length, 0]` (the wall's
 * frame after a resize, whose origin is the new Start), cloning any shared
 * polyline or endpoint first (#15403). A wall without an Axis is left as it is.
 */
export function moveWallAxis(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  length: number,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const axis = wallAxisParts(dataStore, view, editor, expressId);
  if (!axis) return { ok: true };
  const ownedPoly = ensureOwnedRecord(dataStore, view, editor, axis.polylineId, axis.axisRepId, 3);
  if (!ownedPoly.ok) return ownedPoly;
  const polyId = ownedPoly.recordId;
  const ownedStart = ensureOwnedRecord(dataStore, view, editor, axis.startPointId, polyId, 0);
  if (!ownedStart.ok) return ownedStart;
  let endId = axis.endPointId;
  if (endId === axis.startPointId) {
    const freshEnd = editor.addEntity('IfcCartesianPoint', [[length, 0]]).expressId;
    editor.setPositionalAttribute(polyId, 0, [`#${ownedStart.recordId}`, `#${freshEnd}`]);
    endId = freshEnd;
  } else {
    const ownedEnd = ensureOwnedRecord(dataStore, view, editor, endId, polyId, 0);
    if (!ownedEnd.ok) return ownedEnd;
    endId = ownedEnd.recordId;
  }
  editor.setPositionalAttribute(ownedStart.recordId, 0, [0, 0]);
  editor.setPositionalAttribute(endId, 0, [length, 0]);
  return { ok: true };
}
