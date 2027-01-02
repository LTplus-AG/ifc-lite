/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What one texel of the picker's r32uint target means, on both sides: the WGSL
 * that writes it and the decoder that reads it.
 *
 * - `0`: nothing;
 * - bits 30 and 31 clear: a flat mesh, as its index in the pass + 1;
 * - bit 31 set: a point cloud, its entity id in the low 31 bits;
 * - bit 30 set: an instanced occurrence or a colour-batch lane (#10264 S1),
 *   its entity id in the low 30 bits.
 *
 * An entity id that needs a marker bit does not fit beside it. Masking it
 * would name another entity (#15592), so the shader writes a reserved "wide"
 * sample instead, one no mesh index reaches, and `Picker` reads those texels
 * from a second pass that writes whole ids and nothing else.
 */

const POINT_PICK_MARKER = 0x80000000;
const INSTANCED_PICK_MARKER = 0x40000000;
const WIDE_POINT_SAMPLE = 0x3ffffffe;
const WIDE_INSTANCED_SAMPLE = 0x3fffffff;

/** Decode a r32uint sample from the picker target. */
export interface DecodedPickSample {
  /** Mesh index (1-based) when bits 30-31 clear and value > 0; 0 = no hit. */
  meshIndexPlusOne: number;
  /** Federated expressId when bit 31 is set; 0 otherwise. */
  pointExpressId: number;
  /** Express id when bit 30 is set (GPU-instanced occurrence); 0 otherwise. */
  instanceExpressId: number;
  /** Convenience: which discipline produced the hit. */
  kind: 'mesh' | 'point' | 'instanced' | 'none';
}

// Plain literals: a marquee decodes every texel it covers.
const noHit = (): DecodedPickSample => ({ meshIndexPlusOne: 0, pointExpressId: 0, instanceExpressId: 0, kind: 'none' });
const pointHit = (id: number): DecodedPickSample => ({ meshIndexPlusOne: 0, pointExpressId: id, instanceExpressId: 0, kind: 'point' });
const instancedHit = (id: number): DecodedPickSample => ({ meshIndexPlusOne: 0, pointExpressId: 0, instanceExpressId: id, kind: 'instanced' });

/** Whether the texel's entity id did not fit its sample: it needs the whole-id pass. */
export function isWidePickSample(value: number): boolean {
  return value === WIDE_POINT_SAMPLE || value === WIDE_INSTANCED_SAMPLE;
}

/** A wide sample decodes to `none`: on its own it names no entity. */
export function decodePickSample(value: number): DecodedPickSample {
  if (value === 0 || isWidePickSample(value)) return noHit();
  if ((value & POINT_PICK_MARKER) !== 0) return pointHit(value & (POINT_PICK_MARKER - 1));
  if ((value & INSTANCED_PICK_MARKER) !== 0) return instancedHit(value & (INSTANCED_PICK_MARKER - 1));
  return { meshIndexPlusOne: value, pointExpressId: 0, instanceExpressId: 0, kind: 'mesh' };
}

/**
 * Decode a wide sample with the same texel of the whole-id pass. That pass
 * writes only ids that do not fit, so any other value means the scene changed
 * between the two passes and the texel has no answer.
 */
export function decodeWidePickSample(wide: number, id: number): DecodedPickSample {
  if (wide === WIDE_POINT_SAMPLE && id >= POINT_PICK_MARKER) return pointHit(id);
  if (wide === WIDE_INSTANCED_SAMPLE && id >= INSTANCED_PICK_MARKER) return instancedHit(id);
  return noHit();
}

/** The writing half: `pointSample` / `entitySample` name `id`, or say it needs the whole-id pass (`wholeIds`). */
export const pickSampleWgsl = `
fn markedSample(marker: u32, wide: u32, id: u32, wholeIds: bool) -> u32 {
  let fits = id < marker;
  if (wholeIds) { return select(id, 0u, fits); }
  return select(wide, marker | id, fits);
}
fn pointSample(id: u32, wholeIds: bool) -> u32 {
  return markedSample(${POINT_PICK_MARKER}u, ${WIDE_POINT_SAMPLE}u, id, wholeIds);
}
fn entitySample(id: u32, wholeIds: bool) -> u32 {
  return markedSample(${INSTANCED_PICK_MARKER}u, ${WIDE_INSTANCED_SAMPLE}u, id, wholeIds);
}
`;
