/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import type { ElevationWindowGrid } from './providers/elevation-types.js';

export interface TileAdjacency {
  side: 'east-west' | 'north-south';
  swap: boolean;
  aligned: boolean;
}

export function classifyTileAdjacency(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): TileAdjacency | null {
  const ew = Math.abs(a[2] - b[0]) < 1e-6;
  const we = Math.abs(b[2] - a[0]) < 1e-6;
  if ((ew || we) && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1e-6) {
    return { side: 'east-west', swap: we, aligned: Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[3] - b[3]) < 1e-6 };
  }
  const ns = Math.abs(a[1] - b[3]) < 1e-6;
  const sn = Math.abs(b[1] - a[3]) < 1e-6;
  if ((ns || sn) && Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1e-6) {
    return { side: 'north-south', swap: sn, aligned: Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6 };
  }
  return null;
}

export function countOpenFourTileCorners(
  grids: ReadonlyArray<{ grid: Pick<ElevationWindowGrid, 'source'> }>,
): number {
  const q = (value: number) => Math.round(value * 1e6);
  const boxes = grids.map((grid) => {
    const [w, s, e, n] = grid.grid.source.bounds;
    return { w: q(w), s: q(s), e: q(e), n: q(n) };
  });
  const corners = new Map<string, [number, number]>();
  for (const box of boxes) {
    for (const [cx, cy] of [[box.w, box.s], [box.e, box.s], [box.w, box.n], [box.e, box.n]] as const) {
      corners.set(`${cx},${cy}`, [cx, cy]);
    }
  }
  let openCorners = 0;
  for (const [qx, qy] of corners.values()) {
    const sw = boxes.some((b) => b.e === qx && b.n === qy);
    const se = boxes.some((b) => b.w === qx && b.n === qy);
    const nw = boxes.some((b) => b.e === qx && b.s === qy);
    const ne = boxes.some((b) => b.w === qx && b.s === qy);
    if (sw && se && nw && ne) openCorners++;
  }
  return openCorners;
}

export function isMosaicConnected(tileCount: number, bridgedEdges: ReadonlyArray<readonly [number, number]>): boolean {
  if (tileCount <= 1) return true;
  const adjacency = Array.from({ length: tileCount }, () => [] as number[]);
  for (const [u, v] of bridgedEdges) {
    adjacency[u]!.push(v);
    adjacency[v]!.push(u);
  }
  const visited = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adjacency[current]!) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited.size === tileCount;
}

export function usableGridGeoRegion(grid: ElevationWindowGrid): [number, number, number, number] | null {
  const count = grid.width * grid.height;
  if (
    grid.width < 2
    || grid.height < 2
    || grid.nodata.length !== count
    || grid.elevations.length !== count
    || grid.nodata.some((missing, idx) => missing !== 0 || !Number.isFinite(grid.elevations[idx]))
  ) {
    return null;
  }
  const endX = grid.origin[0] + (grid.width - 1) * grid.spacing[0];
  const endY = grid.origin[1] + (grid.height - 1) * grid.spacing[1];
  const region: [number, number, number, number] = [
    Math.min(grid.origin[0], endX),
    Math.min(grid.origin[1], endY),
    Math.max(grid.origin[0], endX),
    Math.max(grid.origin[1], endY),
  ];
  return region[2] > region[0] && region[3] > region[1] ? region : null;
}

export function seamStripGeoRegion(
  firstRegion: readonly [number, number, number, number],
  secondRegion: readonly [number, number, number, number],
  side: 'east-west' | 'north-south',
): [number, number, number, number] | null {
  const region: [number, number, number, number] = side === 'east-west'
    ? [firstRegion[2], Math.max(firstRegion[1], secondRegion[1]), secondRegion[0], Math.min(firstRegion[3], secondRegion[3])]
    : [Math.max(firstRegion[0], secondRegion[0]), secondRegion[3], Math.min(firstRegion[2], secondRegion[2]), firstRegion[1]];
  return region[2] > region[0] && region[3] > region[1] ? region : null;
}

export function regionsCoverBounds(
  regions: ReadonlyArray<readonly [number, number, number, number]>,
  target: readonly [number, number, number, number],
): boolean {
  if (regions.length === 0 || target[2] <= target[0] || target[3] <= target[1]) return false;
  const xs = [...new Set([target[0], target[2], ...regions.flatMap(([w, , e]) => [w, e]).filter((x) => x > target[0] && x < target[2])])]
    .sort((a, b) => a - b);
  const ys = [...new Set([target[1], target[3], ...regions.flatMap(([, s, , n]) => [s, n]).filter((y) => y > target[1] && y < target[3])])]
    .sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i++) {
    if (xs[i + 1]! - xs[i]! <= 1e-12) continue;
    const mx = (xs[i]! + xs[i + 1]!) * 0.5;
    for (let j = 0; j + 1 < ys.length; j++) {
      if (ys[j + 1]! - ys[j]! <= 1e-12) continue;
      const my = (ys[j]! + ys[j + 1]!) * 0.5;
      if (!regions.some(([w, s, e, n]) => mx >= w - 1e-12 && mx <= e + 1e-12 && my >= s - 1e-12 && my <= n + 1e-12)) {
        return false;
      }
    }
  }
  return true;
}

export async function projectGeoBounds(
  bounds: readonly [number, number, number, number],
  target: string,
  verticalCrs: string | null | undefined,
): Promise<[number, number, number, number]> {
  const operation = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north', vertical: { datum: verticalCrs ?? null, unitToMetres: 1 } },
    target: { crs: { name: target }, axisOrder: 'east-north', horizontalUnit: 'metre', vertical: { datum: verticalCrs ?? null, unitToMetres: 1 } },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished',
  });
  if (operation.kind === 'refused') throw new Error(`Elevation coverage bounds refused: ${operation.reason}`);
  const corners = [[bounds[0], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[1]], [bounds[2], bounds[3]]]
    .map(([x, y]) => operation.transform([x, y, 0]));
  if (corners.some((pt) => !pt)) throw new Error('Elevation coverage bounds cannot be projected');
  const pts = corners as [number, number, number][];
  return [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ];
}
