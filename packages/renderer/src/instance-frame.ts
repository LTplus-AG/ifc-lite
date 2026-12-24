/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The frame a model's GPU-instanced occurrences are drawn in (#14862).
 *
 * Federation alignment rewrites the vertices of ordinary meshes. An occurrence
 * has no vertices of its own, only a transform, so it gets the alignment as one
 * affine map: the point map linearised at the centre of the part. For models
 * that share a CRS the map is affine and the result exact. Small parts close to
 * each other share the linearisation (`cellAt`). For a reprojection
 * the remainder grows with the square of the part's size (`measureInstance`
 * estimates it), and a part it is too large for has to be drawn as a mesh.
 *
 * Everything is evaluated in f64 from the source records, so a new frame never
 * builds on the rounded result of the previous one.
 */

import { INSTANCE_STRIDE_BYTES } from './instanced-render.js';

/** Takes a point of the model's own render frame (Y-up metres) to the frame it is shown in; null where it has no image. */
export type InstancePointMap = (x: number, y: number, z: number) => readonly [number, number, number] | null;

/** Compared by identity: a new alignment is a new object. */
export interface InstanceFrame { readonly map: InstancePointMap }

export interface LocalBox { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }

/** f64 source records of one occurrence buffer: per occurrence 3 linear columns + translation, and its anchor. */
export interface InstanceSource { base: Float64Array; anchors: Float64Array }

/** A point at least this far away measures the map's derivative, well above its rounding noise. */
const MIN_STEP_M = 10;

export function readInstanceSource(data: ArrayBuffer, canonicalAnchors?: Float64Array): InstanceSource {
  const count = data.byteLength / INSTANCE_STRIDE_BYTES, view = new DataView(data);
  // An open keyed slot reserves records beyond its live ones; its anchors cover the live ones only.
  const live = canonicalAnchors && canonicalAnchors.length <= count * 3 ? canonicalAnchors : undefined;
  const base = new Float64Array(count * 12), anchors = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 4; c++) for (let a = 0; a < 3; a++) {
      base[i * 12 + c * 3 + a] = view.getFloat32(i * INSTANCE_STRIDE_BYTES + c * 16 + a * 4, true);
    }
    for (let a = 0; a < 3; a++) anchors[i * 3 + a] = live?.[i * 3 + a] ?? base[i * 12 + 9 + a];
  }
  return { base, anchors };
}

/** A shorter horizontal move leaves a projection's derivative by far less than a millimetre. */
const FLAT_MOVE_M = 5;

/** Side of the cubes that share one derivative, metres, and how far a part that uses it may reach from its centre. */
const CELL_M = 32, CELL_PART_REACH_M = 8;
/** A cell is used only where its affine image stays this close to the map, up to the reach of its parts. */
const CELL_ERROR_M = 2e-4;

interface Cell { derivative: number[]; /** For `sourceDisplacement`; null where the map is flat. */ inverse: number[] | null; error: number }

/** Per map and cell; null where the map bends too much, or has no image. A map is asked about each cell once. */
const cells = new WeakMap<InstancePointMap, Map<number | string, Cell | null>>();

/**
 * The derivative shared by the small parts around `p`. A projection hardly
 * bends over a few metres, so evaluating it 15 times per part is waste: with
 * 100,000 parts that froze the page for seconds. The cell depends on the map
 * and the place alone, so whoever frames a part gets the same result.
 */
function cellAt(map: InstancePointMap, p: readonly [number, number, number]): Cell | null {
  let known = cells.get(map);
  if (!known) cells.set(map, known = new Map());
  const x = Math.floor(p[0] / CELL_M), y = Math.floor(p[1] / CELL_M), z = Math.floor(p[2] / CELL_M), key = cellKey(x, y, z);
  let cell = known.get(key);
  if (cell === undefined) known.set(key, cell = measureCell(map, [x, y, z].map((v) => (v + 0.5) * CELL_M)));
  return cell;
}

/** Up to 2000 km around the origin one exact integer, because building a text for every part took most of a lookup's time. */
function cellKey(x: number, y: number, z: number): number | string {
  const half = 2 ** 16, side = 2 ** 17;
  return Math.abs(x) < half && Math.abs(y) < half && Math.abs(z) < half ? ((x + half) * side + y + half) * side + z + half : `${x},${y},${z}`;
}

function measureCell(map: InstancePointMap, c: readonly number[]): Cell | null {
  const reach = CELL_M / 2 + CELL_PART_REACH_M, at = map(c[0], c[1], c[2]);
  const j = at && derivative(map, [c[0], c[1], c[2]], reach);
  if (!at || !j) return null;
  const error = largestDeviation((s) => {
    const d = s.map((v) => v * reach), exact = map(c[0] + d[0], c[1] + d[1], c[2] + d[2]);
    return exact && exact.map((v, row) => v - at[row] - j[row] * d[0] - j[3 + row] * d[1] - j[6 + row] * d[2]);
  });
  return error !== null && error <= CELL_ERROR_M ? { derivative: j, inverse: inverted(j), error } : null;
}

/**
 * How far a map leaves its affine image over a whole box, from what it does at
 * the middles of the faces and edges and at the corners. `deviation` is the
 * difference at a point given in half-extents, each -1 to 1, and zero at the
 * centre; null when the map has no image at one of the points.
 *
 * Looking at the corners alone is not enough: x² - z² is zero there and largest
 * between them. So the linear and quadratic terms are taken apart and summed at
 * their worst signs, which bounds a quadratic map everywhere in the box. Terms
 * beyond those count only as far as the corners show them: an estimate for a
 * map in general, and for a projection over a building part a tight one.
 */
function largestDeviation(deviation: (s: [number, number, number]) => readonly number[] | null): number | null {
  const at = (...terms: [number, number][]) => { const s: [number, number, number] = [0, 0, 0]; for (const [axis, v] of terms) s[axis] = v; return deviation(s); };
  const mixed = [0, 0, 0], up = [0, 0, 0], down = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const a = at([i, 1]), b = at([i, -1]);
    if (!a || !b) return null;
    for (let row = 0; row < 3; row++) {
      const square = (a[row] + b[row]) / 2;
      mixed[row] += Math.abs(a[row] - b[row]) / 2;
      if (square > 0) up[row] += square; else down[row] -= square;
    }
    for (let k = i + 1; k < 3; k++) {
      const same = [at([i, 1], [k, 1]), at([i, -1], [k, -1])], opposite = [at([i, 1], [k, -1]), at([i, -1], [k, 1])];
      if (!same[0] || !same[1] || !opposite[0] || !opposite[1]) return null;
      for (let row = 0; row < 3; row++) mixed[row] += Math.abs(same[0][row] + same[1][row] - opposite[0][row] - opposite[1][row]) / 4;
    }
  }
  let largest = Math.hypot(...mixed.map((v, row) => v + Math.max(up[row], down[row])));
  for (let corner = 0; corner < 8; corner++) {
    const there = deviation([corner & 1 ? 1 : -1, corner & 2 ? 1 : -1, corner & 4 ? 1 : -1]);
    if (!there) return null;
    largest = Math.max(largest, Math.hypot(...there));
  }
  return largest;
}

/** The map's derivative at `p`, column-major, from differences `step` metres either way. */
function derivative(map: InstancePointMap, p: readonly [number, number, number], step: number): number[] | null {
  const out: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const d = [0, 0, 0]; d[axis] = step;
    const a = map(p[0] + d[0], p[1] + d[1], p[2] + d[2]), b = map(p[0] - d[0], p[1] - d[1], p[2] - d[2]);
    if (!a || !b) return null;
    for (let row = 0; row < 3; row++) out.push((a[row] - b[row]) / (2 * step));
  }
  return out.every(Number.isFinite) ? out : null;
}

function finiteBox(box: LocalBox | undefined): box is LocalBox {
  if (!box) return false;
  for (let k = 0; k < 3; k++) if (!Number.isFinite(box.min[k]) || !Number.isFinite(box.max[k])) return false;
  return true;
}

interface FramedOccurrence {
  linear: number[]; anchor: [number, number, number];
  /** Largest distance to the map (`largestDeviation`), where a cell's derivative was used. */
  cellError?: number;
}

/** One occurrence's linear part and anchor in the mapped frame; null when the map has no image there.
 * Runs for every part of a model, so it works on plain numbers instead of small arrays and closures. */
function frameOccurrence(map: InstancePointMap, source: InstanceSource, i: number, box: LocalBox | undefined): FramedOccurrence | null {
  const { base, anchors } = source, m = i * 12, usable = finiteBox(box);
  const midX = usable ? (box.min[0] + box.max[0]) / 2 : 0, halfX = usable ? (box.max[0] - box.min[0]) / 2 : 0;
  const midY = usable ? (box.min[1] + box.max[1]) / 2 : 0, halfY = usable ? (box.max[1] - box.min[1]) / 2 : 0;
  const midZ = usable ? (box.min[2] + box.max[2]) / 2 : 0, halfZ = usable ? (box.max[2] - box.min[2]) / 2 : 0;
  const centre: [number, number, number] = [0, 0, 0];
  let reach = 0;
  for (let row = 0; row < 3; row++) {
    const x = base[m + row], y = base[m + 3 + row], z = base[m + 6 + row];
    centre[row] = anchors[i * 3 + row] + (x * midX + y * midY + z * midZ);
    reach = Math.max(reach, Math.abs(x) * halfX + Math.abs(y) * halfY + Math.abs(z) * halfZ);
  }
  const mapped = map(centre[0], centre[1], centre[2]), cell = mapped && reach <= CELL_PART_REACH_M ? cellAt(map, centre) : null;
  const j = cell ? cell.derivative : mapped && derivative(map, centre, Math.max(MIN_STEP_M, reach * 0.7));
  if (!mapped || !j || !Number.isFinite(mapped[0]) || !Number.isFinite(mapped[1]) || !Number.isFinite(mapped[2])) return null;
  const linear = [0, 0, 0, 0, 0, 0, 0, 0, 0], anchor: [number, number, number] = [0, 0, 0];
  for (let row = 0; row < 3; row++) {
    for (let c = 0; c < 9; c += 3) linear[c + row] = j[row] * base[m + c] + j[3 + row] * base[m + c + 1] + j[6 + row] * base[m + c + 2];
    anchor[row] = mapped[row] - (linear[row] * midX + linear[3 + row] * midY + linear[6 + row] * midZ);
  }
  // The centre is exact, so a vertex is off by its own error in the cell and by the centre's.
  return { linear, anchor, cellError: cell ? 2 * cell.error : undefined };
}

/** `source` in the mapped frame. An occurrence without an image keeps its source record; the alignment refuses such a model. */
export function frameInstances(map: InstancePointMap, source: InstanceSource, box?: LocalBox): InstanceSource {
  const out: InstanceSource = { base: source.base.slice(), anchors: source.anchors.slice() };
  for (let i = 0; i < source.base.length / 12; i++) {
    const framed = frameOccurrence(map, source, i, box);
    if (!framed) continue;
    out.base.set(framed.linear, i * 12);
    out.base.set(framed.anchor, i * 12 + 9);
    out.anchors.set(framed.anchor, i * 3);
  }
  return out;
}

/**
 * The displacement in the source frame that shows as `delta` at `p` in the mapped one. Every part of an
 * exploded model asks for it, twice, so like the parts themselves it takes the cell's derivative where there is one.
 */
export function sourceDisplacement(map: InstancePointMap, p: readonly [number, number, number], delta: readonly [number, number, number]): [number, number, number] {
  const cell = cellAt(map, p), j = cell ? null : derivative(map, p, MIN_STEP_M);
  const m = cell ? cell.inverse : j && inverted(j), [x, y, z] = delta;
  if (!m) return [x, y, z];
  const back = (dx: number, dy: number, dz: number): [number, number, number] =>
    [m[0] * dx + m[1] * dy + m[2] * dz, m[3] * dx + m[4] * dy + m[5] * dz, m[6] * dx + m[7] * dy + m[8] * dz];
  const moved = back(x, y, z), from = Math.hypot(x, z) > FLAT_MOVE_M ? map(p[0], p[1], p[2]) : null;
  // Far enough for the map's bend to show: take off what the derivative missed. A lift is vertical and never gets here.
  for (let pass = 0; from && pass < 2; pass++) {
    const to = map(p[0] + moved[0], p[1] + moved[1], p[2] + moved[2]);
    if (!to) break;
    const rest = back(from[0] + x - to[0], from[1] + y - to[1], from[2] + z - to[2]);
    for (let axis = 0; axis < 3; axis++) moved[axis] += rest[axis];
  }
  return moved;
}

/** The inverse of a column-major 3x3 matrix, by rows; null where it has none. Measured against its own scale, which a map may choose freely. */
function inverted(j: readonly number[]): number[] | null {
  const cross = (a: number, b: number) => [
    j[a + 1] * j[b + 2] - j[a + 2] * j[b + 1], j[a + 2] * j[b] - j[a] * j[b + 2], j[a] * j[b + 1] - j[a + 1] * j[b]];
  const rows = [...cross(3, 6), ...cross(6, 0), ...cross(0, 3)];
  const det = j[0] * rows[0] + j[1] * rows[1] + j[2] * rows[2];
  const scale = Math.hypot(j[0], j[1], j[2]) * Math.hypot(j[3], j[4], j[5]) * Math.hypot(j[6], j[7], j[8]);
  return Math.abs(det) > 1e-9 * scale ? rows.map((v) => v / det) : null;
}

/** Write a decoded shard template's records into the mapped frame, before anything placed them. */
export function frameInstanceRecords(
  map: InstancePointMap, data: ArrayBuffer, anchors: Float64Array, matrixTranslations: Float32Array, box?: LocalBox,
): void {
  const framed = frameInstances(map, readInstanceSource(data, anchors), box), view = new DataView(data);
  for (let i = 0; i < anchors.length / 3; i++) for (let c = 0; c < 4; c++) for (let a = 0; a < 3; a++) {
    view.setFloat32(i * INSTANCE_STRIDE_BYTES + c * 16 + a * 4, framed.base[i * 12 + c * 3 + a], true);
  }
  anchors.set(framed.anchors);
  for (let i = 0; i < anchors.length; i++) matrixTranslations[i] = anchors[i];
}

/** What a frame does to a set of occurrences. */
export interface InstanceExtent {
  /** Occurrences measured; the box is empty (inverted) at 0. */
  count: number;
  min: [number, number, number];
  max: [number, number, number];
  /** Occurrences the map has no image for. */
  unmapped: number;
  /** Entities with a part whose affine image may be further than the tolerance from the map. */
  oversized: Set<number>;
  /** The largest such distance over all parts, metres, as `largestDeviation` estimates it. */
  maxError: number;
}

export function emptyInstanceExtent(): InstanceExtent {
  return { count: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], unmapped: 0, oversized: new Set(), maxError: 0 };
}

/** Add one occurrence to `extent`: its box in the mapped frame, against where the map takes it. */
export function measureInstance(
  extent: InstanceExtent, map: InstancePointMap, source: InstanceSource, i: number, box: LocalBox, entityId: number, toleranceM: number,
): void {
  if (!finiteBox(box)) return;
  const framed = frameOccurrence(map, source, i, box);
  if (!framed) { extent.unmapped++; return; }
  const m = source.base.subarray(i * 12, i * 12 + 9), anchor = source.anchors.subarray(i * 3, i * 3 + 3), { linear } = framed;
  extent.count++;
  const known = framed.cellError !== undefined && framed.cellError <= toleranceM ? framed.cellError : undefined;
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? box.max[0] : box.min[0], y = corner & 2 ? box.max[1] : box.min[1], z = corner & 4 ? box.max[2] : box.min[2];
    for (let row = 0; row < 3; row++) {
      const v = framed.anchor[row] + linear[row] * x + linear[3 + row] * y + linear[6 + row] * z;
      if (v < extent.min[row]) extent.min[row] = v;
      if (v > extent.max[row]) extent.max[row] = v;
    }
  }
  const error = known ?? largestDeviation((s) => {
    const p = s.map((v, k) => (box.min[k] + box.max[k]) / 2 + v * (box.max[k] - box.min[k]) / 2);
    const at = (matrix: ArrayLike<number>, origin: ArrayLike<number>, row: number) => origin[row] + matrix[row] * p[0] + matrix[3 + row] * p[1] + matrix[6 + row] * p[2];
    const exact = map(at(m, anchor, 0), at(m, anchor, 1), at(m, anchor, 2));
    return exact?.every(Number.isFinite) ? exact.map((v, row) => v - at(linear, framed.anchor, row)) : null;
  });
  if (error === null) { extent.unmapped++; return; }
  if (error > extent.maxError) extent.maxError = error;
  if (error > toleranceM) extent.oversized.add(entityId);
}
