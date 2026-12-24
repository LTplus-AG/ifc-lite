/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Where a model's GPU-instanced occurrences stand: `translation · yaw · federation frame · source record`. */

import { INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { frameInstances, readInstanceSource, sourceDisplacement, type InstanceFrame, type InstanceSource, type LocalBox } from './instance-frame.js';

type Offset = readonly [number, number, number];
const ZERO: Offset = [0, 0, 0];

/** A model's whole-model yaw (#4890): `angle` radians about the renderer
 * vertical (+Y) axis — the Y-up image of an IFC yaw about +Z, the SAME
 * convention `Scene.rotateMeshesForEntity` already uses — through the render-
 * frame pivot `(px, *, pz)` (Y is the rotation axis and unused). `null` means
 * no rotation; `setYaw` canonicalizes an explicit zero angle to `null` so a
 * cleared rotation and a never-set one compare equal and restore bit-exact. */
export interface ModelYaw { angle: number; px: number; pz: number }

export function yawEqual(a: ModelYaw | null, b: ModelYaw | null): boolean {
  return a === b || (!!a && !!b && a.angle === b.angle && a.px === b.px && a.pz === b.pz);
}

/** Everything that places one model's occurrences. */
export interface InstancePose { readonly delta: Offset; readonly yaw: ModelYaw | null; readonly frame: InstanceFrame | null }

interface PlacedBuffer {
  base: Float64Array;
  written: Float32Array;
  /** Immutable f64 decode anchor, plus the last f64 value this placement wrote.
   * They let a model move preserve centimetre residuals which the V1 matrix
   * cannot represent at national-grid magnitudes. */
  anchorBase?: Float64Array;
  writtenAnchors?: Float64Array;
  offset: Offset;
  yaw: ModelYaw | null;
  /** The frame `base` is in, and the source records it was taken from while there is one. */
  frame: InstanceFrame | null;
  unframed?: InstanceSource;
}

/** Take `entry.base` from the source records into `frame`; entity edits are already folded into both. */
function reframe(entry: PlacedBuffer, frame: InstanceFrame | null, box: LocalBox | undefined): void {
  const source = entry.unframed ?? { base: entry.base, anchors: entry.anchorBase ?? translations(entry.base) };
  const next = frame ? frameInstances(frame.map, source, box) : source;
  entry.base = next.base;
  if (entry.anchorBase) entry.anchorBase = next.anchors;
  entry.unframed = frame ? source : undefined;
  entry.frame = frame;
}

function translations(base: Float64Array): Float64Array {
  const out = new Float64Array(base.length / 4);
  for (let i = 0; i < base.length / 12; i++) out.set(base.subarray(i * 12 + 9, i * 12 + 12), i * 3);
  return out;
}

export class InstancePlacements {
  private instances = new WeakMap<ArrayBuffer, PlacedBuffer>();

  /** Source records of a buffer, placed or not, with every entity edit so far. Reading one that was never placed registers nothing. */
  source(data: ArrayBuffer, canonicalAnchors?: Float64Array): InstanceSource {
    const entry = this.instances.get(data);
    if (!entry) return readInstanceSource(data, canonicalAnchors);
    this.foldEdits(entry, data, INSTANCE_STRIDE_BYTES, canonicalAnchors); // one may be newer than the last placement
    return entry.unframed ?? { base: entry.base, anchors: entry.anchorBase ?? translations(entry.base) };
  }

  /** What `delta`, metres as drawn, moves occurrence `i` by in its source records: the heading and the frame taken off. */
  sourceMove(data: ArrayBuffer, i: number, delta: Offset): [number, number, number] {
    const { yaw = null, frame = null, unframed } = this.instances.get(data) ?? {}, [dx, dy, dz] = delta;
    const cos = yaw ? Math.cos(yaw.angle) : 1, sin = yaw ? Math.sin(yaw.angle) : 0;
    const turned: [number, number, number] = yaw ? [dx * cos - dz * sin, dy, dx * sin + dz * cos] : [dx, dy, dz];
    if (!frame || !unframed) return turned;
    const at = i * 3, { anchors } = unframed;
    return sourceDisplacement(frame.map, [anchors[at], anchors[at + 1], anchors[at + 2]], turned);
  }

  /** Move what an entity edit wrote since the last placement into the baseline, and the source behind a frame. */
  private foldEdits(entry: PlacedBuffer, data: ArrayBuffer, stride: number, canonicalAnchors: Float64Array | undefined): void {
    const view = new DataView(data), { base, written, unframed, frame } = entry;
    const cos = entry.yaw ? Math.cos(entry.yaw.angle) : 1, sin = entry.yaw ? Math.sin(entry.yaw.angle) : 0;
    const fold = (dx: number, dy: number, dz: number, into: Float64Array, source: Float64Array | undefined, at: number) => {
      const x = dx * cos - dz * sin, z = dx * sin + dz * cos;
      if (source && frame) {
        const moved = sourceDisplacement(frame.map, [source[at], source[at + 1], source[at + 2]], [x, dy, z]);
        for (let axis = 0; axis < 3; axis++) source[at + axis] += moved[axis];
      }
      into[at] += x; into[at + 1] += dy; into[at + 2] += z;
    };
    const { anchorBase, writtenAnchors } = entry;
    // Runs over every occurrence at each heading step, and nearly always none was edited.
    for (let i = 0; i < written.length / 12; i++) {
      const t = i * 12 + 9, byte = i * stride + 48;
      const x = view.getFloat32(byte, true), y = view.getFloat32(byte + 4, true), z = view.getFloat32(byte + 8, true);
      if (x !== written[t] || y !== written[t + 1] || z !== written[t + 2]) {
        fold(x - written[t], y - written[t + 1], z - written[t + 2], base, unframed?.base, t);
        written[t] = x; written[t + 1] = y; written[t + 2] = z;
      }
      if (!anchorBase || !writtenAnchors || !canonicalAnchors) continue;
      const a = i * 3, ax = canonicalAnchors[a], ay = canonicalAnchors[a + 1], az = canonicalAnchors[a + 2];
      if (ax !== writtenAnchors[a] || ay !== writtenAnchors[a + 1] || az !== writtenAnchors[a + 2]) {
        fold(ax - writtenAnchors[a], ay - writtenAnchors[a + 1], az - writtenAnchors[a + 2], anchorBase, unframed?.anchors, a);
        writtenAnchors[a] = ax; writtenAnchors[a + 1] = ay; writtenAnchors[a + 2] = az;
      }
    }
  }

  /** Only occurrence transforms change; template vertex/index buffers never do.
   * Keep a double f64 baseline so undo never subtracts a rounded GPU value.
   *
   * The base is the pristine 3x4 (columns 0/1/2 — the linear part — plus the
   * translation column; the mat4's bottom row is always [0,0,0,1] and is
   * never touched), captured the first time an occurrence buffer is seen.
   * Every call writes `R_yaw · base + delta`, never the previous write, so
   * repeated yaw/translate previews cannot accumulate drift: the linear
   * columns rotate as directions (`x' = x·cos + z·sin`, `z' = -x·sin + z·cos`,
   * same sign as `Scene.rotateMeshesForEntity`), the translation column
   * rotates about the pivot like a point (`t' = pivot + R(t - pivot) + delta`).
   * An intervening translation-only edit into bytes 48..59 (exploded-storey
   * lift, `translateInstancedEntity`) is folded back into `base` first, by
   * undoing the OLD yaw that was in effect when it was written — a
   * non-translation edit into bytes 0..47 cannot be folded this way and is a
   * STOP condition (see plan #4890 §5).
   *
   * A federation frame (#14862) is one stage earlier: `base` is then the
   * source record taken through the frame, and `unframed` keeps the source
   * itself, so another frame, or none, starts from it again. */
  place(
    data: ArrayBuffer, pose: InstancePose, stride: number,
    canonicalAnchors?: Float64Array, canonicalMatrixTranslations?: Float32Array, box?: LocalBox,
  ): boolean {
    const { delta, yaw, frame } = pose, count = data.byteLength / stride;
    const view = new DataView(data);
    let entry = this.instances.get(data);
    if (!entry) {
      const base = new Float64Array(count * 12), written = new Float32Array(count * 12);
      for (let i = 0; i < count; i++) for (let c = 0; c < 4; c++) for (let a = 0; a < 3; a++) {
        const j = i * 12 + c * 3 + a;
        base[j] = written[j] = view.getFloat32(i * stride + c * 16 + a * 4, true);
      }
      const anchorsUsable = canonicalAnchors?.length === count * 3;
      entry = {
        base,
        written,
        ...(anchorsUsable ? {
          anchorBase: canonicalAnchors.slice(),
          writtenAnchors: canonicalAnchors.slice(),
        } : {}),
        offset: ZERO,
        yaw: null,
        frame: null,
      };
      this.instances.set(data, entry);
    }
    if (entry.offset.every((value, i) => value === delta[i]) && yawEqual(entry.yaw, yaw) && entry.frame === frame) return false;
    if (entry.unframed || frame) {
      this.foldEdits(entry, data, stride, canonicalAnchors); // the loop below then finds none
      if (entry.frame !== frame) reframe(entry, frame, box);
    }

    const oldCos = entry.yaw ? Math.cos(entry.yaw.angle) : 1, oldSin = entry.yaw ? Math.sin(entry.yaw.angle) : 0;
    const newCos = yaw ? Math.cos(yaw.angle) : 1, newSin = yaw ? Math.sin(yaw.angle) : 0;
    const newPx = yaw?.px ?? 0, newPz = yaw?.pz ?? 0;

    for (let i = 0; i < count; i++) {
      const b0 = i * 12, tByte = i * stride + 48;
      // Fold an intervening translation edit: undo the OLD yaw's rotation on
      // the world-space delta before adding it back into the pristine base.
      const diffX = view.getFloat32(tByte, true) - entry.written[b0 + 9];
      const diffY = view.getFloat32(tByte + 4, true) - entry.written[b0 + 10];
      const diffZ = view.getFloat32(tByte + 8, true) - entry.written[b0 + 11];
      entry.base[b0 + 9] += diffX * oldCos - diffZ * oldSin;
      entry.base[b0 + 10] += diffY;
      entry.base[b0 + 11] += diffX * oldSin + diffZ * oldCos;

      // Linear columns (0, 1, 2): pure directions, rotate about no pivot.
      for (let c = 0; c < 3; c++) {
        const j = b0 + c * 3, bx = entry.base[j], by = entry.base[j + 1], bz = entry.base[j + 2];
        const nx = yaw ? bx * newCos + bz * newSin : bx;
        const nz = yaw ? -bx * newSin + bz * newCos : bz;
        const byte = i * stride + c * 16;
        view.setFloat32(byte, nx, true);
        view.setFloat32(byte + 4, by, true);
        view.setFloat32(byte + 8, nz, true);
        entry.written[j] = nx; entry.written[j + 1] = by; entry.written[j + 2] = nz;
      }
      // Translation column: rotate the pristine point about the pivot, then
      // add the current model offset — order matches `pivotInModelFrame`
      // (rotate about the pivot, then translate).
      const btx = entry.base[b0 + 9], bty = entry.base[b0 + 10], btz = entry.base[b0 + 11];
      const dx = btx - newPx, dz = btz - newPz;
      const ttx = (yaw ? newPx + dx * newCos + dz * newSin : btx) + delta[0];
      const tty = bty + delta[1];
      const ttz = (yaw ? newPz - dx * newSin + dz * newCos : btz) + delta[2];
      view.setFloat32(tByte, ttx, true);
      view.setFloat32(tByte + 4, tty, true);
      view.setFloat32(tByte + 8, ttz, true);
      const anchorOffset = i * 3;
      const anchorBase = entry.anchorBase, writtenAnchors = entry.writtenAnchors;
      const canPlaceAnchor = anchorBase && writtenAnchors && canonicalAnchors
        && canonicalMatrixTranslations && canonicalAnchors.length === count * 3
        && canonicalMatrixTranslations.length === count * 3;
      if (canPlaceAnchor) {
        // Fold an entity-local translation edit into the f64 baseline exactly
        // like the V1 matrix path above. This is essential after a snap/gizmo
        // move: subsequent model placement must preserve its source residual,
        // not revert to the decoded anchor.
        const anchorDiffX = canonicalAnchors[anchorOffset] - writtenAnchors[anchorOffset];
        const anchorDiffY = canonicalAnchors[anchorOffset + 1] - writtenAnchors[anchorOffset + 1];
        const anchorDiffZ = canonicalAnchors[anchorOffset + 2] - writtenAnchors[anchorOffset + 2];
        anchorBase[anchorOffset] += anchorDiffX * oldCos - anchorDiffZ * oldSin;
        anchorBase[anchorOffset + 1] += anchorDiffY;
        anchorBase[anchorOffset + 2] += anchorDiffX * oldSin + anchorDiffZ * oldCos;
        const anchorDx = anchorBase[anchorOffset] - newPx;
        const anchorDz = anchorBase[anchorOffset + 2] - newPz;
        const ax = (yaw ? newPx + anchorDx * newCos + anchorDz * newSin : anchorBase[anchorOffset]) + delta[0];
        const ay = anchorBase[anchorOffset + 1] + delta[1];
        const az = (yaw ? newPz - anchorDx * newSin + anchorDz * newCos : anchorBase[anchorOffset + 2]) + delta[2];
        canonicalAnchors[anchorOffset] = ax;
        canonicalAnchors[anchorOffset + 1] = ay;
        canonicalAnchors[anchorOffset + 2] = az;
        canonicalMatrixTranslations[anchorOffset] = ttx;
        canonicalMatrixTranslations[anchorOffset + 1] = tty;
        canonicalMatrixTranslations[anchorOffset + 2] = ttz;
        writtenAnchors[anchorOffset] = ax;
        writtenAnchors[anchorOffset + 1] = ay;
        writtenAnchors[anchorOffset + 2] = az;
      }
      entry.written[b0 + 9] = ttx; entry.written[b0 + 10] = tty; entry.written[b0 + 11] = ttz;
    }
    entry.offset = delta;
    entry.yaw = yaw;
    return true;
  }
}
