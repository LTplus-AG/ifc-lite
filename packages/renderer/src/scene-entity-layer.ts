/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity and per-model edits of `Scene`: removal, translation, rotation,
 * model placement, and an entity's local box and transform. State lives in
 * scene-core.ts.
 */

import { runEntityMove } from './entity-move.js';
import { SceneOverrideLayer } from './scene-override-layer.js';
import {
  evictHighlightMeshesIn, removeInstancedEntityIn, removeMeshesForEntitiesIn, removeMeshesForEntityIn,
  type SceneEntityRemovalBridge,
} from './scene-entity-removal.js';
import {
  recomputeInstancedBoundsIn, rotateMeshesForEntitiesIn, rotateMeshesForEntityIn, translateInstancedEntityIn,
  translateMeshesForEntitiesIn, translateMeshesForEntityIn, type SceneEntityTransformBridge,
} from './scene-entity-transforms.js';
import { measureModelInstancesIn, setModelInstanceFrameIn, setModelRotationIn, setModelTranslationIn } from './scene-model-placement.js';
import { INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { InstanceExtent, InstanceFrame, InstancePointMap } from './instance-frame.js';
import { computeEntityLocalBounds, computeEntityTransform } from './scene-entity-bounds.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { ModelYaw } from './model-translation.js';

export abstract class SceneEntityLayer extends SceneOverrideLayer {
  /**
   * Remove every mesh registered for `expressId` from the scene.
   * Affected buckets are marked for rebuild on the next call to
   * `rebuildPendingBatches`, so the GPU drops them on the next
   * frame. Returns `true` when at least one mesh was removed.
   *
   * Used by the viewer's authoring actions (split, delete) to
   * make tombstoned IFC entities disappear from the rendered
   * scene — the previous v1 workaround was to hide them via
   * `hiddenIds`, but that left the mesh in GPU memory and inside
   * raycast bounds. This is the proper removal path.
   *
   * Notes:
   *   - For color-merged meshes (`entityIds` naming other entities,
   *     `hostsOtherEntities`) a single MeshData hosts many entities. We do NOT
   *     drop the whole mesh in that case — that would also remove
   *     the other entities — but we DO clear the bbox + meshDataMap
   *     for the requested expressId, so picking and selection stop
   *     finding the removed entity. Re-rendering the merged mesh
   *     unchanged is the right behaviour because color-merged
   *     batches are an optimisation: the geometry is still real;
   *     the IFC tombstone just means we ignore it for queries.
   */
  removeMeshesForEntity(expressId: number): boolean {
    return removeMeshesForEntityIn(this, SceneEntityLayer.editBridge, expressId);
  }

  protected removeInstancedEntity(expressId: number): boolean {
    return removeInstancedEntityIn(this, SceneEntityLayer.editBridge, expressId);
  }

  /**
   * Bulk variant of `removeMeshesForEntity`. Avoids re-marking the
   * same bucket key once per entity in the common "split N walls"
   * batch. Returns the number of entities that had at least one
   * dedicated mesh removed.
   */
  removeMeshesForEntities(expressIds: Iterable<number>): number {
    return removeMeshesForEntitiesIn(this, expressIds);
  }

  /** Group scene edits and the caller's in-place edits to other meshes into one retryable move. */
  withEntityMoves(apply: (save: (mesh: MeshData, rotates: boolean) => void) => number): number {
    return runEntityMove(this.modelTranslations, move => apply(move.saveMesh));
  }

  /**
   * Translate every mesh for `expressId` by `delta` in renderer
   * world frame (Y-up). Modifies `positions` in place and marks
   * the affected bucket(s) for re-batch on the next call to
   * `rebuildPendingBatches`.
   *
   * Bounding boxes are cleared for the entity so the next bounds
   * query recomputes from the new positions; raycast bounds will
   * therefore lag by exactly one query, which is acceptable for
   * the drag-end → fresh-pick interaction the gizmo drives.
   *
   * Returns `true` when at least one mesh was modified. Used by
   * the viewer's `translateEntity` action to keep the rendered
   * mesh in sync with the IFC coords mutation.
   *
   * Color-merged meshes (shared by many entities via per-vertex
   * `entityIds`) cannot be translated for a single entity without
   * walking the entityIds array vertex by vertex; this helper
   * skips them and returns `false` so the caller can fall back
   * to a full reload if needed.
   */
  translateMeshesForEntity(expressId: number, delta: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
    return runEntityMove(this.modelTranslations, () => translateMeshesForEntityIn(this, SceneEntityLayer.editBridge, expressId, delta, beforeWrite));
  }

  /**
   * Translate every GPU-instanced occurrence of `expressId` by `delta` in the
   * renderer world frame. Instanced occurrences live in the per-template instance
   * buffers (NOT meshDataMap), so the flat translate path can't reach them — this
   * is what keeps repeated geometry (e.g. windows / mullions emitted via
   * IfcMappedItem) lifting with its storey in Exploded mode (#1289).
   *
   * Mutates BOTH halves so every consumer stays consistent:
   *   - the CPU instance record (so getInstancedMeshDataPieces / bounds / raycast
   *     / measure / section / export see the new position), and
   *   - the GPU instance buffer (so the occurrence renders at the new position).
   * The cached world AABB is shifted by the same delta — every occurrence of the
   * entity moves identically, so a recompute is unnecessary.
   *
   * Returns `true` when at least one occurrence moved. No-op (returns false) for
   * a non-instanced id or a zero delta.
   */
  translateInstancedEntity(expressId: number, delta: [number, number, number]): boolean {
    return runEntityMove(this.modelTranslations, () => translateInstancedEntityIn(this, expressId, delta));
  }

  getInstancedEntitySource(expressId: number): [number, number, number] | null {
    const occ = this.instancedEntityMap.get(expressId)?.[0], cpu = occ && this.instancedTemplateCpu[occ.templateIndex];
    return cpu ? this.modelTranslations.instanceSourceAnchor(cpu.instanceData, occ.byteOffset / INSTANCE_STRIDE_BYTES, cpu.canonicalAnchors) : null;
  }

  instancedSourceMove(expressId: number, delta: readonly [number, number, number]): [number, number, number] | null {
    const occ = this.instancedEntityMap.get(expressId)?.[0], cpu = occ && this.instancedTemplateCpu[occ.templateIndex];
    return cpu ? this.modelTranslations.instanceSourceMove(cpu.instanceData, occ.byteOffset / INSTANCE_STRIDE_BYTES, delta) : null;
  }

  protected recomputeInstancedBounds(expressId: number): void {
    recomputeInstancedBoundsIn(this, expressId);
  }

  /** Drop the per-entity selection-highlight meshes for `expressId` (frozen
   *  copies in `this.meshes`) + free their GPU buffers, so the highlight is
   *  rebuilt from the entity's current geometry on the next render. Used after a
   *  translate or removal, which mutate the underlying geometry but don't touch
   *  these standalone highlight meshes. A pooled merge holding the entity (#9835)
   *  is a frozen copy of it too, so it goes whole and is rebuilt the same way. */
  evictHighlightMeshes(expressId: number, hydratedOnly = false): void {
    evictHighlightMeshesIn(this, expressId, hydratedOnly);
  }

  /** Absolute workspace translation, renderer Y-up metres (#4226). */
  getModelTranslation(modelIndex: number) { return this.modelTranslations.get(modelIndex); }
  setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): boolean {
    return setModelTranslationIn(this, SceneEntityLayer.editBridge, modelIndex, translation);
  }

  /** Absolute workspace yaw, renderer Y-up radians about the render-frame
   *  pivot `(pivot[0], *, pivot[2])` — the GPU-instanced half of a whole-model
   *  rotation (#4890); `angle === 0` clears it. Flat/authored/batched geometry
   *  is rotated by the viewer's bake, not here. */
  getModelRotation(modelIndex: number): ModelYaw | null { return this.modelTranslations.getYaw(modelIndex); }
  setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
    return setModelRotationIn(this, SceneEntityLayer.editBridge, modelIndex, angle, pivot);
  }

  /** The frame federation alignment put this model's instanced occurrences in (#14862), and what a frame would do to them. */
  getModelInstanceFrame(modelIndex: number): InstanceFrame | null { return this.modelTranslations.getInstanceFrame(modelIndex); }
  setModelInstanceFrame(modelIndex: number, frame: InstanceFrame | null): boolean {
    return setModelInstanceFrameIn(this, SceneEntityLayer.editBridge, modelIndex, frame);
  }
  measureModelInstances(modelIndex: number, map: InstancePointMap, toleranceM: number): InstanceExtent {
    return measureModelInstancesIn(this, modelIndex, map, toleranceM);
  }

  /** Bulk variant of `translateMeshesForEntity`. */
  translateMeshesForEntities(updates: Map<number, [number, number, number]>, beforeWrite?: (mesh: MeshData) => void): number {
    return runEntityMove(this.modelTranslations, () => translateMeshesForEntitiesIn(this, updates, beforeWrite));
  }

  /**
   * Rotate every flat mesh for `expressId` by `angleRad` about the renderer
   * vertical (+Y) axis through `pivot` (renderer world, Y-up). This is the Y-up
   * image of an IFC yaw about the storey-up Z axis. Modifies `positions` and
   * `normals` in place and marks the affected bucket(s) for re-batch.
   *
   * Positions may live in a per-element local frame (`MeshData.origin`, world =
   * origin + position), so the pivot is folded into each mesh's local frame
   * before rotating; normals are direction vectors and rotate as-is.
   *
   * Same colour-merge caveat as `translateFlatMeshesForEntity` (skips meshes
   * whose vertices belong to more than this entity). GPU-instanced occurrences
   * are not rotated (the collab edit path only rotates flat/authored meshes).
   * Returns true when a mesh was modified.
   */
  rotateMeshesForEntity(expressId: number, angleRad: number, pivot: [number, number, number], beforeWrite?: (mesh: MeshData) => void): boolean {
    return runEntityMove(this.modelTranslations, () => rotateMeshesForEntityIn(this, SceneEntityLayer.editBridge, expressId, angleRad, pivot, beforeWrite));
  }

  /** Bulk variant of `rotateMeshesForEntity`. */
  rotateMeshesForEntities(updates: Map<number, { angle: number; pivot: [number, number, number] }>, beforeWrite?: (mesh: MeshData) => void): number {
    return runEntityMove(this.modelTranslations, () => rotateMeshesForEntitiesIn(this, updates, beforeWrite));
  }

  /**
   * Local (pre-placement, object-space) AABB for an entity (issue #1474) — the
   * element's true, un-rotated extent, unlike `Scene.getEntityBoundingBox`'s
   * world-space (axis-aligned-to-world) box. Y-up metres, same frame as
   * `positions`. O(1): no vertex scan, reads `MeshData.localBounds` captured
   * by the geometry pipeline.
   *
   * Unions `localBounds` across all of the entity's mesh pieces — safe with
   * no reconciliation, since every piece of one element is already expressed
   * in the same local frame (see `MeshData.localBounds` docs). For a
   * GPU-instanced entity, unions the local box of every occurrence's
   * template — one `expressId` can hold multiple occurrence records backed
   * by DIFFERENT templates (e.g. a mapped-item assembly whose sub-items
   * split across materials), not just repeats of one template, mirroring the
   * flat-path union above.
   *
   * Returns `null` for a container/assembly with no mesh (e.g.
   * `IfcElementAssembly`), or when not captured (older cached geometry).
   */
  getEntityLocalBounds(expressId: number): { min: [number, number, number]; max: [number, number, number] } | null {
    return computeEntityLocalBounds(
      this.meshDataMap.get(expressId),
      this.instancedEntityMap.get(expressId),
      this.instancedTemplateCpu,
    );
  }

  /**
   * The resolved local→world placement transform for an entity (issue
   * #1474): row-major 4×4 (16 numbers), Y-up metres — pairs with
   * {@link getEntityLocalBounds} to reconstruct the element's true oriented
   * world box (an OBB), unlike `Scene.getEntityBoundingBox`'s pre-unioned
   * world-axis-aligned box.
   *
   * A flat entity's mesh pieces all share one placement (one
   * `IfcLocalPlacement` per element) — returns the first piece that carries
   * one. For a GPU-instanced entity, reads the FIRST occurrence record's
   * transform (from the packed instance buffer, column-major, transposed
   * here so the public contract is row-major regardless of path).
   *
   * KNOWN LIMITATION: unlike {@link getEntityLocalBounds} (safe to union),
   * a transform can't be meaningfully aggregated across multiple occurrence
   * records — an entity whose shape is internally composed of several
   * independently-placed mapped sub-items (e.g. a railing with repeated
   * baluster geometry) has genuinely DIFFERENT per-occurrence transforms
   * under one `expressId`. This returns one representative transform, not
   * necessarily the "whole entity's" placement, for such cases.
   *
   * Returns `null` for a container/assembly with no mesh, or when not
   * captured (older cached geometry, or the instancing template was released).
   *
   * Returns `Float64Array`, NOT `Float32Array`: `localToWorld` carries the
   * placement's translation in the *original* (pre-RTC) coordinate frame,
   * which for a building-scale/georeferenced model can be tens of thousands
   * of metres from the origin — f32 there loses sub-millimetre precision
   * (the exact fan-collapse failure mode `MeshData.origin` exists to avoid
   * for `positions`). The flat path's source data is already f64
   * (`piece.localToWorld` round-trips from Rust's `[f64; 16]`); the
   * instanced path's source (the GPU instance buffer) is genuinely f32, so
   * widening it here is lossless but doesn't recover precision already lost
   * upstream in that path.
   */
  getEntityTransform(expressId: number): Float64Array | null {
    return computeEntityTransform(
      this.meshDataMap.get(expressId),
      this.instancedEntityMap.get(expressId),
      this.instancedTemplateCpu,
    );
  }

  // The removal and transform helpers' view of the non-public state.
  private static readonly editBridge: SceneEntityRemovalBridge & SceneEntityTransformBridge = {
    tombstonedTemplates: (s) => s.tombstonedTemplates,
    onGeometryChanged: (s) => { s.geometryChanges.changed(); },
    markBucketDirty: (s, key) => { s.markBucketDirty(key); },
    bumpInstancedEntityRevision: (s) => { s.instancedEntityRevision++; },
    removeGpuEntity: (s, expressId) => s.removeGpuEntity(expressId),
    bumpTemplateSelectedCount: (s, expressId, delta) => { s.bumpTemplateSelectedCount(expressId, delta); },
    gpuBatches: (s) => s.gpuBatches,
  };
}
