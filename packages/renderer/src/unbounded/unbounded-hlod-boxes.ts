/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-level octree HLOD colored AABB proxy renderer for unbounded IFC streaming.
 *
 * Uses `UnboundedHlodOctree` to collapse distant un-meshed tile clusters into
 * coarse octree proxy boxes based on projected screen-space error while always
 * descending around resident WASM tiles and hidden entities. Draws the active
 * cut in ONE instanced WebGPU draw call (32 B/box, <= 4.0 MiB per buffer).
 */

import { unionUnboundedBounds } from './unbounded-clip.js';
import { UnboundedHlodOctree, type HlodBoundsBox, type HlodCameraView } from './unbounded-hlod-octree.js';
import { cloneCameraView, sameCameraView, type CachedHlodCamera } from './unbounded-hlod-projection.js';
import type { UnboundedBounds, UnboundedHlodBoxRecord } from './unbounded-tile-types.js';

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
  private octree: UnboundedHlodOctree | null = null;
  private modelBounds: UnboundedBounds | null = null;
  private defaultModel = 0;
  private singleModelIndex: number | null = null;
  private lastSyncedIds = new Set<number>();
  private lastHiddenIds: Set<number> | null = null;
  private lastResidentBounds: number[] = [];
  private lastColorCam: CachedHlodCamera | null = null;
  private lastColorNodes: number[] = [];
  private lastPickNodes: number[] = [];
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

  /** `modelBounds` is where the whole model is, also the parts that no box stands for. */
  setBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number], defaultModelIndex = 0, modelBounds: UnboundedBounds | null = null): void {
    this.modelBounds = modelBounds;
    // Cap admitted leaves at MAX_HLOD_BOXES so every leaf rendered via octree collapse is also guaranteed pickable.
    this.boxes = boxes.length > MAX_HLOD_BOXES ? boxes.slice(0, MAX_HLOD_BOXES) : boxes;
    this.originYup = [originYup[0], originYup[1], originYup[2]];
    this.defaultModel = defaultModelIndex >>> 0;
    this.octree = this.boxes.length > 0 ? new UnboundedHlodOctree(this.boxes, this.defaultModel) : null;
    let uniform: number | null = null;
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i]!;
      if (((b.sampleProductId ?? 0) >>> 0) === 0) continue;
      const mi = (b.modelIndex ?? this.defaultModel) >>> 0;
      if (uniform === null) uniform = mi;
      else if (uniform !== mi) { uniform = -1; break; }
    }
    this.singleModelIndex = uniform;
    this.lastColorCam = null;
    this.lastColorNodes = [];
    this.lastPickNodes = [];
    this.lastResidentBounds = [];
    if (!this.octree || this.octree.rootIndex < 0) {
      this.drawCount = 0;
      this.pickDrawCount = 0;
      this.useDedicatedPickBuf = false;
    }
    this.dirty = true;
  }

  markDirty(): void { this.dirty = true; }
  get origin(): readonly [number, number, number] { return this.originYup; }
  get totalBoxes(): number { return this.boxes.length; }
  get records(): readonly UnboundedHlodBoxRecord[] { return this.boxes; }
  get resolvedDefaultModelIndex(): number { return this.defaultModel; }
  get uniformModelIndex(): number | null { return this.singleModelIndex; }
  get drawnBoxes(): number { return this.drawCount; }
  get drawnPickBoxes(): number { return this.useDedicatedPickBuf ? this.pickDrawCount : this.drawCount; }
  get pickModelIndex(): number { return this.pickUniformModelIndex; }
  get octreeLevels(): number { return this.octree && this.octree.rootIndex >= 0 ? this.octree.maxLevel + 1 : 0; }

  getBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    const root = this.octree?.nodes[this.octree.rootIndex];
    return unionUnboundedBounds(this.modelBounds, root ? [{
      boundsMin: [root.minX, root.minY, root.minZ], boundsMax: [root.maxX, root.maxY, root.maxZ],
    }] : []);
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

  private sameNodeList(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  private sameResidentBounds(next?: readonly HlodBoundsBox[]): boolean {
    const count = next?.length ?? 0;
    if (this.lastResidentBounds.length !== count * 9) return false;
    for (let i = 0; i < count; i++) {
      const b = next![i]!;
      const o = i * 9;
      const bMin = b.hlodBoundsMin ?? b.boundsMin;
      const bMax = b.hlodBoundsMax ?? b.boundsMax;
      const orig = b.originYup;
      if (
        this.lastResidentBounds[o] !== bMin[0] || this.lastResidentBounds[o + 1] !== bMin[1]
        || this.lastResidentBounds[o + 2] !== bMin[2] || this.lastResidentBounds[o + 3] !== bMax[0]
        || this.lastResidentBounds[o + 4] !== bMax[1] || this.lastResidentBounds[o + 5] !== bMax[2]
        || !Object.is(this.lastResidentBounds[o + 6], orig ? orig[0] : NaN)
        || !Object.is(this.lastResidentBounds[o + 7], orig ? orig[1] : NaN)
        || !Object.is(this.lastResidentBounds[o + 8], orig ? orig[2] : NaN)
      ) return false;
    }
    return true;
  }

  /** Rebuild the GPU instance buffer from the active multi-level octree cut. */
  sync(
    residentTileIds: ReadonlySet<number>,
    hiddenIds: ReadonlySet<number> | null = null,
    camera: HlodCameraView | null = null,
    residentBounds?: readonly HlodBoundsBox[],
  ): number {
    if (this.destroyed) return 0;
    const effHidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;
    if (
      !this.dirty
      && this.sameIdSet(residentTileIds, this.lastSyncedIds)
      && this.sameIdSet(effHidden, this.lastHiddenIds)
      && this.sameResidentBounds(residentBounds)
      && sameCameraView(this.lastColorCam, camera)
    ) {
      return this.drawCount;
    }
    const wasDirty = this.dirty;
    this.dirty = false;
    this.lastSyncedIds = new Set(residentTileIds);
    this.lastHiddenIds = effHidden ? new Set(effHidden) : null;
    this.lastResidentBounds.length = 0;
    if (residentBounds) {
      for (let i = 0; i < residentBounds.length; i++) {
        const b = residentBounds[i]!;
        const bMin = b.hlodBoundsMin ?? b.boundsMin;
        const bMax = b.hlodBoundsMax ?? b.boundsMax;
        const orig = b.originYup;
        this.lastResidentBounds.push(
          bMin[0], bMin[1], bMin[2],
          bMax[0], bMax[1], bMax[2],
          orig ? orig[0] : NaN, orig ? orig[1] : NaN, orig ? orig[2] : NaN,
        );
      }
    }
    this.lastColorCam = cloneCameraView(camera);

    if (!this.octree || this.octree.rootIndex < 0) {
      this.lastColorNodes = [];
      this.drawCount = 0;
      return 0;
    }

    const selected = this.octree.selectActiveNodes({
      residentTileIds,
      hiddenIds: effHidden,
      camera,
      forPick: false,
      maxOutputBoxes: MAX_HLOD_BOXES,
      residentBounds,
      origin: this.originYup,
    });
    if (!wasDirty && this.sameNodeList(selected, this.lastColorNodes)) {
      return this.drawCount;
    }
    this.lastColorNodes = selected;
    const n = selected.length;
    this.drawCount = n;
    if (n === 0) return 0;

    const [ox, oy, oz] = this.originYup;
    const out = new ArrayBuffer(n * BOX_STRIDE_BYTES);
    const f32 = new Float32Array(out);
    const u32 = new Uint32Array(out);
    const nodes = this.octree.nodes;
    for (let i = 0; i < n; i++) {
      const node = nodes[selected[i]!]!;
      const base = i * 8;
      f32[base] = node.minX - ox;
      f32[base + 1] = node.minY - oy;
      f32[base + 2] = node.minZ - oz;
      f32[base + 3] = node.maxX - ox;
      f32[base + 4] = node.maxY - oy;
      f32[base + 5] = node.maxZ - oz;
      u32[base + 6] = node.rgba8 >>> 0;
      u32[base + 7] = node.sampleProductId >>> 0;
    }
    if (!this.instBuf || this.instCap < n) {
      this.instBuf?.destroy();
      this.instCap = Math.min(MAX_HLOD_BOXES, Math.max(256, Math.ceil(n * 1.25)));
      this.instBuf = this.device.createBuffer({
        label: 'unbounded-hlod-boxes',
        size: this.instCap * BOX_STRIDE_BYTES,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.instBuf, 0, new Uint8Array(out, 0, n * BOX_STRIDE_BYTES));
    return n;
  }

  /** Sync pick-only leaf HLOD instances without mutating cached color HLOD state (excluding resident, hidden & unsampled boxes). */
  syncPick(
    residentTileIds: ReadonlySet<number>,
    hiddenIds: ReadonlySet<number> | null,
    defaultModelIndex = 0,
  ): number {
    if (this.destroyed || !this.octree || this.octree.rootIndex < 0) {
      this.useDedicatedPickBuf = false;
      this.pickDrawCount = 0;
      this.pickUniformModelIndex = defaultModelIndex >>> 0;
      return 0;
    }
    const effHidden = hiddenIds && hiddenIds.size > 0 ? hiddenIds : null;

    const selected = this.octree.selectActiveNodes({
      residentTileIds,
      hiddenIds: effHidden,
      camera: null,
      forPick: true,
      maxOutputBoxes: MAX_HLOD_BOXES,
    });
    const nodes = this.octree.nodes;
    let firstModelIndex: number | null = null;
    let mixedModels = false;
    for (let i = 0; i < selected.length; i++) {
      const mi = nodes[selected[i]!]!.modelIndex >>> 0;
      if (firstModelIndex === null) firstModelIndex = mi;
      else if (firstModelIndex !== mi) { mixedModels = true; break; }
    }

    if (
      this.instBuf !== null
      && this.drawCount === selected.length
      && !mixedModels
      && this.sameNodeList(selected, this.lastColorNodes)
    ) {
      this.useDedicatedPickBuf = false;
      this.pickDrawCount = this.drawCount;
      this.pickUniformModelIndex = (firstModelIndex ?? defaultModelIndex) >>> 0;
      return this.drawCount;
    }

    this.useDedicatedPickBuf = true;
    const n = selected.length;
    this.pickDrawCount = n;
    this.pickUniformModelIndex = mixedModels ? 0xffffffff : (firstModelIndex ?? defaultModelIndex) >>> 0;
    if (n === 0) {
      this.lastPickNodes = [];
      return 0;
    }
    if (this.pickInstBuf && this.sameNodeList(selected, this.lastPickNodes)) {
      return n;
    }
    this.lastPickNodes = selected;

    const [ox, oy, oz] = this.originYup;
    const out = new ArrayBuffer(n * BOX_STRIDE_BYTES);
    const f32 = new Float32Array(out);
    const u32 = new Uint32Array(out);
    for (let i = 0; i < n; i++) {
      const node = nodes[selected[i]!]!;
      const base = i * 8;
      f32[base] = node.minX - ox; f32[base + 1] = node.minY - oy; f32[base + 2] = node.minZ - oz;
      f32[base + 3] = node.maxX - ox; f32[base + 4] = node.maxY - oy; f32[base + 5] = node.maxZ - oz;
      u32[base + 6] = node.modelIndex >>> 0;
      u32[base + 7] = node.sampleProductId >>> 0;
    }
    if (!this.pickInstBuf || this.pickInstCap < n) {
      this.pickInstBuf?.destroy();
      this.pickInstCap = Math.min(MAX_HLOD_BOXES, Math.max(256, Math.ceil(n * 1.25)));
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
    this.octree = null;
    this.modelBounds = null;
    this.lastColorCam = null;
    this.lastColorNodes = [];
    this.lastPickNodes = [];
    this.lastResidentBounds = [];
    this.singleModelIndex = null;
  }
}
