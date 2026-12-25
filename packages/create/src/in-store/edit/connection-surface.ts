/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The surface of a space boundary, which the file gives in the frame of the space (`IfcRelSpaceBoundary.ConnectionGeometry`). */

import type { StoreEditor } from '@ifc-lite/mutations';
import { refToken } from '../copy-frame.js';
import { applyFrame, axis3d, composeFrame, num, pointOf, refId, type Frame3, type GeometryEntityReader, type Vec3 } from '../host-geometry-frame.js';
import { segmentOrder } from '../structural-derive-shape.js';

const refs = (value: unknown): number[] => (Array.isArray(value) ? value : []).map(refId).filter((id): id is number => id !== null);
const typed = (reader: GeometryEntityReader, ref: unknown) => {
  const id = refId(ref), entity = id === null ? null : reader.entity(id);
  return entity ? { type: entity.type.toUpperCase(), attributes: entity.attributes } : null;
};
const surfaceOf = (reader: GeometryEntityReader, connection: number) => {
  const entity = typed(reader, connection);
  return entity?.type === 'IFCCONNECTIONSURFACEGEOMETRY' ? entity : null;
};

/** How much of an outline is read. Its curves can share parts or name themselves, so a small file can describe an endless one. */
const MAX_OUTLINE_PARTS = 1_000;

/** Take the segments of an indexed curve and every index they write off what is `left`, before any of them is read. */
function affordsSegments(segments: unknown, left: { parts: number }): boolean {
  if (!Array.isArray(segments)) return true;
  if ((left.parts -= segments.length) < 0) return false;
  for (const segment of segments) {
    const indices: unknown = Array.isArray(segment) ? segment[1] : (segment as { typed?: { value?: unknown } } | null)?.typed?.value;
    if (Array.isArray(indices) && (left.parts -= indices.length) < 0) return false;
  }
  return true;
}

/**
 * The corners of a plane curve made of straight parts; null for any other, and for one of more than
 * {@link MAX_OUTLINE_PARTS} curves, segments and points. `left` is what the curves around it have not used up.
 */
function corners(reader: GeometryEntityReader, ref: unknown, left = { parts: MAX_OUTLINE_PARTS }): Vec3[] | null {
  const curve = typed(reader, ref);
  const listed = curve?.type === 'IFCINDEXEDPOLYCURVE' ? typed(reader, curve.attributes[0]) : curve, list = listed?.attributes[0];
  if (!curve || !Array.isArray(list) || (left.parts -= 1 + list.length) < 0) return null;
  const points: Vec3[] = [];
  if (curve.type === 'IFCCOMPOSITECURVE') {
    for (const id of refs(list)) {
      const part = corners(reader, typed(reader, id)?.attributes[2], left);
      if (!part) return null;
      points.push(...part);
    }
    return points.length > 0 ? points : null;
  }
  if (curve.type === 'IFCPOLYLINE') {
    for (const id of refs(list)) {
      const point = pointOf(reader, id, 'IFCCARTESIANPOINT', 2);
      if (!point) return null;
      points.push(point);
    }
    return points.length > 1 ? points : null;
  }
  if (listed?.type !== 'IFCCARTESIANPOINTLIST2D') return null;
  for (const point of list) {
    const x = Array.isArray(point) ? num(point[0]) : null, y = Array.isArray(point) ? num(point[1]) : null;
    if (x === null || y === null) return null;
    points.push([x, y, 0]);
  }
  // Segments name the points of the curve. The list can hold more: other curves can use it too.
  if (!affordsSegments(curve.attributes[1], left)) return null;
  const order = segmentOrder(curve.attributes[1], points.length);
  if (typeof order === 'string') return null;
  const named = order ? order.map(i => points[i]) : points;
  return named.length > 1 ? named : null;
}

/** The corners of the surface in the frame of its space, in the unit of the file; null when it has none or they cannot be read. */
export function connectionCorners(reader: GeometryEntityReader, connection: number): Vec3[] | null {
  const surface = typed(reader, surfaceOf(reader, connection)?.attributes[0]);
  if (surface?.type === 'IFCCURVEBOUNDEDPLANE') {
    const plane = typed(reader, surface.attributes[0]);
    const frame = plane?.type === 'IFCPLANE' ? axis3d(reader, plane.attributes[0]) : null, outline = corners(reader, surface.attributes[1]);
    return frame && outline ? outline.map(point => applyFrame(frame, point)) : null;
  }
  if (surface?.type === 'IFCSURFACEOFLINEAREXTRUSION') {
    const frame = axis3d(reader, surface.attributes[1]), direction = pointOf(reader, surface.attributes[2], 'IFCDIRECTION');
    const depth = num(surface.attributes[3]), line = corners(reader, typed(reader, surface.attributes[0])?.attributes[2]);
    if (!frame || !direction || depth === null || !line) return null;
    const length = Math.hypot(...direction);
    if (!(length > 0)) return null;
    const far = line.map(point => point.map((value, i) => value + direction[i] * depth / length) as Vec3);
    return [...line, ...far].map(point => applyFrame(frame, point));
  }
  return null;
}

/** `position` as it is after `frame`, as new records: the ones in the file may have other owners. */
function movePosition(reader: GeometryEntityReader, editor: StoreEditor, position: unknown, frame: Frame3): string | null {
  const own = axis3d(reader, position);
  if (!own) return null;
  const { o, x, z } = composeFrame(frame, own);
  const [point, axis, direction] = [editor.addEntity('IfcCartesianPoint', [o]), editor.addEntity('IfcDirection', [z]), editor.addEntity('IfcDirection', [x])];
  return refToken(editor.addEntity('IfcAxis2Placement3D', [point, axis, direction].map(({ expressId }) => refToken(expressId))).expressId);
}

function moveSurface(reader: GeometryEntityReader, editor: StoreEditor, ref: unknown, frame: Frame3): string | null {
  const surface = typed(reader, ref), a = surface?.attributes ?? [], same = (slot: number) => refToken(refId(a[slot]));
  const add = (type: string, at: number, moved: string | null, rest: (moved: string) => Parameters<StoreEditor['addEntity']>[1]) =>
    moved === null || (at === 0 && refId(a[0]) === null) ? null : refToken(editor.addEntity(type, rest(moved)).expressId);
  switch (surface?.type) {
    case 'IFCPLANE':
      return add('IfcPlane', 0, movePosition(reader, editor, a[0], frame), moved => [moved]);
    case 'IFCCYLINDRICALSURFACE':
      return num(a[1]) === null ? null : add('IfcCylindricalSurface', 0, movePosition(reader, editor, a[0], frame), moved => [moved, num(a[1])]);
    case 'IFCSURFACEOFLINEAREXTRUSION':
      return num(a[3]) === null ? null : add('IfcSurfaceOfLinearExtrusion', 1, movePosition(reader, editor, a[1], frame), moved => [same(0), moved, same(2), num(a[3])]);
    case 'IFCCURVEBOUNDEDPLANE':
      // Its basis is a plane. Any other record there, itself included, is not followed.
      return typed(reader, a[0])?.type !== 'IFCPLANE' ? null : add('IfcCurveBoundedPlane', 0, moveSurface(reader, editor, a[0], frame), moved => [moved, same(1), refs(a[2]).map(refToken)]);
    default:
      return null;
  }
}

/**
 * The connection geometry for a space whose frame sees the old one at `frame`. Its other surface is in the frame of
 * the element and stays. Null for a kind of surface that is not moved: a boundary need not have one, and one in the
 * wrong place would be worse.
 */
export function moveConnection(reader: GeometryEntityReader, editor: StoreEditor, connection: number, frame: Frame3): string | null {
  const own = surfaceOf(reader, connection), surface = own ? moveSurface(reader, editor, own.attributes[0], frame) : null;
  return surface === null ? null : refToken(editor.addEntity('IfcConnectionSurfaceGeometry', [surface, refToken(refId(own?.attributes[1]))]).expressId);
}
