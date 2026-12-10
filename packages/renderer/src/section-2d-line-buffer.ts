/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One world-space line-list vertex buffer.
 *
 * `Section2DOverlayRenderer` uses this buffer for its standalone world-space
 * line channels. Each channel owns its vertex buffers and vertex counts, while
 * the renderer decides which pipeline and colour to use for a draw.
 *
 * Shared resources (the line pipeline, bind-group layout, main bind group and
 * main uniform buffer) stay owned by `Section2DOverlayRenderer` and are handed
 * in per draw as {@link SectionLinePipelineResources}. When a channel still
 * needs more than {@link SECTION_2D_MAX_LINE_PARTITIONS} genuinely far-apart
 * partitions after spatial coalescing, this buffer lazily owns an overflow
 * uniform buffer + bind group for those extra draws and destroys it in
 * {@link WorldLineBuffer.clear} alongside the vertex buffers (#13050).
 */

import {
  SECTION_2D_UNIFORM_BYTES,
  SECTION_2D_UNIFORM_FLOATS,
  SECTION_2D_MAX_LINE_PARTITIONS,
  SECTION_2D_UNIFORM_SLOTS,
} from './shaders/section-2d-overlay.wgsl.js';
import {
  MAX_RTE_LOCAL_METRES,
  splitFloat64ForRte,
  tryPackRteDrawableDelta,
} from './relative-to-eye.js';
import {
  coalesceValidatedLineInputs,
  materializeLineBatch,
  type ValidatedLineInput,
} from './section-2d-line-coalesce.js';

/** Shared GPU resources a {@link WorldLineBuffer} borrows for the duration of a draw. */
export interface SectionLinePipelineResources {
  device: GPUDevice;
  pipeline: GPURenderPipeline;
  /** Group 0 bind-group layout, used lazily when >256 far-apart partitions overflow the shared uniform buffer. */
  bindGroupLayout?: GPUBindGroupLayout;
  bindGroup: GPUBindGroup;
  uniformBuffer: GPUBuffer;
  /** Byte stride between the uniform slots in `uniformBuffer`. */
  uniformStride: number;
  /**
   * Group 1 of a clipped line pipeline (#8767): the clip block, bound at the offset
   * packed for the frame each partition shades in (eye-relative for an RTE
   * partition, world for a legacy one). Absent for the unclipped pipeline.
   */
  clip?: { bindGroup: GPUBindGroup; worldOffset: number; eyeOffset: number };
}

/** Opt-in canonical overlay geometry. Legacy f32 world lines must not claim this precision. */
export interface AnchoredLineVertices {
  localVertices: Float32Array;
  /** Scene owner id per segment, for annotation picking. Zero is unowned. */
  ownerIds?: Uint32Array;
  origin: readonly [number, number, number];
}

/** Multiple independent RTE anchors for one logical overlay channel. */
export type PartitionedLineVertices = readonly AnchoredLineVertices[];
export type LineVertices = Float32Array | AnchoredLineVertices | PartitionedLineVertices;

export function lineVertexFloatCount(vertices: LineVertices): number {
  if (vertices instanceof Float32Array) return vertices.length;
  if ('localVertices' in vertices) return vertices.localVertices.length;
  return vertices.reduce((count, partition) => count + partition.localVertices.length, 0);
}

/** Minimum floats for one line segment: two 3-float vertices. */
const FLOATS_PER_SEGMENT = 6;
/** Default ceiling for one coalesced vertex buffer when `device.limits.maxBufferSize` is absent. */
const MAX_COALESCED_VERTEX_BYTES = 256 * 1024 * 1024;

interface OverflowUniformState {
  device: GPUDevice;
  bindGroupLayout: GPUBindGroupLayout;
  stride: number;
  capacity: number;
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
}

export class WorldLineBuffer {
  private partitions: Array<{ buffer: GPUBuffer; count: number; anchor: readonly [number, number, number] | null }> = [];
  private overflowUniform: OverflowUniformState | null = null;

  /**
   * @param uniformSlot Index of this family's record in the shared uniform
   *   buffer. Every family needs its own: the overlay draws are encoded
   *   into one pass and `queue.writeBuffer` lands before the pass runs, so a
   *   shared record means the last family's colour is the one all six get.
   *   See `SECTION_2D_UNIFORM_SLOT_INDEX`.
   */
  constructor(private readonly uniformSlot: number) {}

  /**
   * Replace the buffer's contents with a flat `[x,y,z, x,y,z, …]` line-list in
   * world space. Anything shorter than one full segment clears instead, which
   * is how every caller passes "no lines".
   *
   * Only **whole** segments are uploaded. Anchored inputs are validated against
   * the ±{@link MAX_RTE_LOCAL_METRES} precision envelope before any GPU buffer
   * is created, then spatially nearby anchors are coalesced into shared vertex
   * buffers so large multi-entity overlays do not explode into hundreds of
   * single-entity GPU buffers or hit the 256-slot shared uniform ceiling (#13050).
   */
  upload(device: GPUDevice, vertices: LineVertices): void {
    this.clear();
    const rawInputs = vertices instanceof Float32Array
      ? [{ localVertices: vertices, origin: null }]
      : Array.isArray(vertices) ? vertices : [vertices];

    const validated: ValidatedLineInput[] = [];
    for (const input of rawInputs) {
      const anchor = input.origin;
      const source = input.localVertices;
      if (anchor) {
        for (let axis = 0; axis < 3; axis++) splitFloat64ForRte(anchor[axis]);
        for (let index = 0; index < source.length; index++) {
          const coordinate = source[index];
          if (!Number.isFinite(coordinate) || Math.abs(coordinate) > MAX_RTE_LOCAL_METRES) {
            throw new RangeError(
              `RTE local line coordinate ${coordinate} exceeds the ±${MAX_RTE_LOCAL_METRES} m precision envelope; partition the line overlay into smaller anchored batches.`,
            );
          }
        }
      }
      const usableFloats = Math.floor(source.length / FLOATS_PER_SEGMENT) * FLOATS_PER_SEGMENT;
      if (usableFloats === 0) continue;
      const data = usableFloats === source.length ? source : source.subarray(0, usableFloats);
      validated.push({ data, anchor });
    }

    if (validated.length === 0) return;

    const deviceMax = device.limits?.maxBufferSize;
    const maxVertexBufferBytes = Number.isFinite(deviceMax) && deviceMax > 0
      ? Math.min(deviceMax, MAX_COALESCED_VERTEX_BYTES)
      : MAX_COALESCED_VERTEX_BYTES;
    const batches = validated.length === 1
      ? [{ anchor: validated[0].anchor, parts: [{ data: validated[0].data, origin: validated[0].anchor }], totalFloats: validated[0].data.length }]
      : coalesceValidatedLineInputs(validated, maxVertexBufferBytes);

    for (const batch of batches) {
      const data = materializeLineBatch(batch);
      let buffer: GPUBuffer | null = null;
      try {
        buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(buffer, 0, data);
        this.partitions.push({ buffer, count: batch.totalFloats / 3, anchor: batch.anchor });
      } catch (error) {
        buffer?.destroy();
        this.clear();
        throw error;
      }
    }
  }

  /** Destroy every vertex buffer and any overflow uniform buffer. Safe to call repeatedly. */
  clear(): void {
    for (const partition of this.partitions) partition.buffer.destroy();
    this.partitions = [];
    if (this.overflowUniform) {
      this.overflowUniform.buffer.destroy();
      this.overflowUniform = null;
    }
  }

  has(): boolean {
    return this.partitions.length > 0;
  }

  /** Vertex count, for tests and for the caller's own bookkeeping. */
  get vertexCount(): number {
    return this.partitions.reduce((count, partition) => count + partition.count, 0);
  }

  private ensureOverflowUniform(
    resources: SectionLinePipelineResources,
    neededSlots: number,
  ): OverflowUniformState | null {
    const layout = resources.bindGroupLayout;
    if (!layout) return null;
    const current = this.overflowUniform;
    if (
      current
      && current.device === resources.device
      && current.bindGroupLayout === layout
      && current.stride === resources.uniformStride
      && current.capacity >= neededSlots
    ) {
      return current;
    }
    if (current) {
      current.buffer.destroy();
      this.overflowUniform = null;
    }
    const capacity = Math.max(neededSlots, 1);
    const buffer = resources.device.createBuffer({
      size: resources.uniformStride * capacity,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    try {
      const bindGroup = resources.device.createBindGroup({
        layout,
        entries: [
          {
            binding: 0,
            resource: { buffer, offset: 0, size: SECTION_2D_UNIFORM_BYTES },
          },
        ],
      });
      this.overflowUniform = {
        device: resources.device,
        bindGroupLayout: layout,
        stride: resources.uniformStride,
        capacity,
        buffer,
        bindGroup,
      };
      return this.overflowUniform;
    } catch (error) {
      buffer.destroy();
      throw error;
    }
  }

  /**
   * Draw the buffer in `color`. `planeOffset` is left zeroed — these vertices
   * are already in world space, so unlike the section-cut outline they do not
   * ride the section plane.
   *
   * The first {@link SECTION_2D_MAX_LINE_PARTITIONS} drawn partitions write to
   * this family's reserved slots in the shared uniform buffer. Any additional
   * genuinely far-apart partitions draw through a lazily allocated overflow
   * uniform buffer sized once for the upload, so >256 partitions never alias
   * uniforms or throw `RangeError` (#13050).
   */
  draw(
    pass: GPURenderPassEncoder,
    resources: SectionLinePipelineResources,
    viewProj: Float32Array,
    color: readonly [number, number, number, number],
    rteViewProj?: Float32Array,
    camera?: readonly [number, number, number],
  ): void {
    let drawn = 0;
    let overflow: OverflowUniformState | null = null;
    for (let index = 0; index < this.partitions.length; index++) {
      const partition = this.partitions[index];
      const uniforms = new Float32Array(SECTION_2D_UNIFORM_FLOATS);
      uniforms.set(viewProj, SECTION_2D_UNIFORM_SLOTS.viewProj);
      const rte = !!(partition.anchor && rteViewProj && camera);
      if (rte) {
        uniforms.set(rteViewProj!, SECTION_2D_UNIFORM_SLOTS.rteViewProj);
        // Outside this camera's RTE envelope: not rasterisable this frame (#6128).
        if (!tryPackRteDrawableDelta(partition.anchor!, camera!, uniforms, SECTION_2D_UNIFORM_SLOTS.originDeltaHigh)) continue;
        uniforms[SECTION_2D_UNIFORM_SLOTS.originDeltaHigh + 3] = 1;
      }
      uniforms.set(color, SECTION_2D_UNIFORM_SLOTS.lineColor);

      let targetBuffer: GPUBuffer;
      let targetBindGroup: GPUBindGroup;
      let byteOffset: number;
      if (drawn < SECTION_2D_MAX_LINE_PARTITIONS) {
        targetBuffer = resources.uniformBuffer;
        targetBindGroup = resources.bindGroup;
        byteOffset = (this.uniformSlot + drawn) * resources.uniformStride;
      } else {
        if (!overflow) {
          overflow = this.ensureOverflowUniform(resources, this.partitions.length - SECTION_2D_MAX_LINE_PARTITIONS);
          if (!overflow) break;
        }
        targetBuffer = overflow.buffer;
        targetBindGroup = overflow.bindGroup;
        byteOffset = (drawn - SECTION_2D_MAX_LINE_PARTITIONS) * resources.uniformStride;
      }
      drawn++;

      resources.device.queue.writeBuffer(targetBuffer, byteOffset, uniforms);
      pass.setPipeline(resources.pipeline);
      pass.setBindGroup(0, targetBindGroup, [byteOffset]);
      const clip = resources.clip;
      if (clip) pass.setBindGroup(1, clip.bindGroup, [rte ? clip.eyeOffset : clip.worldOffset]);
      pass.setVertexBuffer(0, partition.buffer);
      pass.draw(partition.count);
    }
  }
}
