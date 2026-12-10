/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * World-space section-plane, clip-box and terrain clipping for Render mode (#12386).
 *
 * Pure geometry clipping against half-spaces `dot(p, normal) <= distance`
 * (matching the raster shaders in `packages/renderer/src/section-plane-resolve.ts`
 * and `clip-types.ts`), shifted to anchor-relative coordinates in f64 before
 * triangle clipping so georeferenced models keep millimetre precision.
 */

import type { RenderOptions, SectionPlane } from '@ifc-lite/renderer';
import type { PhotorealGroup, PhotorealVisibility } from './photoreal-scene.js';

export interface PhotorealClipPlane {
  /** Unit normal pointing toward the clipped (removed) side. */
  readonly normal: readonly [number, number, number];
  /** World-space keep threshold: points with `dot(p, normal) <= distance` are kept. */
  readonly distance: number;
  readonly box?: true;
}

type ClipBounds = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
type ClipFrame = Pick<RenderOptions, 'sectionPlane' | 'extraSectionPlanes' | 'clipBox' | 'terrainClipY' | 'buildingRotation' | 'sectionExcludedIds'>;

const MAX_EXTRA_PLANES = 8;
const PLANE_EPS = 1e-6;

function projectedRange(
  bounds: ClipBounds,
  normal: readonly [number, number, number],
): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const d = x * normal[0] + y * normal[1] + z * normal[2];
        if (d < min) min = d;
        if (d > max) max = d;
      }
    }
  }
  return { min, max };
}

function hasExplicitPlane(plane: SectionPlane): plane is SectionPlane & {
  normal: NonNullable<SectionPlane['normal']>; distance: number;
} {
  const { normal, distance } = plane;
  return normal !== undefined && distance !== undefined && Number.isFinite(distance) && normal.every(Number.isFinite);
}

function resolveOneSectionPlane(
  plane: SectionPlane,
  bounds: ClipBounds,
  buildingRotation: number | undefined,
): PhotorealClipPlane {
  let nx: number, ny: number, nz: number, distance: number;
  if (hasExplicitPlane(plane)) {
    const { normal: en, distance: ed } = plane;
    const len = Math.hypot(en[0], en[1], en[2]);
    if (Number.isFinite(len) && len > 1e-6) {
      nx = en[0] / len; ny = en[1] / len; nz = en[2] / len;
      distance = ed / len;
    } else {
      nx = 0; ny = 1; nz = 0; distance = ed;
    }
  } else {
    nx = plane.axis === 'side' ? 1 : 0;
    ny = plane.axis === 'down' ? 1 : 0;
    nz = plane.axis === 'front' ? 1 : 0;
    if (buildingRotation !== undefined && buildingRotation !== 0 && Number.isFinite(buildingRotation)) {
      const c = Math.cos(buildingRotation), s = Math.sin(buildingRotation);
      const rx = nx * c - nz * s;
      const rz = nx * s + nz * c;
      const rlen = Math.hypot(rx, ny, rz);
      if (rlen > 1e-4) { nx = rx / rlen; ny /= rlen; nz = rz / rlen; }
    }
    const range = projectedRange(bounds, [nx, ny, nz]);
    let minVal = range.min;
    let maxVal = range.max;
    const axisComp = plane.axis === 'side' ? 0 : plane.axis === 'down' ? 1 : 2;
    const comps = [nx, ny, nz];
    const unitAxis = Math.abs(comps[axisComp] - 1) <= 1e-6
      && Math.abs(comps[(axisComp + 1) % 3]) <= 1e-6
      && Math.abs(comps[(axisComp + 2) % 3]) <= 1e-6;
    if (unitAxis && Number.isFinite(plane.min) && Number.isFinite(plane.max)
        && (plane.max as number) - (plane.min as number) > 1e-6
        && (plane.min as number) >= minVal - 1e-3 && (plane.max as number) <= maxVal + 1e-3) {
      minVal = plane.min as number;
      maxVal = plane.max as number;
    }
    distance = minVal + (plane.position / 100) * (maxVal - minVal);
  }
  return plane.flipped
    ? { normal: [-nx, -ny, -nz], distance: -distance }
    : { normal: [nx, ny, nz], distance };
}

/** Resolve all active clip volumes on `frame` into world-space keep half-spaces. */
export function resolvePhotorealClipPlanes(frame: ClipFrame, bounds: ClipBounds | null): PhotorealClipPlane[] {
  const planes: PhotorealClipPlane[] = [];
  const b: ClipBounds = bounds ?? { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
  if (frame.sectionPlane?.enabled) {
    planes.push(resolveOneSectionPlane(frame.sectionPlane, b, frame.buildingRotation));
  } else if (frame.terrainClipY !== undefined && Number.isFinite(frame.terrainClipY)) {
    planes.push({ normal: [0, -1, 0], distance: -frame.terrainClipY });
  }
  let extra = 0;
  for (const p of frame.extraSectionPlanes ?? []) {
    if (!p.enabled) continue;
    if (extra++ >= MAX_EXTRA_PLANES) break;
    planes.push(resolveOneSectionPlane(p, b, frame.buildingRotation));
  }
  const box = frame.clipBox;
  if (box?.enabled && box.min.every(Number.isFinite) && box.max.every(Number.isFinite)) {
    planes.push(
      { normal: [-1, 0, 0], box: true, distance: -box.min[0] },
      { normal: [1, 0, 0], box: true, distance: box.max[0] },
      { normal: [0, -1, 0], box: true, distance: -box.min[1] },
      { normal: [0, 1, 0], box: true, distance: box.max[1] },
      { normal: [0, 0, -1], box: true, distance: -box.min[2] },
      { normal: [0, 0, 1], box: true, distance: box.max[2] },
    );
  }
  return planes;
}

function sectionKey(p: SectionPlane | undefined): string {
  if (!p?.enabled) return '';
  const n = p.normal ? `${p.normal[0]},${p.normal[1]},${p.normal[2]}` : '';
  return `${p.axis}:${p.position}:${p.flipped ? 1 : 0}:${n}:${p.distance ?? ''}:${p.min ?? ''}:${p.max ?? ''}`;
}

/** Cheap per-frame fingerprint of every active clip volume on `frame`. */
export function photorealClipKey(frame: ClipFrame): string {
  const parts: string[] = [];
  const rotated = (plane: SectionPlane | undefined): boolean =>
    !!plane?.enabled && (plane.axis === 'side' || plane.axis === 'front') && !hasExplicitPlane(plane);
  if (frame.sectionPlane?.enabled) parts.push(`s=${sectionKey(frame.sectionPlane)}`);
  else if (frame.terrainClipY !== undefined) parts.push(`t=${frame.terrainClipY}`);
  if (frame.extraSectionPlanes?.length) {
    for (const p of frame.extraSectionPlanes) {
      if (p.enabled) parts.push(`e=${sectionKey(p)}`);
    }
  }
  if (frame.clipBox?.enabled) {
    const b = frame.clipBox;
    parts.push(`b=${b.min.join(',')}|${b.max.join(',')}`);
  }
  if (parts.length && frame.sectionExcludedIds?.size) parts.push(sectionExclusionKey(frame.sectionExcludedIds));
  const extras = frame.extraSectionPlanes?.filter((plane) => plane.enabled).slice(0, MAX_EXTRA_PLANES);
  if (frame.buildingRotation && Number.isFinite(frame.buildingRotation) &&
      (rotated(frame.sectionPlane) || extras?.some(rotated))) parts.push(`r=${frame.buildingRotation}`);
  return parts.join(';');
}

export function sectionExclusionKey(ids: ReadonlySet<number> | undefined): string {
  return ids?.size ? `exclude=${Array.from(ids).sort((a, b) => a - b).join(',')}` : '';
}

interface ClipVertex {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
}

/** Test the coordinates the tracer receives after narrowing to f32. */
function hasClippedArea(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): boolean {
  const ux = Math.fround(bx) - Math.fround(ax), uy = Math.fround(by) - Math.fround(ay), uz = Math.fround(bz) - Math.fround(az);
  const vx = Math.fround(cx) - Math.fround(ax), vy = Math.fround(cy) - Math.fround(ay), vz = Math.fround(cz) - Math.fround(az);
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 0;
}

function clipPolyAgainstPlane(
  poly: ClipVertex[],
  nx: number, ny: number, nz: number, d: number,
): ClipVertex[] {
  const out: ClipVertex[] = [];
  const len = poly.length;
  if (len === 0) return out;
  let prev = poly[len - 1];
  let prevDist = prev.x * nx + prev.y * ny + prev.z * nz - d;
  for (let i = 0; i < len; i++) {
    const curr = poly[i];
    const currDist = curr.x * nx + curr.y * ny + curr.z * nz - d;
    const prevIn = prevDist <= PLANE_EPS;
    const currIn = currDist <= PLANE_EPS;
    if (prevIn !== currIn) {
      const denom = prevDist - currDist;
      const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, prevDist / denom)) : 0.5;
      let inx = prev.nx + (curr.nx - prev.nx) * t;
      let iny = prev.ny + (curr.ny - prev.ny) * t;
      let inz = prev.nz + (curr.nz - prev.nz) * t;
      const nlen = Math.hypot(inx, iny, inz) || 1;
      inx /= nlen; iny /= nlen; inz /= nlen;
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
        z: prev.z + (curr.z - prev.z) * t,
        nx: inx, ny: iny, nz: inz,
      });
    }
    if (currIn) out.push(curr);
    prev = curr;
    prevDist = currDist;
  }
  return out;
}

/**
 * Clip an anchored material group against world-space keep half-spaces.
 * Returns null when every triangle is clipped away.
 */
export function* clipGroupByPlanes(
  group: Omit<PhotorealGroup, 'positions'> & { positions: Float32Array | Float64Array },
  anchor: readonly [number, number, number],
  planes: readonly PhotorealClipPlane[],
  pieces: readonly { expressId: number; indices: Uint32Array; entityIds?: Uint32Array }[],
  sectionExcludedIds?: ReadonlySet<number>,
): Generator<void, { group: PhotorealGroup; pieces: number } | null> {
  const localPlanes = planes.map((p) => ({
    box: p.box,
    nx: p.normal[0],
    ny: p.normal[1],
    nz: p.normal[2],
    d: p.distance - (p.normal[0] * anchor[0] + p.normal[1] * anchor[1] + p.normal[2] * anchor[2]),
  }));
  const srcPos = group.positions;
  const srcNorm = group.normals;
  const srcIdx = group.indices;
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outIdx: number[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const pushVert = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    const idx = outPos.length / 3;
    outPos.push(x, y, z);
    outNorm.push(nx, ny, nz);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    return idx;
  };

  const keptVertices = new Map<number, number>();
  const keepVertex = (offset: number): number => {
    const cached = keptVertices.get(offset);
    if (cached !== undefined) return cached;
    const index = pushVert(srcPos[offset], srcPos[offset + 1], srcPos[offset + 2], srcNorm[offset], srcNorm[offset + 1], srcNorm[offset + 2]);
    keptVertices.set(offset, index);
    return index;
  };
  const boxPlanes = localPlanes.filter((plane) => plane.box);
  let survivingPieces = 0;
  let indexOffset = 0;
  for (const piece of pieces) {
    const before = outIdx.length;
    for (let triangle = 0; triangle < piece.indices.length; triangle += 3) {
      const i = indexOffset + triangle;
      if (i > 0 && i % 3072 === 0) yield;
      const owner = piece.entityIds?.[piece.indices[triangle]] ?? piece.expressId;
      const activePlanes = sectionExcludedIds?.has(owner) ? boxPlanes : localPlanes;
      const i0 = srcIdx[i] * 3, i1 = srcIdx[i + 1] * 3, i2 = srcIdx[i + 2] * 3;
      const x0 = srcPos[i0], y0 = srcPos[i0 + 1], z0 = srcPos[i0 + 2];
      const x1 = srcPos[i1], y1 = srcPos[i1 + 1], z1 = srcPos[i1 + 2];
      const x2 = srcPos[i2], y2 = srcPos[i2 + 1], z2 = srcPos[i2 + 2];

      let allInside = true;
      let rejected = false;
      for (let p = 0; p < activePlanes.length; p++) {
        const lp = activePlanes[p];
        const d0 = x0 * lp.nx + y0 * lp.ny + z0 * lp.nz - lp.d;
        const d1 = x1 * lp.nx + y1 * lp.ny + z1 * lp.nz - lp.d;
        const d2 = x2 * lp.nx + y2 * lp.ny + z2 * lp.nz - lp.d;
        if (d0 > PLANE_EPS && d1 > PLANE_EPS && d2 > PLANE_EPS) { rejected = true; break; }
        if (d0 > PLANE_EPS || d1 > PLANE_EPS || d2 > PLANE_EPS) allInside = false;
      }
      if (rejected) continue;
      if (allInside) {
        if (hasClippedArea(x0, y0, z0, x1, y1, z1, x2, y2, z2)) outIdx.push(keepVertex(i0), keepVertex(i1), keepVertex(i2));
        continue;
      }

      let poly: ClipVertex[] = [
        { x: x0, y: y0, z: z0, nx: srcNorm[i0], ny: srcNorm[i0 + 1], nz: srcNorm[i0 + 2] },
        { x: x1, y: y1, z: z1, nx: srcNorm[i1], ny: srcNorm[i1 + 1], nz: srcNorm[i1 + 2] },
        { x: x2, y: y2, z: z2, nx: srcNorm[i2], ny: srcNorm[i2 + 1], nz: srcNorm[i2 + 2] },
      ];
      for (let p = 0; p < activePlanes.length && poly.length >= 3; p++) {
        const lp = activePlanes[p];
        poly = clipPolyAgainstPlane(poly, lp.nx, lp.ny, lp.nz, lp.d);
      }
      if (poly.length < 3) continue;
      const vertexIndices: (number | undefined)[] = [];
      const indexOf = (i: number): number => {
        const v = poly[i];
        return vertexIndices[i] ??= pushVert(v.x, v.y, v.z, v.nx, v.ny, v.nz);
      };
      for (let k = 1; k + 1 < poly.length; k++) {
        const a = poly[0], b = poly[k], c = poly[k + 1];
        if (!hasClippedArea(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)) continue;
        outIdx.push(indexOf(0), indexOf(k), indexOf(k + 1));
      }
    }
    indexOffset += piece.indices.length;
    if (outIdx.length > before) survivingPieces++;
  }

  if (outIdx.length === 0) return null;
  const vertexBytes = outPos.length * Float32Array.BYTES_PER_ELEMENT;
  const buffer = new ArrayBuffer(2 * vertexBytes + outIdx.length * Uint32Array.BYTES_PER_ELEMENT);
  const positions = new Float32Array(buffer, 0, outPos.length);
  const normals = new Float32Array(buffer, vertexBytes, outNorm.length);
  const indices = new Uint32Array(buffer, 2 * vertexBytes, outIdx.length);
  for (let i = 0; i < Math.max(outPos.length, outIdx.length); i += 16_384) {
    positions.set(outPos.slice(i, i + 16_384), Math.min(i, positions.length));
    normals.set(outNorm.slice(i, i + 16_384), Math.min(i, normals.length));
    indices.set(outIdx.slice(i, i + 16_384), Math.min(i, indices.length));
    if (i + 16_384 < Math.max(outPos.length, outIdx.length)) yield;
  }
  const bounds = { min: [minX, minY, minZ] as [number, number, number], max: [maxX, maxY, maxZ] as [number, number, number] };
  return {
    group: { ...group, triangles: indices.length / 3, bounds, positions, normals, indices },
    pieces: survivingPieces,
  };
}

/** Build the collector visibility/clip/override bundle for one frame. */
export function photorealCollectVisibility(
  frame: RenderOptions,
  scene: { getColorOverrides?: () => PhotorealVisibility['colorOverrides'] },
  rangeBounds: ClipBounds | null,
  ownerType: PhotorealVisibility['ownerType'],
): PhotorealVisibility {
  const clipPlanes = resolvePhotorealClipPlanes(frame, rangeBounds);
  return {
    sectionExcludedIds: frame.sectionExcludedIds,
    hiddenIds: frame.hiddenIds,
    isolatedIds: frame.isolatedIds,
    ownerType,
    colorOverrides: scene.getColorOverrides?.() ?? null,
    ...(clipPlanes.length ? { clipPlanes } : {}),
  };
}
