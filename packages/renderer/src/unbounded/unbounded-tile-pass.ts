/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render-pass encoding, uniform ring management, and upload-completion gating
 * for `UnboundedTileLayer`.
 */

import type { ExternalTileEncodeInput } from '../external-tile-layer.js';
import { tryPackRteDrawableDelta } from '../relative-to-eye.js';
import {
  packUnboundedClipUniforms,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_STRIDE,
  type VisibilityFilterState,
} from './unbounded-clip.js';
import type { UnboundedGpuPagePool } from './unbounded-gpu-pool.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import type { UnboundedPipelines } from './unbounded-pipelines.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu } from './unbounded-tile-types.js';
import { patchTileVisibilityGpu } from './unbounded-tile-upload.js';

export interface UniformRingState {
  buf: GPUBuffer | null;
  slots: number;
  epoch: number;
  uniformOnlyBg: GPUBindGroup | null;
}

/** True iff every vertex/index/instance/prototype slice referenced by `tile` has been written to the GPU. */
export function isTileUploadComplete(
  tile: ResidentUnboundedTile,
  tilePool: UnboundedGpuPagePool,
  protoPool: UnboundedGpuPagePool,
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
): boolean {
  for (const p of tile.opaquePages) {
    if (tilePool.hasPendingUpload(p.vb) || tilePool.hasPendingUpload(p.ib)) return false;
  }
  for (const p of tile.transparentPages) {
    if (tilePool.hasPendingUpload(p.vb) || tilePool.hasPendingUpload(p.ib)) return false;
  }
  for (const g of tile.instancedGroups) {
    if (tilePool.hasPendingUpload(g.ibSlice) || tilePool.hasPendingUpload(g.instFlagsSlice)) return false;
    const proto = prototypes.get(g.protoKey);
    if (!proto || protoPool.hasPendingUpload(proto.vb) || protoPool.hasPendingUpload(proto.ib)) return false;
  }
  return true;
}

export function ensureTileUniformBuffer(
  device: GPUDevice,
  state: UniformRingState,
  count: number,
  layout: GPUBindGroupLayout,
): GPUBuffer {
  const need = Math.max(64, count);
  if (state.buf && state.slots >= need && state.uniformOnlyBg) return state.buf;
  if (!state.buf || state.slots < need) {
    state.buf?.destroy();
    state.slots = Math.ceil(need * 1.25);
    state.buf = device.createBuffer({
      label: 'unbounded-tile-uniforms',
      size: state.slots * UNBOUNDED_UNIFORM_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    state.epoch++;
  }
  state.uniformOnlyBg = device.createBindGroup({
    layout,
    entries: [{ binding: 0, resource: { buffer: state.buf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } }],
  });
  return state.buf;
}

export function getOrCreateTileFlatBg(
  device: GPUDevice,
  tile: ResidentUnboundedTile,
  uBuf: GPUBuffer,
  layout: GPUBindGroupLayout,
  uniformEpoch: number,
): GPUBindGroup {
  if (tile.flatBindGroup && tile.flatBindGroupEpoch === uniformEpoch) return tile.flatBindGroup;
  const bg = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: { buffer: uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } },
      { binding: 1, resource: { buffer: tile.productBuffer! } },
    ],
  });
  tile.flatBindGroup = bg;
  tile.flatBindGroupEpoch = uniformEpoch;
  return bg;
}

export function beginUnboundedRenderPass(input: ExternalTileEncodeInput): GPURenderPassEncoder {
  return input.encoder.beginRenderPass({
    label: 'unbounded-tile-pass',
    colorAttachments: [{
      view: input.colorView,
      ...(input.resolveTarget ? { resolveTarget: input.resolveTarget } : {}),
      loadOp: 'load',
      storeOp: input.resolveTarget ? 'discard' : 'store',
    }],
    depthStencilAttachment: {
      view: input.depthView,
      depthLoadOp: 'load',
      depthStoreOp: 'store',
      ...(input.depthFormat.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
    },
  });
}

export function recordUnboundedPassDraws(
  pass: GPURenderPassEncoder,
  pipes: UnboundedPipelines,
  drawableTiles: readonly Array<{ tile: ResidentUnboundedTile; slot: number }>[number][],
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
  hlodBoxes: UnboundedHlodBoxes,
  hlodValid: boolean,
  uniformOnlyBg: GPUBindGroup | null,
  getTileFlatBg: (tile: ResidentUnboundedTile) => GPUBindGroup,
  stage: 'all' | 'opaque' | 'transparent' = 'all',
): { drawCalls: number; triangles: number } {
  let drawCalls = 0;
  let triangles = 0;
  if (stage !== 'transparent') {
    if (hlodValid && uniformOnlyBg) {
      pass.setPipeline(pipes.hlod);
      pass.setBindGroup(0, uniformOnlyBg, [0]);
      triangles += hlodBoxes.encode(pass);
      drawCalls++;
    }
    pass.setPipeline(pipes.flatOpaque);
    for (const { tile, slot } of drawableTiles) {
      if (!tile.productBuffer || tile.opaquePages.length === 0) continue;
      pass.setBindGroup(0, getTileFlatBg(tile), [slot * UNBOUNDED_UNIFORM_STRIDE]);
      for (const p of tile.opaquePages) {
        pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
        pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
        pass.drawIndexed(p.indexCount);
        drawCalls++;
        triangles += Math.floor(p.indexCount / 3);
      }
    }
    if (uniformOnlyBg) {
      pass.setPipeline(pipes.instanced);
      for (const { tile, slot } of drawableTiles) {
        if (tile.instancedGroups.length === 0) continue;
        pass.setBindGroup(0, uniformOnlyBg, [slot * UNBOUNDED_UNIFORM_STRIDE]);
        for (const grp of tile.instancedGroups) {
          const proto = prototypes.get(grp.protoKey);
          if (!proto) continue;
          pass.setVertexBuffer(0, proto.vb.buffer, proto.vb.byteOffset, proto.vb.byteLength);
          pass.setVertexBuffer(1, grp.ibSlice.buffer, grp.ibSlice.byteOffset, grp.ibSlice.byteLength);
          pass.setVertexBuffer(2, grp.instFlagsSlice.buffer, grp.instFlagsSlice.byteOffset, grp.instFlagsSlice.byteLength);
          pass.setIndexBuffer(proto.ib.buffer, 'uint32', proto.ib.byteOffset, proto.ib.byteLength);
          pass.drawIndexed(proto.indexCount, grp.instanceCount);
          drawCalls++;
          triangles += proto.triangles * grp.instanceCount;
        }
      }
    }
  }
  if (stage !== 'opaque') {
    pass.setPipeline(pipes.flatTransparent);
    for (const { tile, slot } of drawableTiles) {
      if (!tile.productBuffer || tile.transparentPages.length === 0) continue;
      pass.setBindGroup(0, getTileFlatBg(tile), [slot * UNBOUNDED_UNIFORM_STRIDE]);
      for (const p of tile.transparentPages) {
        pass.setVertexBuffer(0, p.vb.buffer, p.vb.byteOffset, p.vb.byteLength);
        pass.setIndexBuffer(p.ib.buffer, 'uint16', p.ib.byteOffset, p.ib.byteLength);
        pass.drawIndexed(p.indexCount);
        drawCalls++;
        triangles += Math.floor(p.indexCount / 3);
      }
    }
  }
  return { drawCalls, triangles };
}

export function encodeUnboundedTileFrame(opts: {
  device: GPUDevice;
  input: ExternalTileEncodeInput;
  pipes: UnboundedPipelines;
  uniforms: UniformRingState;
  tilePool: UnboundedGpuPagePool;
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>;
  hlodBoxes: UnboundedHlodBoxes;
  hlodDrawn: number;
  readyTiles: readonly ResidentUnboundedTile[];
  gpuVis: VisibilityFilterState;
  gpuVisVersion: number;
  frameCounter: number;
  scratch: Float32Array;
  scratchU32: Uint32Array;
}): { drawCalls: number; triangles: number } {
  const { device, input, pipes, uniforms, readyTiles, scratch, scratchU32 } = opts;
  const eye = input.frame.getCameraWorld();
  const vp = input.frame.getViewProjection().m;
  const sel = (input.selectedExpressId ?? 0) >>> 0;
  const uBuf = ensureTileUniformBuffer(device, uniforms, readyTiles.length + 1, pipes.uniformOnlyLayout);

  let hlodValid = false;
  if (opts.hlodDrawn > 0) {
    scratch.fill(0);
    scratch.set(vp, 0);
    if (tryPackRteDrawableDelta(opts.hlodBoxes.origin, eye, scratch, 16)) {
      packUnboundedClipUniforms(input.clip, eye, scratch, scratchU32);
      device.queue.writeBuffer(uBuf, 0, scratch);
      hlodValid = true;
    }
  }
  const drawableTiles: Array<{ tile: ResidentUnboundedTile; slot: number }> = [];
  for (const tile of readyTiles) {
    patchTileVisibilityGpu(device, opts.tilePool, tile, opts.gpuVis, opts.gpuVisVersion);
    scratch.fill(0);
    scratch.set(vp, 0);
    if (!tryPackRteDrawableDelta(tile.originYup, eye, scratch, 16)) continue;
    scratchU32[25] = sel;
    packUnboundedClipUniforms(input.clip, eye, scratch, scratchU32);
    const slot = drawableTiles.length + 1;
    device.queue.writeBuffer(uBuf, slot * UNBOUNDED_UNIFORM_STRIDE, scratch);
    tile.lastUsedFrame = opts.frameCounter;
    drawableTiles.push({ tile, slot });
  }
  const stage = input.stage ?? 'all';
  const pass = beginUnboundedRenderPass(input);
  const drawn = recordUnboundedPassDraws(
    pass, pipes, drawableTiles, opts.prototypes, opts.hlodBoxes, hlodValid,
    uniforms.uniformOnlyBg, (tile) => getOrCreateTileFlatBg(device, tile, uBuf, pipes.flatLayout, uniforms.epoch),
    stage,
  );
  pass.end();
  return drawn;
}
