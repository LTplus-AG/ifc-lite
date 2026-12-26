/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ModelTranslations } from './model-translation.js';
import { raycastBoundingBoxes, type BoundingBox, type RaycastHit } from './scene-raycaster.js';
import { selectBoundingBoxesInRect, type RectangleRteFrame } from './scene-rect-select.js';
import { destroyGpuResources, unionOfBoxes } from './scene-geometry.js';
import type { BatchedMesh, PickClipState, Vec3 } from './types.js';

import {
  cloneBox, deleteGpuBatchSpanMeta, getEntityBoundsForModelInGpuBatches, getGpuBatchSpanMeta, mergeBox,
  registerGpuBatchSpanMeta, sameBox, translateEntityInGpuBatch,
  stageModelBoxesInGpuBatches, zeroIndexSpan,
} from './scene-gpu-translate.js';

export { getGpuBatchSpanMeta, registerGpuBatchSpanMeta };

/**
 * Owns opt-in GPU-tessellated batches, their per-model entity bounds (isolated
 * from CPU `boundingBoxes` invalidations), model translation updates, batch-scoped
 * GPU index retirement on entity deletion, and a zero-allocation cached batch view.
 */
export class SceneGpuBatches {
  private batches: BatchedMesh[] = [];
  private readonly batchSet = new Set<BatchedMesh>();
  /** Per-batch, per-span entity bounds: keeping individual span boxes separate prevents disjoint spans or batches of the same entity from creating phantom raycast hits in the empty gap between them. */
  private readonly batchEntityBoxes = new Map<BatchedMesh, Map<number, BoundingBox[]>>();
  private readonly cachedRaycastLayers = new WeakMap<BatchedMesh, Map<number, BoundingBox>[]>();
  private cachedUnionBounds: Map<number, BoundingBox> | null = null;
  private cachedBase: BatchedMesh[] | null = null;
  private cachedBaseLen = -1;
  private cachedCombined: BatchedMesh[] | null = null;

  hasBatches(): boolean { return this.batches.length > 0; }
  contains(batch: BatchedMesh): boolean { return this.batchSet.has(batch); }

  add(
    batch: BatchedMesh,
    assignId: () => number,
    bounds?: ReadonlyMap<number, BoundingBox>,
    translations?: ModelTranslations,
  ): boolean {
    if (batch.indexCount === 0 || batch.expressIds.length === 0 || this.batchSet.has(batch)) return false;
    if (batch.modelIndices && batch.modelIndices.length !== batch.expressIds.length) {
      throw new RangeError('GPU BatchedMesh modelIndices length must match expressIds length');
    }
    if (batch.modelIndices && new Set(batch.modelIndices).size > 1) {
      throw new RangeError('GPU BatchedMesh cannot mix multiple models in a single batch');
    }
    const distinctIds = new Set(batch.expressIds);
    if (distinctIds.size > 1) {
      const meta = getGpuBatchSpanMeta(batch);
      if (!meta) throw new RangeError('Multi-entity GPU BatchedMesh requires registered per-entity index spans (use createGpuTessellatedBatchedMesh)');
      for (const id of distinctIds) {
        if (!meta.spans.has(id)) {
          throw new RangeError('Multi-entity GPU BatchedMesh requires registered per-entity index spans for every entity');
        }
      }
    }
    batch.id = assignId();
    const rawModel = batch.modelIndices?.[0];
    const translationModel = rawModel ?? 0;
    const [dx, dy, dz] = translations ? translations.get(translationModel) : ([0, 0, 0] as const);
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      batch.origin = batch.origin ? [batch.origin[0] + dx, batch.origin[1] + dy, batch.origin[2] + dz] : [dx, dy, dz];
      if (batch.bounds) {
        batch.bounds = {
          min: [batch.bounds.min[0] + dx, batch.bounds.min[1] + dy, batch.bounds.min[2] + dz],
          max: [batch.bounds.max[0] + dx, batch.bounds.max[1] + dy, batch.bounds.max[2] + dz],
        };
      }
    }
    translations?.registerDrawable(batch, translationModel);
    this.batches.push(batch);
    this.batchSet.add(batch);
    const meta = getGpuBatchSpanMeta(batch);
    const boxMap = new Map<number, BoundingBox[]>();
    for (const id of distinctIds) {
      const spanList = meta?.spanBounds.get(id);
      const explicit = bounds?.get(id);
      if (explicit) {
        const u = spanList && spanList.length > 1 ? unionOfBoxes(spanList) : null;
        boxMap.set(id, u && sameBox(u, explicit) ? spanList!.map((box) => cloneBox(box, dx, dy, dz)) : [cloneBox(explicit, dx, dy, dz)]);
      } else if (spanList && spanList.length > 0) {
        boxMap.set(id, spanList.map((box) => cloneBox(box, dx, dy, dz)));
      }
    }
    if (boxMap.size === 0 && batch.bounds && distinctIds.size === 1) {
      const id = batch.expressIds[0]!;
      boxMap.set(id, [{
        min: { x: batch.bounds.min[0], y: batch.bounds.min[1], z: batch.bounds.min[2] },
        max: { x: batch.bounds.max[0], y: batch.bounds.max[1], z: batch.bounds.max[2] },
      }]);
    }
    if (boxMap.size > 0) this.batchEntityBoxes.set(batch, boxMap);
    this.invalidateCache();
    return true;
  }

  /** Prepare a model's move; the returned function makes it, and takes no memory. */
  stageModelBounds(modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): () => void {
    const move = stageModelBoxesInGpuBatches(this.batches, modelIndex, from, to, this.batchEntityBoxes, this.cachedRaycastLayers);
    return () => { if (move()) this.cachedUnionBounds = null; };
  }

  /** Translate one entity's GPU-tessellated spans in place (exploded levels, gizmo moves, edit cards). */
  translateEntity(expressId: number, delta: readonly [number, number, number], translations?: ModelTranslations): boolean {
    if (this.batches.length === 0) return false;
    let moved = false;
    for (const b of this.batches) {
      if (translateEntityInGpuBatch(b, expressId, delta, this.batchEntityBoxes, this.cachedRaycastLayers, translations)) {
        moved = true;
      }
    }
    if (moved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) {
      this.cachedUnionBounds = null;
    }
    return moved;
  }

  /** Translate one entity inside a single newly adopted batch (never re-lifts earlier pieces of the same entity). */
  translateBatchEntity(batch: BatchedMesh, expressId: number, delta: readonly [number, number, number], translations?: ModelTranslations): boolean {
    if (!this.batchSet.has(batch)) return false;
    const moved = translateEntityInGpuBatch(batch, expressId, delta, this.batchEntityBoxes, this.cachedRaycastLayers, translations);
    if (moved && (delta[0] !== 0 || delta[1] !== 0 || delta[2] !== 0)) this.cachedUnionBounds = null;
    return moved;
  }

  removeEntity(expressId: number, translations?: ModelTranslations): boolean {
    if (this.batches.length === 0) return false;
    let touched = false;
    for (let i = this.batches.length - 1; i >= 0; i--) {
      const b = this.batches[i]!;
      const bBoxes = this.batchEntityBoxes.get(b);
      if (bBoxes?.delete(expressId)) {
        touched = true;
        this.cachedRaycastLayers.delete(b);
        if (bBoxes.size === 0) this.batchEntityBoxes.delete(b);
      }
      if (!b.expressIds.includes(expressId)) continue;
      touched = true;
      const nextIds: number[] = [];
      const nextModels = b.modelIndices ? ([] as (number | undefined)[]) : undefined;
      for (let j = 0; j < b.expressIds.length; j++) {
        if (b.expressIds[j] === expressId) continue;
        nextIds.push(b.expressIds[j]!);
        if (nextModels) nextModels.push(b.modelIndices![j]);
      }
      if (nextIds.length === 0) {
        destroyGpuResources(b);
        deleteGpuBatchSpanMeta(b);
        this.batchEntityBoxes.delete(b);
        this.batches.splice(i, 1);
        this.batchSet.delete(b);
      } else {
        const meta = getGpuBatchSpanMeta(b);
        if (meta) {
          const spans = meta.spans.get(expressId);
          if (spans) {
            for (const sp of spans) zeroIndexSpan(meta.device, b.indexBuffer, sp.indexOffset, sp.indexCount);
            meta.spans.delete(expressId);
          }
        }
        b.expressIds = nextIds;
        if (nextModels) b.modelIndices = nextModels;
        b.entryRevision = (b.entryRevision ?? 0) + 1;
        const boxes: BoundingBox[] = [];
        let complete = true;
        for (const id of nextIds) {
          const list = bBoxes?.get(id);
          if (list && list.length > 0) for (const box of list) boxes.push(box); else complete = false;
        }
        const u = complete ? unionOfBoxes(boxes) : null;
        if (u) {
          b.bounds = { min: [u.min.x, u.min.y, u.min.z], max: [u.max.x, u.max.y, u.max.z] };
          translations?.registerDrawable(b, b.modelIndices?.[0] ?? 0);
        }
      }
    }
    if (!touched) return false;
    this.invalidateCache();
    return true;
  }

  private getLayers(b: BatchedMesh): Map<number, BoundingBox>[] | null {
    const map = this.batchEntityBoxes.get(b);
    if (!map || map.size === 0) return null;
    let layers = this.cachedRaycastLayers.get(b);
    if (!layers) {
      layers = [];
      for (const [id, list] of map) {
        for (let k = 0; k < list.length; k++) {
          let layer = layers[k];
          if (!layer) { layer = new Map(); layers[k] = layer; }
          layer.set(id, list[k]!);
        }
      }
      this.cachedRaycastLayers.set(b, layers);
    }
    return layers;
  }

  /** Per-span bounding-box fallback raycast merged against a CPU hit, preserving model ambiguity on cross-model ties while keeping CPU item identity when both agree on the model. */
  raycastAgainstCpu(
    cpuHit: RaycastHit | null,
    rayOrigin: Vec3, rayDir: Vec3, rayDirInv: Vec3, rayDirSign: [number, number, number],
    hiddenIds?: Set<number>, isolatedIds?: Set<number> | null, clip?: PickClipState | null,
  ): RaycastHit | null {
    let best: RaycastHit | null = null;
    let ambiguous = false;
    for (const b of this.batches) {
      const layers = this.getLayers(b);
      if (!layers) continue;
      const scope = b.modelIndices?.[0];
      for (const layer of layers) {
        const hit = raycastBoundingBoxes(rayOrigin, rayDir, rayDirInv, rayDirSign, layer, hiddenIds, isolatedIds, clip);
        if (!hit) continue;
        const eps = best ? 1e-9 * Math.max(1, Math.abs(best.distance), Math.abs(hit.distance)) : 0;
        if (!best || hit.distance < best.distance - eps) {
          best = scope !== undefined ? { ...hit, modelIndex: scope } : hit;
          ambiguous = false;
        } else if (Math.abs(hit.distance - best.distance) <= eps && hit.expressId === best.expressId) {
          if (best.modelIndex !== scope) {
            best = { expressId: best.expressId, distance: Math.min(best.distance, hit.distance) };
            ambiguous = true;
          } else if (hit.distance < best.distance) {
            best = scope !== undefined ? { ...hit, modelIndex: scope } : hit;
          }
        } else if (hit.distance < best.distance) {
          best = scope !== undefined ? { ...hit, modelIndex: scope } : hit;
          ambiguous = false;
        }
      }
    }
    if (!best) return cpuHit;
    if (!cpuHit) return best;
    const eps = 1e-9 * Math.max(1, Math.abs(cpuHit.distance), Math.abs(best.distance));
    if (best.expressId === cpuHit.expressId && Math.abs(best.distance - cpuHit.distance) <= eps) {
      const distance = Math.min(cpuHit.distance, best.distance);
      return !ambiguous && best.modelIndex === cpuHit.modelIndex
        ? { ...cpuHit, distance }
        : { expressId: cpuHit.expressId, distance };
    }
    return best.distance < cpuHit.distance ? best : cpuHit;
  }

  /** Test each individual GPU span box against a selection rectangle so disjoint spans never match in the empty gap between them. */
  selectRectInto(
    out: Set<number>,
    viewProj: Float32Array,
    rect: { x0: number; y0: number; x1: number; y1: number },
    viewportWidth: number,
    viewportHeight: number,
    hiddenIds?: Set<number>,
    isolatedIds?: Set<number> | null,
    clip?: PickClipState | null,
    rte?: RectangleRteFrame | null,
  ): void {
    for (const b of this.batches) {
      const layers = this.getLayers(b);
      if (!layers) continue;
      for (const layer of layers) {
        const hit = selectBoundingBoxesInRect(layer, viewProj, rect, viewportWidth, viewportHeight, hiddenIds, isolatedIds, clip, rte);
        for (const id of hit) out.add(id);
      }
    }
  }

  matchingModelIndices(
    expressId: number,
    matchBox: (box: { min: readonly number[]; max: readonly number[] }) => boolean,
  ): (number | undefined)[] {
    const out: (number | undefined)[] = [];
    for (const b of this.batches) {
      if (!b.expressIds.includes(expressId)) continue;
      const scope = b.modelIndices?.[0];
      const eBoxes = this.batchEntityBoxes.get(b)?.get(expressId);
      if (eBoxes && eBoxes.length > 0) {
        if (eBoxes.some((eBox) => matchBox({ min: [eBox.min.x, eBox.min.y, eBox.min.z], max: [eBox.max.x, eBox.max.y, eBox.max.z] }))) out.push(scope);
      } else if (!b.bounds || matchBox(b.bounds)) {
        out.push(scope);
      }
    }
    return out;
  }

  appendTo(base: BatchedMesh[]): BatchedMesh[] {
    if (this.batches.length === 0) return base;
    if (this.cachedCombined && this.cachedBase === base && this.cachedBaseLen === base.length) {
      let same = true;
      for (let i = 0; i < base.length; i++) {
        if (this.cachedCombined[i] !== base[i]) { same = false; break; }
      }
      if (same) return this.cachedCombined;
    }
    this.cachedBase = base;
    this.cachedBaseLen = base.length;
    this.cachedCombined = [...base, ...this.batches];
    return this.cachedCombined;
  }

  private getUnionEntityBounds(): Map<number, BoundingBox> | null {
    if (this.batchEntityBoxes.size === 0) return null;
    if (!this.cachedUnionBounds) {
      const union = new Map<number, BoundingBox>();
      for (const map of this.batchEntityBoxes.values()) {
        for (const [id, list] of map) {
          for (const box of list) {
            const prev = union.get(id);
            union.set(id, prev ? mergeBox(prev, box) : cloneBox(box));
          }
        }
      }
      this.cachedUnionBounds = union;
    }
    return this.cachedUnionBounds;
  }

  mergeEntityBounds(expressId: number, base: BoundingBox | null): BoundingBox | null {
    const gpu = this.getUnionEntityBounds()?.get(expressId);
    if (!gpu) return base;
    return base ? mergeBox(base, gpu) : cloneBox(gpu);
  }

  unionSceneBounds(base: BoundingBox | null): BoundingBox | null {
    if (this.batches.length === 0) return base;
    const boxes: BoundingBox[] = base ? [base] : [];
    for (const b of this.batches) {
      if (b.bounds) {
        boxes.push({
          min: { x: b.bounds.min[0], y: b.bounds.min[1], z: b.bounds.min[2] },
          max: { x: b.bounds.max[0], y: b.bounds.max[1], z: b.bounds.max[2] },
        });
      }
    }
    for (const map of this.batchEntityBoxes.values()) {
      for (const list of map.values()) for (const box of list) boxes.push(box);
    }
    return unionOfBoxes(boxes);
  }

  appendExpressIds(ids: Set<number>): void {
    for (const b of this.batches) {
      for (const eid of b.expressIds) ids.add(eid);
    }
  }

  getBatches(): readonly BatchedMesh[] {
    return [...this.batches];
  }

  getEntityIds(): number[] {
    const ids = new Set<number>();
    this.appendExpressIds(ids);
    return Array.from(ids);
  }

  getEntityBoundsForModel(expressId: number, modelIndex?: number): BoundingBox | null {
    if (modelIndex === undefined) return this.mergeEntityBounds(expressId, null);
    return getEntityBoundsForModelInGpuBatches(this.batches, expressId, modelIndex, this.batchEntityBoxes);
  }

  removeModel(modelIndex: number): boolean {
    let removed = false;
    for (let i = this.batches.length - 1; i >= 0; i--) {
      const b = this.batches[i]!;
      if ((b.modelIndices?.[0] ?? 0) !== modelIndex) continue;
      destroyGpuResources(b);
      deleteGpuBatchSpanMeta(b);
      this.batchEntityBoxes.delete(b);
      this.batches.splice(i, 1);
      this.batchSet.delete(b);
      removed = true;
    }
    if (removed) this.invalidateCache();
    return removed;
  }

  clear(): void {
    for (const b of this.batches) {
      destroyGpuResources(b);
      deleteGpuBatchSpanMeta(b);
    }
    this.batches = [];
    this.batchSet.clear();
    this.batchEntityBoxes.clear();
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.cachedUnionBounds = null;
    this.cachedBase = null;
    this.cachedBaseLen = -1;
    this.cachedCombined = null;
  }
}
