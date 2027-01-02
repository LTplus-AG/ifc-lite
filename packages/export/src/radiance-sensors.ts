/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-space Radiance sensor grid generator (`.pts` files) and parser.
 *
 * Extracts the horizontal floor triangles of each `IfcSpace` mesh (in Radiance
 * Z-up metres), samples points at `floorZ + workplaneHeight` with spacing
 * `gridSpacing` and perimeter setback `wallOffset`, and emits standard 6-column
 * Radiance `.pts` records (`px py pz nx ny nz`).
 */

import type { MeshData } from '@ifc-lite/geometry';
import {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type RadianceSensorPoint,
  type RadianceSpaceGrid,
} from './radiance-types.js';
import {
  extractBoundaryEdges,
  floorElevationsAt,
  pointClearedOfPerimeter,
  triArea2D,
  type Tri2D,
} from './radiance-sensors-geom.js';

export interface SpaceMetadata {
  name: string;
  globalId: string;
  storey: string;
}

export interface SensorGridConfig {
  workplaneHeight: number;
  gridSpacing: number;
  wallOffset: number;
  maxSensorPoints: number;
}

export function validateSensorGridConfig(
  workplaneHeight: number = RADIANCE_DEFAULTS.workplaneHeight,
  gridSpacing: number = RADIANCE_DEFAULTS.gridSpacing,
  wallOffset: number = RADIANCE_DEFAULTS.wallOffset,
  maxSensorPoints: number = RADIANCE_DEFAULTS.maxSensorPoints,
): SensorGridConfig {
  if (!Number.isFinite(workplaneHeight) || workplaneHeight < 0 || workplaneHeight > 10) {
    throw new RadianceExportError('INVALID_OPTION', `workplaneHeight must be between 0 and 10 metres, got ${workplaneHeight}`);
  }
  if (!Number.isFinite(gridSpacing) || gridSpacing <= 0 || gridSpacing > 50) {
    throw new RadianceExportError('INVALID_OPTION', `gridSpacing must be in (0, 50] metres, got ${gridSpacing}`);
  }
  if (!Number.isFinite(wallOffset) || wallOffset < 0 || wallOffset > 10) {
    throw new RadianceExportError('INVALID_OPTION', `wallOffset must be between 0 and 10 metres, got ${wallOffset}`);
  }
  if (!Number.isInteger(maxSensorPoints) || maxSensorPoints < 1) {
    throw new RadianceExportError('INVALID_OPTION', `maxSensorPoints must be a positive integer, got ${maxSensorPoints}`);
  }
  return { workplaneHeight, gridSpacing, wallOffset, maxSensorPoints };
}

function sanitizeGridFilename(name: string, spaceId: number): string {
  const clean = name.trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  const stem = clean.length > 0 ? `${clean}_${spaceId}` : `space_${spaceId}`;
  return `grids/${stem}.pts`;
}

/**
 * Convert a viewer Y-up vertex (positions + optional origin) to Radiance Z-up metres:
 *   Y-up (x, y, z) -> Z-up (x, -z, y)
 */
export function viewerPointToRadianceZUp(
  x: number,
  y: number,
  z: number,
  origin?: readonly [number, number, number],
): [number, number, number] {
  const ox = origin ? origin[0] : 0;
  const oy = origin ? origin[1] : 0;
  const oz = origin ? origin[2] : 0;
  const wx = x + ox;
  const wy = y + oy;
  const wz = z + oz;
  return [wx, -wz, wy];
}

function extractSpaceFloor(meshes: readonly MeshData[]): {
  floorZ: number; maxZ: number; floorTris: Tri2D[]; areaM2: number;
  minX: number; maxX: number; minY: number; maxY: number;
  usedBoundsFallback: boolean; omittedMidFloorAreaM2: number;
} | null {
  let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const m of meshes) {
    const pos = m.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const [rx, ry, rz] = viewerPointToRadianceZUp(pos[i], pos[i + 1], pos[i + 2], m.origin);
      if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;
      if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
      if (rz < minZ) minZ = rz; if (rz > maxZ) maxZ = rz;
    }
  }
  if (!Number.isFinite(minZ) || maxX <= minX || maxY <= minY) return null;

  const floorTol = 0.15;
  const floorTris: Tri2D[] = [];
  let areaM2 = 0, omittedMidFloorAreaM2 = 0;

  for (const m of meshes) {
    const pos = m.positions, idx = m.indices, vCount = Math.floor(pos.length / 3);
    let signedVol6 = 0;
    const edgeCounts = new Map<string, number>();
    const vKey = (p: readonly [number, number, number]) =>
      `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
    const horiz: Array<{ tri: Tri2D; area: number; nz: number; zAvg: number; zMax: number }> = [];

    for (let i = 0; i + 2 < idx.length; i += 3) {
      const i0 = idx[i], i1 = idx[i + 1], i2 = idx[i + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const p0 = viewerPointToRadianceZUp(pos[i0 * 3], pos[i0 * 3 + 1], pos[i0 * 3 + 2], m.origin);
      const p1 = viewerPointToRadianceZUp(pos[i1 * 3], pos[i1 * 3 + 1], pos[i1 * 3 + 2], m.origin);
      const p2 = viewerPointToRadianceZUp(pos[i2 * 3], pos[i2 * 3 + 1], pos[i2 * 3 + 2], m.origin);
      if (!p0.every(Number.isFinite) || !p1.every(Number.isFinite) || !p2.every(Number.isFinite)) continue;
      const k0 = vKey(p0), k1 = vKey(p1), k2 = vKey(p2);
      for (const [a, b] of [[k0, k1], [k1, k2], [k2, k0]] as const) {
        if (a === b) continue;
        const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
        edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
      }
      signedVol6 +=
        p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) +
        p0[1] * (p1[2] * p2[0] - p1[0] * p2[2]) +
        p0[2] * (p1[0] * p2[1] - p1[1] * p2[0]);

      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
      const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const mag = Math.hypot(nx, ny, nz);
      if (mag < 1e-8 || Math.abs(nz) / mag < 0.7) continue;

      const tri: Tri2D = { ax: p0[0], ay: p0[1], az: p0[2], bx: p1[0], by: p1[1], bz: p1[2], cx: p2[0], cy: p2[1], cz: p2[2] };
      const area = triArea2D(tri);
      if (area > 1e-6) horiz.push({ tri, area, nz, zAvg: (p0[2] + p1[2] + p2[2]) / 3, zMax: Math.max(p0[2], p1[2], p2[2]) });
    }

    let isClosed = edgeCounts.size > 0;
    if (isClosed) {
      for (const c of edgeCounts.values()) {
        if (c < 2) { isClosed = false; break; }
      }
    }

    if (isClosed && Math.abs(signedVol6) > 1e-5) {
      // Closed solid: outward normals (vol > 0) have floor nz < 0; inward normals have nz > 0.
      const floorSign = signedVol6 > 0 ? -1 : 1;
      for (const h of horiz) {
        if (h.nz * floorSign > 0) { floorTris.push(h.tri); areaM2 += h.area; }
      }
    } else if (maxZ - minZ <= floorTol) {
      for (const h of horiz) { floorTris.push(h.tri); areaM2 += h.area; }
    } else {
      for (const h of horiz) {
        if (h.zMax <= minZ + floorTol) { floorTris.push(h.tri); areaM2 += h.area; }
        else if (h.zAvg < maxZ - floorTol) omittedMidFloorAreaM2 += h.area;
      }
    }
  }

  if (floorTris.length > 0) {
    return { floorZ: minZ, maxZ, floorTris, areaM2, minX, maxX, minY, maxY, usedBoundsFallback: false, omittedMidFloorAreaM2 };
  }
  const t1: Tri2D = { ax: minX, ay: minY, az: minZ, bx: maxX, by: minY, bz: minZ, cx: maxX, cy: maxY, cz: minZ };
  const t2: Tri2D = { ax: minX, ay: minY, az: minZ, bx: maxX, by: maxY, bz: minZ, cx: minX, cy: maxY, cz: minZ };
  return { floorZ: minZ, maxZ, floorTris: [t1, t2], areaM2: (maxX - minX) * (maxY - minY), minX, maxX, minY, maxY, usedBoundsFallback: true, omittedMidFloorAreaM2: 0 };
}

function fmtCoord(n: number): string {
  const v = Math.abs(n) < 1e-7 ? 0 : n;
  return v.toFixed(4);
}

export function formatRadiancePts(points: readonly RadianceSensorPoint[]): string {
  if (points.length === 0) return '';
  return (
    points
      .map(
        (p) =>
          `${fmtCoord(p.position[0])} ${fmtCoord(p.position[1])} ${fmtCoord(p.position[2])} ` +
          `${fmtCoord(p.normal[0])} ${fmtCoord(p.normal[1])} ${fmtCoord(p.normal[2])}`,
      )
      .join('\n') + '\n'
  );
}

/** Parse a Radiance `.pts` file back into sensor points for roundtrip verification. */
export function parseRadiancePts(text: string): RadianceSensorPoint[] {
  const points: RadianceSensorPoint[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 6) {
      throw new RadianceExportError(
        'INVALID_BUNDLE',
        `Malformed Radiance .pts line (expected 6 numbers): "${line}"`,
      );
    }
    const nums = parts.slice(0, 6).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) {
      throw new RadianceExportError('INVALID_BUNDLE', `Non-numeric value in .pts line: "${line}"`);
    }
    points.push({
      position: [nums[0], nums[1], nums[2]],
      normal: [nums[3], nums[4], nums[5]],
    });
  }
  return points;
}

/**
 * Generate Radiance sensor grids for all `IfcSpace` mesh groups.
 */
export function generateSpaceSensorGrids(
  spaceMeshesById: ReadonlyMap<number, MeshData[]>,
  spaceMetaById: ReadonlyMap<number, SpaceMetadata>,
  config: SensorGridConfig,
): { grids: RadianceSpaceGrid[]; warnings: string[] } {
  const grids: RadianceSpaceGrid[] = [];
  const warnings: string[] = [];
  let totalPoints = 0;

  const sortedIds = Array.from(spaceMeshesById.keys()).sort((a, b) => a - b);
  const usedFilenames = new Set<string>();

  for (const spaceId of sortedIds) {
    const meshes = spaceMeshesById.get(spaceId);
    if (!meshes || meshes.length === 0) continue;
    const floor = extractSpaceFloor(meshes);
    if (!floor) {
      warnings.push(`IfcSpace #${spaceId} has degenerate geometry and produced no sensor grid.`);
      continue;
    }
    if (floor.usedBoundsFallback) {
      warnings.push(`IfcSpace #${spaceId} had no horizontal floor faces; sensor grid used bounding footprint.`);
    }
    if (floor.omittedMidFloorAreaM2 > 0.01) {
      warnings.push(`IfcSpace #${spaceId} omitted ${floor.omittedMidFloorAreaM2.toFixed(1)} m² of raised horizontal surfaces due to open/ambiguous mesh orientation.`);
    }

    const meta = spaceMetaById.get(spaceId) ?? { name: `Space_${spaceId}`, globalId: '', storey: '' };
    const spanX = floor.maxX - floor.minX, spanY = floor.maxY - floor.minY;
    const wallOffset = config.wallOffset;
    const boundaryEdges = extractBoundaryEdges(floor.floorTris);
    const workplaneZ = floor.floorZ + config.workplaneHeight;
    const hasCeiling = floor.maxZ - floor.floorZ > 1e-4;
    let workplaneAboveCeiling = false;

    const startX = floor.minX + wallOffset + config.gridSpacing * 0.5;
    const startY = floor.minY + wallOffset + config.gridSpacing * 0.5;
    const endX = floor.maxX - wallOffset, endY = floor.maxY - wallOffset;
    const availX = endX - startX, availY = endY - startY;
    const nx = !Number.isFinite(spanX) || !Number.isFinite(availX) || availX < -1e-6
      ? 0
      : Math.floor((availX + 1e-6) / config.gridSpacing) + 1;
    const ny = !Number.isFinite(spanY) || !Number.isFinite(availY) || availY < -1e-6
      ? 0
      : Math.floor((availY + 1e-6) / config.gridSpacing) + 1;
    const maxCells = config.maxSensorPoints * 4;
    if (
      !Number.isFinite(spanX) || !Number.isFinite(spanY)
      || !Number.isFinite(nx) || !Number.isFinite(ny)
      || nx > maxCells || ny > maxCells || nx * ny > maxCells
    ) {
      throw new RadianceExportError(
        'LIMIT_EXCEEDED',
        `Sensor grid for IfcSpace #${spaceId} (${nx}x${ny} cells at ${config.gridSpacing} m) exceeds maxSensorPoints budget (${config.maxSensorPoints}).`,
      );
    }

    const points: RadianceSensorPoint[] = [];
    for (let ix = 0; ny > 0 && ix < nx; ix++) {
      const x = startX + ix * config.gridSpacing;
      if (x > endX + 1e-6) break;
      for (let iy = 0; iy < ny; iy++) {
        const y = startY + iy * config.gridSpacing;
        if (y > endY + 1e-6) break;
        if (!pointClearedOfPerimeter(x, y, floor.floorTris, boundaryEdges, wallOffset)) continue;
        for (const zFloor of floorElevationsAt(x, y, floor.floorTris)) {
          totalPoints++;
          if (totalPoints > config.maxSensorPoints) {
            throw new RadianceExportError(
              'LIMIT_EXCEEDED',
              `Total sensor grid points exceeded maxSensorPoints limit (${config.maxSensorPoints}). Increase gridSpacing or maxSensorPoints.`,
            );
          }
          const pz = zFloor + config.workplaneHeight;
          if (hasCeiling && pz >= floor.maxZ - 1e-6) workplaneAboveCeiling = true;
          points.push({ position: [x, y, pz], normal: [0, 0, 1] });
        }
      }
    }

    if (points.length === 0 && floor.floorTris.length > 0) {
      let best = floor.floorTris[0], bestArea = triArea2D(best);
      for (let i = 1; i < floor.floorTris.length; i++) {
        const a = triArea2D(floor.floorTris[i]);
        if (a > bestArea) { best = floor.floorTris[i]; bestArea = a; }
      }
      const candidates: ReadonlyArray<[number, number]> = [
        [0.5 * (floor.minX + floor.maxX), 0.5 * (floor.minY + floor.maxY)],
        [(best.ax + best.bx + best.cx) / 3, (best.ay + best.by + best.cy) / 3],
      ];
      for (const [cx, cy] of candidates) {
        if (!pointClearedOfPerimeter(cx, cy, floor.floorTris, boundaryEdges, wallOffset)) continue;
        for (const zFloor of floorElevationsAt(cx, cy, floor.floorTris)) {
          totalPoints++;
          if (totalPoints > config.maxSensorPoints) {
            throw new RadianceExportError(
              'LIMIT_EXCEEDED',
              `Total sensor grid points exceeded maxSensorPoints limit (${config.maxSensorPoints}).`,
            );
          }
          const pz = zFloor + config.workplaneHeight;
          if (hasCeiling && pz >= floor.maxZ - 1e-6) workplaneAboveCeiling = true;
          points.push({ position: [cx, cy, pz], normal: [0, 0, 1] });
        }
        if (points.length > 0) break;
      }
    }
    if (points.length === 0) {
      warnings.push(
        `IfcSpace #${spaceId} produced no sensor points satisfying wallOffset (${config.wallOffset} m); omitted empty sensor grid.`,
      );
      continue;
    }
    if (workplaneAboveCeiling) {
      warnings.push(
        `IfcSpace #${spaceId} has workplane height (${config.workplaneHeight} m) at or above its ceiling (space height ${(floor.maxZ - floor.floorZ).toFixed(2)} m).`,
      );
    }

    let filename = sanitizeGridFilename(meta.name, spaceId);
    let suffix = 2;
    while (usedFilenames.has(filename)) {
      filename = `grids/space_${spaceId}_${suffix++}.pts`;
    }
    usedFilenames.add(filename);

    grids.push({
      spaceId,
      globalId: meta.globalId,
      name: meta.name,
      storey: meta.storey,
      filename,
      floorElevation: floor.floorZ,
      workplaneElevation: workplaneZ,
      areaM2: floor.areaM2,
      pointCount: points.length,
      points,
      ptsContent: formatRadiancePts(points),
    });
  }

  return { grids, warnings };
}
