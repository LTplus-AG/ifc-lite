/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedPrototypePayload, UnboundedTilePagePayload } from './tile-codec.js';
import { protoHashKey } from './unbounded-mesher-pack.js';

/** Lower corner, upper corner in metres, then the number of triangles. */
export type Box = [number, number, number, number, number, number, number];

/** The part of a mesher result that carries positions. */
export interface PlacedMeshes {
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  productIds: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: Array<{ repMapId: number; hashLo: number; hashHi: number; instances: Uint8Array }>;
}

/** The openings that cut each product: `counts[i]` entries of `values` belong to `keys[i]`. */
export interface VoidColumns {
  keys: Uint32Array;
  counts: Uint32Array;
  values: Uint32Array;
  /** The openings a product has itself. The others come from a whole above it. */
  own: ReadonlyMap<number, readonly number[]>;
}

/**
 * When a part stays without the openings of its wholes, because cutting them
 * would take too long (#14136). Cached tiles keep the result: raise
 * `UNBOUNDED_MANIFEST_VERSION` with every change here.
 */
export const OPENING_LIMITS = {
  /** Up to this many inherited openings are always cut, without a look at the boxes. */
  unchecked: 12,
  /** The most inherited openings that may touch a part. */
  touching: 150,
  /** The most (touching openings) x (triangles of the uncut part). */
  work: 18_000,
};
/** Boxes this close (m) count as touching: it covers f32 positions far from the origin. */
const TOUCH_TOLERANCE = 0.01;

const dataView = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The axis-aligned box and triangle count of each product that has geometry. */
export function productBoxes(out: PlacedMeshes): Map<number, Box> {
  const boxes = new Map<number, Box>();
  const add = (id: number, x: number, y: number, z: number) => {
    let box = boxes.get(id);
    if (!box) boxes.set(id, box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0]);
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.min(box[2], z);
    box[3] = Math.max(box[3], x); box[4] = Math.max(box[4], y); box[5] = Math.max(box[5], z);
  };
  for (const page of [...out.opaquePages, ...out.transparentPages]) {
    const view = dataView(page.vertices);
    for (let at = 0; at < view.byteLength; at += 20) {
      add(out.productIds[view.getUint32(at + 16, true)]!,
        view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true));
    }
    for (let i = 0; i < page.indices.length; i += 3) {
      boxes.get(out.productIds[view.getUint32(page.indices[i]! * 20 + 16, true)]!)![6]++;
    }
  }
  // Maps with the same content share one prototype, so its `repMapId` can be that of another group.
  const prototypes = new Map(out.prototypes.map(proto => [protoHashKey(proto.hashLo, proto.hashHi), proto]));
  for (const group of out.instancedGroups) {
    const view = dataView(group.instances);
    const proto = prototypes.get(protoHashKey(group.hashLo, group.hashHi));
    const corners = proto && dataView(proto.vertices);
    for (let at = 0; at < view.byteLength; at += 56) {
      const id = view.getUint32(at + 52, true);
      if (!proto || !corners) {
        // Its size is not known: it touches everything and is beyond the work limit.
        boxes.set(id, [-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity, Infinity]);
        continue;
      }
      const m = Array.from({ length: 12 }, (_, i) => view.getFloat32(at + i * 4, true));
      for (let v = 0; v < corners.byteLength; v += 16) {
        const x = corners.getFloat32(v, true), y = corners.getFloat32(v + 4, true), z = corners.getFloat32(v + 8, true);
        add(id, m[0]! * x + m[1]! * y + m[2]! * z + m[3]!, m[4]! * x + m[5]! * y + m[6]! * z + m[7]!,
          m[8]! * x + m[9]! * y + m[10]! * z + m[11]!);
      }
      const box = boxes.get(id);
      if (box) box[6] += proto.indices.length / 3;
    }
  }
  return boxes;
}

/** Whether the boxes overlap or touch. An opening without a box always does. */
function meets(a: Box, b: Box | undefined): boolean {
  if (!b) return true;
  for (let k = 0; k < 3; k++) {
    if (!(a[k]! <= b[k + 3]! + TOUCH_TOLERANCE && b[k]! <= a[k + 3]! + TOUCH_TOLERANCE)) return false;
  }
  return true;
}

/**
 * Drop the inherited openings of each part that they would cut for too long,
 * and list it in `uncut`. A product keeps its own openings in any case, and
 * every other product keeps all of them.
 */
export function limitOpenings(
  voids: VoidColumns, boxesOf: (ids: Uint32Array) => ReadonlyMap<number, Box | undefined>, limits = OPENING_LIMITS,
): Omit<VoidColumns, 'own'> & { uncut: number[] } {
  const { keys, counts, values } = voids;
  const inherited = new Map<number, Set<number>>();
  const wanted = new Set<number>();
  for (let i = 0, at = 0; i < keys.length; at += counts[i++]!) {
    const part = keys[i]!, own = new Set(voids.own.get(part));
    if (counts[i]! - own.size <= limits.unchecked) continue;
    const lent = [...values.subarray(at, at + counts[i]!)].filter(id => !own.has(id));
    inherited.set(part, new Set(lent));
    wanted.add(part);
    for (const id of lent) wanted.add(id);
  }
  if (!inherited.size) return { keys, counts, values, uncut: [] };
  const boxes = boxesOf(Uint32Array.from(wanted));
  for (const [part, lent] of inherited) {
    const box = boxes.get(part);
    const touching = box ? [...lent].filter(id => meets(box, boxes.get(id))).length : 0;
    // A part without a box has no geometry, so there is nothing to cut and nothing to report.
    if (!box || touching <= limits.unchecked || (touching <= limits.touching && touching * box[6] <= limits.work)) {
      inherited.delete(part);
    }
  }
  const kept: number[] = [], keptCounts = new Uint32Array(keys.length);
  for (let i = 0, at = 0; i < keys.length; at += counts[i++]!) {
    const out = inherited.get(keys[i]!);
    for (const id of values.subarray(at, at + counts[i]!)) {
      if (out?.has(id)) continue;
      kept.push(id);
      keptCounts[i]!++;
    }
  }
  return { keys, counts: keptCounts, values: Uint32Array.from(kept), uncut: [...inherited.keys()] };
}
