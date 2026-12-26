/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Derive a plan outline from an `IfcTriangulatedFaceSet` or `IfcPolygonalFaceSet`
 * (#15254). Only closed, manifold, non-overlapping vertical prisms without holes,
 * slanted faces, or broken indices produce an outline; anything else returns
 * `rings: null` so callers keep the bounding-box / point-hull fallback.
 *
 * Every geometric tolerance is dimensionless or scaled by the mesh's own extent,
 * so metre and millimetre models are judged identically.
 */

import { applyFrame, refId, vec3, type Frame3, type GeometryEntityReader, type Vec3 } from './host-geometry-frame.js';
import type { WallMesh } from './wall-slice.js';
import type { Point2 } from './plan-outline.js';
import {
  extractBoundaryLoops,
  isSimpleRing,
  ringsOverlap2D,
  signedArea2D,
  simplifyCollinear,
  weldVertices,
} from './mesh-outline-geom.js';

const MAX_COORDS = 100_000;
const MAX_FACES = 100_000;
const MAX_CORNERS = 300_000;
const MAX_OUTLINE_POINTS = 2000;
const MAX_SHELLS = 64;
/** Sine of the maximum allowed tilt for a horizontal or vertical face (~0.057 deg). */
const SLANT_SIN = 1e-3;

export interface FaceSetPlanResult {
  /** Placed 3D points for bounding-box computation (referenced points when valid, else all coordinates). */
  readonly points: Vec3[];
  /** Verified counter-clockwise plan rings in the host frame, or null when refused. */
  readonly rings: Point2[][] | null;
  readonly mesh?: WallMesh;
}

function isExplicitlyOpen(value: unknown): boolean {
  if (value === false) return true;
  if (typeof value !== 'string') return false;
  const token = value.trim().toUpperCase();
  return token === 'F' || token === '.F.';
}

/**
 * Optional 1-based `PnIndex` mapped to 0-based coordinate indices.
 * Returns `null` when absent (including IFC4-2013 nested `NormalIndex` in attr 4),
 * or `'invalid'` when malformed or out of range.
 */
export function readPnIndex(type: string, attr: unknown, coordCount: number): number[] | null | 'invalid' {
  if (attr === null || attr === undefined) return null;
  if (!Array.isArray(attr)) return 'invalid';
  // IFC4 (2013) placed NormalIndex (LIST OF LIST[3:3]) at IfcTriangulatedFaceSet[4].
  if (type === 'IFCTRIANGULATEDFACESET' && attr.some(Array.isArray)) return null;
  if (attr.length === 0 || attr.length > MAX_CORNERS) return 'invalid';
  const mapped: number[] = new Array(attr.length);
  for (let i = 0; i < attr.length; i++) {
    const v = attr[i];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > coordCount) return 'invalid';
    mapped[i] = v - 1;
  }
  return mapped;
}

function resolveCorner(raw: unknown, coordCount: number, pnIndex: readonly number[] | null): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return null;
  if (pnIndex !== null) return raw <= pnIndex.length ? pnIndex[raw - 1]! : null;
  return raw <= coordCount ? raw - 1 : null;
}

function readFaceLoops(
  reader: GeometryEntityReader,
  type: string,
  attrs: readonly unknown[],
  coordCount: number,
  pnIndex: readonly number[] | null,
  holes: Map<number, number[][]>,
): number[][] | null {
  const faces: number[][] = [];
  let totalCorners = 0;
  if (type === 'IFCTRIANGULATEDFACESET') {
    const coordIndex = attrs[3];
    if (!Array.isArray(coordIndex) || coordIndex.length === 0 || coordIndex.length > MAX_FACES) return null;
    for (const tri of coordIndex) {
      if (!Array.isArray(tri) || tri.length !== 3) return null;
      const a = resolveCorner(tri[0], coordCount, pnIndex);
      const b = resolveCorner(tri[1], coordCount, pnIndex);
      const c = resolveCorner(tri[2], coordCount, pnIndex);
      if (a === null || b === null || c === null) return null;
      totalCorners += 3;
      if (totalCorners > MAX_CORNERS) return null;
      faces.push([a, b, c]);
    }
    return faces;
  }
  const faceRefs = attrs[2];
  if (!Array.isArray(faceRefs) || faceRefs.length === 0 || faceRefs.length > MAX_FACES) return null;
  for (const ref of faceRefs) {
    const faceId = refId(ref);
    const face = faceId === null ? null : reader.entity(faceId);
    if (!face) return null;
    const faceType = face.type.toUpperCase();
    if (faceType === 'IFCINDEXEDPOLYGONALFACEWITHVOIDS') {
      const inner = face.attributes[1];
      if (Array.isArray(inner) && inner.length > 0) {
        const loops: number[][] = [];
        for (const hole of inner) {
          if (!Array.isArray(hole) || hole.length < 3 || (totalCorners += hole.length) > MAX_CORNERS) return null;
          const loop: number[] = [];
          for (const entry of hole) {
            const index = resolveCorner(entry, coordCount, pnIndex);
            if (index === null) return null;
            loop.push(index);
          }
          loops.push(loop);
        }
        holes.set(faces.length, loops);
      }
      if (inner !== null && inner !== undefined && !Array.isArray(inner)) return null;
    } else if (faceType !== 'IFCINDEXEDPOLYGONALFACE') {
      return null;
    }
    const loopAttr = face.attributes[0];
    if (!Array.isArray(loopAttr) || loopAttr.length < 3) return null;
    totalCorners += loopAttr.length;
    if (totalCorners > MAX_CORNERS) return null;
    const loop: number[] = [];
    for (const entry of loopAttr) {
      const idx = resolveCorner(entry, coordCount, pnIndex);
      if (idx === null) return null;
      loop.push(idx);
    }
    if (loop.length >= 4 && loop[0] === loop[loop.length - 1]) loop.pop();
    if (loop.length < 3) return null;
    faces.push(loop);
  }
  return faces;
}

/**
 * Read a face set's placed points and, when safe, its counter-clockwise plan outline rings.
 * Returns `null` only when the coordinate list itself is unreadable or non-finite.
 */
export function readFaceSetPlan(
  reader: GeometryEntityReader,
  item: { type: string; attributes: readonly unknown[] },
  frame: Frame3,
): FaceSetPlanResult | null {
  const listId = refId(item.attributes[0]);
  const rawCoords = listId === null ? null : reader.entity(listId)?.attributes[0];
  if (!Array.isArray(rawCoords) || rawCoords.length === 0 || rawCoords.length > MAX_COORDS) return null;
  const placedAll: Vec3[] = new Array(rawCoords.length);
  for (let i = 0; i < rawCoords.length; i++) {
    const local = vec3(rawCoords[i]);
    if (!local) return null;
    const placed = applyFrame(frame, local);
    if (!placed.every(Number.isFinite)) return null;
    placedAll[i] = placed;
  }

  let fallbackPoints = placedAll;
  let mesh: WallMesh | undefined;
  const refuse = (): FaceSetPlanResult => ({ points: fallbackPoints, rings: null, mesh });
  const type = item.type.toUpperCase();
  const closedAttr = type === 'IFCTRIANGULATEDFACESET' ? item.attributes[2] : item.attributes[1];
  const pnAttr = type === 'IFCTRIANGULATEDFACESET' ? item.attributes[4] : item.attributes[3];
  const pnIndex = readPnIndex(type, pnAttr, placedAll.length);
  if (pnIndex === 'invalid') return refuse();
  if (pnIndex !== null) {
    // Once PnIndex is valid, even a refused mesh keeps only its picked points so
    // resolveHostAnchor and localBodyExtent agree on shared coordinate lists.
    const picked = new Set<number>(pnIndex);
    fallbackPoints = [...picked].map((idx) => placedAll[idx]!);
  }
  if (isExplicitlyOpen(closedAttr)) return refuse();

  const holes = new Map<number, number[][]>();
  const rawFaces = readFaceLoops(reader, type, item.attributes, placedAll.length, pnIndex, holes);
  if (!rawFaces || rawFaces.length === 0) return refuse();

  const usedSet = new Set<number>();
  for (const f of rawFaces) for (const idx of f) usedSet.add(idx);
  for (const loops of holes.values()) for (const loop of loops) for (const idx of loop) usedSet.add(idx);
  const usedIndices = [...usedSet];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const idx of usedIndices) {
    const p = placedAll[idx]!;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  const spanXY = Math.max(maxX - minX, maxY - minY);
  const spanZ = maxZ - minZ;
  const span = Math.max(spanXY, spanZ);
  if (!(spanXY > 0) || !(spanZ > 0)) return refuse();

  const weldEps = 1e-6 * span;
  const zEps = Math.max(1e-5 * spanZ, 1e-6 * span);
  const planeEps = 1e-5 * span;
  const collinearEps = 1e-6 * spanXY;

  const { coords: welded, map: weldMap } = weldVertices(placedAll, usedIndices, weldEps, [minX, minY, minZ]);
  const nVerts = welded.length;
  if (nVerts < 4) return refuse();

  const faces: number[][] = [];
  for (const raw of rawFaces) {
    const cleaned: number[] = [];
    for (const idx of raw) {
      const w = weldMap.get(idx)!;
      if (cleaned.length === 0 || cleaned[cleaned.length - 1] !== w) cleaned.push(w);
    }
    if (cleaned.length > 1 && cleaned[0] === cleaned[cleaned.length - 1]) cleaned.pop();
    if (cleaned.length < 3 || new Set(cleaned).size !== cleaned.length) return refuse();
    faces.push(cleaned);
  }

  for (const [index, loops] of holes) holes.set(index, loops.map(loop => loop.map(id => weldMap.get(id)!)));
  // Strict 3D closed manifold & consistent orientation check via directed half-edges.
  const edgeToFace = new Map<number, number>();
  for (let fi = 0; fi < faces.length; fi++) {
    for (const f of [faces[fi]!, ...(holes.get(fi) ?? [])]) for (let i = 0; i < f.length; i++) {
      const key = f[i]! * nVerts + f[(i + 1) % f.length]!;
      if (edgeToFace.has(key)) return refuse();
      edgeToFace.set(key, fi);
    }
  }
  for (const key of edgeToFace.keys()) {
    const a = Math.floor(key / nVerts);
    const b = key - a * nVerts;
    if (!edgeToFace.has(b * nVerts + a)) return refuse();
  }

  // An opening already in the shell, a sloped face or a return at another
  // height can prevent one constant footprint. Retain the closed surface for slicing.
  mesh = { vertices: welded, faces, holes };
  if (holes.size) return refuse();

  const visitedFace = new Uint8Array(faces.length);
  const rings: Point2[][] = [];
  let totalOutlinePoints = 0;
  for (let startFace = 0; startFace < faces.length; startFace++) {
    if (visitedFace[startFace]) continue;
    if (rings.length >= MAX_SHELLS) return refuse();
    const comp: number[] = [startFace];
    visitedFace[startFace] = 1;
    for (let q = 0; q < comp.length; q++) {
      const f = faces[comp[q]!]!;
      for (let i = 0; i < f.length; i++) {
        const twin = edgeToFace.get(f[(i + 1) % f.length]! * nVerts + f[i]!)!;
        if (!visitedFace[twin]) {
          visitedFace[twin] = 1;
          comp.push(twin);
        }
      }
    }

    const origin = welded[faces[comp[0]!]![0]!]!;
    const [ox, oy, oz] = origin;
    const normals: Vec3[] = new Array(comp.length);
    let sixV = 0;
    for (let ci = 0; ci < comp.length; ci++) {
      const f = faces[comp[ci]!]!;
      let nx = 0, ny = 0, nz = 0;
      for (let i = 0; i < f.length; i++) {
        const a = welded[f[i]!]!, b = welded[f[(i + 1) % f.length]!]!;
        const ax = a[0] - ox, ay = a[1] - oy, az = a[2] - oz;
        const bx = b[0] - ox, by = b[1] - oy, bz = b[2] - oz;
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
      }
      normals[ci] = [nx, ny, nz];
      const p0 = welded[f[0]!]!;
      sixV += (p0[0] - ox) * nx + (p0[1] - oy) * ny + (p0[2] - oz) * nz;
    }
    if (!(Math.abs(sixV) > 1e-9 * spanXY * spanXY * spanZ)) return refuse();
    const orient: 1 | -1 = sixV > 0 ? 1 : -1;

    const upFaces: number[][] = [];
    const downFaces: number[][] = [];
    let zTop = NaN, zBot = NaN;
    let upAreaSum = 0, downAreaSum = 0;
    for (let ci = 0; ci < comp.length; ci++) {
      const f = faces[comp[ci]!]!;
      const rawN = normals[ci]!;
      const nx = rawN[0] * orient, ny = rawN[1] * orient, nz = rawN[2] * orient;
      const nLen = Math.hypot(nx, ny, nz);
      if (!(nLen > 1e-12 * span * span)) return refuse();

      if (f.length >= 4) {
        const ux = nx / nLen, uy = ny / nLen, uz = nz / nLen;
        const p0 = welded[f[0]!]!;
        for (let i = 1; i < f.length; i++) {
          const p = welded[f[i]!]!;
          const dist = Math.abs((p[0] - p0[0]) * ux + (p[1] - p0[1]) * uy + (p[2] - p0[2]) * uz);
          if (dist > planeEps) return refuse();
        }
      }

      const nXY = Math.hypot(nx, ny);
      const absNZ = Math.abs(nz);
      if (nXY <= SLANT_SIN * absNZ) {
        if (f.length > MAX_OUTLINE_POINTS) return refuse();
        if (f.length >= 4) {
          const face2D = f.map((vi): Point2 => [welded[vi]![0], welded[vi]![1]]);
          if (!isSimpleRing(face2D, weldEps)) return refuse();
        }
        if (nz > 0) {
          if (Number.isNaN(zTop)) zTop = welded[f[0]!]![2];
          for (const vi of f) if (Math.abs(welded[vi]![2] - zTop) > zEps) return refuse();
          upFaces.push(f);
          upAreaSum += nz / 2;
        } else {
          if (Number.isNaN(zBot)) zBot = welded[f[0]!]![2];
          for (const vi of f) if (Math.abs(welded[vi]![2] - zBot) > zEps) return refuse();
          downFaces.push(f);
          downAreaSum += -nz / 2;
        }
      } else if (absNZ > SLANT_SIN * nXY) {
        return refuse();
      }
    }

    if (upFaces.length === 0 || downFaces.length === 0 || !(zTop - zBot > zEps)) return refuse();
    if (Math.abs(upAreaSum - downAreaSum) > 1e-3 * Math.max(upAreaSum, downAreaSum)) return refuse();

    const upLoops = extractBoundaryLoops(upFaces, orient, nVerts);
    if (!upLoops || upLoops.length !== 1) return refuse();
    const downLoops = extractBoundaryLoops(downFaces, orient, nVerts);
    if (!downLoops || downLoops.length !== 1) return refuse();

    const rawRing = upLoops[0]!.map((vi): Point2 => [welded[vi]![0], welded[vi]![1]]);
    const ringArea = signedArea2D(rawRing, ox, oy);
    if (!(ringArea > 1e-9 * spanXY * spanXY)) return refuse();
    if (Math.abs(upAreaSum - ringArea) > 1e-4 * ringArea) return refuse();

    const simplified = simplifyCollinear(rawRing, collinearEps);
    totalOutlinePoints += simplified.length;
    if (simplified.length < 3 || totalOutlinePoints > MAX_OUTLINE_POINTS) return refuse();
    const simpArea = signedArea2D(simplified, ox, oy);
    if (Math.abs(simpArea - ringArea) > 1e-4 * ringArea) return refuse();
    if (!isSimpleRing(simplified, weldEps)) return refuse();
    rings.push(simplified);
  }

  for (let i = 0; i < rings.length; i++) {
    for (let j = i + 1; j < rings.length; j++) {
      if (ringsOverlap2D(rings[i]!, rings[j]!, weldEps)) return refuse();
    }
  }

  const usedPoints = usedIndices.map((idx) => placedAll[idx]!);
  return { points: usedPoints, rings };
}
