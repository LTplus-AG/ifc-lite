/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU pick-pass pipeline setup, lazy target/slot allocation, and pass encoding.
 */

import { FrustumUtils } from '@ifc-lite/spatial';
import { bindSectionExclusions, sectionExclusions, withSectionExclusions } from './section-exclusions.js';
import type { WebGPUDevice } from './device.js';
import type { Mesh, PickClipState } from './types.js';
import type { InstancedTemplateGPU } from './scene.js';
import type { PointPicker, PointPickNode } from './point-picker.js';
import { pointCloudSupport } from './point-cloud-support.js';
import type { RelativeToEyeSnapshot } from './relative-to-eye.js';
import { stageFlatPickSlot, writeInstancedPickUniforms, writePickUniforms } from './picker-rte-uniforms.js';
import { drawInstanceRuns, uploadInstancedRteDeltas } from './instanced-rte.js';
import { INSTANCED_RTE_DELTA_SLOT, INSTANCED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { EXTRA_CLIP_BYTES, EXTRA_CLIP_FLOATS, packExtraClip } from './extra-clip-planes.js';
import { flatPickShaderWgsl, instancedPickShaderWgsl } from './picker-shaders.js';
import { POOL_VIEW_PICK, type GpuInstancePool } from './gpu-instance-pool.js';
import type { LanePickInput, LanePickPass } from './lane-pick-pass.js';
import type { ExternalPickRectPrePass, ExternalPickRectReadback } from './external-tile-layer.js';

/** Point-pick sizing parameters forwarded to the GPU pipeline. */
export interface PointPickSizing {
  sizeMode: 0 | 1 | 2; // matches PointCloudRenderer's SIZE_MODE_INDEX
  worldRadius: number;
  pointSizePx: number;
  /** Extra pixels added to the splat radius for click tolerance. Default 2. */
  clickTolerancePx?: number;
}

interface PickPassTargets {
  readonly color: GPUTexture;
  readonly depth: GPUTexture;
}

export interface PickPassInput {
  readonly width: number;
  readonly height: number;
  readonly meshes: Mesh[];
  readonly viewProj: Float32Array;
  readonly pointNodes?: ReadonlyArray<PointPickNode>;
  readonly pointSizing?: PointPickSizing;
  readonly instancedTemplates?: readonly InstancedTemplateGPU[];
  readonly clip?: PickClipState | null;
  readonly pointRteSnapshot?: RelativeToEyeSnapshot;
  readonly lanes?: LanePickInput;
  readonly lanePass: LanePickPass | null;
  readonly instancePoolProvider: (() => GpuInstancePool | null) | null;
  readonly readRegion?: { x: number; y: number; width: number; height: number };
  readonly externalPrePass?: ExternalPickRectPrePass;
  /** Write only the ids too wide for their sample, whole (`pick-sample.ts`). */
  readonly wholeIds?: boolean;
}

export interface PickPassResult {
  readonly encoder: GPUCommandEncoder;
  readonly targets: PickPassTargets;
  readonly extReadback: ExternalPickRectReadback | null;
}

/** Smallest per-mesh slot allocation (64 KB of uniforms), so small models never regrow. */
const MIN_PICK_MESH_SLOTS = 256;
const PICK_SLOT_BYTES = 256;
const PICK_SLOT_FLOATS = 64;

interface PickMeshSlots { uniform: GPUBuffer; expressIds: GPUBuffer; bindGroup: GPUBindGroup; staging: Float32Array<ArrayBuffer>; expressIdStaging: Uint32Array<ArrayBuffer>; capacity: number }

export class PickerPass {
  /** Extra cutting planes (#7545), shared across flat/lane/instanced pick pipelines; rewritten per pass. */
  readonly extraClipBuffer: GPUBuffer;
  private readonly webgpuDevice: WebGPUDevice;
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private instancedPickPipeline: GPURenderPipeline | null = null;  // GPU-instancing: pick pass for instanced occurrences; null if the backend rejected it
  private instancedPickBindGroup: GPUBindGroup | null = null;
  private instancedPickReady = false;
  private instancedPickDone = false;
  private readonly instancedPickValidation: Promise<void>;
  private readonly instancedUniformBuffer: GPUBuffer;
  private readonly extraClipScratch = new Float32Array(EXTRA_CLIP_FLOATS);
  /**
   * The id/depth targets and the per-mesh slots are allocated on the first GPU
   * pick and sized to it, not at init: a session that never GPU-picks holds
   * none of the canvas-sized pair, and the slot buffers grow with the meshes
   * actually drawn instead of reserving 100K 256-byte slots up front.
   */
  private targets: { color: GPUTexture; depth: GPUTexture } | null = null;
  private meshSlots: PickMeshSlots | null = null;
  private pointPicker: PointPicker | null = null;
  private destroyed = false;
  // Flat meshes each bind a dynamic 256-byte slot: RTE view projection +
  // model linear transform + clip state + split drawable origin.
  private readonly uniformScratch = new Float32Array(64);
  private readonly frame = this.uniformScratch.subarray(0, 48);
  private readonly clipFlags = new Uint32Array(this.uniformScratch.buffer, 44 * 4, 4);
  private readonly dynamicOffset = new Uint32Array(1);
  private readonly originScratch: [number, number, number] = [0, 0, 0];
  private readonly instancedUniformScratch = new Float32Array(40);
  private readonly instancedClipFlags = new Uint32Array(this.instancedUniformScratch.buffer, 112, 4);

  constructor(device: WebGPUDevice) {
    this.webgpuDevice = device;
    this.device = device.getDevice();
    this.extraClipBuffer = this.device.createBuffer({ size: EXTRA_CLIP_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.instancedUniformBuffer = this.device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    // Create picker shader that uses storage buffer for per-object expressId
    const shaderModule = this.device.createShaderModule({ code: flatPickShaderWgsl });
    this.pipeline = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: withSectionExclusions(this.device, [this.device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 224 } },
          { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: EXTRA_CLIP_BYTES } },
        ],
      })]) }),
      vertex: {
        module: shaderModule,
        entryPoint: 'vs_main',
        buffers: [{
          arrayStride: 28,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
          ],
        }],
      },
      fragment: { module: shaderModule, entryPoint: 'fs_main', targets: [{ format: 'r32uint' }] },
      // Must match the visual pipelines' cullMode: 'none' — IFC winding
      // order varies, so back-face culling can cull an object's entire
      // camera-facing surface and let whatever is behind it win the pick.
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },  // Reverse-Z: greater instead of less
    });

    // ── Instanced pick pipeline ──
    // Draws scene.getInstancedTemplates() into the same pick targets, writing the
    // express id with bit 30 set. NON-FATAL: a degraded backend (CI SwiftShader)
    // rejecting it must not abort the Picker, and with it renderer init. Its
    // validation must also settle before lane picks may rely on it.
    this.device.pushErrorScope('internal');
    this.device.pushErrorScope('validation');
    try {
      const instancedPickModule = this.device.createShaderModule({ code: instancedPickShaderWgsl });
      this.instancedPickPipeline = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: withSectionExclusions(this.device, [this.device.createBindGroupLayout({ entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        ] })]) }),
        // The shared instanced layout (#6393): position, matrix, entity id, flags and slot-2 camera-relative deltas.
        vertex: { module: instancedPickModule, entryPoint: 'vs_main', buffers: INSTANCED_VERTEX_BUFFERS },
        fragment: { module: instancedPickModule, entryPoint: 'fs_main', targets: [{ format: 'r32uint' }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      });
      this.instancedPickBindGroup = this.device.createBindGroup({
        layout: this.instancedPickPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.instancedUniformBuffer } },
          { binding: 1, resource: { buffer: this.extraClipBuffer } },
        ],
      });
    } catch (err) {
      console.warn('[Picker] instanced pick pipeline unavailable; instanced occurrences fall back to other pick paths:', err);
      this.instancedPickPipeline = null;
      this.instancedPickBindGroup = null;
    }
    this.instancedPickValidation = Promise.all([this.device.popErrorScope(), this.device.popErrorScope()]).then(errors => {
      const error = errors.find(value => value !== null);
      if (error) {
        console.warn('[Picker] instanced pick pipeline rejected:', error.message);
        this.instancedPickPipeline = null;
        this.instancedPickBindGroup = null;
      } else this.instancedPickReady = !this.destroyed && this.instancedPickPipeline !== null;
    }, (error: unknown) => {
      console.warn('[Picker] instanced pick pipeline validation failed:', error);
      this.instancedPickPipeline = null;
      this.instancedPickBindGroup = null;
    }).finally(() => { this.instancedPickDone = true; });
  }

  get instancedReady(): boolean {
    return this.instancedPickReady;
  }

  whenInstancedReady(): Promise<void> | null {
    return this.instancedPickDone ? null : this.instancedPickValidation;
  }

  updateUniforms(viewProj: Float32Array, clip?: PickClipState | null): void {
    writePickUniforms(this.device, this.ensureMeshSlots(1).uniform, this.uniformScratch, this.clipFlags, viewProj, clip);
  }

  /**
   * Render the picker pass into the lazily allocated id + depth targets and
   * return the still-open command encoder so the caller can append a
   * `copyTextureToBuffer` for either a single texel (`pick`) or a
   * whole rect (`pickRect`) before submitting.
   */
  encode(input: PickPassInput): PickPassResult {
    const {
      width, height, meshes, viewProj, pointNodes, pointSizing, instancedTemplates,
      clip, pointRteSnapshot, lanes, lanePass, instancePoolProvider, readRegion, externalPrePass, wholeIds,
    } = input;

    // Batches are drawn whole, so they need the pass and the RTE frame they project in.
    if (lanes && lanes.draws.length > 0 && (!lanePass || !pointRteSnapshot)) {
      throw new Error('Batch pick requested without its pipelines or an RTE snapshot; check canPickLanes first.');
    }
    const targets = this.ensureTargets(width, height);
    // WebGPU texture views can't be reused after submit, so build fresh ones.
    const colorView = targets.color.createView();
    const depthView = targets.depth.createView();

    const encoder = this.device.createCommandEncoder();
    const extReadback = externalPrePass?.encode(encoder, depthView, width, height, readRegion ?? { x: 0, y: 0, width, height }) ?? null;
    // Pool path: compact against the PICK camera (frustum only, no contribution
    // cull, so a tiny occurrence stays pickable) in this encoder, before the pass.
    const instancePool = instancedTemplates && instancedTemplates.length > 0 && pointRteSnapshot ? instancePoolProvider?.() ?? null : null;
    if (instancePool && pointRteSnapshot) {
      instancePool.flush();
      instancePool.cull(encoder, {
        eye: pointRteSnapshot.getCameraWorld(), thresholdPx: 0,
        planes: FrustumUtils.fromViewProjMatrix(pointRteSnapshot.getViewProjection().m).planes,
      }, undefined, POOL_VIEW_PICK);
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: colorView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: 'store' }],
      depthStencilAttachment: {
        view: depthView,
        ...(extReadback ? { depthLoadOp: 'load' as const } : { depthClearValue: 0.0, depthLoadOp: 'clear' as const }),
        depthStoreOp: 'store',
      },
    });
    // Only the read texels are shaded: whole batches are drawn, the readback
    // touches one texel (or the marquee), and the clear still covers the target.
    if (readRegion) pass.setScissorRect(readRegion.x, readRegion.y, readRegion.width, readRegion.height);

    this.drawFlatMeshes(pass, meshes, viewProj, clip, pointRteSnapshot);
    if (lanes && pointRteSnapshot) lanePass?.encode(pass, lanes, pointRteSnapshot, clip, wholeIds);
    this.drawInstanced(pass, instancePool, instancedTemplates, pointRteSnapshot, clip, wholeIds);

    // Point nodes only exist where point-cloud support is installed (the root
    // entry), which is also what provides the point picker.
    if (pointNodes && pointNodes.length > 0) this.pointPicker ??= pointCloudSupport()?.createPointPicker(this.webgpuDevice) ?? null;
    if (pointNodes && pointNodes.length > 0 && this.pointPicker) {
      const sz = pointSizing ?? { sizeMode: 0, worldRadius: 0.02, pointSizePx: 4 };
      // Point clouds share both RTE section and crop discards with their colour pass.
      this.pointPicker.drawIntoPass(pass, pointNodes, viewProj, { width, height }, {
        sizeMode: sz.sizeMode, worldRadius: sz.worldRadius, pointSizePx: sz.pointSizePx,
        clickTolerancePx: sz.clickTolerancePx ?? 2,
      }, clip?.sectionPlane ?? null, pointRteSnapshot, clip?.clipBox ?? null, clip?.extraPlanes ?? null, wholeIds);
    }
    pass.end();
    return { encoder, targets, extReadback };
  }

  /** The id/depth targets while allocated, for render-target telemetry. */
  renderTargets(): (GPUTexture | null)[] {
    return [this.targets?.color ?? null, this.targets?.depth ?? null];
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.targets?.color.destroy();
    this.targets?.depth.destroy();
    this.targets = null;
    this.meshSlots?.uniform.destroy();
    this.meshSlots?.expressIds.destroy();
    this.meshSlots = null;
    this.instancedUniformBuffer.destroy();
    this.extraClipBuffer.destroy();
    this.pointPicker?.destroy();
    this.pointPicker = null;
  }

  private drawFlatMeshes(
    pass: GPURenderPassEncoder,
    meshes: Mesh[],
    viewProj: Float32Array,
    clip: PickClipState | null | undefined,
    pointRteSnapshot?: RelativeToEyeSnapshot,
  ): void {
    // One block for every draw of this pass: the cutting planes beyond the first,
    // in the frame the pass rasterises (eye-relative when an RTE snapshot drives it).
    packExtraClip(clip?.extraPlanes, pointRteSnapshot?.getCameraWorld() ?? null, this.extraClipScratch, 0);
    this.device.queue.writeBuffer(this.extraClipBuffer, 0, this.extraClipScratch);
    sectionExclusions(this.device).update(clip?.sectionExcludedIds);
    if (meshes.length === 0) return;

    const slots = this.ensureMeshSlots(meshes.length);
    const { staging, expressIdStaging } = slots;
    for (let i = 0; i < meshes.length; i++) expressIdStaging[i] = meshes[i] ? i + 1 : 0; // +1 so 0 means no hit
    this.device.queue.writeBuffer(slots.expressIds, 0, expressIdStaging.buffer, 0, meshes.length * 4);

    let drawn = 0;
    let first = 0;
    let end = 0;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh) continue;
      const offset = i * PICK_SLOT_BYTES;
      if (!stageFlatPickSlot(staging, i * PICK_SLOT_FLOATS, this.frame, this.clipFlags, this.originScratch, mesh, viewProj, clip, pointRteSnapshot, drawn > 0)) continue;
      if (drawn === 0) {
        first = offset;
        pass.setPipeline(this.pipeline);
        bindSectionExclusions(pass, this.device, 1);
      }
      end = offset + PICK_SLOT_BYTES;
      this.dynamicOffset[0] = offset;
      pass.setBindGroup(0, slots.bindGroup, this.dynamicOffset, 0, 1);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indexCount, 1, 0, 0, i);
      drawn++;
    }
    if (drawn) this.device.queue.writeBuffer(slots.uniform, first, staging.buffer, first, end - first);
  }

  private drawInstanced(
    pass: GPURenderPassEncoder,
    instancePool: GpuInstancePool | null,
    instancedTemplates: readonly InstancedTemplateGPU[] | undefined,
    pointRteSnapshot: RelativeToEyeSnapshot | undefined,
    clip?: PickClipState | null,
    wholeIds?: boolean,
  ): void {
    // GPU-instanced occurrences — drawn into the SAME r32uint + depth target so
    // occlusion is shared with flat meshes/points (sample: `pick-sample.ts`).
    if (instancePool && this.instancedPickPipeline && this.instancedPickBindGroup && pointRteSnapshot) {
      this.bindInstancedPipeline(pass, pointRteSnapshot, clip, wholeIds);
      instancePool.draw(pass);
    }
    const directTemplates = instancePool ? instancedTemplates?.filter((template) => template.poolGroup === undefined) : instancedTemplates;
    if (directTemplates && directTemplates.length > 0 && this.instancedPickPipeline && this.instancedPickBindGroup && pointRteSnapshot) {
      const instanceRuns = uploadInstancedRteDeltas(this.device, directTemplates, pointRteSnapshot.getCameraWorld());
      this.bindInstancedPipeline(pass, pointRteSnapshot, clip, wholeIds);
      for (const [i, it] of directTemplates.entries()) {
        pass.setVertexBuffer(0, it.vertexBuffer);
        pass.setVertexBuffer(1, it.instanceBuffer);
        pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, it.rteDeltas.buffer);
        pass.setIndexBuffer(it.indexBuffer, 'uint32');
        drawInstanceRuns(pass, it.indexCount, instanceRuns[i]!);
      }
    }
  }

  private bindInstancedPipeline(pass: GPURenderPassEncoder, pointRteSnapshot: RelativeToEyeSnapshot, clip?: PickClipState | null, wholeIds?: boolean): void {
    writeInstancedPickUniforms(this.device, this.instancedUniformBuffer, this.instancedUniformScratch, this.instancedClipFlags, pointRteSnapshot, clip, wholeIds);
    pass.setPipeline(this.instancedPickPipeline!);
    bindSectionExclusions(pass, this.device, 1);
    pass.setBindGroup(0, this.instancedPickBindGroup!);
  }

  /** The id/depth pair at the pick's size, (re)allocated on first use or resize. */
  private ensureTargets(width: number, height: number): { color: GPUTexture; depth: GPUTexture } {
    const current = this.targets;
    if (current && current.color.width === width && current.color.height === height) return current;
    current?.color.destroy();
    current?.depth.destroy();
    this.targets = {
      color: this.device.createTexture({ label: 'pick-id', size: { width, height }, format: 'r32uint', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }),
      depth: this.device.createTexture({ label: 'pick-depth', size: { width, height }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }),
    };
    return this.targets;
  }

  /**
   * One dynamically-offset 256-byte uniform slot and one expressId lane per
   * flat mesh, so the encoder binds each draw's immutable payload after every
   * queue write. Grown with 50% headroom when a pick draws more meshes.
   */
  private ensureMeshSlots(count: number): PickMeshSlots {
    const current = this.meshSlots;
    if (current && count <= current.capacity) return current;
    current?.uniform.destroy();
    current?.expressIds.destroy();
    const capacity = Math.max(MIN_PICK_MESH_SLOTS, Math.ceil(count * 1.5));
    const uniform = this.device.createBuffer({ label: 'pick-mesh-uniforms', size: capacity * PICK_SLOT_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const expressIds = this.device.createBuffer({ label: 'pick-mesh-ids', size: capacity * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const staging = new Float32Array(capacity * PICK_SLOT_FLOATS);
    const expressIdStaging = new Uint32Array(capacity);
    const bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform, size: 224 } },
        { binding: 1, resource: { buffer: expressIds } },
        { binding: 2, resource: { buffer: this.extraClipBuffer } },
      ],
    });
    this.meshSlots = { uniform, expressIds, bindGroup, staging, expressIdStaging, capacity };
    return this.meshSlots;
  }
}
