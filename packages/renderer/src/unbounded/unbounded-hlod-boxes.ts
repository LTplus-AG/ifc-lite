/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Far-field HLOD colored AABB proxy renderer for unbounded IFC streaming.
 *
 * Draws up to 131,072 tile bounding boxes across a 100 GiB campus in ONE single
 * instanced WebGPU draw call (32 B/box = 4.0 MiB VRAM for 131k tiles). Boxes
 * belonging to currently resident leaf tiles are skipped so real WASM geometry
 * replaces the coarse box seamlessly.
 */

import type { UnboundedHlodBoxRecord } from './unbounded-tile-types.js';

const BOX_STRIDE_BYTES = 32; // min f32x3 (12) + max f32x3 (12) + rgba8 u32 (4) + sampleProductId u32 (4)
const MAX_HLOD_BOXES = 131_072;

// 24 vertices (6 faces × 4 corners) with outward unit normals; 36 u16 indices.
const UNIT_BOX_VERTS = new Float32Array([
  // +X
  1, 0, 0, 1, 0, 0,  1, 1, 0, 1, 0, 0,  1, 1, 1, 1, 0, 0,  1, 0, 1, 1, 0, 0,
  // -X
  0, 0, 1, -1, 0, 0, 0, 1, 1, -1, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, -1, 0, 0,
  // +Y
  0, 1, 1, 0, 1, 0,  1, 1, 1, 0, 1, 0,  1, 1, 0, 0, 1, 0,  0, 1, 0, 0, 1, 0,
  // -Y
  0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 0, 1, 0, 1, 0, -1, 0, 0, 0, 1, 0, -1, 0,
  // +Z
  0, 0, 1, 0, 0, 1,  1, 0, 1, 0, 0, 1,  1, 1, 1, 0, 0, 1,  0, 1, 1, 0, 0, 1,
  // -Z
  1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, -1, 0, 1, 0, 0, 0, -1, 1, 1, 0, 0, 0, -1,
]);

const UNIT_BOX_INDICES = new Uint16Array([
  0, 1, 2, 0, 2, 3,   4, 5, 6, 4, 6, 7,   8, 9, 10, 8, 10, 11,
  12, 13, 14, 12, 14, 15,  16, 17, 18, 16, 18, 19,  20, 21, 22, 20, 22, 23,
]);

export class UnboundedHlodBoxes {
  private readonly device: GPUDevice;
  private readonly unitVb: GPUBuffer;
  private readonly unitIb: GPUBuffer;
  private instBuf: GPUBuffer | null = null;
  private instCap = 0;
  private drawCount = 0;
  private pickInstBuf: GPUBuffer | null = null;
  private pickInstCap = 0;
  private pickDrawCount = 0;
  private useDedicatedPickBuf = false;
  private pickUniformModelIndex = 0;
  private destroyed = false;
  private originYup: [number, number, number] = [0, 0, 0];
  private boxes: UnboundedHlodBoxRecord[] = [];
  private defaultModel = 0;
  private singleModelIndex: number | null = null;
  private lastSyncedIds = new Set<number>();
  private lastHiddenIds: Set<number> | null = null;
  private dirty = false;

  constructor(device: GPUDevice) {
    this.device = device;
    this.unitVb = device.createBuffer({
      label: 'unbounded-hlod-unit-vb',
      size: UNIT_BOX_VERTS.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.unitVb, 0, UNIT_BOX_VERTS);
    this.unitIb = device.createBuffer({
      label: 'unbounded-hlod-unit-ib',
      size: UNIT_BOX_INDICES.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.unitIb, 0, UNIT_BOX_INDICES);
  }

  setBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number], defaultModelIndex = 0): void {
    this.boxes = boxes.length > MAX_HLOD_BOXES ? boxes.slice(0, MAX_HLOD_BOXES) : boxes;
    this.originYup = [originYup[0], originYup[1], originYup[2]];
    this.defaultModel = defaultModelIndex >>> 0;
    let uniform: number | null = null;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i]!;
      if (((b.sampleProductId ?? 0) >>> 0) === 0) continue;
      const mi = (b.modelIndex ?? this.defaultModel) >>> 0;
      if (uniform === null) uniform = mi;
      else if (uniform !== mi) { uniform = -1; break; }
    }
    this.singleModelIndex = uniform;
    this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  get origin(): readonly [number, number, number] {
    return this.originYup;
  }

  get totalBoxes(): number {
    return this.boxes.length;
  }

  get records(): readonly UnboundedHlodBoxRecord[] {
    return this.boxes;
  }

  /** Resolved default modelIndex applied when an HLOD box omits `modelIndex`. */
  get resolvedDefaultModelIndex(): number {
    return this.defaultModel;
  }

  /** Uniform modelIndex across sampled boxes, `null` if none, or `-1` when multiple models coexist. */
  get uniformModelIndex(): number | null {
    return this.singleModelIndex;
  }

  get drawnBoxes(): number {
    return this.drawCount;
  }

  get drawnPickBoxes(): number {
    return this.useDedicatedPickBuf ? this.pickDrawCount : this.drawCount;
  }

  /** Uniform `modelIndex` for HLOD pick draws, or `0xFFFFFFFF` when per-box `modelIndex` lives in `pickInstBuf`. */
  get pickModelIndex(): number {
    return this.pickUniformModelIndex;
  }

  getBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i]!;
      if (b.max[0] <= b.min[0] || b.max[1] <= b.min[1] || b.max[2] <= b.min[2]) continue;
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.min[2] < minZ) minZ = b.min[2];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
      if (b.max[2] > maxZ) maxZ = b.max[2];
    }
    return minX <= maxX ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  }

  getResidentGpuBytes(): number {
    if (this.destroyed) return 0;
    return this.unitVb.size + this.unitIb.size + (this.instBuf?.size ?? 0) + (this.pickInstBuf?.size ?? 0);
  }

  private sameIdSet(a: ReadonlySet<number> | null, b: ReadonlySet<number> | null): boolean {
    if (a === b) return true;
    const aSize = a?.size ?? 0, bSize = b?.size ?? 0;
    if (aSize !== bSize) return false;
    if (!a || !b) return true;
    for (const id of a) { if (!b.has(id)) return false; }
    return true;
  }

  /** Rebuild the GPU instance buffer omitting resident leaf tiles and boxes whose `sampleProductId` is hidden. */
  sync(residentTileIds: ReadonlySet<number>, hiddenIds: ReadonlySet<number> | null = null): number {
    if (this.destroyed) return 0;
    const effHidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;
    if (!this.dirty && this.sameIdSet(residentTileIds, this.lastSyncedIds) && this.sameIdSet(effHidden, this.lastHiddenIds)) {
      return this.drawCount;
    }
    this.dirty = false;
    this.lastSyncedIds = new Set(residentTileIds);
    this.lastHiddenIds = effHidden ? new Set(effHidden) : null;
    const total = this.boxes.length;
    if (total === 0) {
      this.drawCount = 0;
      return 0;
    }
    const [ox, oy, oz] = this.originYup;
    const out = new ArrayBuffer(total * BOX_STRIDE_BYTES);
    const f32 = new Float32Array(out);
    const u32 = new Uint32Array(out);
    let n = 0;
    for (let i = 0; i < total; i++) {
      const b = this.boxes[i]!;
      const sid = (b.sampleProductId ?? 0) >>> 0;
      if (residentTileIds.has(b.tileId) || b.max[0] <= b.min[0] || b.max[1] <= b.min[1] || b.max[2] <= b.min[2]) {
        continue;
      }
      if (sid !== 0 && effHidden !== null && effHidden.has(sid)) continue;
      const base = n * 8;
      f32[base] = b.min[0] - ox;
      f32[base + 1] = b.min[1] - oy;
      f32[base + 2] = b.min[2] - oz;
      f32[base + 3] = b.max[0] - ox;
      f32[base + 4] = b.max[1] - oy;
      f32[base + 5] = b.max[2] - oz;
      u32[base + 6] = b.rgba8 >>> 0;
      u32[base + 7] = sid;
      n++;
    }
    this.drawCount = n;
    if (n === 0) return 0;
    if (!this.instBuf || this.instCap < n) {
      this.instBuf?.destroy();
      this.instCap = Math.max(256, Math.ceil(n * 1.25));
      this.instBuf = this.device.createBuffer({
        label: 'unbounded-hlod-boxes',
        size: this.instCap * BOX_STRIDE_BYTES,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.instBuf, 0, new Uint8Array(out, 0, n * BOX_STRIDE_BYTES));
    return n;
  }

  /** Sync pick-only HLOD instances, excluding unsampled (id=0) and hidden boxes from pick depth while preserving per-box modelIndex. */
  syncPick(residentTileIds: ReadonlySet<number>, hiddenIds: ReadonlySet<number> | null, defaultModelIndex = 0): number {
    const effHidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;
    const matchesColorHidden = this.sameIdSet(effHidden, this.lastHiddenIds);
    if (matchesColorHidden) {
      this.sync(residentTileIds, effHidden);
      if (this.drawCount === 0) {
        this.useDedicatedPickBuf = false;
        this.pickDrawCount = 0;
        this.pickUniformModelIndex = defaultModelIndex >>> 0;
        return 0;
      }
    }
    let needsFilteredPickBuf = !matchesColorHidden;
    let firstModelIndex: number | null = null;
    let mixedModels = false;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i]!;
      if (residentTileIds.has(b.tileId) || b.max[0] <= b.min[0] || b.max[1] <= b.min[1] || b.max[2] <= b.min[2]) continue;
      const sid = (b.sampleProductId ?? 0) >>> 0;
      if (sid === 0 || (effHidden !== null && effHidden.has(sid))) {
        needsFilteredPickBuf = true;
        continue;
      }
      const mi = (b.modelIndex ?? defaultModelIndex) >>> 0;
      if (firstModelIndex === null) firstModelIndex = mi;
      else if (firstModelIndex !== mi) { mixedModels = true; needsFilteredPickBuf = true; }
    }
    if (!needsFilteredPickBuf) {
      this.useDedicatedPickBuf = false;
      this.pickDrawCount = this.drawCount;
      this.pickUniformModelIndex = (firstModelIndex ?? defaultModelIndex) >>> 0;
      return this.drawCount;
    }
    const [ox, oy, oz] = this.originYup;
    const out = new ArrayBuffer(this.boxes.length * BOX_STRIDE_BYTES);
    const f32 = new Float32Array(out);
    const u32 = new Uint32Array(out);
    let n = 0;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i]!;
      const sid = (b.sampleProductId ?? 0) >>> 0;
      if (residentTileIds.has(b.tileId) || b.max[0] <= b.min[0] || b.max[1] <= b.min[1] || b.max[2] <= b.min[2]) continue;
      if (sid === 0 || (effHidden !== null && effHidden.has(sid))) continue;
      const base = n * 8;
      f32[base] = b.min[0] - ox; f32[base + 1] = b.min[1] - oy; f32[base + 2] = b.min[2] - oz;
      f32[base + 3] = b.max[0] - ox; f32[base + 4] = b.max[1] - oy; f32[base + 5] = b.max[2] - oz;
      u32[base + 6] = (b.modelIndex ?? defaultModelIndex) >>> 0;
      u32[base + 7] = sid;
      n++;
    }
    this.useDedicatedPickBuf = true;
    this.pickDrawCount = n;
    this.pickUniformModelIndex = mixedModels ? 0xffffffff : (firstModelIndex ?? defaultModelIndex) >>> 0;
    if (n === 0) return 0;
    if (!this.pickInstBuf || this.pickInstCap < n) {
      this.pickInstBuf?.destroy();
      this.pickInstCap = Math.max(256, Math.ceil(n * 1.25));
      this.pickInstBuf = this.device.createBuffer({
        label: 'unbounded-hlod-pick-boxes',
        size: this.pickInstCap * BOX_STRIDE_BYTES,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.pickInstBuf, 0, new Uint8Array(out, 0, n * BOX_STRIDE_BYTES));
    return n;
  }

  encode(pass: GPURenderPassEncoder): number {
    if (this.destroyed || this.drawCount === 0 || !this.instBuf) return 0;
    pass.setVertexBuffer(0, this.unitVb);
    pass.setVertexBuffer(1, this.instBuf, 0, this.drawCount * BOX_STRIDE_BYTES);
    pass.setIndexBuffer(this.unitIb, 'uint16');
    pass.drawIndexed(36, this.drawCount);
    return this.drawCount * 12;
  }

  encodePick(pass: GPURenderPassEncoder): number {
    if (this.destroyed) return 0;
    const count = this.useDedicatedPickBuf ? this.pickDrawCount : this.drawCount;
    const buf = this.useDedicatedPickBuf ? this.pickInstBuf : this.instBuf;
    if (count === 0 || !buf) return 0;
    pass.setVertexBuffer(0, this.unitVb);
    pass.setVertexBuffer(1, buf, 0, count * BOX_STRIDE_BYTES);
    pass.setIndexBuffer(this.unitIb, 'uint16');
    pass.drawIndexed(36, count);
    return count * 12;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unitVb.destroy();
    this.unitIb.destroy();
    this.instBuf?.destroy();
    this.pickInstBuf?.destroy();
    this.instBuf = null;
    this.pickInstBuf = null;
    this.drawCount = 0;
    this.pickDrawCount = 0;
    this.useDedicatedPickBuf = false;
    this.boxes = [];
    this.singleModelIndex = null;
  }
}
