/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The GPU pick pass for colour batches and textured meshes (#10264 S1): draws
 * the scene's existing vertex buffers into the picker's id/depth targets and
 * reads the entity from each vertex's lane, instead of building one pick mesh
 * per visible piece from the CPU copy of the geometry.
 *
 * Owned by `Picker`, which encodes it into the same render pass as flat
 * meshes, instanced occurrences and point splats, so occlusion is shared.
 */

import type { RelativeToEyeSnapshot } from './relative-to-eye.js';
import type { PickClipState } from './pick-types.js';
import type { PickResult } from './pick-resolve.js';
import { bindSectionExclusions, sectionExclusions, withSectionExclusions } from './section-exclusions.js';
import { EXTRA_CLIP_BYTES } from './extra-clip-planes.js';
import { packFlatPickFrame } from './picker-rte-uniforms.js';
import { lanePickShaderWgsl } from './picker-shaders.js';
import { EntityVisibilityCache } from './entity-visibility-table.js';

/** Vertex layouts that carry the entity lane: 28-byte flat, 36-byte textured, 12-byte quantized. */
export type LanePickLayout = 'flat' | 'textured' | 'quantized';

/** One whole drawable whose per-vertex lane names its entities. */
export interface LanePickDraw {
  layout: LanePickLayout;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexFormat?: GPUIndexFormat;
  indexCount: number;
  /** World = origin + vertex position. */
  origin: readonly [number, number, number];
  /** Full id the lane's low 24 bits are resolved under (`batchEntityIdAnchor`). */
  anchor: number;
  quantized?: { readonly min: readonly [number, number, number]; readonly step: number };
}

/** What a pick asks the batch pass to draw, and how to finish an entity sample. */
export interface LanePickInput {
  draws: readonly LanePickDraw[];
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number> | null;
  /**
   * Completes a single-click hit whose sample named its entity directly (a
   * batch lane or an instanced occurrence): model and representation item.
   */
  refine?: (hit: PickResult) => PickResult;
}

const SLOT_BYTES = 256;
const MIN_SLOTS = 64;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

interface LaneSlots {
  buffer: GPUBuffer;
  staging: Float32Array<ArrayBuffer>;
  capacity: number;
}

export class LanePickPass {
  private readonly pipelines: Record<LanePickLayout, GPURenderPipeline>;
  private readonly layout: GPUBindGroupLayout;
  private readonly stride: number;
  private slots: LaneSlots | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private readonly visibilityCache = new EntityVisibilityCache();
  private readonly frame = new Float32Array(48);
  private readonly clipFlags = new Uint32Array(this.frame.buffer, 44 * 4, 4);
  private readonly dynamicOffset = new Uint32Array(1);

  /**
   * True once WebGPU confirmed every pipeline is valid. A rejected pipeline is
   * not an exception: `createRenderPipeline` returns an invalid object and
   * reports through an error scope, so until the scope settles cleanly the
   * pass stays off and large models keep the CPU raycast.
   */
  private validated = false;
  private validationDone = false;
  private readonly validationReady: Promise<void>;
  get ready(): boolean { return this.validated; }
  whenReady(): Promise<void> | null { return this.validationDone ? null : this.validationReady; }

  /** Throws when pipeline creation throws; `Picker` then leaves the pass off. */
  constructor(private readonly device: GPUDevice, private readonly extraClipBuffer: GPUBuffer) {
    const alignment = device.limits?.minUniformBufferOffsetAlignment || SLOT_BYTES;
    this.stride = Math.ceil(SLOT_BYTES / alignment) * alignment;
    device.pushErrorScope('internal');
    device.pushErrorScope('validation');
    const settle = () => Promise.all([device.popErrorScope(), device.popErrorScope()]);
    try {
      this.layout = device.createBindGroupLayout({
        label: 'lane-pick-bgl',
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SLOT_BYTES } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: EXTRA_CLIP_BYTES } },
        ],
      });
      const module = device.createShaderModule({ label: 'lane-pick', code: lanePickShaderWgsl });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: withSectionExclusions(device, [this.layout]) });
      const make = (entryPoint: string, buffer: GPUVertexBufferLayout): GPURenderPipeline => device.createRenderPipeline({
        label: `lane-pick-${entryPoint}`,
        layout: pipelineLayout,
        vertex: { module, entryPoint, buffers: [buffer] },
        fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'r32uint' }] },
        // cullMode and reverse-Z depth match the flat pick pipeline.
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      });
      const f32 = (arrayStride: number): GPUVertexBufferLayout => ({
        arrayStride,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'uint32' },
        ],
      });
      this.pipelines = {
        flat: make('vs_lane', f32(28)),
        textured: make('vs_lane', f32(36)),
        quantized: make('vs_lane_quantized', {
          arrayStride: 12,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'uint16x4' },
            { shaderLocation: 2, offset: 8, format: 'uint32' },
          ],
        }),
      };
    } catch (err) {
      // Keep the error scopes balanced; the caller logs and leaves the pass off.
      void settle().catch((scopeError: unknown) => console.warn('[LanePickPass] error scope cleanup failed:', scopeError));
      throw err;
    }
    this.validationReady = settle().then(([validation, internal]) => {
      const error = validation ?? internal;
      if (error) console.warn('[LanePickPass] batch pick pipelines rejected; large models keep the CPU raycast:', error.message);
      else this.validated = true;
      this.validationDone = true;
    }, (err: unknown) => {
      console.warn('[LanePickPass] could not confirm the batch pick pipelines; large models keep the CPU raycast:', err);
      this.validationDone = true;
    });
  }

  /**
   * Write this pick's hide/isolate image into the shared table. False when the
   * table cannot hold it yet: a larger table may be pending
   * (`visibilityPending`), so `Picker` awaits that before encoding.
   */
  writeVisibility(input: LanePickInput): boolean {
    return sectionExclusions(this.device).writeVisibility(this.visibilityCache.resolve(input.hiddenIds, input.isolatedIds));
  }

  /** Write shared storage before any bind group referencing it enters the pick pass. */
  prepareVisibility(input: LanePickInput): void {
    if (!this.writeVisibility(input)) throw new RangeError('Pick visibility ids exceed the GPU visibility table (storage limit or rejected allocation)');
  }

  /**
   * Encode every draw of `input` into `pass`. Returns the number drawn. A draw
   * outside the snapshot's camera-relative envelope is skipped, exactly as the
   * colour pass skips it, so the pick never sees what the frame cannot show.
   */
  encode(
    pass: GPURenderPassEncoder,
    input: LanePickInput,
    snapshot: RelativeToEyeSnapshot,
    clip: PickClipState | null | undefined,
  ): number {
    if (input.draws.length === 0) return 0;
    const slots = this.ensureSlots(input.draws.length);
    const bindGroup = this.ensureBindGroup(slots.buffer);
    const staging = slots.staging;
    let current: LanePickLayout | null = null;
    let drawn = 0;
    let first = 0;
    let end = 0;
    for (let i = 0; i < input.draws.length; i++) {
      const draw = input.draws[i]!;
      const offset = i * this.stride;
      const word = offset / 4;
      if (!snapshot.tryPackDrawableOrigin(draw.origin, staging, word + 48)) continue;
      if (drawn === 0) {
        first = offset;
        packFlatPickFrame(this.frame, this.clipFlags, IDENTITY, snapshot, clip);
      }
      this.clipFlags[1] = draw.anchor;
      // Same-type set preserves the anchor's raw u32 bits, including NaN payloads.
      staging.set(this.frame, word);
      if (draw.quantized) {
        staging.set(draw.quantized.min, word + 56);
        staging[word + 59] = draw.quantized.step;
      } else {
        staging.fill(0, word + 56, word + 60);
      }
      // Words 60–63 and any inter-slot padding stay zero from allocation.
      end = offset + SLOT_BYTES;
      if (draw.layout !== current) {
        current = draw.layout;
        pass.setPipeline(this.pipelines[current]);
        bindSectionExclusions(pass, this.device, 1);
      }
      this.dynamicOffset[0] = offset;
      pass.setBindGroup(0, bindGroup, this.dynamicOffset, 0, 1);
      pass.setVertexBuffer(0, draw.vertexBuffer);
      pass.setIndexBuffer(draw.indexBuffer, draw.indexFormat ?? 'uint32');
      pass.drawIndexed(draw.indexCount);
      drawn++;
    }
    // Encoding only records commands. The queue sees this write before submit.
    // Keep skipped slots in place so draw indices still name the original slots.
    if (drawn) this.device.queue.writeBuffer(slots.buffer, first, staging.buffer, first, end - first);
    return drawn;
  }

  private ensureSlots(count: number): LaneSlots {
    if (this.slots && count <= this.slots.capacity) return this.slots;
    // Dynamic offsets are u32. Don't let growth slack take a valid pick over the limit.
    const limit = Math.min(this.device.limits?.maxBufferSize ?? 2 ** 32, 2 ** 32);
    const maxSlots = Math.floor((limit - SLOT_BYTES) / this.stride) + 1;
    if (count > maxSlots) throw new RangeError('Lane pick uniforms exceed the GPU buffer limit');
    const capacity = Math.min(maxSlots, Math.max(MIN_SLOTS, Math.ceil(count * 1.5)));
    const size = (capacity - 1) * this.stride + SLOT_BYTES;
    const staging = new Float32Array(size / 4);
    const buffer = this.device.createBuffer({ label: 'lane-pick-uniforms', size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.slots?.buffer.destroy();
    this.slots = { buffer, staging, capacity };
    this.bindGroup = null;
    return this.slots;
  }

  private ensureBindGroup(slots: GPUBuffer): GPUBindGroup {
    this.bindGroup ??= this.device.createBindGroup({
      label: 'lane-pick-bind-group',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: slots, size: SLOT_BYTES } },
        { binding: 2, resource: { buffer: this.extraClipBuffer } },
      ],
    });
    return this.bindGroup;
  }

  destroy(): void {
    this.slots?.buffer.destroy();
    this.slots = null;
    this.bindGroup = null;
  }
}
