/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { invalidateInstancedRteDeltas, type InstancedRteDeltaStream } from './instanced-rte.js';
import { destroyTemplateBuffer } from './gpu-instance-groups.js';

export interface InstancedTemplateGPU {
  /** Owning model (federation index). Templates are identified by
   *  `(modelIndex, slot)`, so one model's templates can be freed without
   *  disturbing another's — see `removeInstancedTemplatesForModel`. Defaults to
   *  0, the single-model / primary case. */
  modelIndex: number;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  instanceBuffer: GPUBuffer;
  instanceCount: number;
  /** Canonical f64 Y-up drawable origins, xyz for each GPU record. */
  canonicalAnchors: Float64Array;
  /** Per-occurrence camera-relative deltas derived from `canonicalAnchors`,
   *  bound at vertex slot 2 (#6393). Invalidate whenever the anchors change. */
  rteDeltas: InstancedRteDeltaStream;
  /** Union of the occurrences' world AABBs (null when no occurrence has a
   *  finite box — such templates are never culled). Same tuple layout as
   *  BatchedMesh.bounds so the render loop's frustum test is shared. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  /** Largest single-occurrence bounding-sphere radius (world units). Upper
   *  bound for the contribution cull: no occurrence can project larger than
   *  this radius at the union box's nearest view depth. */
  maxOccRadius: number;
  /** Occurrences currently selected (highlight flag set). A template with a
   *  selected occurrence is exempt from contribution culling so the highlight
   *  can't vanish while the entity is the user's focus. */
  selectedCount: number;
  /** Lowest entity id among the occurrences: places the template in the draw order (#14934). */
  firstEntityId?: number;
  /** Draw group in the GPU-driven pool (`gpu-instance-pool.ts`); absent on the per-template path. */
  poolGroup?: number;
}

/** One occurrence's location in the instanced buffers, for per-instance selection
 *  + colour-override patching. originalColor restores after a lens/IDS overlay clears. */
export interface InstancedOccurrence {
  /** STABLE slot in `instancedTemplates` / `instancedTemplateCpu` — never
   *  reused after the slot is freed, so a stale reference resolves to a hole
   *  rather than to another model's template. */
  templateIndex: number;
  byteOffset: number;
  originalColor: [number, number, number, number];
  /** Originating `IfcRepresentationItem` id (#2985), absent when the shard
   *  carried none. CPU-side by design — see `InstancedRenderTemplate.itemIds`. */
  itemId?: number;
  appearanceStyleId?: number;
  /** The occurrence's finish bits in the flags lane (#5984,
   *  `INSTANCE_FINISH_FLAGS_MASK`), re-ORed by every selection/visibility write. */
  finishBits?: number;
  /** Occurrence id in the GPU-driven pool, -1 (or absent) on the per-template path. */
  poolIndex?: number;
}

/** Compact CPU-side copy of one instanced template, retained so CPU consumers
 *  (bounds / raycast / measure / section / export) can reach instanced geometry
 *  WITHOUT holding a full per-occurrence MeshData each — the occurrences share this
 *  one geometry and apply their own matrix (read from `instanceData` at the
 *  occurrence's byteOffset+0, column-major). These are references into the decoded
 *  shard, so retaining them costs the (already compact) shard size, not N copies. */
export interface InstancedTemplateCpu {
  /** Federation owner copied from the GPU template's model-scoped slot. */
  modelIndex: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Whether `indices` are in the order of the shape itself (`DecodedInstancedShard.ownOrder`). */
  ownOrder?: boolean;
  instanceData: ArrayBuffer; // packed INSTANCE_STRIDE_BYTES records (mat4 at +0)
  /** Canonical f64 occurrence anchors (xyz per record): the source of truth
   *  for bounds and the GPU delta stream. Shared with the GPU template. */
  canonicalAnchors: Float64Array;
  canonicalMatrixTranslations: Float32Array;
  localMin: [number, number, number];
  localMax: [number, number, number];
}

/** Free every GPU buffer one instanced template owns; `geometry: false` keeps a base mesh other pool group members still draw. */
export function destroyInstancedTemplateGpu(template: InstancedTemplateGPU, geometry = true): void {
  if (geometry) { template.vertexBuffer.destroy(); template.indexBuffer.destroy(); }
  destroyTemplateBuffer(template.instanceBuffer);
  invalidateInstancedRteDeltas(template.rteDeltas);
  destroyTemplateBuffer(template.rteDeltas.buffer);
}
