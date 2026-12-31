/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collect shadow depth draws in submission order (#2670). Flat and quantized
 * batches may contain several entity ids. Instanced templates use visibility
 * flags per occurrence. Textured and individual meshes each carry one id.
 */
import { batchEntityIdAnchor } from './entity-color-table.js';
import type { BatchedMesh, Mesh } from './types.js';
import type { InstancedTemplateGPU, TexturedMesh } from './scene.js';
import { appendMeshShadowDraws, IDENTITY_MODEL_MATRIX, originModelMatrix, type ShadowVisibility } from './shadow-mesh-draws.js';
import type { ShadowOccluderDraw } from './shadow-pass.js';
import { isEntityVisible } from './entity-visibility.js';
import { batchEntities } from './batch-entities.js';

export { originModelMatrix, type ShadowVisibility };

/** The draw lists a `Scene` exposes, as the collector needs them. */
export interface ShadowOccluderSources {
  batches: readonly BatchedMesh[];
  instanced: readonly InstancedTemplateGPU[];
  textured: readonly TexturedMesh[];
  /**
   * Individual meshes (the `Renderer.addMesh()` / no-batch fallback path).
   * Optional — the batched viewer never populates it. Hydrated meshes (lazy
   * selection-highlight copies that duplicate batch geometry) are skipped so
   * they don't double-cast.
   */
  meshes?: readonly Mesh[];
}

/** Tuning for {@link collectShadowOccluders}. */
export interface ShadowOccluderOptions {
  /**
   * Material-alpha floor for casting: geometry whose base colour alpha is below
   * this does NOT cast a shadow, so light passes through it (#2670). This is
   * how glass windows let daylight through their opening — the wall mesh keeps
   * the void, the transparent glass filling it simply stops occluding — and it
   * also spares the virtual transparent volumes (IfcSpace, IfcOpeningElement)
   * from throwing solid shadows. Uses the MATERIAL alpha (`color[3]`), not the
   * X-ray/ghost view overrides, so ghosting the model does not delete its
   * shadows. Default {@link DEFAULT_MIN_CAST_ALPHA}.
   */
  minCastAlpha?: number;
}

/**
 * Below this material alpha a surface is treated as glass-like and stops
 * casting. Solid materials are 1.0; IFC glass / spaces / openings render well
 * under it, while a lightly tinted-but-solid material (>= 0.9) still casts.
 */
export const DEFAULT_MIN_CAST_ALPHA = 0.9;

/** Entries of `ids` visible under `vis` (all of them without a filter). */
function visibleCount(ids: readonly number[], vis: ShadowVisibility | undefined): number {
  if (!vis || (!vis.hiddenIds?.size && vis.isolatedIds == null)) return ids.length;
  let n = 0;
  for (const id of ids) if (isEntityVisible(id, vis.hiddenIds, vis.isolatedIds)) n++;
  return n;
}

/**
 * Collect every occluder draw for the shadow depth pass.
 *
 * A batch casts if it is GPU-resident, opaque enough (material alpha >=
 * `minCastAlpha` — transparent glass lets light through, see
 * {@link ShadowOccluderOptions.minCastAlpha}) and has at least one visible
 * element. A partly hidden batch casts whole and is marked
 * `visibilityFiltered`, so the shadow fragment drops its hidden entities
 * against the GPU visibility table, as the colour pass does (#10264 S2); the
 * renderer only passes such a batch when that table is ready. Instanced
 * templates carry a per-occurrence HIDDEN flag the depth shader discards on, so
 * a hidden/isolated occurrence stops casting. Textured meshes are filtered per
 * element like the main textured sub-pass.
 */
export function collectShadowOccluders(
  sources: ShadowOccluderSources,
  visibility?: ShadowVisibility,
  options?: ShadowOccluderOptions,
): ShadowOccluderDraw[] {
  const draws: ShadowOccluderDraw[] = [];
  const minCastAlpha = options?.minCastAlpha ?? DEFAULT_MIN_CAST_ALPHA;

  for (const batch of sources.batches) {
    if (batch.gpuResident === false) continue;
    if (!batch.vertexBuffer || !batch.indexBuffer || batch.indexCount <= 0) continue;
    if (batch.color[3] < minCastAlpha) continue; // transparent (glass) → light through
    const entities = batchEntities(batch); // with secondary lane ids, as the colour pass classifies (#10653)
    const visible = visibleCount(entities, visibility);
    if (visible === 0) continue;
    const anchor = batchEntityIdAnchor(batch), filtered = visible < entities.length;
    // A partly hidden batch with no lane anchor cannot be tested per fragment: left out, never cast whole (#10653).
    if (filtered && anchor === null) continue;
    const q = batch.quantized;
    draws.push({
      kind: q ? 'quantized' : 'flat',
      entityIdAnchor: anchor ?? 0xFFFFFFFF,
      ...(filtered ? { visibilityFiltered: true } : {}),
      vertexBuffer: batch.vertexBuffer,
      indexBuffer: batch.indexBuffer,
      ...(batch.indexFormat ? { indexFormat: batch.indexFormat } : {}),
      indexCount: batch.indexCount,
      model: IDENTITY_MODEL_MATRIX,
      origin: batch.origin,
      quantParams: q ? [q.min[0], q.min[1], q.min[2], q.step] : undefined,
    });
  }

  for (const it of sources.instanced) {
    if (!it.vertexBuffer || !it.indexBuffer || it.indexCount <= 0 || it.instanceCount <= 0) continue;
    draws.push({
      kind: 'instanced',
      vertexBuffer: it.vertexBuffer,
      indexBuffer: it.indexBuffer,
      indexCount: it.indexCount,
      instanceBuffer: it.instanceBuffer,
      instanceCount: it.instanceCount,
      canonicalAnchors: it.canonicalAnchors,
      rteDeltas: it.rteDeltas,
    });
  }

  appendMeshShadowDraws(draws, sources, visibility, minCastAlpha);

  return draws;
}
