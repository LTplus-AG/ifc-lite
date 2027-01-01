/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The openings of a model, and whether the engine cut them out (#16107). The
 * simplified element replaces its openings, so after a failed cut it would
 * lose the hole for good. Doubt counts as not cut.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { EntityExtractor, scanIfcEntities, type EntityRef } from '@ifc-lite/parser';

export interface SourceIndex {
  byId: Map<number, EntityRef>;
  byType: Map<string, number[]>;
}

/** The bytes as a buffer of their own; shared memory is copied. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export async function indexSource(source: Uint8Array): Promise<SourceIndex> {
  const { entityRefs } = await scanIfcEntities(toArrayBuffer(source));
  const index: SourceIndex = { byId: new Map(), byType: new Map() };
  for (const ref of entityRefs) {
    index.byId.set(ref.expressId, ref);
    const type = String(ref.type || '').toUpperCase();
    const list = index.byType.get(type);
    if (list) list.push(ref.expressId);
    else index.byType.set(type, [ref.expressId]);
  }
  return index;
}

/**
 * Every host of an opening -> its openings that have a shape. One without a shape cuts nothing, so the list may be
 * empty. The host still counts: an export that simplified it left the opening so, and the hole is in its own shape.
 */
export function openingsByHost(source: Uint8Array, { byId, byType }: SourceIndex): Map<number, number[]> {
  const extractor = new EntityExtractor(source);
  const openings = new Map<number, number[]>();
  for (const id of byType.get('IFCRELVOIDSELEMENT') ?? []) {
    const ref = byId.get(id)!;
    const host = extractor.extractAttribute(ref, 4);
    const opening = extractor.extractAttribute(ref, 5);
    if (typeof host !== 'number') continue;
    const known = openings.get(host) ?? [];
    openings.set(host, known);
    const openingRef = typeof opening === 'number' ? byId.get(opening) : undefined;
    if (openingRef && typeof extractor.extractAttribute(openingRef, 6) === 'number') known.push(openingRef.expressId);
  }
  return openings;
}

type Vec = [number, number, number];
type Triangle = [Vec, Vec, Vec];
type Plane = { normal: Vec; limit: number };
export type CutFailure = 'open' | 'not convex' | 'too thin' | 'face inside' | 'filled' | 'host open' | 'complexity limit';

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];

// Operate in metres close to the opening. Colours and mesh boundaries do not
// separate solids. Vertices at the same location must have the same edge key.
function triangles(meshes: readonly MeshData[], centre: Vec): Triangle[] | null {
  const result: Triangle[] = [];
  for (const { positions, indices, origin = [0, 0, 0] } of meshes) {
    if (!indices.length || indices.length % 3 || positions.length % 3) return null;
    const vertex = (i: number): Vec => {
      const start = indices[i] * 3;
      return [positions[start] + origin[0] - centre[0], positions[start + 1] + origin[1] - centre[1],
        positions[start + 2] + origin[2] - centre[2]];
    };
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
      const area = Math.hypot(...cross(sub(b, a), sub(c, a)));
      if (!Number.isFinite(area) || area === 0) return null;
      result.push([a, b, c]);
    }
  }
  return result.length ? result : null;
}

type Use = { face: number; direction: number };
function edgesOf(faces: Triangle[]): Map<string, Use[]> {
  const edges = new Map<string, Use[]>();
  faces.forEach((face, i) => {
    const keys = face.map((p) => p.join(','));
    for (let j = 0; j < 3; j++) {
      const a = keys[j], b = keys[(j + 1) % 3];
      const edge = a < b ? a + '/' + b : b + '/' + a;
      const use = { face: i, direction: a < b ? 1 : -1 };
      const uses = edges.get(edge);
      if (uses) uses.push(use);
      else edges.set(edge, [use]);
    }
  });
  return edges;
}

/** Join only across ordinary edges. Where two solids touch along an edge
 * each must close independently, with opposite directed uses of the edge. */
function closedSolids(faces: Triangle[]): Triangle[][] | null {
  const edges = edgesOf(faces);
  const parent = faces.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (const uses of edges.values()) {
    if (uses.length === 2) parent[root(uses[0].face)] = root(uses[1].face);
  }
  for (const uses of edges.values()) {
    const balance = new Map<number, number>();
    for (const { face, direction } of uses) {
      const id = root(face);
      const previous = balance.get(id);
      if (previous === undefined) balance.set(id, direction);
      else if (previous + direction === 0) balance.set(id, 0);
      else return null;
    }
    for (const count of balance.values()) if (count !== 0) return null;
  }
  const groups = new Map<number, Triangle[]>();
  faces.forEach((face, i) => {
    const id = root(i);
    const group = groups.get(id);
    if (group) group.push(face);
    else groups.set(id, [face]);
  });
  return [...groups.values()];
}

const PLANE_TOLERANCE = 0.0001; // 0.1 mm
const MAX_DEPTH = 0.005; // 5 mm

/** The intersection of the inward-shifted face half spaces must contain
 * the centre strictly. Allow either winding, but never flip individual faces. */
function convexInterior(faces: Triangle[]): { planes: Plane[]; centre: Vec } | CutFailure {
  const vertices = new Map<string, Vec>();
  for (const face of faces) for (const v of face) vertices.set(v.join(','), v);
  const centre: Vec = [0, 0, 0];
  for (const v of vertices.values()) for (let k = 0; k < 3; k++) centre[k] += v[k] / vertices.size;
  const planes: Plane[] = [];
  let thickness = Infinity;
  let orientation = 0;
  for (const [a, b, c] of faces) {
    const perpendicular = cross(sub(b, a), sub(c, a));
    orientation ||= Math.sign(dot(perpendicular, sub(a, centre)));
    if (!orientation) return 'too thin';
    const normal = scaled(perpendicular, orientation / Math.hypot(...perpendicular));
    const limit = dot(normal, a);
    let width = 0;
    for (const v of vertices.values()) {
      const distance = limit - dot(normal, v);
      if (distance < -PLANE_TOLERANCE) return 'not convex';
      width = Math.max(width, distance);
    }
    thickness = Math.min(thickness, width);
    planes.push({ normal, limit });
  }
  const depth = Math.min(MAX_DEPTH, thickness / 10);
  if (!(depth > PLANE_TOLERANCE)) return 'too thin';
  for (const plane of planes) {
    plane.limit -= depth;
    if (!(dot(plane.normal, centre) < plane.limit)) return 'too thin';
  }
  return { planes, centre };
}

/** Clip the entire triangle, including the case where all three corners
 * are outside but a strip through the middle crosses the opening. */
function reachesInterior(triangle: Triangle, planes: Plane[]): boolean {
  let polygon: Vec[] = triangle;
  for (const { normal, limit } of planes) {
    const distances = polygon.map((p) => dot(normal, p) - limit);
    if (distances.every((d) => d >= 0)) return false;
    if (distances.every((d) => d <= 0)) continue;
    const clipped: Vec[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const j = (i + 1) % polygon.length;
      const a = polygon[i], b = polygon[j], u = distances[i], v = distances[j];
      if (u <= 0) clipped.push(a);
      if ((u < 0 && v > 0) || (u > 0 && v < 0)) {
        const t = u / (u - v);
        clipped.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
      }
    }
    if (!clipped.length) return false;
    polygon = clipped;
  }
  return true;
}

/** Signed solid angle, divided by two. Sum across colours, including the
 * opposite winding of an enclosed cavity, before deciding containment. */
function halfAngle([p, q, r]: Triangle, centre: Vec): number {
  const a = sub(p, centre), b = sub(q, centre), c = sub(r, centre);
  const x = Math.hypot(...a), y = Math.hypot(...b), z = Math.hypot(...c);
  return Math.atan2(dot(a, cross(b, c)), x * y * z + dot(a, b) * z + dot(b, c) * x + dot(c, a) * y);
}

/** Null only when the interior of every convex opening solid is empty.
 * A closed oriented host has constant winding throughout a connected region
 * disjoint from its faces. Only after proving disjointness can one point
 * classify the whole interior. Check every host face before summing angles. */
export function cutFailure(host: readonly MeshData[], opening: readonly MeshData[]): CutFailure | null {
  const first = opening[0];
  if (!first?.indices.length) return 'open';
  const i = first.indices[0] * 3;
  const p = first.positions, o = first.origin ?? [0, 0, 0];
  const centre: Vec = [p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]];
  const cutters = triangles(opening, centre);
  if (!cutters) return 'open';
  const solids = closedSolids(cutters);
  if (!solids) return 'open';
  const faces = triangles(host, centre);
  if (!faces) return 'host open';
  for (const uses of edgesOf(faces).values()) {
    if (uses.reduce((sum, use) => sum + use.direction, 0) !== 0) return 'host open';
  }
  // Bound the quadratic work for highly subdivided input. No partial proof.
  let remaining = 32_000_000;
  for (const solid of solids) {
    remaining -= solid.length * (3 * solid.length + faces.length);
    if (remaining < 0) return 'complexity limit';
    const interior = convexInterior(solid);
    if (typeof interior === 'string') return interior;
    if (faces.some((face) => reachesInterior(face, interior.planes))) return 'face inside';
    const winding = faces.reduce((sum, face) => sum + halfAngle(face, interior.centre), 0) / (2 * Math.PI);
    if (!Number.isFinite(winding) || Math.abs(winding - Math.round(winding)) > 1e-6) return 'host open';
    if (Math.round(winding) !== 0) return 'filled';
  }
  return null;
}
