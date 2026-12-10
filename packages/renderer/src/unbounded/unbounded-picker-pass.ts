/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared WebGPU pick-pass uniform packing & draw recording for both
 * point (`UnboundedTilePicker.pick`) and marquee (`UnboundedTilePicker.pickRect`).
 */

import type { ExternalTileClipState } from '../external-tile-layer.js';
import { restoreRtePickWorld, unprojectPickSample } from '../pick-world-position.js';
import type { RelativeToEyeSnapshot } from '../relative-to-eye.js';
import { tryPackRteDrawableDelta } from '../relative-to-eye.js';
import {
  packUnboundedClipUniforms,
  UNBOUNDED_UNIFORM_BYTES,
  UNBOUNDED_UNIFORM_STRIDE,
} from './unbounded-clip.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import {
  UNBOUNDED_PICK_FLAT_WGSL,
  UNBOUNDED_PICK_HLOD_WGSL,
  UNBOUNDED_PICK_INSTANCED_WGSL,
} from './unbounded-shaders.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu } from './unbounded-tile-types.js';

const PICK_COLOR_TARGETS: GPUColorTargetState[] = [{ format: 'r32uint' }, { format: 'r32float' }, { format: 'r32uint' }];

export interface UnboundedPickPipelines {
  flatPipeline: GPURenderPipeline;
  instancedPipeline: GPURenderPipeline;
  hlodPipeline: GPURenderPipeline;
  flatLayout: GPUBindGroupLayout;
  instancedLayout: GPUBindGroupLayout;
}

export function createUnboundedPickPipelines(device: GPUDevice): UnboundedPickPipelines {
  const uniformVis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const flatLayout = device.createBindGroupLayout({
    label: 'unbounded-pick-flat-bgl',
    entries: [
      { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const instancedLayout = device.createBindGroupLayout({
    label: 'unbounded-pick-inst-bgl',
    entries: [
      { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
    ],
  });
  const flatMod = device.createShaderModule({ label: 'unbounded-pick-flat', code: UNBOUNDED_PICK_FLAT_WGSL });
  const flatPipeline = device.createRenderPipeline({
    label: 'unbounded-pick-flat-pipe',
    layout: device.createPipelineLayout({ bindGroupLayouts: [flatLayout] }),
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
  const instancedPipeline = device.createRenderPipeline({
    label: 'unbounded-pick-inst-pipe',
    layout: device.createPipelineLayout({ bindGroupLayouts: [instancedLayout] }),
    vertex: {
      module: instMod,
      entryPoint: 'vs_main',
      buffers: [
        { arrayStride: 16, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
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
        { arrayStride: 4, stepMode: 'instance', attributes: [{ shaderLocation: 7, offset: 0, format: 'uint32' }] },
      ],
    },
    fragment: { module: instMod, entryPoint: 'fs_main', targets: PICK_COLOR_TARGETS },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  });
  const hlodMod = device.createShaderModule({ label: 'unbounded-pick-hlod', code: UNBOUNDED_PICK_HLOD_WGSL });
  const hlodPipeline = device.createRenderPipeline({
    label: 'unbounded-pick-hlod-pipe',
    layout: device.createPipelineLayout({ bindGroupLayouts: [instancedLayout] }),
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
            { shaderLocation: 4, offset: 24, format: 'uint32' },
            { shaderLocation: 5, offset: 28, format: 'uint32' },
          ],
        },
      ],
    },
    fragment: { module: hlodMod, entryPoint: 'fs_main', targets: PICK_COLOR_TARGETS },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  });
  return { flatPipeline, instancedPipeline, hlodPipeline, flatLayout, instancedLayout };
}

export interface UnboundedPickPassResources extends UnboundedPickPipelines {
  device: GPUDevice;
  uBuf: GPUBuffer;
  targets: { color: GPUTexture; depthColor: GPUTexture; modelColor: GPUTexture; depth: GPUTexture; width: number; height: number };
  scratch: Float32Array;
  scratchU32: Uint32Array;
}

export interface SharedDepthPickPassTarget {
  encoder: GPUCommandEncoder;
  depthView: GPUTextureView;
  scissor: { x: number; y: number; width: number; height: number };
}

/**
 * Pack per-tile RTE/clip uniforms and encode the untagged 32-bit pick pass
 * (`r32uint` ID + `r32float` reverse-Z depth). When `shared` is supplied, draws
 * into the caller's encoder and shared `depth32float` target (`depthStoreOp: 'store'`)
 * so a subsequent native pick pass depth-tests directly against external geometry.
 */
export function encodeUnboundedPickPass(
  res: UnboundedPickPassResources,
  snapshot: RelativeToEyeSnapshot,
  tiles: readonly ResidentUnboundedTile[],
  prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
  hlodBoxes: UnboundedHlodBoxes,
  useHlod: boolean,
  clip?: ExternalTileClipState,
  shared?: SharedDepthPickPassTarget,
): GPUCommandEncoder | null {
  const vp = snapshot.getViewProjection().m;
  const cam = snapshot.getCameraWorld();
  let hlodValid = false;
  if (useHlod) {
    res.scratch.fill(0);
    res.scratch.set(vp, 0);
    if (tryPackRteDrawableDelta(hlodBoxes.origin, cam, res.scratch, 16)) {
      packUnboundedClipUniforms(clip, cam, res.scratch, res.scratchU32);
      res.scratchU32[27] = hlodBoxes.pickModelIndex >>> 0;
      res.device.queue.writeBuffer(res.uBuf, 0, res.scratch);
      hlodValid = true;
    }
  }
  const drawableTiles: Array<{ tile: ResidentUnboundedTile; slot: number }> = [];
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i]!;
    res.scratch.fill(0);
    res.scratch.set(vp, 0);
    if (!tryPackRteDrawableDelta(tile.originYup, cam, res.scratch, 16)) continue;
    packUnboundedClipUniforms(clip, cam, res.scratch, res.scratchU32);
    res.scratchU32[27] = tile.modelIndex >>> 0;
    const slot = drawableTiles.length + 1;
    res.device.queue.writeBuffer(res.uBuf, slot * UNBOUNDED_UNIFORM_STRIDE, res.scratch);
    drawableTiles.push({ tile, slot });
  }
  if (drawableTiles.length === 0 && !hlodValid) return null;

  const encoder = shared ? shared.encoder : res.device.createCommandEncoder({ label: 'unbounded-pick-enc' });
  const pass = encoder.beginRenderPass({
    colorAttachments: [
      { view: res.targets.color.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      { view: res.targets.depthColor.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      { view: res.targets.modelColor.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
    ],
    depthStencilAttachment: {
      view: shared ? shared.depthView : res.targets.depth.createView(),
      depthClearValue: 0.0,
      depthLoadOp: 'clear',
      depthStoreOp: shared ? 'store' : 'discard',
    },
  });
  if (shared) {
    pass.setScissorRect(shared.scissor.x, shared.scissor.y, shared.scissor.width, shared.scissor.height);
  }

  pass.setPipeline(res.flatPipeline);
  for (const { tile, slot } of drawableTiles) {
    if (!tile.productBuffer || (tile.opaquePages.length === 0 && tile.transparentPages.length === 0)) continue;
    const bg = res.device.createBindGroup({
      layout: res.flatLayout,
      entries: [
        { binding: 0, resource: { buffer: res.uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } },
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

  const instBg = res.device.createBindGroup({
    layout: res.instancedLayout,
    entries: [{ binding: 0, resource: { buffer: res.uBuf, offset: 0, size: UNBOUNDED_UNIFORM_BYTES } }],
  });
  pass.setPipeline(res.instancedPipeline);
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
    pass.setPipeline(res.hlodPipeline);
    pass.setBindGroup(0, instBg, [0]);
    hlodBoxes.encodePick(pass);
  }
  pass.end();
  return encoder;
}

export type ExternalPickPixelOccluder = (
  px: number,
  py: number,
  width: number,
  height: number,
  worldXYZ: { x: number; y: number; z: number },
) => boolean;

export interface FilteredRectReadbackOptions {
  hiddenIds: ReadonlySet<number> | null;
  isolatedIds: ReadonlySet<number> | null;
  depthPlaneOffset?: number;
  rect?: { x: number; y: number; width: number; height: number };
  targetSize?: { width: number; height: number };
  rowStride?: number;
  snapshot?: RelativeToEyeSnapshot;
  occluder?: ExternalPickPixelOccluder | null;
}

/** Scan a 5×5 neighborhood readback plane for the closest allowed entity hit and unproject its world position. */
export function resolvePointPickFromPlanes(
  rawBuf: ArrayBuffer,
  planeBytes: number,
  x0: number,
  y0: number,
  px: number,
  py: number,
  rw: number,
  rh: number,
  width: number,
  height: number,
  snapshot: RelativeToEyeSnapshot,
  hiddenIds: ReadonlySet<number> | null,
  isolatedIds: ReadonlySet<number> | null,
): { expressId: number; modelIndex: number; worldXYZ?: { x: number; y: number; z: number } } | null {
  const mappedIds = new Uint32Array(rawBuf, 0, rh * 64);
  const mappedDepths = new Float32Array(rawBuf, planeBytes, rh * 64);
  const mappedModels = new Uint32Array(rawBuf, planeBytes * 2, rh * 64);
  const cx = px - x0, cy = py - y0;
  let bestId = 0, bestModel = 0, bestDist = Infinity, bestDepth = 0, bestPx = px, bestPy = py;
  for (let dy = 0; dy < rh; dy++) {
    for (let dx = 0; dx < rw; dx++) {
      const idx = dy * 64 + dx;
      const raw = mappedIds[idx]! >>> 0;
      if (raw === 0) continue;
      if ((hiddenIds && hiddenIds.has(raw)) || (isolatedIds && !isolatedIds.has(raw))) continue;
      const d = (dx - cx) * (dx - cx) + (dy - cy) * (dy - cy);
      if (d < bestDist) {
        bestDist = d; bestId = raw; bestModel = mappedModels[idx]! >>> 0;
        bestDepth = mappedDepths[idx]!; bestPx = x0 + dx; bestPy = y0 + dy;
      }
    }
  }
  if (bestId === 0) return null;
  const vp = snapshot.getViewProjection().m;
  const worldXYZ = restoreRtePickWorld(unprojectPickSample(vp, bestPx, bestPy, width, height, bestDepth), snapshot) ?? undefined;
  return worldXYZ ? { expressId: bestId, modelIndex: bestModel, worldXYZ } : { expressId: bestId, modelIndex: bestModel };
}

/** Copy mapped `r32uint` pick-rect samples into an owned array, zeroing hidden, non-isolated, or occluded pixels. */
export async function mapFilteredRectIds(
  buf: GPUBuffer,
  byteLength: number,
  isStale: () => boolean,
  isDestroyed: () => boolean,
  opts: FilteredRectReadbackOptions,
): Promise<Uint32Array | null> {
  try {
    await buf.mapAsync(GPUMapMode.READ);
    try {
      if (isDestroyed() || isStale()) return null;
      const idBytes = opts.depthPlaneOffset ?? byteLength;
      const raw = buf.getMappedRange(0, byteLength);
      const copy = new Uint32Array(raw, 0, idBytes / 4).slice();
      const depths = opts.depthPlaneOffset !== undefined
        ? new Float32Array(raw, opts.depthPlaneOffset, idBytes / 4)
        : null;
      const { hiddenIds, isolatedIds, occluder, rect, targetSize, snapshot, rowStride } = opts;
      const vp = snapshot?.getViewProjection().m;
      const stridePx = rowStride ? rowStride / 4 : 0;
      const confirmedVisible = new Set<number>();
      if (occluder && depths && rect && targetSize && snapshot && vp && stridePx > 0) {
        for (let dy = 0; dy < rect.height; dy++) {
          const row = dy * stridePx;
          for (let dx = 0; dx < rect.width; dx++) {
            const id = copy[row + dx]! >>> 0;
            if (id === 0) continue;
            if ((hiddenIds && hiddenIds.has(id)) || (isolatedIds && !isolatedIds.has(id))) {
              copy[row + dx] = 0;
              continue;
            }
            if (confirmedVisible.has(id)) continue;
            const depth = depths[row + dx]!;
            const worldXYZ = restoreRtePickWorld(
              unprojectPickSample(vp, rect.x + dx, rect.y + dy, targetSize.width, targetSize.height, depth),
              snapshot,
            );
            if (worldXYZ && occluder(rect.x + dx, rect.y + dy, targetSize.width, targetSize.height, worldXYZ)) {
              copy[row + dx] = 0;
            } else {
              confirmedVisible.add(id);
            }
          }
        }
      } else if (hiddenIds || isolatedIds) {
        for (let i = 0; i < copy.length; i++) {
          const id = copy[i]! >>> 0;
          if (id !== 0 && ((hiddenIds && hiddenIds.has(id)) || (isolatedIds && !isolatedIds.has(id)))) {
            copy[i] = 0;
          }
        }
      }
      return copy;
    } finally {
      if (!isDestroyed()) buf.unmap();
    }
  } catch (err) {
    if (isDestroyed()) return null;
    throw err;
  }
}
