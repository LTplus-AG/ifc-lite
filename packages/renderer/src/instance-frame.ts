/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The frame a model's GPU-instanced occurrences are drawn in (#14862).
 *
 * Federation alignment rewrites the vertices of ordinary meshes. An occurrence
 * has no vertices of its own, only a transform, so it gets the alignment as one
 * affine map: the point map linearised at the centre of the part. For models
 * that share a CRS the map is affine and the result exact. For a reprojection
 * the remainder grows with the square of the part's size (`measureInstances`
 * reports it), and a part it is too large for has to be drawn as a mesh.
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
  const base = new Float64Array(count * 12), anchors = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 4; c++) for (let a = 0; a < 3; a++) {
      base[i * 12 + c * 3 + a] = view.getFloat32(i * INSTANCE_STRIDE_BYTES + c * 16 + a * 4, true);
    }
    for (let a = 0; a < 3; a++) anchors[i * 3 + a] = canonicalAnchors?.length === count * 3 ? canonicalAnchors[i * 3 + a] : base[i * 12 + 9 + a];
  }
  return { base, anchors };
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

const finiteBox = (box: LocalBox | undefined): box is LocalBox => !!box && [...box.min, ...box.max].every(Number.isFinite);

interface FramedOccurrence { linear: number[]; anchor: [number, number, number] }

/** One occurrence's linear part and anchor in the mapped frame; null when the map has no image there. */
function frameOccurrence(map: InstancePointMap, source: InstanceSource, i: number, box: LocalBox | undefined): FramedOccurrence | null {
  const m = source.base.subarray(i * 12, i * 12 + 9);
  const usable = finiteBox(box);
  const mid = [0, 1, 2].map((k) => usable ? (box.min[k] + box.max[k]) / 2 : 0);
  const half = [0, 1, 2].map((k) => usable ? (box.max[k] - box.min[k]) / 2 : 0);
  const at = (row: number, v: readonly number[]) => m[row] * v[0] + m[3 + row] * v[1] + m[6 + row] * v[2];
  const centre: [number, number, number] = [0, 0, 0];
  let reach = 0;
  for (let row = 0; row < 3; row++) {
    centre[row] = source.anchors[i * 3 + row] + at(row, mid);
    reach = Math.max(reach, Math.abs(m[row]) * half[0] + Math.abs(m[3 + row]) * half[1] + Math.abs(m[6 + row]) * half[2]);
  }
  const mapped = map(...centre), j = mapped && derivative(map, centre, Math.max(MIN_STEP_M, reach * 0.7));
  if (!mapped || !j || !mapped.every(Number.isFinite)) return null;
  const linear: number[] = [];
  for (let c = 0; c < 3; c++) for (let row = 0; row < 3; row++) {
    linear.push(j[row] * m[c * 3] + j[3 + row] * m[c * 3 + 1] + j[6 + row] * m[c * 3 + 2]);
  }
  const anchor = [0, 1, 2].map((row) => mapped[row] - (linear[row] * mid[0] + linear[3 + row] * mid[1] + linear[6 + row] * mid[2]));
  return { linear, anchor: anchor as [number, number, number] };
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

/** The displacement in the source frame that shows as `delta` at `p` in the mapped one. */
export function sourceDisplacement(map: InstancePointMap, p: readonly [number, number, number], delta: readonly [number, number, number]): [number, number, number] {
  const j = derivative(map, p, MIN_STEP_M);
  if (!j) return [...delta];
  const cross = (a: number, b: number): [number, number, number] => [
    j[a + 1] * j[b + 2] - j[a + 2] * j[b + 1], j[a + 2] * j[b] - j[a] * j[b + 2], j[a] * j[b + 1] - j[a + 1] * j[b]];
  const rows = [cross(3, 6), cross(6, 0), cross(0, 3)];
  const det = j[0] * rows[0][0] + j[1] * rows[0][1] + j[2] * rows[0][2];
  if (!(Math.abs(det) > 1e-9)) return [...delta];
  return rows.map((r) => (r[0] * delta[0] + r[1] * delta[1] + r[2] * delta[2]) / det) as [number, number, number];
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
  /** Entities with a part whose affine image is further than the tolerance from the map. */
  oversized: Set<number>;
  /** The largest such distance found, metres. */
  maxError: number;
}

export function emptyInstanceExtent(): InstanceExtent {
  return { count: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], unmapped: 0, oversized: new Set(), maxError: 0 };
}

/** Add one occurrence to `extent`: its box corners in the mapped frame, against where the map takes them. */
export function measureInstance(
  extent: InstanceExtent, map: InstancePointMap, source: InstanceSource, i: number, box: LocalBox, entityId: number, toleranceM: number,
): void {
  if (!finiteBox(box)) return;
  const framed = frameOccurrence(map, source, i, box);
  if (!framed) { extent.unmapped++; return; }
  const m = source.base.subarray(i * 12, i * 12 + 9), anchor = source.anchors.subarray(i * 3, i * 3 + 3), { linear } = framed;
  extent.count++;
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? box.max[0] : box.min[0], y = corner & 2 ? box.max[1] : box.min[1], z = corner & 4 ? box.max[2] : box.min[2];
    const from = [0, 1, 2].map((row) => anchor[row] + m[row] * x + m[3 + row] * y + m[6 + row] * z);
    const exact = map(from[0], from[1], from[2]);
    if (!exact || !exact.every(Number.isFinite)) { extent.unmapped++; return; }
    let square = 0;
    for (let row = 0; row < 3; row++) {
      const v = framed.anchor[row] + linear[row] * x + linear[3 + row] * y + linear[6 + row] * z;
      if (v < extent.min[row]) extent.min[row] = v;
      if (v > extent.max[row]) extent.max[row] = v;
      square += (v - exact[row]) ** 2;
    }
    const error = Math.sqrt(square);
    if (error > extent.maxError) extent.maxError = error;
    if (error > toleranceM) extent.oversized.add(entityId);
  }
}
