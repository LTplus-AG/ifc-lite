/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated untagged 32-bit GPU picker for unbounded streaming IFC models.
 *
 * Uses its own `r32uint` + `r32float` + reverse-Z `depth32float` render targets so
 * full unsigned 32-bit IFC expressIds (`1..0xFFFFFFFF`) NEVER collide with `Picker`'s
 * tagged high bits. Visibility buffer patching runs strictly under `inFlight` lock
 * (and inside `encode` for shared-depth rectangle passes) so concurrent picks with
 * distinct filters never overwrite one another's GPU visibility buffers.
 */

import type {
  ExternalPickRectPrePass,
  ExternalPickRectReadback,
  ExternalTileClipState,
} from '../external-tile-layer.js';
import type { RelativeToEyeSnapshot } from '../relative-to-eye.js';
import type { PickResult } from '../types.js';
import { UNBOUNDED_UNIFORM_FLOATS, UNBOUNDED_UNIFORM_STRIDE } from './unbounded-clip.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import {
  createUnboundedPickPipelines,
  encodeUnboundedPickPass,
  mapFilteredRectIds,
  resolvePointPickFromPlanes,
  type ExternalPickPixelOccluder,
  type UnboundedPickPipelines,
} from './unbounded-picker-pass.js';
import { assertPickSourcesDisjoint } from './unbounded-tile-residency.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu } from './unbounded-tile-types.js';

const MAX_PICK_DIM = 2048;
const PICK_READBACK_PLANE_BYTES = 5 * 256;

export interface PreparedPickState {
  readyTiles: readonly ResidentUnboundedTile[];
  allowHlod: boolean;
  hiddenIds: ReadonlySet<number> | null;
  isolatedIds: ReadonlySet<number> | null;
}

export class UnboundedTilePicker {
  private readonly device: GPUDevice;
  private readonly pipes: UnboundedPickPipelines;
  private uniformBuf: GPUBuffer | null = null;
  private uniformSlots = 0;
  private targets: { color: GPUTexture; depthColor: GPUTexture; modelColor: GPUTexture; depth: GPUTexture; width: number; height: number } | null = null;
  private readbackBuf: GPUBuffer;
  private readonly activeRectBufs = new Map<GPUBuffer, number>();
  private activeRectReadbackBytes = 0;
  private inFlight: Promise<void> | null = null;
  private destroyed = false;
  private readonly scratch = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
  private readonly scratchU32 = new Uint32Array(this.scratch.buffer);

  constructor(device: GPUDevice) {
    this.device = device;
    this.pipes = createUnboundedPickPipelines(device);
    this.readbackBuf = device.createBuffer({
      label: 'unbounded-pick-readback',
      size: PICK_READBACK_PLANE_BYTES * 3,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  getResidentGpuBytes(): number {
    let bytes = (this.uniformBuf?.size ?? 0) + (this.destroyed ? 0 : this.readbackBuf.size) + this.activeRectReadbackBytes;
    if (this.targets) bytes += this.targets.width * this.targets.height * 16;
    return bytes;
  }

  private trackRectBuf(buf: GPUBuffer, bytes: number): void {
    this.activeRectBufs.set(buf, bytes);
    this.activeRectReadbackBytes += bytes;
  }

  private releaseRectBuf(buf: GPUBuffer | null): void {
    const bytes = buf ? this.activeRectBufs.get(buf) : undefined;
    if (!buf || bytes === undefined) return;
    this.activeRectBufs.delete(buf);
    this.activeRectReadbackBytes = Math.max(0, this.activeRectReadbackBytes - bytes);
    buf.destroy();
  }

  private ensureTargets(w: number, h: number, exactSize = false) {
    const width = Math.max(1, exactSize ? Math.round(w) : Math.min(MAX_PICK_DIM, Math.round(w)));
    const height = Math.max(1, exactSize ? Math.round(h) : Math.min(MAX_PICK_DIM, Math.round(h)));
    if (this.targets && this.targets.width === width && this.targets.height === height) return this.targets;
    this.targets?.color.destroy(); this.targets?.depthColor.destroy(); this.targets?.modelColor.destroy(); this.targets?.depth.destroy();
    const colorUsage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
    this.targets = {
      color: this.device.createTexture({ label: 'unbounded-pick-id', size: { width, height }, format: 'r32uint', usage: colorUsage }),
      depthColor: this.device.createTexture({ label: 'unbounded-pick-z', size: { width, height }, format: 'r32float', usage: colorUsage }),
      modelColor: this.device.createTexture({ label: 'unbounded-pick-model', size: { width, height }, format: 'r32uint', usage: colorUsage }),
      depth: this.device.createTexture({ label: 'unbounded-pick-depth', size: { width, height }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }),
      width, height,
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
    prepare: () => PreparedPickState | null,
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
  ): Promise<PickResult | null> {
    if (this.destroyed || x < 0 || y < 0 || x >= viewportWidth || y >= viewportHeight) return null;
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return null;
    }
    if (getEpoch() !== callEpoch) return null;

    let releaseFlight!: () => void;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    try {
      const prep = prepare();
      if (!prep) return null;
      const useHlod = prep.allowHlod && hlodBoxes.drawnPickBoxes > 0;
      if (prep.readyTiles.length === 0 && !useHlod) return null;
      const startEpoch = getEpoch();
      const targets = this.ensureTargets(viewportWidth, viewportHeight);
      const px = Math.max(0, Math.min(targets.width - 1, Math.floor((x / Math.max(1, viewportWidth)) * targets.width)));
      const py = Math.max(0, Math.min(targets.height - 1, Math.floor((y / Math.max(1, viewportHeight)) * targets.height)));

      const uBuf = this.ensureUniformSlots(prep.readyTiles.length + 1);
      const encoder = encodeUnboundedPickPass(
        { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
        snapshot, prep.readyTiles, prototypes, hlodBoxes, useHlod, clip,
      );
      if (!encoder) return null;

      const x0 = Math.max(0, px - 2), y0 = Math.max(0, py - 2);
      const rw = Math.min(5, targets.width - x0), rh = Math.min(5, targets.height - y0);
      const ext = { width: rw, height: rh, depthOrArrayLayers: 1 };
      encoder.copyTextureToBuffer({ texture: targets.color, origin: { x: x0, y: y0, z: 0 } }, { buffer: this.readbackBuf, offset: 0, bytesPerRow: 256, rowsPerImage: rh }, ext);
      encoder.copyTextureToBuffer({ texture: targets.depthColor, origin: { x: x0, y: y0, z: 0 } }, { buffer: this.readbackBuf, offset: PICK_READBACK_PLANE_BYTES, bytesPerRow: 256, rowsPerImage: rh }, ext);
      encoder.copyTextureToBuffer({ texture: targets.modelColor, origin: { x: x0, y: y0, z: 0 } }, { buffer: this.readbackBuf, offset: PICK_READBACK_PLANE_BYTES * 2, bytesPerRow: 256, rowsPerImage: rh }, ext);
      this.device.queue.submit([encoder.finish()]);

      await this.readbackBuf.mapAsync(GPUMapMode.READ);
      try {
        if (this.destroyed || getEpoch() !== startEpoch) return null;
        return resolvePointPickFromPlanes(
          this.readbackBuf.getMappedRange(0, PICK_READBACK_PLANE_BYTES * 3),
          PICK_READBACK_PLANE_BYTES, x0, y0, px, py, rw, rh, targets.width, targets.height,
          snapshot, prep.hiddenIds, prep.isolatedIds,
        );
      } finally {
        this.readbackBuf.unmap();
      }
    } catch (err) {
      if (this.destroyed) return null;
      throw err;
    } finally {
      this.inFlight = null;
      releaseFlight();
    }
  }

  /** Rectangle marquee pick returning all unique untagged 32-bit expressIds visible in `[x0,y0]..[x1,y1]`. */
  async pickRect(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    viewportWidth: number,
    viewportHeight: number,
    snapshot: RelativeToEyeSnapshot,
    prepare: () => PreparedPickState | null,
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
  ): Promise<Set<number>> {
    if (this.destroyed || viewportWidth <= 0 || viewportHeight <= 0) return new Set();
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return new Set();
    }
    if (getEpoch() !== callEpoch) return new Set();

    let releaseFlight!: () => void;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    let rectBuf: GPUBuffer | null = null;
    try {
      const prep = prepare();
      if (!prep) return new Set();
      const useHlod = prep.allowHlod && hlodBoxes.drawnPickBoxes > 0;
      if (prep.readyTiles.length === 0 && !useHlod) return new Set();
      assertPickSourcesDisjoint(prep.readyTiles, hlodBoxes.records, hlodBoxes.uniformModelIndex, hlodBoxes.resolvedDefaultModelIndex, useHlod);
      const targets = this.ensureTargets(viewportWidth, viewportHeight);
      const lx = Math.max(0, Math.floor((Math.min(x0, x1) / viewportWidth) * targets.width));
      const ly = Math.max(0, Math.floor((Math.min(y0, y1) / viewportHeight) * targets.height));
      const hx = Math.min(targets.width - 1, Math.floor((Math.max(x0, x1) / viewportWidth) * targets.width));
      const hy = Math.min(targets.height - 1, Math.floor((Math.max(y0, y1) / viewportHeight) * targets.height));
      const rw = hx - lx + 1, rh = hy - ly + 1;
      if (rw <= 0 || rh <= 0) return new Set();

      const uBuf = this.ensureUniformSlots(prep.readyTiles.length + 1);
      const encoder = encodeUnboundedPickPass(
        { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
        snapshot, prep.readyTiles, prototypes, hlodBoxes, useHlod, clip,
      );
      if (!encoder) return new Set();

      const rowStride = Math.ceil((rw * 4) / 256) * 256;
      const rectBufBytes = rowStride * rh;
      rectBuf = this.device.createBuffer({
        label: 'unbounded-pick-rect-readback',
        size: rectBufBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      this.trackRectBuf(rectBuf, rectBufBytes);
      encoder.copyTextureToBuffer(
        { texture: targets.color, origin: { x: lx, y: ly, z: 0 } },
        { buffer: rectBuf, offset: 0, bytesPerRow: rowStride, rowsPerImage: rh },
        { width: rw, height: rh, depthOrArrayLayers: 1 },
      );
      this.device.queue.submit([encoder.finish()]);

      const copy = await mapFilteredRectIds(
        rectBuf, rectBufBytes, () => getEpoch() !== callEpoch, () => this.destroyed,
        { hiddenIds: prep.hiddenIds, isolatedIds: prep.isolatedIds },
      );
      if (!copy) return new Set();
      const stridePx = rowStride / 4;
      const ids = new Set<number>();
      for (let dy = 0; dy < rh; dy++) {
        const row = dy * stridePx;
        for (let dx = 0; dx < rw; dx++) {
          const raw = copy[row + dx]! >>> 0;
          if (raw !== 0) ids.add(raw);
        }
      }
      return ids;
    } catch (err) {
      if (this.destroyed) return new Set();
      throw err;
    } finally {
      this.releaseRectBuf(rectBuf);
      this.inFlight = null;
      releaseFlight();
    }
  }

  /** Prepare a shared-depth rectangle pick pass; visibility is applied inside `encode` under the picker lock. */
  async preparePickRectPass(
    snapshot: RelativeToEyeSnapshot,
    prepare: () => PreparedPickState | null,
    hasPotentialGeometry: () => boolean,
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
  ): Promise<ExternalPickRectPrePass | null> {
    if (this.destroyed) return null;
    if (!hasPotentialGeometry()) {
      return { consumed: true, wroteDepth: false, encode: () => null, cleanup: () => {} };
    }
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return null;
    }
    if (getEpoch() !== callEpoch) return null;
    let releaseFlight!: () => void;
    let released = false;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    let rectBuf: GPUBuffer | null = null;
    const releaseAll = () => {
      this.releaseRectBuf(rectBuf);
      rectBuf = null;
      if (!released) { released = true; this.inFlight = null; releaseFlight(); }
    };
    const state = { consumed: false, wroteDepth: false, stale: false };
    let occluder: ExternalPickPixelOccluder | null = null;
    return {
      get consumed() { return state.consumed; },
      get wroteDepth() { return state.wroteDepth; },
      get stale() { return state.stale; },
      setOccluder(fn) { occluder = fn; },
      encode: (encoder, depthView, width, height, rect): ExternalPickRectReadback | null => {
        state.consumed = true;
        if (getEpoch() !== callEpoch) { state.stale = true; return null; }
        if (this.destroyed || rect.width <= 0 || rect.height <= 0) return null;
        const prep = prepare();
        if (!prep) return null;
        const useHlod = prep.allowHlod && hlodBoxes.drawnPickBoxes > 0;
        if (prep.readyTiles.length === 0 && !useHlod) return null;
        assertPickSourcesDisjoint(prep.readyTiles, hlodBoxes.records, hlodBoxes.uniformModelIndex, hlodBoxes.resolvedDefaultModelIndex, useHlod);
        const targets = this.ensureTargets(width, height, true);
        const uBuf = this.ensureUniformSlots(prep.readyTiles.length + 1);
        const encoded = encodeUnboundedPickPass(
          { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
          snapshot, prep.readyTiles, prototypes, hlodBoxes, useHlod, clip,
          { encoder, depthView, scissor: rect },
        );
        if (!encoded) return null;
        state.wroteDepth = true;
        const rowStride = Math.ceil((rect.width * 4) / 256) * 256;
        const planeBytes = rowStride * rect.height;
        const needDepth = occluder !== null;
        const rectBufBytes = needDepth ? planeBytes * 2 : planeBytes;
        rectBuf = this.device.createBuffer({
          label: 'unbounded-pick-rect-shared-readback',
          size: rectBufBytes,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        this.trackRectBuf(rectBuf, rectBufBytes);
        encoder.copyTextureToBuffer(
          { texture: targets.color, origin: { x: rect.x, y: rect.y, z: 0 } },
          { buffer: rectBuf, offset: 0, bytesPerRow: rowStride, rowsPerImage: rect.height },
          { width: rect.width, height: rect.height, depthOrArrayLayers: 1 },
        );
        if (needDepth) {
          encoder.copyTextureToBuffer(
            { texture: targets.depthColor, origin: { x: rect.x, y: rect.y, z: 0 } },
            { buffer: rectBuf, offset: planeBytes, bytesPerRow: rowStride, rowsPerImage: rect.height },
            { width: rect.width, height: rect.height, depthOrArrayLayers: 1 },
          );
        }
        const activeBuf = rectBuf;
        const activeOccluder = occluder;
        return {
          rowStride,
          mapIds: async () => {
            const ids = await mapFilteredRectIds(
              activeBuf, rectBufBytes, () => getEpoch() !== callEpoch, () => this.destroyed,
              {
                hiddenIds: prep.hiddenIds,
                isolatedIds: prep.isolatedIds,
                ...(needDepth ? {
                  depthPlaneOffset: planeBytes,
                  rect,
                  targetSize: { width: targets.width, height: targets.height },
                  rowStride,
                  snapshot,
                  occluder: activeOccluder,
                } : {}),
              },
            );
            if (!ids) state.stale = true;
            return ids;
          },
          cleanup: releaseAll,
        };
      },
      cleanup: releaseAll,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const buf of this.activeRectBufs.keys()) buf.destroy();
    this.activeRectBufs.clear();
    this.activeRectReadbackBytes = 0;
    this.uniformBuf?.destroy(); this.uniformBuf = null;
    this.targets?.color.destroy(); this.targets?.depthColor.destroy(); this.targets?.modelColor.destroy(); this.targets?.depth.destroy();
    this.targets = null;
    this.readbackBuf.destroy();
  }
}
