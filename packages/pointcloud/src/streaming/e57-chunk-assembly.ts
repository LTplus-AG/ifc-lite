/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stride selection, pose application, and chunk concatenation helpers for
 * `E57StreamingSource`.
 */

import type { DecodedPointChunk } from '../types.js';
import { computeBBox, type DecodedPacket } from '../formats/e57-decode.js';
import { applyPoseInPlace } from '../formats/e57.js';
import type { E57Pose, PrototypeField } from '../formats/e57-xml.js';

/** A stride-selected, pose-applied slice of one decoded packet. */
export interface SelectedPart {
  count: number;
  positions: Float32Array;
  colors?: Float32Array;
  intensities?: Uint16Array;
  classifications?: Uint8Array;
}

/**
 * Take every `stride`-th record from a decoded packet (phased by the
 * file-global record index `base` — the record's position in the merged
 * multi-scan cloud, so the kept set is {i : (base+j) ≡ 0 mod stride})
 * and apply the scan's pose. Returns a fresh, tightly-sized slice — the
 * packet's own buffers are reused verbatim when `stride === 1`.
 */
export function selectStride(
  packet: DecodedPacket,
  base: number,
  stride: number,
  pose?: E57Pose,
  originOffset?: readonly [number, number, number],
): SelectedPart {
  const take = packet.take;
  const pos = packet.positions!;
  if (stride === 1) {
    if (pose) applyPoseInPlace(pos, take, pose, originOffset);
    return {
      count: take,
      positions: pos,
      colors: packet.colors,
      intensities: packet.intensities,
      classifications: packet.classifications,
    };
  }
  // First in-packet index j whose global index (base+j) is stride-aligned.
  const firstKept = (stride - (base % stride)) % stride;
  let count = 0;
  for (let j = firstKept; j < take; j += stride) count++;

  const positions = new Float32Array(count * 3);
  const colors = packet.colors ? new Float32Array(count * 3) : undefined;
  const intensities = packet.intensities ? new Uint16Array(count) : undefined;
  const classifications = packet.classifications ? new Uint8Array(count) : undefined;
  let dst = 0;
  for (let j = firstKept; j < take; j += stride) {
    positions[dst * 3] = pos[j * 3];
    positions[dst * 3 + 1] = pos[j * 3 + 1];
    positions[dst * 3 + 2] = pos[j * 3 + 2];
    if (colors && packet.colors) {
      colors[dst * 3] = packet.colors[j * 3];
      colors[dst * 3 + 1] = packet.colors[j * 3 + 1];
      colors[dst * 3 + 2] = packet.colors[j * 3 + 2];
    }
    if (intensities && packet.intensities) intensities[dst] = packet.intensities[j];
    if (classifications && packet.classifications) classifications[dst] = packet.classifications[j];
    dst++;
  }
  if (pose) applyPoseInPlace(positions, count, pose, originOffset);
  return { count, positions, colors, intensities, classifications };
}

/**
 * Concatenate per-packet selected parts into one chunk. Channels are
 * unioned across parts (a multi-scan chunk where one scan lacks colour
 * leaves that scan's slice at zeros), mirroring `decodeE57`'s merge.
 */
export function concatParts(
  parts: SelectedPart[],
  total: number,
  anyColor: boolean,
  anyIntensity: boolean,
  anyClassification: boolean,
): DecodedPointChunk {
  const positions = new Float32Array(total * 3);
  const colors = anyColor ? new Float32Array(total * 3) : undefined;
  const intensities = anyIntensity ? new Uint16Array(total) : undefined;
  const classifications = anyClassification ? new Uint8Array(total) : undefined;
  let off = 0;
  for (const p of parts) {
    positions.set(p.positions, off * 3);
    if (colors && p.colors) colors.set(p.colors, off * 3);
    if (intensities && p.intensities) intensities.set(p.intensities, off);
    if (classifications && p.classifications) classifications.set(p.classifications, off);
    off += p.count;
  }
  return {
    positions, normalState: 'absent',
    colors,
    intensities,
    classifications,
    pointCount: total,
    bbox: computeBBox(positions),
  };
}

/** Rough logical bytes per record — window-sizing heuristic only. */
export function estimateBytesPerRecord(prototype: PrototypeField[]): number {
  let bytes = 0;
  for (const f of prototype) {
    if (f.kind === 'Float') {
      bytes += f.precision === 'single' ? 4 : 8;
    } else if (f.kind === 'Integer') {
      const widest = Math.max(Math.abs(f.minimum ?? 0), Math.abs(f.maximum ?? 255));
      bytes += widest > 255 ? 2 : 1;
    } else {
      // ScaledInteger: ceil(log2(span+1)) bits per record.
      const span = Math.max(0, (f.maximum ?? 0) - (f.minimum ?? 0));
      const bits = span <= 0 ? 1 : Math.ceil(Math.log2(span + 1));
      bytes += bits / 8;
    }
  }
  return Math.max(1, bytes);
}
