/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated untagged 32-bit GPU picker for unbounded streaming IFC models.
 *
 * Uses its own `r32uint` + reverse-Z `depth32float` render targets so full
 * unsigned 32-bit IFC expressIds (`1..4,294,967,295`, including `>= 2^24`,
 * `>= 2^30`, `>= 2^31`, and `0xFFFFFFFF`) NEVER collide with `Picker`'s tagged
 * high bits. Shares the exact `TileFrameUniforms` RTE section-plane / clip-box
 * packing and per-entity visibility bitmasks with the color pass, and rejects
 * stale readbacks if resident tiles change while `mapAsync` is in flight.
 */

import type { ExternalTileClipState } from '../external-tile-layer.js';
import { restoreRtePickWorld, unprojectPickSample } from '../pick-world-position.js';
import type { RelativeToEyeSnapshot } from '../relative-to-eye.js';
import { tryPackRteDrawableDelta } from '../relative-to-eye.js';
import type { PickResult } from '../types.js';
import {
  packUnboundedClipUniforms,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_FLOATS,
  UNBOUNDED_UNIFORM_STRIDE,
} from './unbounded-clip.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import {
  UNBOUNDED_PICK_FLAT_WGSL,
  UNBOUNDED_PICK_HLOD_WGSL,
  UNBOUNDED_PICK_INSTANCED_WGSL,
} from './unbounded-shaders.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu } from './unbounded-tile-types.js';

const MAX_PICK_DIM = 2048;
const PICK_READBACK_PLANE_BYTES = 5 * 256;
const PICK_COLOR_TARGETS: GPUColorTargetState[] = [{ format: 'r32uint' }, { format: 'r32float' }];

export class UnboundedTilePicker {
  private readonly device: GPUDevice;
  private readonly flatPipeline: GPURenderPipeline;
  private readonly instancedPipeline: GPURenderPipeline;
  private readonly hlodPipeline: GPURenderPipeline;
  private readonly flatLayout: GPUBindGroupLayout;
  private readonly instancedLayout: GPUBindGroupLayout;
  private uniformBuf: GPUBuffer | null = null;
  private uniformSlots = 0;
  private targets: { color: GPUTexture; depthColor: GPUTexture; depth: GPUTexture; width: number; height: number } | null = null;
  private readbackBuf: GPUBuffer;
  private inFlight: Promise<void> | null = null;
  private destroyed = false;
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);

  constructor(device: GPUDevice) {
    this.device = device;
    const uniformVis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.flatLayout = device.createBindGroupLayout({
      label: 'unbounded-pick-flat-bgl',
      entries: [
        { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.instancedLayout = device.createBindGroupLayout({
      label: 'unbounded-pick-inst-bgl',
      entries: [
        { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
      ],
    });
    const flatMod = device.createShaderModule({ label: 'unbounded-pick-flat', code: UNBOUNDED_PICK_FLAT_WGSL });
    this.flatPipeline = device.createRenderPipeline({
      label: 'unbounded-pick-flat-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.flatLayout] }),
      vertex: {
        module: flatMod,
        entryPoint: 'vs_main',
        buffers: [{
          arrayStride: 20,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 2, offset: 16, format: 'uint32' },
          ],
        }],
      },
      fragment: { module: flatMod, entryPoint: 'fs_main', targets: PICK_COLOR_TARGETS },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
    const instMod = device.createShaderModule({ label: 'unbounded-pick-inst', code: UNBOUNDED_PICK_INSTANCED_WGSL });
    this.instancedPipeline = device.createRenderPipeline({
      label: 'unbounded-pick-inst-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.instancedLayout] }),
      vertex: {
        module: instMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 16,
            stepMode: 'vertex',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
          {
            arrayStride: 56,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x4' },
              { shaderLocation: 3, offset: 16, format: 'float32x4' },
              { shaderLocation: 4, offset: 32, format: 'float32x4' },
              { shaderLocation: 6, offset: 52, format: 'uint32' },
            ],
          },
          {
            arrayStride: 4,
            stepMode: 'instance',
            attributes: [{ shaderLocation: 7, offset: 0, format: 'uint32' }],
          },
        ],
      },
      fragment: { module: instMod, entryPoint: 'fs_main', targets: PICK_COLOR_TARGETS },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
    const hlodMod = device.createShaderModule({ label: 'unbounded-pick-hlod', code: UNBOUNDED_PICK_HLOD_WGSL });
    this.hlodPipeline = device.createRenderPipeline({
      label: 'unbounded-pick-hlod-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.instancedLayout] }),
      vertex: {
        module: hlodMod,
        entryPoint: 'vs_main',
        buffers: [
          { arrayStride: 24, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x3' },
              { shaderLocation: 3, offset: 12, format: 'float32x3' },
              { shaderLocation: 5, offset: 28, format: 'uint32' },
            ],
          },
        ],
      },
      fragment: { module: hlodMod, entryPoint: 'fs_main', targets: PICK_COLOR_TARGETS },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.readbackBuf = device.createBuffer({
      label: 'unbounded-pick-readback',
      size: PICK_READBACK_PLANE_BYTES * 2,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  getResidentGpuBytes(): number {
    let bytes = (this.uniformBuf?.size ?? 0) + (this.destroyed ? 0 : this.readbackBuf.size);
    if (this.targets) bytes += this.targets.width * this.targets.height * 12; // r32uint + r32float + depth32float
    return bytes;
  }

  private ensureTargets(w: number, h: number): { color: GPUTexture; depthColor: GPUTexture; depth: GPUTexture; width: number; height: number } {
    const width = Math.max(1, Math.min(MAX_PICK_DIM, Math.round(w)));
    const height = Math.max(1, Math.min(MAX_PICK_DIM, Math.round(h)));
    if (this.targets && this.targets.width === width && this.targets.height === height) return this.targets;
    this.targets?.color.destroy();
    this.targets?.depthColor.destroy();
    this.targets?.depth.destroy();
    this.targets = {
      color: this.device.createTexture({
        label: 'unbounded-pick-id',
        size: { width, height },
        format: 'r32uint',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      }),
      depthColor: this.device.createTexture({
        label: 'unbounded-pick-z',
        size: { width, height },
        format: 'r32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      }),
      depth: this.device.createTexture({
        label: 'unbounded-pick-depth',
        size: { width, height },
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      }),
      width,
      height,
    };
    return this.targets;
  }

  private ensureUniformSlots(count: number): GPUBuffer {
    const need = Math.max(64, count);
    if (this.uniformBuf && this.uniformSlots >= need) return this.uniformBuf;
    this.uniformBuf?.destroy();
    this.uniformSlots = Math.ceil(need * 1.25);
    this.uniformBuf = this.device.createBuffer({
      label: 'unbounded-pick-uniforms',
      size: this.uniformSlots * UNBOUNDED_UNIFORM_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    return this.uniformBuf;
  }

  async pick(
    x: number,
    y: number,
    viewportWidth: number,
    viewportHeight: number,
    snapshot: RelativeToEyeSnapshot,
    tiles: readonly ResidentUnboundedTile[],
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
    allowHlod = true,
    hiddenIds: ReadonlySet<number> | null = null,
  ): Promise<PickResult | null> {
    if (this.destroyed) return null;
    if (x < 0 || y < 0 || x >= viewportWidth || y >= viewportHeight) return null;
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return null;
    }
    if (getEpoch() !== callEpoch) return null;
    const useHlod = allowHlod && hlodBoxes.drawnPickBoxes > 0;
    if (tiles.length === 0 && !useHlod) return null;
    let releaseFlight!: () => void;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    try {
      const startEpoch = callEpoch;
      const targets = this.ensureTargets(viewportWidth, viewportHeight);
      const px = Math.max(0, Math.min(targets.width - 1, Math.floor((x / Math.max(1, viewportWidth)) * targets.width)));
      const py = Math.max(0, Math.min(targets.height - 1, Math.floor((y / Math.max(1, viewportHeight)) * targets.height)));

      const uBuf = this.ensureUniformSlots(tiles.length + 1);
      const vp = snapshot.getViewProjection().m;
      const cam = snapshot.getCameraWorld();
      let hlodValid = false;
      if (useHlod) {
        this.scratch.fill(0);
        this.scratch.set(vp, 0);
        if (tryPackRteDrawableDelta(hlodBoxes.origin, cam, this.scratch, 16)) {
          packUnboundedClipUniforms(clip, cam, this.scratch, this.scratchU32);
          this.device.queue.writeBuffer(uBuf, 0, this.scratch);
          hlodValid = true;
        }
      }
      const drawableTiles: Array<{ tile: ResidentUnboundedTile; slot: number }> = [];
      for (let i = 0; i < tiles.length; i++) {
        const tile = tiles[i]!;
        this.scratch.fill(0);
        this.scratch.set(vp, 0);
        if (!tryPackRteDrawableDelta(tile.originYup, cam, this.scratch, 16)) continue;
        packUnboundedClipUniforms(clip, cam, this.scratch, this.scratchU32);
        const slot = drawableTiles.length + 1;
        this.device.queue.writeBuffer(uBuf, slot * UNBOUNDED_UNIFORM_STRIDE, this.scratch);
        drawableTiles.push({ tile, slot });
      }
      if (drawableTiles.length === 0 && !hlodValid) return null;

      const encoder = this.device.createCommandEncoder({ label: 'unbounded-pick-enc' });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: targets.color.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
          { view: targets.depthColor.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: targets.depth.createView(), depthClearValue: 0.0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });

      pass.setPipeline(this.flatPipeline);
      for (const { tile, slot } of drawableTiles) {
        if (!tile.productBuffer || (tile.opaquePages.length === 0 && tile.transparentPages.length === 0)) continue;
        const bg = this.device.createBindGroup({
          layout: this.flatLayout,
          entries: [
            { binding: 0, resource: { buffer: uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } },
            { binding: 1, resource: { buffer: tile.productBuffer } },
          ],
        });
        pass.setBindGroup(0, bg, [slot * UNBOUNDED_UNIFORM_STRIDE]);
        for (const p of tile.opaquePages) {
          pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
          pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
          pass.drawIndexed(p.indexCount);
        }
        for (const p of tile.transparentPages) {
          pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
          pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
          pass.drawIndexed(p.indexCount);
        }
      }

      const instBg = this.device.createBindGroup({
        layout: this.instancedLayout,
        entries: [{ binding: 0, resource: { buffer: uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } }],
      });
      pass.setPipeline(this.instancedPipeline);
      for (const { tile, slot } of drawableTiles) {
        if (tile.instancedGroups.length === 0) continue;
        pass.setBindGroup(0, instBg, [slot * UNBOUNDED_UNIFORM_STRIDE]);
        for (const grp of tile.instancedGroups) {
          const proto = prototypes.get(grp.protoKey);
          if (!proto) continue;
          pass.setVertexBuffer(0, proto.vb.buffer, proto.vb.byteOffset, proto.vb.byteLength);
          pass.setVertexBuffer(1, grp.ibSlice.buffer, grp.ibSlice.byteOffset, grp.ibSlice.byteLength);
          pass.setVertexBuffer(2, grp.instFlagsSlice.buffer, grp.instFlagsSlice.byteOffset, grp.instFlagsSlice.byteLength);
          pass.setIndexBuffer(proto.ib.buffer, 'uint32', proto.ib.byteOffset, proto.ib.byteLength);
          pass.drawIndexed(proto.indexCount, grp.instanceCount);
        }
      }
      if (hlodValid) {
        pass.setPipeline(this.hlodPipeline);
        pass.setBindGroup(0, instBg, [0]);
        hlodBoxes.encodePick(pass);
      }
      pass.end();

      const x0 = Math.max(0, px - 2), y0 = Math.max(0, py - 2);
      const rw = Math.min(5, targets.width - x0), rh = Math.min(5, targets.height - y0);
      encoder.copyTextureToBuffer(
        { texture: targets.color, origin: { x: x0, y: y0, z: 0 } },
        { buffer: this.readbackBuf, offset: 0, bytesPerRow: 256, rowsPerImage: rh },
        { width: rw, height: rh, depthOrArrayLayers: 1 },
      );
      encoder.copyTextureToBuffer(
        { texture: targets.depthColor, origin: { x: x0, y: y0, z: 0 } },
        { buffer: this.readbackBuf, offset: PICK_READBACK_PLANE_BYTES, bytesPerRow: 256, rowsPerImage: rh },
        { width: rw, height: rh, depthOrArrayLayers: 1 },
      );
      this.device.queue.submit([encoder.finish()]);

      await this.readbackBuf.mapAsync(GPUMapMode.READ);
      try {
        if (this.destroyed || getEpoch() !== startEpoch) return null;
        const rawBuf = this.readbackBuf.getMappedRange(0, PICK_READBACK_PLANE_BYTES * 2);
        const mappedIds = new Uint32Array(rawBuf, 0, rh * 64);
        const mappedDepths = new Float32Array(rawBuf, PICK_READBACK_PLANE_BYTES, rh * 64);
        const cx = px - x0, cy = py - y0;
        let bestId = 0, bestDist = Infinity, bestDepth = 0, bestPx = px, bestPy = py;
        for (let dy = 0; dy < rh; dy++) {
          for (let dx = 0; dx < rw; dx++) {
            const raw = mappedIds[dy * 64 + dx]! >>> 0;
            if (raw === 0 || (hiddenIds !== null && hiddenIds.has(raw))) continue;
            const d = (dx - cx) * (dx - cx) + (dy - cy) * (dy - cy);
            if (d < bestDist) {
              bestDist = d; bestId = raw; bestDepth = mappedDepths[dy * 64 + dx]!;
              bestPx = x0 + dx; bestPy = y0 + dy;
            }
          }
        }
        if (bestId === 0) return null;
        const worldXYZ = restoreRtePickWorld(unprojectPickSample(vp, bestPx, bestPy, targets.width, targets.height, bestDepth), snapshot) ?? undefined;
        return worldXYZ ? { expressId: bestId, modelIndex: 0, worldXYZ } : { expressId: bestId, modelIndex: 0 };
      } finally {
        this.readbackBuf.unmap();
      }
    } catch (err) {
      console.error('[unbounded] pick error:', err);
      return null;
    } finally {
      this.inFlight = null;
      releaseFlight();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.uniformBuf?.destroy();
    this.targets?.color.destroy();
    this.targets?.depthColor.destroy();
    this.targets?.depth.destroy();
    this.readbackBuf.destroy();
    this.uniformBuf = null;
    this.targets = null;
  }
}
