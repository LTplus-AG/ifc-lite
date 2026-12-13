/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Scalar encodings shared by mesh and composite node hashes (spec §§3.1–3.2).
export function u32LEBytes(v: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, v >>> 0, true);
  return buf;
}

export function u64LEBytes(v: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, Number(v & 0xffffffffn), true);
  dv.setUint32(4, Number((v >> 32n) & 0xffffffffn), true);
  return buf;
}

/** `f32` bit pattern, little-endian — matches Rust's `v.to_bits().to_le_bytes()`. */
export function f32BitsLEBytes(v: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setFloat32(0, v, true);
  return buf;
}

/** `f64` bit pattern, little-endian — matches Rust's `v.to_bits().to_le_bytes()`. */
export function f64BitsLEBytes(v: number): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setFloat64(0, v, true);
  return buf;
}
