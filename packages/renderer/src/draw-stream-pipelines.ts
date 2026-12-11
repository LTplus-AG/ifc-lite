/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Bind group layout, pipeline layout and the lazily built render pipelines of the draw stream. */
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import type { RenderPipeline } from './pipeline.js';
import { BASE_OPAQUE_MODE, type OpaqueDrawMode } from './opaque-draw-variants.js';
import { MESH_VERTEX_BUFFERS, QUANTIZED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { withSectionExclusions } from './section-exclusions.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import { opaqueFastShaderSource } from './shaders/main-opaque-fast.wgsl.js';
import { streamShaderSource } from './shaders/main-stream.wgsl.js';

/** Which vertex layouts (`f32` vs quantized) the current batch set actually draws. */
export interface StreamVertexLayouts {
  f32: boolean;
  quantized: boolean;
}

const ALL_LAYOUTS: StreamVertexLayouts = { f32: true, quantized: true };

/** Indexed by quantized * 4 + discardFree * 2 + objectId. */
const slotOf = (quantized: boolean, mode: OpaqueDrawMode): number => (quantized ? 4 : 0) + (mode.discardFree ? 2 : 0) + (mode.objectId ? 1 : 0);

export class StreamPipelines {
  /** group(0): frame uniform, per-member records, per-member origin deltas. */
  readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly layout: GPUPipelineLayout;
  /** Indexed by `slotOf`. */
  private pipelines: (GPURenderPipeline | undefined)[] = [];
  /** Slots whose async build (`ready`) is running or failed; replaced by `clear`. */
  private building = new Map<number, 'building' | 'failed'>();
  private modules: { full: GPUShaderModule; fast: GPUShaderModule; fullSource: string; fastSource: string } | null = null;
  private onBuilt: () => void;

  /** `built` runs when an async build lands, so a resting viewer renders the frame whose prewarm uses it. */
  constructor(private readonly device: GPUDevice, private readonly pipeline: RenderPipeline, built: () => void = () => {}) {
    this.onBuilt = built;
    const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.bindGroupLayout = device.createBindGroupLayout({ label: 'draw-stream-bgl', entries: [
      { binding: 0, visibility, buffer: { type: 'uniform' } },
      { binding: 1, visibility, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility, buffer: { type: 'read-only-storage' } },
    ] });
    this.layout = device.createPipelineLayout({ label: 'draw-stream-layout',
      bindGroupLayouts: withSectionExclusions(device, [this.bindGroupLayout, pipeline.getStreamBase().environmentLayout]) });
  }

  setOnBuilt(built: () => void): void { this.onBuilt = built; }

  /** True while at least one async pipeline compile is already in flight. */
  hasPendingBuild(): boolean {
    for (const state of this.building.values()) if (state === 'building') return true;
    return false;
  }

  /** The stream pipeline for a vertex layout and opaque draw mode, built on first use (synchronously: a live draw needs it now). */
  get(quantized: boolean, mode: OpaqueDrawMode): GPURenderPipeline {
    const slot = slotOf(quantized, mode);
    let p = this.pipelines[slot];
    if (p) return p;
    const { descriptor, source } = this.describe(slot, quantized, mode);
    p = this.pipeline.visibility.create(descriptor, source);
    this.pipelines[slot] = p;
    return p;
  }

  /**
   * Whether both layouts' pipelines for `mode` are built (true), still building (false; starts the async build of any
   * not yet requested) or one failed to build (null: prewarm leaves the mode to the live draw, which builds it in `get`).
   * Prewarm records bundles for a mode no frame draws yet, and a synchronous build there blocks the GPU process on
   * the shader compile (#11481 follow-up; Holter orbit on the PC: two pipelines, 113 ms of DXC, a 120 ms frame).
   */
  ready(mode: OpaqueDrawMode, layouts: StreamVertexLayouts = ALL_LAYOUTS): boolean | null {
    let pending = false, failed = false;
    for (let q = 0; q < 2; q++) {
      const quantized = q === 1;
      if (quantized ? !layouts.quantized : !layouts.f32) continue;
      const slot = slotOf(quantized, mode);
      if (this.pipelines[slot]) continue;
      const state = this.building.get(slot);
      if (state === 'failed') { failed = true; continue; }
      pending = true;
      if (state) continue;
      const building = this.building; building.set(slot, 'building');
      const { descriptor, source } = this.describe(slot, quantized, mode);
      this.pipeline.visibility.createAsync(descriptor, source).then(
        (p) => { if (building === this.building) { building.delete(slot); this.pipelines[slot] ??= p; this.onBuilt(); } }, // a build from before `clear` is dropped
        (err) => { if (building !== this.building) return; building.set(slot, 'failed'); console.warn(`[DrawStream] ${descriptor.label} failed to build asynchronously:`, err); this.onBuilt(); });
    }
    return pending ? false : failed ? null : true;
  }

  /**
   * The mode this frame's stream can draw with, never compiling on the frame: `mode` once both its pipelines are built
   * (requesting their async build otherwise), else a built mode that paints the same pixels (the discarding shader
   * where nothing clips, object-id writes the edge pass ignores), else null: the stream sits the frame out and the
   * per-batch loop draws it. Engaging the stream, or the edge pass switching on or off as a gesture starts, used to
   * build the new mode synchronously: one DXC compile of ~100 ms inside the next submit (orbit start on the PC RTX).
   * A mode whose async build failed resolves to itself, and `get` builds it synchronously as before. A resting
   * discard-free mode also starts its object-id twin off the frame, so the edge pass switching finds it built.
   */
  resolve(mode: OpaqueDrawMode, layouts: StreamVertexLayouts = ALL_LAYOUTS): OpaqueDrawMode | null {
    const ready = this.ready(mode, layouts);
    if (ready === true && mode.discardFree) this.ready({ ...mode, objectId: !mode.objectId }, layouts);
    if (ready !== false) return mode;
    const fallbacks: OpaqueDrawMode[] = [{ ...mode, objectId: true }, { ...mode, discardFree: false }, BASE_OPAQUE_MODE];
    return fallbacks.find((m) => this.has(m, layouts)) ?? null;
  }

  /** Whether required layouts' pipelines for `mode` exist (starts nothing). */
  private has(mode: OpaqueDrawMode, layouts: StreamVertexLayouts = ALL_LAYOUTS): boolean {
    return (!layouts.f32 || this.pipelines[slotOf(false, mode)] !== undefined)
      && (!layouts.quantized || this.pipelines[slotOf(true, mode)] !== undefined);
  }

  private describe(slot: number, quantized: boolean, mode: OpaqueDrawMode): { descriptor: GPURenderPipelineDescriptor; source: string } {
    if (!this.modules) {
      const { colorFormat } = this.pipeline.getStreamBase();
      const fullSource = streamShaderSource(rasterSceneShader(mainShaderSource, colorFormat));
      const fastSource = streamShaderSource(rasterSceneShader(opaqueFastShaderSource, colorFormat));
      this.modules = { fullSource, fastSource,
        full: this.device.createShaderModule({ label: 'draw-stream', code: fullSource }),
        fast: this.device.createShaderModule({ label: 'draw-stream-fast', code: fastSource }) };
    }
    const base = this.pipeline.getStreamBase().descriptor;
    const frag = base.fragment!;
    const module = mode.discardFree ? this.modules.fast : this.modules.full;
    const targets = [...frag.targets].map((t, i) => (i === 1 && t && !mode.objectId ? { ...t, writeMask: 0 } : t));
    const descriptor: GPURenderPipelineDescriptor = { ...base, label: `draw-stream-${slot}`, layout: this.layout,
      vertex: { module, entryPoint: quantized ? 'vs_stream_quantized' : 'vs_stream', buffers: quantized ? QUANTIZED_VERTEX_BUFFERS : MESH_VERTEX_BUFFERS },
      fragment: { ...frag, module, targets } };
    return { descriptor, source: mode.discardFree ? this.modules.fastSource : this.modules.fullSource };
  }

  clear(): void { this.pipelines = []; this.building = new Map(); }
}
