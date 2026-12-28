/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Frame + memory statistics for the renderer (issue #1682 observability).
 *
 * `FrameStats` is a snapshot of the last completed `Renderer.render()`;
 * `sumResidentGpuBytes` walks the scene's GPU-resident collections and sums
 * actual `GPUBuffer.size` values (allocation-accurate: it reflects what was
 * requested from the device, including any internal padding the buffers were
 * created with). Textures are estimated from their dimensions at 4 B/texel.
 */

/** Statistics for one rendered frame (the main render pass only). */
export interface FrameStats {
  /**
   * Geometry draw calls issued by the last main render pass: colour batches,
   * partial/overlay sub-batches, instanced templates, textured meshes,
   * transparent + selected meshes. Excludes the sky pass, section-plane
   * overlays and the on-demand pick pass.
   */
  drawCalls: number;
  /** Colour batches that passed all per-frame gates and were drawn. */
  batchesDrawn: number;
  /** Colour batches rejected by the frustum test this frame. */
  batchesFrustumCulled: number;
  /** Colour batches rejected by contribution (projected-size) culling. */
  batchesContributionCulled: number;
  /**
   * Visible batches skipped because their GPU buffers were evicted under the
   * residency budget; a rebuild was requested and they draw again within a
   * frame or two (issue #1682 phase 3a).
   */
  batchesNotResident: number;
  /** Batches drawn at their simplified LOD1 index range this frame. */
  batchesAtLod1: number;
  /**
   * Batches kept at full detail (never LOD1 or an HLOD proxy) because they hold a selected or hovered
   * entity, whose highlight must tie with LOD0 (full-detail-batches.ts). A large selection raises it.
   */
  batchesFullDetail?: number;
  /** GPU-instanced templates drawn this frame (one draw call each). */
  instancedDrawn: number;
  /** Instanced templates rejected by the frustum test (union world AABB). */
  instancedFrustumCulled: number;
  /**
   * Instanced templates rejected by contribution culling: even the largest
   * single occurrence, projected at the union box's nearest view depth,
   * fell below the pixel threshold.
   */
  instancedContributionCulled: number;
  /** `performance.now()` timestamp taken at the end of the render call. */
  timestamp: number;
  /**
   * Main-thread milliseconds this frame spent preparing, encoding and
   * submitting, excluding the wait inside `getCurrentTexture()` (swap-chain
   * backpressure is GPU pacing, not encode cost). Input to the viewer's
   * interaction throttle.
   */
  cpuMs: number;
  /** Draw stream: nodes culled/drawn, draws and triangles it submitted, bundles (re)recorded. */
  stream?: import('./draw-stream.js').StreamFrameStats;
}

/** Minimal structural slice of a GPU buffer (real `GPUBuffer` satisfies it). */
interface SizedBuffer {
  size: number;
}

interface BatchLike {
  vertexBuffer: SizedBuffer;
  indexBuffer: SizedBuffer;
  uniformBuffer?: SizedBuffer;
  /** A colour batch's slice of the shared mesh uniform arena. */
  uniformSlot?: SizedBuffer;
  /** LOD1 second index range (issue #1682 phase 5), when built. */
  lod1IndexBuffer?: SizedBuffer;
  lod1VertexBuffer?: SizedBuffer;
}

interface TexturedLike extends BatchLike {
  texture: { width: number; height: number; depthOrArrayLayers: number };
}

interface InstancedLike {
  vertexBuffer: SizedBuffer;
  indexBuffer: SizedBuffer;
  instanceBuffer: SizedBuffer;
  /** Per-template camera-relative delta stream (#6393). */
  rteDeltas?: { buffer: SizedBuffer };
}

/** Byte totals per GPU-resident collection. All values in bytes. */
export interface ResidentGpuBytes {
  /** Colour batches (incl. streaming fragments) + cached partial sub-batches. */
  batches: number;
  /** Individually hydrated meshes (selection/picking/fallback paths). */
  meshes: number;
  /** Textured meshes, including an estimated 4 B/texel per distinct texture. */
  textured: number;
  /** Instanced templates: template geometry + per-occurrence instance and RTE-delta buffers. */
  instanced: number;
  total: number;
}

/** GPU bytes one batch, mesh or textured mesh holds (vertex, index, uniform, LOD1). */
export const residentBatchBytes = (b: BatchLike): number =>
  b.vertexBuffer.size + b.indexBuffer.size + (b.uniformBuffer?.size ?? 0) + (b.uniformSlot?.size ?? 0) + (b.lod1IndexBuffer?.size ?? 0) + (b.lod1VertexBuffer?.size ?? 0);

/**
 * Sum the GPU bytes held by the scene's mesh collections.
 *
 * Not covered (owned outside the scene's mesh tables): point-cloud buffers,
 * pick/post-process render targets, and the depth/MSAA attachments.
 */
export function sumResidentGpuBytes(input: {
  batches: Iterable<BatchLike>;
  partialBatches: Iterable<BatchLike>;
  meshes: Iterable<BatchLike>;
  textured: Iterable<TexturedLike>;
  instanced: Iterable<InstancedLike>;
}): ResidentGpuBytes {
  let batches = 0;
  for (const b of input.batches) batches += residentBatchBytes(b);
  for (const b of input.partialBatches) batches += residentBatchBytes(b);

  let meshes = 0;
  for (const m of input.meshes) meshes += residentBatchBytes(m);

  let textured = 0;
  const countedTextures = new Set<TexturedLike['texture']>();
  for (const t of input.textured) {
    textured += residentBatchBytes(t);
    if (countedTextures.has(t.texture)) continue;
    countedTextures.add(t.texture);
    textured += t.texture.width * t.texture.height * t.texture.depthOrArrayLayers * 4;
  }

  let instanced = 0;
  const counted = new Set<object>(); // GPU-driven instancing: a draw group's base mesh and the pool's stand-in are shared, counted once
  for (const t of input.instanced) {
    for (const b of [t.vertexBuffer, t.indexBuffer, t.instanceBuffer, t.rteDeltas?.buffer]) if (b && !counted.has(b)) { counted.add(b); instanced += b.size; }
  }

  return { batches, meshes, textured, instanced, total: batches + meshes + textured + instanced };
}
