/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact `IFGP` v1 binary decoder for GPU compute tessellation descriptors emitted by
 * `@ifc-lite/wasm` (`IfcAPI.setGpuParametricEnabled(true)`).
 *
 * Groups decoded items by `(colorKey, lanePage)` so every resulting GPU `BatchedMesh`
 * shares one material colour and stays within a single 2^24 entity-ID lane page, and
 * converts IFC Z-up post-RTC transforms to the viewer's Y-up frame (`ifcZUpToViewerYUp`).
 */

import { ifcZUpToViewerYUp } from './scene-adapter.js';
import type {
  Affine3x4,
  ArbitraryExtrusionInput,
  ParametricExtrusionInput,
  ParametricProfileKind,
  RevolvedInput,
  SurfaceCurveSweepInput,
  SweptDiskInput,
} from './types.js';

export const IFGP_MAGIC = 0x5047_4649; // "IFGP" little-endian
export const IFGP_VERSION = 1;

const KIND_PARAMETRIC_EXTRUSION = 0;
const KIND_ARBITRARY_EXTRUSION = 1;
const KIND_SWEPT_DISK = 2;
const KIND_REVOLVED = 3;
const KIND_SURFACE_SWEEP = 4;

const HEADER_BYTES = 12;
const ITEM_HEADER_BYTES = 124;

export interface DecodedGpuParametricBucket {
  readonly colorKey: string;
  readonly color: [number, number, number, number];
  readonly parametric: ParametricExtrusionInput[];
  readonly arbitrary: ArbitraryExtrusionInput[];
  readonly sweptDisk: SweptDiskInput[];
  readonly revolved: RevolvedInput[];
  readonly surfaceSweep: SurfaceCurveSweepInput[];
}

export interface DecodeGpuParametricOptions {
  /** Federation express-id bias added to each local entity id (default 0). */
  readonly entityIdBias?: number;
}

function makeColorKey(r: number, g: number, b: number, a: number): string {
  return `${Math.round(r * 255)}_${Math.round(g * 255)}_${Math.round(b * 255)}_${Math.round(a * 255)}`;
}

function readF32Array(dv: DataView, off: number, count: number): number[] {
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) out[i] = dv.getFloat32(off + i * 4, true);
  return out;
}

function readF64Array(dv: DataView, off: number, count: number): number[] {
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) out[i] = dv.getFloat64(off + i * 8, true);
  return out;
}

/** Decode one `IFGP` v1 binary blob into `(colorKey, lanePage)` buckets ready for `GpuTessellator`. */
export function decodeGpuParametricBlob(
  bytes: ArrayBuffer | Uint8Array,
  options: DecodeGpuParametricOptions = {},
): DecodedGpuParametricBucket[] {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < HEADER_BYTES) return [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== IFGP_MAGIC || dv.getUint32(4, true) !== IFGP_VERSION) return [];
  const itemCount = dv.getUint32(8, true);
  if (itemCount === 0) return [];

  const entityIdBias = options.entityIdBias ?? 0;
  const buckets = new Map<string, DecodedGpuParametricBucket>();
  const getBucket = (color: [number, number, number, number], entityId: number): DecodedGpuParametricBucket => {
    const colorKey = makeColorKey(color[0], color[1], color[2], color[3]);
    const page = (entityId >>> 24) & 0xff;
    const mapKey = `${colorKey}:${page}`;
    let b = buckets.get(mapKey);
    if (!b) {
      b = { colorKey, color, parametric: [], arbitrary: [], sweptDisk: [], revolved: [], surfaceSweep: [] };
      buckets.set(mapKey, b);
    }
    return b;
  };

  let off = HEADER_BYTES;
  for (let idx = 0; idx < itemCount; idx++) {
    if (off + ITEM_HEADER_BYTES > dv.byteLength) break;
    const kind = dv.getUint32(off, true);
    const localId = dv.getUint32(off + 4, true);
    const entityId = localId + entityIdBias;
    const color: [number, number, number, number] = [
      dv.getFloat32(off + 8, true),
      dv.getFloat32(off + 12, true),
      dv.getFloat32(off + 16, true),
      dv.getFloat32(off + 20, true),
    ];
    const zup: Affine3x4 = [
      dv.getFloat64(off + 24, true), dv.getFloat64(off + 32, true), dv.getFloat64(off + 40, true), dv.getFloat64(off + 48, true),
      dv.getFloat64(off + 56, true), dv.getFloat64(off + 64, true), dv.getFloat64(off + 72, true), dv.getFloat64(off + 80, true),
      dv.getFloat64(off + 88, true), dv.getFloat64(off + 96, true), dv.getFloat64(off + 104, true), dv.getFloat64(off + 112, true),
    ];
    const payloadLen = dv.getUint32(off + 120, true);
    const pStart = off + ITEM_HEADER_BYTES;
    const pEnd = pStart + payloadLen;
    if (pEnd > dv.byteLength) break;
    off = pEnd;

    const transform: Affine3x4 = ifcZUpToViewerYUp(zup);

    if (kind === KIND_PARAMETRIC_EXTRUSION) {
      if (payloadLen < 40) continue;
      const profileKind = dv.getUint32(pStart, true) as ParametricProfileKind;
      const depth = dv.getFloat32(pStart + 4, true);
      const params: [number, number, number, number, number, number, number, number] = [
        dv.getFloat32(pStart + 8, true), dv.getFloat32(pStart + 12, true),
        dv.getFloat32(pStart + 16, true), dv.getFloat32(pStart + 20, true),
        dv.getFloat32(pStart + 24, true), dv.getFloat32(pStart + 28, true),
        dv.getFloat32(pStart + 32, true), dv.getFloat32(pStart + 36, true),
      ];
      getBucket(color, entityId).parametric.push({ entityId, kind: profileKind, params, depth, transform });
    } else if (kind === KIND_ARBITRARY_EXTRUSION) {
      if (payloadLen < 16) continue;
      const depth = dv.getFloat32(pStart, true);
      const flags = dv.getUint32(pStart + 4, true);
      const outerPts = dv.getUint32(pStart + 8, true);
      const holeCount = dv.getUint32(pStart + 12, true);
      const outerOff = pStart + 16 + holeCount * 4;
      if (outerOff + outerPts * 16 > pEnd) continue;
      const outer = readF64Array(dv, outerOff, outerPts * 2);
      // Read hole lengths from pStart+16 and hole coords after outer.
      const holes: number[][] = [];
      let hp = outerOff + outerPts * 16;
      let ok = true;
      for (let h = 0; h < holeCount; h++) {
        const hc = dv.getUint32(pStart + 16 + h * 4, true);
        if (hp + hc * 16 > pEnd) { ok = false; break; }
        holes.push(readF64Array(dv, hp, hc * 2));
        hp += hc * 16;
      }
      if (!ok) continue;
      getBucket(color, entityId).arbitrary.push({
        entityId, outer, holes: holes.length > 0 ? holes : undefined, depth,
        smoothRadial: (flags & 1) !== 0, skipCaps: (flags & 2) !== 0, transform,
      });
    } else if (kind === KIND_SWEPT_DISK) {
      if (payloadLen < 20) continue;
      const radius = dv.getFloat32(pStart, true);
      const innerRadius = dv.getFloat32(pStart + 4, true);
      const segments = dv.getUint32(pStart + 8, true);
      const flags = dv.getUint32(pStart + 12, true);
      const ptCount = dv.getUint32(pStart + 16, true);
      const closed = (flags & 1) !== 0;
      const hasAxes = (flags & 2) !== 0;
      const ptBytes = ptCount * 12;
      if (pStart + 20 + ptBytes * (hasAxes ? 3 : 1) > pEnd) continue;
      const points = readF32Array(dv, pStart + 20, ptCount * 3);
      const uAxes = hasAxes ? readF32Array(dv, pStart + 20 + ptBytes, ptCount * 3) : undefined;
      const vAxes = hasAxes ? readF32Array(dv, pStart + 20 + ptBytes * 2, ptCount * 3) : undefined;
      getBucket(color, entityId).sweptDisk.push({ entityId, points, uAxes, vAxes, radius, innerRadius, segments, closed, transform });
    } else if (kind === KIND_REVOLVED) {
      if (payloadLen < 44) continue;
      const axisLocation: [number, number, number] = [dv.getFloat32(pStart, true), dv.getFloat32(pStart + 4, true), dv.getFloat32(pStart + 8, true)];
      const axisDirection: [number, number, number] = [dv.getFloat32(pStart + 12, true), dv.getFloat32(pStart + 16, true), dv.getFloat32(pStart + 20, true)];
      const angle = dv.getFloat32(pStart + 24, true);
      const segments = dv.getUint32(pStart + 28, true);
      const fullCircle = (dv.getUint32(pStart + 32, true) & 1) !== 0;
      const outerPts = dv.getUint32(pStart + 36, true);
      const holeCount = dv.getUint32(pStart + 40, true);
      const outerOff = pStart + 44 + holeCount * 4;
      if (outerOff + outerPts * 8 > pEnd) continue;
      const outer = readF32Array(dv, outerOff, outerPts * 2);
      const holes: number[][] = [];
      let hp = outerOff + outerPts * 8;
      let ok = true;
      for (let h = 0; h < holeCount; h++) {
        const hc = dv.getUint32(pStart + 44 + h * 4, true);
        if (hp + hc * 8 > pEnd) { ok = false; break; }
        holes.push(readF32Array(dv, hp, hc * 2));
        hp += hc * 8;
      }
      if (!ok) continue;
      getBucket(color, entityId).revolved.push({
        entityId, outer, holes: holes.length > 0 ? holes : undefined,
        axisLocation, axisDirection, angle, segments, fullCircle, transform,
      });
    } else if (kind === KIND_SURFACE_SWEEP) {
      if (payloadLen < 16) continue;
      const flags = dv.getUint32(pStart, true);
      const outerPts = dv.getUint32(pStart + 4, true);
      const holeCount = dv.getUint32(pStart + 8, true);
      const dirPts = dv.getUint32(pStart + 12, true);
      const closed = (flags & 1) !== 0;
      const hasAxes = (flags & 2) !== 0;
      const outerOff = pStart + 16 + holeCount * 4;
      if (outerOff + outerPts * 8 > pEnd) continue;
      const outer = readF32Array(dv, outerOff, outerPts * 2);
      const holes: number[][] = [];
      let p = outerOff + outerPts * 8;
      let ok = true;
      for (let h = 0; h < holeCount; h++) {
        const hc = dv.getUint32(pStart + 16 + h * 4, true);
        if (p + hc * 8 > pEnd) { ok = false; break; }
        holes.push(readF32Array(dv, p, hc * 2));
        p += hc * 8;
      }
      const ptBytes = dirPts * 12;
      if (!ok || p + ptBytes * (hasAxes ? 3 : 1) > pEnd) continue;
      const points = readF32Array(dv, p, dirPts * 3); p += ptBytes;
      const uAxes = hasAxes ? readF32Array(dv, p, dirPts * 3) : undefined;
      const vAxes = hasAxes ? readF32Array(dv, p + ptBytes, dirPts * 3) : undefined;
      getBucket(color, entityId).surfaceSweep.push({
        entityId, outer, holes: holes.length > 0 ? holes : undefined,
        points, uAxes, vAxes, closed, transform,
      });
    }
  }
  return Array.from(buckets.values());
}
