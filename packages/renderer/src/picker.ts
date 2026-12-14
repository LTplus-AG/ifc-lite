/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU-based object picking
 */

import { sectionExclusions } from './section-exclusions.js';
import type { WebGPUDevice } from './device.js';
import type { Mesh, PickResult, PickClipState } from './types.js';
import { resolvePickSample, resolvePickedExpressId } from './pick-resolve.js';
import type { InstancedTemplateGPU } from './scene.js';
import { decodePickSample, type PointPickNode } from './point-picker.js';
import type { RelativeToEyeSnapshot } from './relative-to-eye.js';
import { isReadbackAbort, PickerReadbackOwner } from './picker-readbacks.js';
import { PickDepthSample } from './picker-depth-sample.js';
import { restoreRtePickWorld, unprojectPickSample } from './pick-world-position.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import { LanePickPass, type LanePickInput } from './lane-pick-pass.js';
import { mergePickRectSamples, type ExternalPickRectPrePass } from './external-tile-layer.js';
import { PickerPass, type PointPickSizing } from './picker-pass.js';

export type { PointPickSizing } from './picker-pass.js';

export class Picker {
  private readonly device: GPUDevice;
  private readonly pass: PickerPass;
  private readonly readbacks: PickerReadbackOwner;
  private readonly depthSample: PickDepthSample;
  /** GPU-driven instancing: the scene's pool, when that path is on. */
  private instancePoolProvider: (() => GpuInstancePool | null) | null = null;
  /** Set by `destroy()`; makes it idempotent and turns `pick`/`pickRect` into no-ops. */
  private destroyed = false;
  /** Colour-batch pick pass (#10264 S1); null when the backend rejected its pipelines. */
  private lanePass: LanePickPass | null = null;

  /** `width`/`height` are accepted for compatibility; targets follow the first pick's size. */
  constructor(device: WebGPUDevice, _width: number = 1, _height: number = 1) {
    this.device = device.getDevice();
    this.readbacks = new PickerReadbackOwner(this.device);
    this.depthSample = new PickDepthSample(this.device);
    sectionExclusions(this.device).retain();
    this.pass = new PickerPass(device);
    // Also an add-on: without it, models over the pick-mesh budget keep the CPU raycast.
    try {
      this.lanePass = new LanePickPass(this.device, this.pass.extraClipBuffer);
    } catch (err) {
      console.warn('[Picker] batch pick pipelines unavailable; large models pick on the CPU:', err);
      this.lanePass = null;
    }
  }

  /**
   * Wait for a pending growth of the shared visibility table, which a
   * batch pick's image may need: an unconfirmed table is never bound, and a
   * pick must not fail only because its allocation is still settling. False
   * once the picker can no longer pick. A rejected growth still makes
   * `PickerPass.encode` throw, as an over-limit image does.
   */
  private async settleLaneVisibility(lanes: LanePickInput | undefined): Promise<boolean> {
    while (!this.destroyed && !this.readbacks.deviceLost) {
      if (!lanes || !this.lanePass || this.lanePass.writeVisibility(lanes)) return true;
      const pending = sectionExclusions(this.device).visibilityPending;
      if (!pending || !(await pending)) break;
    }
    return !this.destroyed && !this.readbacks.deviceLost;
  }

  /** Let instanced picks draw from the scene's GPU-driven pool when it exists. */
  setInstancePoolProvider(provider: (() => GpuInstancePool | null) | null): void {
    this.instancePoolProvider = provider;
  }

  waitForReady(needLanes = true, needInstanced = true): Promise<void> | null {
    const l = needLanes ? (this.lanePass?.whenReady() ?? null) : null;
    const i = needInstanced ? this.pass.whenInstancedReady() : null;
    return !i && !l ? null : Promise.all([i, l]).then(() => undefined);
  }

  /** Whether a pick can draw colour batches whole (#10264 S1), including instanced occurrences when `withInstanced`. */
  canPickLanes(withInstanced: boolean): boolean {
    return !this.destroyed && !this.readbacks.deviceLost && this.lanePass?.ready === true && (!withInstanced || this.pass.instancedReady);
  }

  async waitLanesReady(withInstanced: boolean): Promise<boolean> {
    await this.waitForReady(true, withInstanced);
    return this.canPickLanes(withInstanced);
  }

  /**
   * Pick object at screen coordinates.
   *
   * When `pointNodes` is non-empty the picker draws point splats into
   * the same r32uint target as the meshes (sharing the depth buffer so
   * occlusion is correct). Point hits set bit 31 of the readback value;
   * the decoder distinguishes mesh vs point from that flag.
   *
   * Returns `PickResult` with `{expressId, modelIndex}` for both kinds.
   * For point hits, expressId is the federated globalId of the asset
   * (already correct for hover/selection plumbing — no remapping needed).
   *
   * Returns null after picker teardown or device loss, including loss between
   * successful mapping and consumption of the mapped range (#6881).
   */
  async pick(
    x: number,
    y: number,
    width: number,
    height: number,
    meshes: Mesh[],
    viewProj: Float32Array,
    pointNodes?: ReadonlyArray<PointPickNode>,
    pointSizing?: PointPickSizing,
    instancedTemplates?: readonly InstancedTemplateGPU[],
    clip?: PickClipState | null,
    pointRteSnapshot?: RelativeToEyeSnapshot,
    lanes?: LanePickInput,
  ): Promise<PickResult | null> {
    if (!(await this.settleLaneVisibility(lanes)) || this.destroyed || this.readbacks.deviceLost) return null;
    // Border clicks and pointer-captured drags use the same clamped ID/depth texel.
    const sampleX = Math.max(0, Math.min(width - 1, Math.floor(x)));
    const sampleY = Math.max(0, Math.min(height - 1, Math.floor(y)));
    const { encoder, targets } = this.pass.encode({
      width,
      height,
      meshes,
      viewProj,
      pointNodes,
      pointSizing,
      instancedTemplates,
      clip,
      pointRteSnapshot,
      lanes,
      lanePass: this.lanePass,
      instancePoolProvider: this.instancePoolProvider,
      readRegion: { x: sampleX, y: sampleY, width: 1, height: 1 },
    });

    // Read pixel at click position. WebGPU requires bytesPerRow to be a
    // multiple of 256 for copyTextureToBuffer, even for a 1×1 read.
    const BYTES_PER_ROW = 256;
    const readBuffer = this.device.createBuffer({
      size: BYTES_PER_ROW,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    // The compute sample and ID copy share the render submission and staging
    // buffer. Each pick owns its coordinates and output until mapping finishes.
    this.readbacks.track(readBuffer);
    let depthResources: readonly GPUBuffer[] = [];
    let sample: number;
    let depth: number;
    try {
      encoder.copyTextureToBuffer(
        {
          texture: targets.color,
          origin: { x: sampleX, y: sampleY, z: 0 },
        },
        { buffer: readBuffer, bytesPerRow: BYTES_PER_ROW, rowsPerImage: 1 },
        { width: 1, height: 1 },
      );
      depthResources = this.depthSample.encode(
        encoder, targets.depth, sampleX, sampleY, readBuffer, 4,
      );
      this.readbacks.track(...depthResources);
      this.device.queue.submit([encoder.finish()]);
      await readBuffer.mapAsync(GPUMapMode.READ);
      if (this.destroyed || this.readbacks.deviceLost) return null;
      const bytes = readBuffer.getMappedRange();
      sample = new Uint32Array(bytes, 0, 1)[0];
      depth = new Float32Array(bytes, 4, 1)[0];
    } catch (err) {
      if (!this.readbacks.deviceLost && !isReadbackAbort(err)) throw err;
      return null;
    } finally {
      this.readbacks.release(readBuffer, ...depthResources);
    }

    const decoded = decodePickSample(sample);
    if (decoded.kind === 'none') return null;

    // Decode reverse-Z depth with the immutable RTE projection used to rasterise.
    const rteDecoded = decoded.kind === 'mesh' || decoded.kind === 'point' || decoded.kind === 'instanced';
    const projectedWorld = unprojectPickSample(
      rteDecoded && pointRteSnapshot ? pointRteSnapshot.getViewProjection().m : viewProj,
      sampleX,
      sampleY,
      width,
      height,
      depth,
    );
    const worldXYZ = rteDecoded && pointRteSnapshot
      ? restoreRtePickWorld(projectedWorld, pointRteSnapshot)
      : projectedWorld;

    // Which entity (and which representation item) the sample landed on is a
    // pure lookup — see resolvePickSample. A sample that named its entity
    // directly (batch lane or instanced occurrence) is completed by the caller.
    const result = resolvePickSample(decoded, meshes, pointNodes, worldXYZ);
    return result && decoded.kind === 'instanced' && lanes?.refine ? lanes.refine(result) : result;
  }

  updateUniforms(viewProj: Float32Array, clip?: PickClipState | null): void {
    this.pass.updateUniforms(viewProj, clip);
  }

  /**
   * Rectangle pick: render the pick pass once, then read back every
   * texel inside `[x0, y0]..[x1, y1]` and dedupe the hit set. Returns
   * a `Set<expressId>` for both meshes and point clouds.
   *
   * Used by the Shift+drag rectangle-selection UI; not meant for
   * sustained use because the readback grows with rect area. A 800×600
   * rect = 480k pixels = ~2 MB transfer, fine for one-shot but we'd
   * want a GPU-side dedupe for sustained marquee selection.
   *
   * Returns an empty set once `destroy()` has run — or if the device dies
   * mid-readback — for the same reasons {@link Picker.pick} returns null.
   */
  async pickRect(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    width: number,
    height: number,
    meshes: Mesh[],
    viewProj: Float32Array,
    pointNodes?: ReadonlyArray<PointPickNode>,
    pointSizing?: PointPickSizing,
    instancedTemplates?: readonly InstancedTemplateGPU[],
    clip?: PickClipState | null,
    pointRteSnapshot?: RelativeToEyeSnapshot,
    lanes?: LanePickInput,
    externalPrePass?: ExternalPickRectPrePass,
  ): Promise<Set<number>> {
    if (!(await this.settleLaneVisibility(lanes)) || this.destroyed || this.readbacks.deviceLost) return new Set();
    // Normalise + clip rect to texture bounds.
    const lx = Math.max(0, Math.floor(Math.min(x0, x1)));
    const ly = Math.max(0, Math.floor(Math.min(y0, y1)));
    const hx = Math.min(width - 1, Math.floor(Math.max(x0, x1)));
    const hy = Math.min(height - 1, Math.floor(Math.max(y0, y1)));
    const rectW = hx - lx + 1;
    const rectH = hy - ly + 1;
    if (rectW <= 0 || rectH <= 0) return new Set();

    const { encoder, targets, extReadback } = this.pass.encode({
      width,
      height,
      meshes,
      viewProj,
      pointNodes,
      pointSizing,
      instancedTemplates,
      clip,
      pointRteSnapshot,
      lanes,
      lanePass: this.lanePass,
      instancePoolProvider: this.instancePoolProvider,
      readRegion: { x: lx, y: ly, width: rectW, height: rectH },
      externalPrePass,
    });

    // copyTextureToBuffer requires bytesPerRow to be a multiple of 256 (r32uint = 4 B/texel).
    const rowStride = Math.ceil((rectW * 4) / 256) * 256;
    const readBuffer = this.device.createBuffer({
      size: rowStride * rectH,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.readbacks.track(readBuffer);
    try {
      encoder.copyTextureToBuffer(
        { texture: targets.color, origin: { x: lx, y: ly, z: 0 } },
        { buffer: readBuffer, bytesPerRow: rowStride, rowsPerImage: rectH },
        { width: rectW, height: rectH },
      );
      this.device.queue.submit([encoder.finish()]);
      const [, extView] = await Promise.all([
        readBuffer.mapAsync(1),
        extReadback ? extReadback.mapIds() : Promise.resolve(null),
      ]);
      if (this.destroyed || this.readbacks.deviceLost || (extReadback && !extView)) return new Set();
      const view = new Uint32Array(readBuffer.getMappedRange());
      return mergePickRectSamples(
        view, rowStride / 4, extView, extReadback ? extReadback.rowStride / 4 : 0, rectW, rectH,
        (sample) => resolvePickedExpressId(decodePickSample(sample), meshes),
      );
    } catch (err) {
      if (!this.readbacks.deviceLost && !isReadbackAbort(err)) throw err;
      return new Set();
    } finally {
      this.readbacks.release(readBuffer);
      extReadback?.cleanup();
    }
  }

  /** The id/depth targets while allocated, for render-target telemetry. */
  renderTargets(): (GPUTexture | null)[] {
    return this.pass.renderTargets();
  }

  /**
   * Destroy all GPU resources held by this picker.
   * After calling this method the picker is no longer usable.
   * Safe to call multiple times.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.readbacks.destroy();
    sectionExclusions(this.device).release();
    this.pass.destroy();
    this.lanePass?.destroy();
    this.lanePass = null;
  }
}
