/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Appearance layer of `Scene`: previewing and authoring material and texture
 * changes on placed geometry, and staging newly authored owners. State lives
 * in scene-core.ts, the steps in scene-appearance-preview.ts.
 */

import { createSceneAppearancePreview, rebindSceneAppearanceAccess, type SceneAppearanceAccess } from './scene-appearance-preview.js';
import { AppearanceBuckets } from './scene-appearance-buckets.js';
import { prepareSceneAuthoredOwner } from './scene-authored-owner.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import { destroyGpuResources } from './scene-geometry.js';
import { SceneEntityLayer } from './scene-entity-layer.js';

export abstract class SceneAppearanceLayer extends SceneEntityLayer {
  private appearanceAccess(device: GPUDevice, pipeline: RenderPipeline): SceneAppearanceAccess {
    return {
      meshes: () => this.texturedMeshes, data: this.meshDataMap,
      instances: {
        has: id => this.instancedEntityMap.has(id),
        acquire: owner => this.retainInstancedOccurrence(owner.expressId, owner.modelIndex),
        pieces: id => this.getInstancedMeshDataPieces(id), remove: id => { this.removeInstancedEntity(id); },
        capacity: id => {
          const occurrences = this.instancedEntityMap.get(id) ?? [];
          return { parts: occurrences.length,
            vertices: occurrences.reduce((sum, entry) => sum + (this.instancedTemplateCpu[entry.templateIndex]?.positions.length ?? 0) / 3, 0),
            corners: occurrences.reduce((sum, entry) => sum + (this.instancedTemplateCpu[entry.templateIndex]?.indices.length ?? 0), 0) };
        },
      },
      source: part => this.modelTranslations.sourceFromPlaced(part),
      // Appearance work is on bucket geometry: pages go back to buckets before any edit is judged ready.
      ready: (owner) => { this.compact?.demote(owner && { ids: [owner.expressId] }); return !this.geometryReleased && !this.finalizeInProgress && !this.pendingBatchKeys.size && !this.streamingFragments.length; },
      buckets: {
        buckets: this.buckets, reverse: () => this.meshDataBucket,
        create: (parts, key) => this.createBatchedMesh(parts, parts[0].color, device, pipeline, key),
        release: batch => { this.dropPartialCacheForBatch(batch); this.lastDrawnFrame.delete(batch.id); destroyGpuResources(batch); },
        changed: key => this.markBucketDirty(key),
        refresh: () => { this.batchedMeshes = [...this.buckets.values()].flatMap(b => b.batchedMesh ? [b.batchedMesh] : []); this.bumpPickGeometryRevision(); },
      },
      adopt: part => this.modelTranslations.placeMesh(this.modelTranslations.sourceFromPlaced(part)),
      upload: part => this.createTexturedMesh(part, device, pipeline),
      release: mesh => {
        mesh.vertexBuffer.destroy(); mesh.indexBuffer.destroy(); mesh.uniformBuffer.destroy();
        this.releaseTexturedMeshTexture(mesh);
      },
      invalidate: id => {
        this.boundingBoxes.delete(id); this.flatBoundsUnfolded.delete(id); this.evictHighlightMeshes(id);
        if (!this.instanceSuppression.has(id)) this.recomputeInstancedBounds(id);
      },
    };
  }

  bindAppearanceAccess(device: GPUDevice, pipeline: RenderPipeline): SceneAppearanceAccess { return this.appearanceAccessState = rebindSceneAppearanceAccess(this.appearanceAccessState, this.appearanceAccess(device, pipeline)); }
  private sharedAppearanceBuckets(access: SceneAppearanceAccess) {
    return this.appearanceBuckets ??= new AppearanceBuckets(access.buckets, id => this.meshDataMap.get(id));
  }
  appearancePreview(device: GPUDevice, pipeline: RenderPipeline) {
    const access = this.bindAppearanceAccess(device, pipeline);
    return this.appearanceController ??= createSceneAppearancePreview(access, this.sharedAppearanceBuckets(access));
  }
  placeAppearanceSource(mesh: MeshData): MeshData { return this.modelTranslations.placeMesh(mesh); }
  appearanceSourceMesh(mesh: MeshData): MeshData { return this.modelTranslations.sourceFromPlaced(mesh); }

  /** Stage one new IFC owner with all its coloured or textured geometry parts. */
  prepareAuthoredOwner(parts: readonly MeshData[], device: GPUDevice, pipeline: RenderPipeline) {
    const access = this.bindAppearanceAccess(device, pipeline), generation = this.authoredGeneration;
    return this.authoredPreparations.track(prepareSceneAuthoredOwner(access, this.sharedAppearanceBuckets(access), parts, () => {
      if (generation !== this.authoredGeneration) throw new Error('The scene changed while preparing the object.');
    }));
  }
  /** Compatibility entry point for an image-backed single-part owner. */
  prepareTexturedOwner(mesh: MeshData, device: GPUDevice, pipeline: RenderPipeline) {
    if (!SceneAppearanceLayer.hasRenderableTexture(mesh)) throw new Error('A new textured owner requires an image and UVs.');
    return this.prepareAuthoredOwner([mesh], device, pipeline);
  }
}
