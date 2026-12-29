/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Per-surface point index and chunk mesh construction for LandXML TINs. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds3D } from '../../utils/localParsingUtils.js';
import type { LandXmlTinSurface } from './landXmlSemantics.js';

export interface LandXmlWorldPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface LandXmlSurfacePointIndex {
  /** Last-wins world coordinates per point id, matching sequential Map insertion. */
  readonly worldById: ReadonlyMap<string, LandXmlWorldPoint>;
  /**
   * Source-array index (or ascending indices when an id appears more than once)
   * per point id. Preserves exact `surface.points.filter(...)` order and vertex
   * count without rescanning the whole surface per chunk.
   */
  readonly orderById: ReadonlyMap<string, number | readonly number[]>;
}

/** Build one O(P) world-coordinate and source-order index for a LandXML surface. */
export function buildLandXmlSurfacePointIndex(
  surface: Pick<LandXmlTinSurface, 'points'>,
  linearScale: number,
  elevationScale: number,
): LandXmlSurfacePointIndex {
  const worldById = new Map<string, LandXmlWorldPoint>();
  const orderById = new Map<string, number | number[]>();
  const points = surface.points;
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    // LandXML: northing/easting/elevation (Z-up). Viewer: X east, Y up,
    // Z south. This is the same Z-up -> Y-up convention used by IFC and the
    // point-cloud ingest path.
    worldById.set(point.id, {
      x: point.easting * linearScale,
      y: point.elevation * elevationScale,
      z: -point.northing * linearScale,
    });
    const existing = orderById.get(point.id);
    if (existing === undefined) {
      orderById.set(point.id, i);
    } else if (typeof existing === 'number') {
      orderById.set(point.id, [existing, i]);
    } else {
      existing.push(i);
    }
  }
  return { worldById, orderById };
}

/** Map a chunk's referenced point ids back to ascending source-point indices. */
function collectRetainedSurfacePointIndices(
  orderById: ReadonlyMap<string, number | readonly number[]>,
  referencedPointIds: ReadonlySet<string>,
): number[] {
  const retainedIndices: number[] = [];
  for (const id of referencedPointIds) {
    const entry = orderById.get(id);
    if (entry === undefined) continue;
    if (typeof entry === 'number') {
      retainedIndices.push(entry);
    } else {
      for (let k = 0; k < entry.length; k++) retainedIndices.push(entry[k]!);
    }
  }
  retainedIndices.sort((a, b) => a - b);
  return retainedIndices;
}

export function buildLandXmlSurfaceMesh(
  surface: LandXmlTinSurface,
  expressId: number,
  linearScale: number,
  elevationScale: number,
  originOverride?: [number, number, number],
  pointIndex?: LandXmlSurfacePointIndex,
): { mesh: MeshData | null; degenerateFaces: number; bounds: Bounds3D | null; renderedFaces: LandXmlTinSurface['faces']; unrenderedFaces: LandXmlTinSurface['faces'] } {
  const idx = pointIndex ?? buildLandXmlSurfacePointIndex(surface, linearScale, elevationScale);
  const { worldById, orderById } = idx;

  let degenerateFaces = 0;
  const retainedFaces: LandXmlTinSurface['faces'] = [];
  for (let i = 0; i < surface.faces.length; i++) {
    const face = surface.faces[i]!;
    const a = worldById.get(face[0])!;
    const b = worldById.get(face[1])!;
    const c = worldById.get(face[2])!;
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
    const length = Math.hypot(
      aby * acz - abz * acy,
      abz * acx - abx * acz,
      abx * acy - aby * acx,
    );
    if (Number.isFinite(length) && length > Number.EPSILON) retainedFaces.push(face);
    else degenerateFaces++;
  }
  if (retainedFaces.length === 0) return { mesh: null, degenerateFaces, bounds: null, renderedFaces: [], unrenderedFaces: [] };

  const referencedPointIds = new Set<string>();
  for (let i = 0; i < retainedFaces.length; i++) {
    const face = retainedFaces[i]!;
    referencedPointIds.add(face[0]);
    referencedPointIds.add(face[1]);
    referencedPointIds.add(face[2]);
  }
  const retainedIndices = collectRetainedSurfacePointIndices(orderById, referencedPointIds);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < retainedIndices.length; i++) {
    const point = surface.points[retainedIndices[i]!]!;
    const world = worldById.get(point.id)!;
    minX = Math.min(minX, world.x); minY = Math.min(minY, world.y); minZ = Math.min(minZ, world.z);
    maxX = Math.max(maxX, world.x); maxY = Math.max(maxY, world.y); maxZ = Math.max(maxZ, world.z);
  }

  // Survey coordinates routinely sit hundreds of kilometres from zero. Keep
  // them in f64 until this per-surface origin is removed, then store the local
  // residuals as f32. MeshData.origin restores the exact world placement.
  const origin: [number, number, number] = originOverride ?? [
    (minX + maxX) / 2,
    (minY + maxY) / 2,
    (minZ + maxZ) / 2,
  ];
  const positions = new Float32Array(retainedIndices.length * 3);
  const indexById = new Map<string, number>();
  for (let index = 0; index < retainedIndices.length; index++) {
    const point = surface.points[retainedIndices[index]!]!;
    const world = worldById.get(point.id)!;
    indexById.set(point.id, index);
    positions[index * 3] = world.x - origin[0];
    positions[index * 3 + 1] = world.y - origin[1];
    positions[index * 3 + 2] = world.z - origin[2];
  }

  const indices: number[] = [];
  const renderedFaces: LandXmlTinSurface['faces'] = [];
  const unrenderedFaces: LandXmlTinSurface['faces'] = [];
  const normalSums = new Float64Array(positions.length);
  for (const face of retainedFaces) {
    const a = indexById.get(face[0])!;
    let b = indexById.get(face[1])!;
    let c = indexById.get(face[2])!;
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(length) || length <= Number.EPSILON) {
      unrenderedFaces.push(face);
      continue;
    }
    // LandXML does not promise a terrain-face winding. Point the normal up so
    // lighting is stable while retaining the same geometric triangle.
    if (ny < 0) {
      [b, c] = [c, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    indices.push(a, b, c);
    renderedFaces.push(face);
    normalSums[a * 3] += nx;
    normalSums[a * 3 + 1] += ny;
    normalSums[a * 3 + 2] += nz;
    normalSums[b * 3] += nx;
    normalSums[b * 3 + 1] += ny;
    normalSums[b * 3 + 2] += nz;
    normalSums[c * 3] += nx;
    normalSums[c * 3 + 1] += ny;
    normalSums[c * 3 + 2] += nz;
  }
  if (indices.length === 0) {
    if (!originOverride) {
      // Disconnected components can be far enough apart that centering their
      // combined extent collapses every small triangle in f32. Anchor a retry
      // at the first real face; any still-collapsed components are compacted
      // by the normal post-cast path below.
      const firstFace = retainedFaces[0];
      const a = worldById.get(firstFace[0])!;
      const retried = buildLandXmlSurfaceMesh(surface, expressId, linearScale, elevationScale, [a.x, a.y, a.z], idx);
      return { ...retried, degenerateFaces: degenerateFaces + retried.degenerateFaces };
    }
    return { mesh: null, degenerateFaces, bounds: null, renderedFaces: [], unrenderedFaces };
  }
  if (renderedFaces.length !== retainedFaces.length) {
    const compacted = buildLandXmlSurfaceMesh(
      { ...surface, faces: renderedFaces },
      expressId,
      linearScale,
      elevationScale,
      undefined,
      idx,
    );
    return {
      ...compacted,
      degenerateFaces: degenerateFaces + compacted.degenerateFaces,
      unrenderedFaces: [...unrenderedFaces, ...compacted.unrenderedFaces],
    };
  }

  const normals = new Float32Array(normalSums.length);
  for (let i = 0; i < normalSums.length; i += 3) {
    const length = Math.hypot(normalSums[i], normalSums[i + 1], normalSums[i + 2]);
    if (length > Number.EPSILON) {
      normals[i] = normalSums[i] / length;
      normals[i + 1] = normalSums[i + 1] / length;
      normals[i + 2] = normalSums[i + 2] / length;
    } else {
      normals[i + 1] = 1;
    }
  }
  return {
    mesh: {
      expressId,
      positions,
      normals,
      indices: new Uint32Array(indices),
      color: [0.42, 0.62, 0.32, 1],
      origin,
    },
    degenerateFaces,
    bounds: {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    },
    renderedFaces,
    unrenderedFaces: [],
  };
}
