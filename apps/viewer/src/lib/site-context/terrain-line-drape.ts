/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lays plan lines on a terrain surface. Each line is cut at the triangles below it, so it follows
 * the surface exactly and is absent wherever there is no triangle.
 *
 * The size of the terrain is not limited: its triangles go into grids of matching cell size, and a
 * line looks only at the cells it crosses. What is limited is the result. The lines nearest to the
 * centre come first, so a full result ends at a distance that can be stated.
 */

export interface DrapeMesh {
  positions: Float32Array;
  indices: Uint32Array;
  origin?: readonly number[];
}

/** Viewer plan coordinates: east and south, in metres. */
export type DrapePoint = readonly [x: number, z: number];

export interface DrapedLines {
  /** Line list relative to `origin`, in viewer axes. */
  localVertices: Float32Array;
  origin: [number, number, number];
  /** Set when the result was full: lines from this distance to the centre on are missing. */
  limitMetres: number | null;
  /** Length of the lines that have no terrain below them. */
  gapMetres: number;
}

export interface DrapeOptions {
  /** Called often; may wait, so that the page stays responsive, or throw to give up. */
  pause?: () => Promise<void> | void;
  /** Most pieces to draw. Each takes 24 bytes on the GPU. */
  maxPieces?: number;
}

export const MAX_DRAPED_PIECES = 300_000;
/** Pieces this close to one straight line are drawn as one. */
const FLATNESS = 0.01;
/** Above the surface by more than `FLATNESS`, so that no piece dips into it. For display only. */
const LIFT = 0.03;
/** Smaller holes come from rounding at the edges the triangles share. */
const JOIN = 0.001;
/** Triangles narrower than this in plan are walls. */
const MIN_WIDTH = 1e-4;
const FINEST_CELL = 0.25;
const MAX_CELLS_PER_SIDE = 1024;
const PAUSE_EVERY = 1 << 14;

type Box = [minX: number, minZ: number, maxX: number, maxZ: number];

/** One grid: the triangles whose larger side is at most a cell, listed cell by cell. */
interface Level {
  size: number;
  columns: number;
  rows: number;
  /** Where each cell's list starts in `items`; one entry more than there are cells. */
  starts: Uint32Array;
  items: Uint32Array;
}

interface Surface {
  box: Box;
  /** Corners of triangle `i` in the nine values from `i * 9`, relative to the drape's origin. */
  corners: Float32Array;
  levels: Level[];
}

const cellOf = (value: number, start: number, size: number, count: number): number =>
  Math.min(count - 1, Math.max(0, Math.floor((value - start) / size)));

function forEachCell(level: Level, box: Box, corners: Float32Array, at: number, visit: (cell: number) => void): void {
  const x0 = cellOf(Math.min(corners[at], corners[at + 3], corners[at + 6]), box[0], level.size, level.columns);
  const x1 = cellOf(Math.max(corners[at], corners[at + 3], corners[at + 6]), box[0], level.size, level.columns);
  const z0 = cellOf(Math.min(corners[at + 2], corners[at + 5], corners[at + 8]), box[1], level.size, level.rows);
  const z1 = cellOf(Math.max(corners[at + 2], corners[at + 5], corners[at + 8]), box[1], level.size, level.rows);
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) visit(z * level.columns + x);
}

/** The triangles that touch `box`, ready to be looked up by place. */
async function indexSurface(meshes: readonly DrapeMesh[], box: Box, origin: readonly number[], pause: () => Promise<void> | void): Promise<Surface> {
  const base = Math.max(FINEST_CELL, (box[2] - box[0]) / MAX_CELLS_PER_SIDE, (box[3] - box[1]) / MAX_CELLS_PER_SIDE);
  const extent = Math.max(box[2] - box[0], box[3] - box[1]);
  const levels: Level[] = [];
  for (let size = base; levels.length === 0 || size / 2 < extent; size *= 2) {
    const columns = Math.floor((box[2] - box[0]) / size) + 1, rows = Math.floor((box[3] - box[1]) / size) + 1;
    levels.push({ size, columns, rows, starts: new Uint32Array(columns * rows + 1), items: new Uint32Array(0) });
  }
  let capacity = 0;
  for (const { indices } of meshes) capacity += Math.floor(indices.length / 3);
  const levelOf = new Uint8Array(capacity);
  // Filled in place and cut to size below: most of a large terrain can lie outside the box.
  let corners = new Float32Array(Math.min(capacity, 4096) * 9);
  let count = 0, seen = 0;
  for (const { positions, indices, origin: from = [0, 0, 0] } of meshes) {
    const dx = from[0] - origin[0], dy = from[1] - origin[1], dz = from[2] - origin[2];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      if (++seen % PAUSE_EVERY === 0) await pause();
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ax = positions[a] + dx, az = positions[a + 2] + dz;
      const bx = positions[b] + dx, bz = positions[b + 2] + dz;
      const cx = positions[c] + dx, cz = positions[c + 2] + dz;
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx), minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
      const side = Math.max(maxX - minX, maxZ - minZ);
      const heights = positions[a + 1] + positions[b + 1] + positions[c + 1];
      if (!Number.isFinite(side + heights) || maxX < box[0] || minX > box[2] || maxZ < box[1] || minZ > box[3]) continue;
      if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < MIN_WIDTH * side) continue;
      if ((count + 1) * 9 > corners.length) {
        const larger = new Float32Array(Math.min(capacity * 9, corners.length * 2));
        larger.set(corners);
        corners = larger;
      }
      corners.set([ax, positions[a + 1] + dy, az, bx, positions[b + 1] + dy, bz, cx, positions[c + 1] + dy, cz], count * 9);
      let level = 0;
      while (level < levels.length - 1 && side > levels[level].size) level++;
      levelOf[count++] = level;
    }
  }
  for (let i = 0; i < count; i++) {
    if (i % PAUSE_EVERY === 0) await pause();
    const level = levels[levelOf[i]];
    forEachCell(level, box, corners, i * 9, cell => { level.starts[cell + 1]++; });
  }
  const next = levels.map(level => {
    for (let cell = 1; cell < level.starts.length; cell++) level.starts[cell] += level.starts[cell - 1];
    level.items = new Uint32Array(level.starts[level.starts.length - 1]);
    return level.starts.slice();
  });
  for (let i = 0; i < count; i++) {
    if (i % PAUSE_EVERY === 0) await pause();
    const level = levels[levelOf[i]], free = next[levelOf[i]];
    forEachCell(level, box, corners, i * 9, cell => { level.items[free[cell]++] = i; });
  }
  return { box, corners: corners.subarray(0, count * 9), levels: levels.filter(level => level.items.length > 0) };
}

/** A stretch of one line over one triangle: from `start` to `end` metres along it, at these heights. */
interface Stretch { start: number; end: number; startHeight: number; endHeight: number }

/** The stretch of a line of `length` metres that lies over the triangle at `at`, or null. */
function overTriangle(ax: number, az: number, bx: number, bz: number, length: number, c: Float32Array, at: number): Stretch | null {
  const px = c[at], pz = c[at + 2];
  const x1 = c[at + 3] - px, z1 = c[at + 5] - pz, x2 = c[at + 6] - px, z2 = c[at + 8] - pz;
  const area = x1 * z2 - z1 * x2;
  let from = 0, to = 1, startHeight = 0, endHeight = 0;
  const ua = ((ax - px) * z2 - (az - pz) * x2) / area, va = (x1 * (az - pz) - z1 * (ax - px)) / area;
  const ub = ((bx - px) * z2 - (bz - pz) * x2) / area, vb = (x1 * (bz - pz) - z1 * (bx - px)) / area;
  for (let corner = 0; corner < 3; corner++) {
    // The share of this corner at both ends of the line; negative outside the opposite edge.
    const a = corner === 0 ? 1 - ua - va : corner === 1 ? ua : va, b = corner === 0 ? 1 - ub - vb : corner === 1 ? ub : vb;
    if (a < 0 && b < 0) return null;
    if (a < 0) from = Math.max(from, a / (a - b));
    else if (b < 0) to = Math.min(to, a / (a - b));
    startHeight += a * c[at + corner * 3 + 1];
    endHeight += b * c[at + corner * 3 + 1];
  }
  if ((to - from) * length < JOIN / 10) return null;
  const rise = endHeight - startHeight;
  return { start: from * length, end: to * length, startHeight: startHeight + from * rise, endHeight: startHeight + to * rise };
}

/** Everything of the surface below the line from `a` to `b`, in the order the line passes it. `lookedAt` holds the last line of each triangle. */
function stretchesBelow({ box, corners, levels }: Surface, ax: number, az: number, bx: number, bz: number, lookedAt: Uint32Array, line: number): Stretch[] {
  const dx = bx - ax, dz = bz - az, length = Math.hypot(dx, dz), found: Stretch[] = [];
  for (const { size, columns, rows, starts, items } of levels) {
    const first = cellOf(Math.min(ax, bx), box[0], size, columns), last = cellOf(Math.max(ax, bx), box[0], size, columns);
    // Rounding could put a crossing at a cell's corner into the row beside it.
    const slack = size * 1e-6;
    for (let column = first; column <= last; column++) {
      // The part of the line inside this column of cells, and the rows that part crosses.
      const left = box[0] + column * size;
      const enter = dx ? (left - ax) / dx : 0, leave = dx ? (left + size - ax) / dx : 1;
      const z0 = az + Math.min(1, Math.max(0, enter)) * dz, z1 = az + Math.min(1, Math.max(0, leave)) * dz;
      const bottom = cellOf(Math.max(z0, z1) + slack, box[1], size, rows);
      for (let row = cellOf(Math.min(z0, z1) - slack, box[1], size, rows); row <= bottom; row++) {
        const cell = row * columns + column;
        for (let item = starts[cell]; item < starts[cell + 1]; item++) {
          const triangle = items[item];
          if (lookedAt[triangle] === line) continue;
          lookedAt[triangle] = line;
          const stretch = overTriangle(ax, az, bx, bz, length, corners, triangle * 9);
          if (stretch) found.push(stretch);
        }
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Joins what continues straight on, within `FLATNESS`, and drops what lies over ground already covered. */
function joinStretches(stretches: readonly Stretch[]): Stretch[] {
  const joined: Stretch[] = [];
  /** The slopes a longer piece may have and still pass every joint inside it closely enough. */
  let lowest = -Infinity, steepest = Infinity;
  for (const next of stretches) {
    const piece = joined.at(-1);
    const end = piece?.end ?? -Infinity;
    // A line along an edge lies over both triangles beside it.
    if (next.end <= end + JOIN / 10) continue;
    const start = Math.max(next.start, end);
    const startHeight = next.startHeight + (next.endHeight - next.startHeight) * (start - next.start) / (next.end - next.start);
    if (piece && start - end <= JOIN && Math.abs(startHeight - piece.endHeight) <= FLATNESS / 2) {
      const slope = (next.endHeight - piece.startHeight) / (next.end - piece.start);
      const lower = Math.max(lowest, (piece.endHeight - FLATNESS - piece.startHeight) / (end - piece.start));
      const upper = Math.min(steepest, (piece.endHeight + FLATNESS - piece.startHeight) / (end - piece.start));
      if (slope >= lower && slope <= upper) {
        piece.end = next.end; piece.endHeight = next.endHeight;
        lowest = lower; steepest = upper;
        continue;
      }
    }
    joined.push({ start, end: next.end, startHeight, endHeight: next.endHeight });
    lowest = -Infinity; steepest = Infinity;
  }
  return joined;
}

function distanceTo([x, z]: DrapePoint, [ax, az]: DrapePoint, [bx, bz]: DrapePoint): number {
  const dx = bx - ax, dz = bz - az, square = dx * dx + dz * dz;
  const t = square ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / square)) : 0;
  return Math.hypot(ax + t * dx - x, az + t * dz - z);
}

/** Lays `lines` on the terrain, the nearest to `centre` first. */
export async function drapeLines(meshes: readonly DrapeMesh[], lines: readonly (readonly [DrapePoint, DrapePoint])[],
  centre: DrapePoint, { pause = () => {}, maxPieces = MAX_DRAPED_PIECES }: DrapeOptions = {}): Promise<DrapedLines> {
  const any = meshes.find(mesh => mesh.positions.length > 0);
  const origin: DrapedLines['origin'] = [centre[0], (any?.origin?.[1] ?? 0) + (any?.positions[1] ?? 0), centre[1]];
  const result: DrapedLines = { localVertices: new Float32Array(0), origin, limitMetres: null, gapMetres: 0 };
  if (!lines.length) return result;

  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) for (const [x, z] of line) {
    box[0] = Math.min(box[0], x - centre[0]); box[1] = Math.min(box[1], z - centre[1]);
    box[2] = Math.max(box[2], x - centre[0]); box[3] = Math.max(box[3], z - centre[1]);
  }
  const surface = await indexSurface(meshes, box, origin, pause);
  const distances = Float64Array.from(lines, ([a, b]) => distanceTo(centre, a, b));
  const order = Uint32Array.from(lines, (_, i) => i).sort((a, b) => distances[a] - distances[b]);
  const lookedAt = new Uint32Array(surface.corners.length / 9);
  let vertices = new Float32Array(Math.min(maxPieces, 4096) * 6), pieces = 0;
  for (let nth = 0; nth < order.length; nth++) {
    if (nth % 256 === 0) await pause();
    const [a, b] = lines[order[nth]];
    const ax = a[0] - centre[0], az = a[1] - centre[1], bx = b[0] - centre[0], bz = b[1] - centre[1];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < JOIN) continue;
    const drawn = joinStretches(stretchesBelow(surface, ax, az, bx, bz, lookedAt, nth + 1));
    if (pieces + drawn.length > maxPieces) {
      result.limitMetres = distances[order[nth]];
      break;
    }
    if ((pieces + drawn.length) * 6 > vertices.length) {
      const larger = new Float32Array(Math.min(maxPieces, Math.max(pieces * 2, pieces + drawn.length)) * 6);
      larger.set(vertices);
      vertices = larger;
    }
    let covered = 0;
    for (const { start, end, startHeight, endHeight } of drawn) {
      covered += end - start;
      const s = start / length, e = end / length;
      vertices.set([
        ax + s * (bx - ax), startHeight + LIFT, az + s * (bz - az),
        ax + e * (bx - ax), endHeight + LIFT, az + e * (bz - az),
      ], pieces++ * 6);
    }
    result.gapMetres += Math.max(0, length - covered);
  }
  result.localVertices = vertices.slice(0, pieces * 6);
  return result;
}
