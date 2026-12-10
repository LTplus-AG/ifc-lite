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
  private originYup: [number, number, number] = [0, 0, 0];
  private boxes: UnboundedHlodBoxRecord[] = [];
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

  setBoxes(boxes: UnboundedHlodBoxRecord[], originYup: readonly [number, number, number]): void {
    this.boxes = boxes.length > MAX_HLOD_BOXES ? boxes.slice(0, MAX_HLOD_BOXES) : boxes;
    this.originYup = [originYup[0], originYup[1], originYup[2]];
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

  get drawnBoxes(): number {
    return this.drawCount;
  }

  getResidentGpuBytes(): number {
    return this.unitVb.size + this.unitIb.size + (this.instBuf?.size ?? 0);
  }

  /** Rebuild the GPU instance buffer omitting tiles that already have resident leaf geometry. */
  sync(residentTileIds: ReadonlySet<number>): number {
    if (!this.dirty) return this.drawCount;
    this.dirty = false;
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
      if (residentTileIds.has(b.tileId) || b.max[0] <= b.min[0] || b.max[1] <= b.min[1] || b.max[2] <= b.min[2]) {
        continue;
      }
      const base = n * 8;
      f32[base] = b.min[0] - ox;
      f32[base + 1] = b.min[1] - oy;
      f32[base + 2] = b.min[2] - oz;
      f32[base + 3] = b.max[0] - ox;
      f32[base + 4] = b.max[1] - oy;
      f32[base + 5] = b.max[2] - oz;
      u32[base + 6] = b.rgba8 >>> 0;
      u32[base + 7] = (b.sampleProductId ?? 0) >>> 0;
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

  encode(pass: GPURenderPassEncoder): number {
    if (this.drawCount === 0 || !this.instBuf) return 0;
    pass.setVertexBuffer(0, this.unitVb);
    pass.setVertexBuffer(1, this.instBuf, 0, this.drawCount * BOX_STRIDE_BYTES);
    pass.setIndexBuffer(this.unitIb, 'uint16');
    pass.drawIndexed(36, this.drawCount);
    return this.drawCount * 12;
  }

  destroy(): void {
    this.unitVb.destroy();
    this.unitIb.destroy();
    this.instBuf?.destroy();
    this.instBuf = null;
    this.drawCount = 0;
    this.boxes = [];
  }
}
