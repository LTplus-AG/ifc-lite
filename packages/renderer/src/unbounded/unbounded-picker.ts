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

import type {
  ExternalPickRectPrePass,
  ExternalPickRectReadback,
  ExternalTileClipState,
} from '../external-tile-layer.js';
import { restoreRtePickWorld, unprojectPickSample } from '../pick-world-position.js';
import type { RelativeToEyeSnapshot } from '../relative-to-eye.js';
import type { PickResult } from '../types.js';
import {
  UNBOUNDED_UNIFORM_FLOATS,
  UNBOUNDED_UNIFORM_STRIDE,
} from './unbounded-clip.js';
import type { UnboundedHlodBoxes } from './unbounded-hlod-boxes.js';
import {
  createUnboundedPickPipelines,
  encodeUnboundedPickPass,
  mapFilteredRectIds,
  type UnboundedPickPipelines,
} from './unbounded-picker-pass.js';
import type { ResidentUnboundedTile, SharedPrototypeGpu } from './unbounded-tile-types.js';

const MAX_PICK_DIM = 2048;
const PICK_READBACK_PLANE_BYTES = 5 * 256;

export class UnboundedTilePicker {
  private readonly device: GPUDevice;
  private readonly pipes: UnboundedPickPipelines;
  private uniformBuf: GPUBuffer | null = null;
  private uniformSlots = 0;
  private targets: { color: GPUTexture; depthColor: GPUTexture; depth: GPUTexture; width: number; height: number } | null = null;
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
      size: PICK_READBACK_PLANE_BYTES * 2,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  getResidentGpuBytes(): number {
    let bytes = (this.uniformBuf?.size ?? 0) + (this.destroyed ? 0 : this.readbackBuf.size) + this.activeRectReadbackBytes;
    if (this.targets) bytes += this.targets.width * this.targets.height * 12; // r32uint + r32float + depth32float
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

  private ensureTargets(
    w: number,
    h: number,
    exactSize = false,
  ): { color: GPUTexture; depthColor: GPUTexture; depth: GPUTexture; width: number; height: number } {
    const width = Math.max(1, exactSize ? Math.round(w) : Math.min(MAX_PICK_DIM, Math.round(w)));
    const height = Math.max(1, exactSize ? Math.round(h) : Math.min(MAX_PICK_DIM, Math.round(h)));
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
      const encoder = encodeUnboundedPickPass(
        { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
        snapshot, tiles, prototypes, hlodBoxes, useHlod, clip,
      );
      if (!encoder) return null;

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
    tiles: readonly ResidentUnboundedTile[],
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
    allowHlod = true,
    hiddenIds: ReadonlySet<number> | null = null,
  ): Promise<Set<number>> {
    if (this.destroyed || viewportWidth <= 0 || viewportHeight <= 0) return new Set();
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return new Set();
    }
    if (getEpoch() !== callEpoch) return new Set();
    const useHlod = allowHlod && hlodBoxes.drawnPickBoxes > 0;
    if (tiles.length === 0 && !useHlod) return new Set();

    let releaseFlight!: () => void;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    let rectBuf: GPUBuffer | null = null;
    let rectBufBytes = 0;
    try {
      const targets = this.ensureTargets(viewportWidth, viewportHeight);
      const sx0 = (Math.min(x0, x1) / viewportWidth) * targets.width;
      const sx1 = (Math.max(x0, x1) / viewportWidth) * targets.width;
      const sy0 = (Math.min(y0, y1) / viewportHeight) * targets.height;
      const sy1 = (Math.max(y0, y1) / viewportHeight) * targets.height;
      const lx = Math.max(0, Math.floor(sx0));
      const ly = Math.max(0, Math.floor(sy0));
      const hx = Math.min(targets.width - 1, Math.floor(sx1));
      const hy = Math.min(targets.height - 1, Math.floor(sy1));
      const rw = hx - lx + 1, rh = hy - ly + 1;
      if (rw <= 0 || rh <= 0) return new Set();

      const uBuf = this.ensureUniformSlots(tiles.length + 1);
      const encoder = encodeUnboundedPickPass(
        { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
        snapshot, tiles, prototypes, hlodBoxes, useHlod, clip,
      );
      if (!encoder) return new Set();

      const rowStride = Math.ceil((rw * 4) / 256) * 256;
      rectBufBytes = rowStride * rh;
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

      await rectBuf.mapAsync(GPUMapMode.READ);
      try {
        if (this.destroyed || getEpoch() !== callEpoch) return new Set();
        const mapped = new Uint32Array(rectBuf.getMappedRange(0, rectBufBytes));
        const stridePx = rowStride / 4;
        const ids = new Set<number>();
        for (let dy = 0; dy < rh; dy++) {
          const row = dy * stridePx;
          for (let dx = 0; dx < rw; dx++) {
            const raw = mapped[row + dx]! >>> 0;
            if (raw !== 0 && (hiddenIds === null || !hiddenIds.has(raw))) ids.add(raw);
          }
        }
        return ids;
      } finally {
        if (!this.destroyed) rectBuf.unmap();
      }
    } catch (err) {
      if (this.destroyed) return new Set();
      throw err;
    } finally {
      this.releaseRectBuf(rectBuf);
      this.inFlight = null;
      releaseFlight();
    }
  }

  /** Prepare a shared-depth rectangle pick pass that writes into `Picker`'s depth target before native draws. */
  async preparePickRectPass(
    snapshot: RelativeToEyeSnapshot,
    tiles: readonly ResidentUnboundedTile[],
    prototypes: ReadonlyMap<number, SharedPrototypeGpu>,
    hlodBoxes: UnboundedHlodBoxes,
    getEpoch: () => number,
    clip?: ExternalTileClipState,
    allowHlod = true,
    hiddenIds: ReadonlySet<number> | null = null,
  ): Promise<ExternalPickRectPrePass | null> {
    if (this.destroyed) return null;
    const callEpoch = getEpoch();
    while (this.inFlight) {
      await this.inFlight;
      if (this.destroyed) return null;
    }
    if (getEpoch() !== callEpoch) return null;
    const useHlod = allowHlod && hlodBoxes.drawnPickBoxes > 0;
    if (tiles.length === 0 && !useHlod) {
      return { consumed: true, encode: () => null, cleanup: () => {} };
    }
    let releaseFlight!: () => void;
    let released = false;
    this.inFlight = new Promise<void>((res) => { releaseFlight = res; });
    let rectBuf: GPUBuffer | null = null;
    const releaseAll = () => {
      this.releaseRectBuf(rectBuf);
      rectBuf = null;
      if (!released) { released = true; this.inFlight = null; releaseFlight(); }
    };
    const state = { consumed: false, stale: false };
    return {
      get consumed() { return state.consumed; },
      get stale() { return state.stale; },
      encode: (encoder, depthView, width, height, rect): ExternalPickRectReadback | null => {
        state.consumed = true;
        if (getEpoch() !== callEpoch) { state.stale = true; return null; }
        if (this.destroyed || rect.width <= 0 || rect.height <= 0) return null;
        const targets = this.ensureTargets(width, height, true);
        const uBuf = this.ensureUniformSlots(tiles.length + 1);
        const encoded = encodeUnboundedPickPass(
          { device: this.device, ...this.pipes, uBuf, targets, scratch: this.scratch, scratchU32: this.scratchU32 },
          snapshot, tiles, prototypes, hlodBoxes, useHlod, clip,
          { encoder, depthView, scissor: rect },
        );
        if (!encoded) return null;
        const rowStride = Math.ceil((rect.width * 4) / 256) * 256;
        const rectBufBytes = rowStride * rect.height;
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
        const activeBuf = rectBuf;
        return {
          rowStride,
          mapIds: async () => {
            const ids = await mapFilteredRectIds(activeBuf, rectBufBytes, () => getEpoch() !== callEpoch, () => this.destroyed, hiddenIds);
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
    this.targets?.color.destroy(); this.targets?.depthColor.destroy(); this.targets?.depth.destroy();
    this.targets = null;
    this.readbackBuf.destroy();
  }
}
