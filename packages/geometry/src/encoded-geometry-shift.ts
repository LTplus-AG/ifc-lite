/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The origin shift of the flat meshes, applied to geometry that leaves the
 * engine encoded: GPU-instanced shards ("IFNS") and GPU-parametric blobs
 * ("IFGP"). Both place their items by a transform, so moving its translation
 * moves the item. They used to pass unshifted, and repeated parts then stood
 * as far from the walls as the shift was long (#14861).
 *
 * The shift is Y-up like the flat meshes, the transforms are IFC Z-up:
 * (x, y, z) in the flat meshes is (x, -z, y) in a transform.
 */

import type { Vec3 } from './coordinate-types.js';
import { INSTANCE_TRANSFORM_OFFSET, readInstancedShardTables } from './packed-instanced-decoder.js';

/** Move every occurrence of an IFNS shard by `-shift`, in place. */
export function shiftInstancedShard(shard: ArrayBuffer, shift: Vec3): void {
  const { buffer, instanceCount, instanceTableOffset, instanceRecordStride } = readInstancedShardTables(shard);
  const words = new Float32Array(buffer, 0, buffer.byteLength >> 2);
  for (let k = 0; k < instanceCount; k++) {
    const m = (instanceTableOffset + k * instanceRecordStride + INSTANCE_TRANSFORM_OFFSET) / 4;
    words[m + 3] -= shift.x;
    words[m + 7] += shift.z;
    words[m + 11] -= shift.y;
  }
}

// Mirrors `rust/geometry/src/gpu_parametric_wire.rs`; the renderer decodes the same layout.
const IFGP_MAGIC = 0x5047_4649;
const IFGP_VERSION = 1;
const IFGP_HEADER_BYTES = 12;
/** Item bytes before the payload: kind, entity id, colour, transform (12 x f64, row-major 3x4), payload length. */
const IFGP_ITEM_HEADER_BYTES = 124;
const IFGP_TRANSFORM_OFFSET = 24;
const IFGP_PAYLOAD_LENGTH_OFFSET = 120;

/** Move every item of an IFGP blob by `-shift`, in place. Another version may be laid out differently, and the renderer does not draw it. */
export function shiftGpuParametricBlob(blob: ArrayBuffer, shift: Vec3): void {
  const view = new DataView(blob);
  if (blob.byteLength < IFGP_HEADER_BYTES || view.getUint32(0, true) !== IFGP_MAGIC || view.getUint32(4, true) !== IFGP_VERSION) return;
  const move = (at: number, by: number) => view.setFloat64(at, view.getFloat64(at, true) + by, true);
  const items = view.getUint32(8, true);
  for (let i = 0, at = IFGP_HEADER_BYTES; i < items && at + IFGP_ITEM_HEADER_BYTES <= blob.byteLength; i++) {
    const m = at + IFGP_TRANSFORM_OFFSET;
    move(m + 3 * 8, -shift.x);
    move(m + 7 * 8, shift.z);
    move(m + 11 * 8, -shift.y);
    at += IFGP_ITEM_HEADER_BYTES + view.getUint32(at + IFGP_PAYLOAD_LENGTH_OFFSET, true);
  }
}
