/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isEntityVisible } from './entity-visibility.js';
import type { ShadowOccluderDraw } from './shadow-types.js';
import type { TexturedMesh } from './textured-drawable.js';
import type { Mesh } from './types.js';

/** Hide/isolate state, matching `RenderOptions`. */
export interface ShadowVisibility {
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number>;
}

// Depth draws only need geometry and placement. Textures and material bindings
// belong to the colour pass.
type MeshFields = 'expressId' | 'vertexBuffer' | 'indexBuffer' | 'indexCount' | 'color';
interface ShadowMeshSources {
  textured: readonly Pick<TexturedMesh, MeshFields | 'origin'>[];
  meshes?: readonly Pick<Mesh, MeshFields | 'hydrated' | 'transform' | 'rteOrigin'>[];
}

/** Shared identity model matrix for origin-only shadow draws (`packShadowDrawUniforms` always reads `origin`). */
export const IDENTITY_MODEL_MATRIX = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

/**
 * Column-major model matrix for a per-batch/per-mesh local frame: identity
 * rotation with the origin in the translation column, matching how the main
 * pass reconstructs `world = origin + position` (the vertex buffers store
 * origin-relative positions). Reused into `out` when provided to avoid a
 * per-draw allocation on the hot path.
 */
export function originModelMatrix(
  origin: readonly [number, number, number] | undefined,
  out: Float32Array = new Float32Array(16),
): Float32Array {
  out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
  out[12] = origin ? origin[0] : 0;
  out[13] = origin ? origin[1] : 0;
  out[14] = origin ? origin[2] : 0;
  out[15] = 1;
  return out;
}

// These two paths each have one entity per draw. An empty isolate set hides
// every entity, and a hidden id stays hidden even when explicitly isolated.
export function appendMeshShadowDraws(
  draws: ShadowOccluderDraw[],
  sources: ShadowMeshSources,
  visibility: ShadowVisibility | undefined,
  minCastAlpha: number,
): void {
  for (const tm of sources.textured) {
    if (!tm.vertexBuffer || !tm.indexBuffer || tm.indexCount <= 0) continue;
    if (tm.color[3] < minCastAlpha) continue; // transparent → light through
    if (!isEntityVisible(tm.expressId, visibility?.hiddenIds, visibility?.isolatedIds)) continue;
    draws.push({
      kind: 'textured',
      entityIdAnchor: tm.expressId,
      vertexBuffer: tm.vertexBuffer,
      indexBuffer: tm.indexBuffer,
      indexCount: tm.indexCount,
      model: IDENTITY_MODEL_MATRIX,
      origin: tm.origin,
    });
  }

  // Individual meshes (Renderer.addMesh() / no-batch fallback). Same 28-byte
  // flat vertex layout as a batch, so kind 'flat'; the mesh's full transform is
  // the model matrix. Skip hydrated meshes (selection-highlight copies that
  // duplicate batch geometry — they would double-cast).
  if (!sources.meshes) return;
  for (const mesh of sources.meshes) {
    if (mesh.hydrated) continue;
    if (!mesh.vertexBuffer || !mesh.indexBuffer || mesh.indexCount <= 0) continue;
    if (mesh.color[3] < minCastAlpha) continue; // transparent → light through
    if (!isEntityVisible(mesh.expressId, visibility?.hiddenIds, visibility?.isolatedIds)) continue;
    draws.push({
      kind: 'flat',
      entityIdAnchor: mesh.expressId,
      vertexBuffer: mesh.vertexBuffer,
      indexBuffer: mesh.indexBuffer,
      indexCount: mesh.indexCount,
      model: mesh.transform.m,
      origin: mesh.rteOrigin ?? [mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]],
    });
  }
}
