/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ModelTranslations } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import { destroyGpuResources, unionOfBoxes } from './scene-geometry.js';
import type { BatchedMesh } from './types.js';

function mergeBox(a: BoundingBox, b: BoundingBox): BoundingBox {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
  };
}

function cloneBox(b: BoundingBox, dx = 0, dy = 0, dz = 0): BoundingBox {
  return {
    min: { x: b.min.x + dx, y: b.min.y + dy, z: b.min.z + dz },
    max: { x: b.max.x + dx, y: b.max.y + dy, z: b.max.z + dz },
  };
}

/**
 * Owns opt-in GPU-tessellated batches, their dedicated per-entity bounds (isolated
 * from CPU `boundingBoxes` invalidations), model translation updates, entity deletion
 * tombstones, and a zero-allocation cached combined batch view.
 */
export class SceneGpuBatches {
  private batches: BatchedMesh[] = [];
  private readonly batchSet = new Set<BatchedMesh>();
  private readonly entityBounds = new Map<number, BoundingBox>();
  private readonly entityModels = new Map<number, number>();
  private readonly tombstonedIds = new Set<number>();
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
    if (batch.indexCount === 0 || batch.expressIds.length === 0) return false;
    batch.id = assignId();
    const modelIndex = batch.modelIndices?.[0] ?? 0;
    const delta = translations ? translations.get(modelIndex) : ([0, 0, 0] as const);
    const [dx, dy, dz] = delta;
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      batch.origin = batch.origin ? [batch.origin[0] + dx, batch.origin[1] + dy, batch.origin[2] + dz] : [dx, dy, dz];
      if (batch.bounds) {
        batch.bounds = {
          min: [batch.bounds.min[0] + dx, batch.bounds.min[1] + dy, batch.bounds.min[2] + dz],
          max: [batch.bounds.max[0] + dx, batch.bounds.max[1] + dy, batch.bounds.max[2] + dz],
        };
      }
    }
    translations?.registerDrawable(batch, modelIndex);
    this.batches.push(batch);
    this.batchSet.add(batch);
    for (const eid of batch.expressIds) {
      this.tombstonedIds.delete(eid);
      this.entityModels.set(eid, modelIndex);
    }
    this.invalidateCache();
    if (bounds) {
      for (const [id, box] of bounds) {
        const shifted = cloneBox(box, dx, dy, dz);
        const prev = this.entityBounds.get(id);
        this.entityBounds.set(id, prev ? mergeBox(prev, shifted) : shifted);
        this.entityModels.set(id, modelIndex);
      }
    } else if (batch.bounds && new Set(batch.expressIds).size === 1) {
      const id = batch.expressIds[0]!;
      const box: BoundingBox = {
        min: { x: batch.bounds.min[0], y: batch.bounds.min[1], z: batch.bounds.min[2] },
        max: { x: batch.bounds.max[0], y: batch.bounds.max[1], z: batch.bounds.max[2] },
      };
      const prev = this.entityBounds.get(id);
      this.entityBounds.set(id, prev ? mergeBox(prev, box) : box);
    }
    return true;
  }

  translateModelBounds(modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): void {
    if (this.entityBounds.size === 0) return;
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    if (dx === 0 && dy === 0 && dz === 0) return;
    for (const [id, box] of this.entityBounds) {
      if ((this.entityModels.get(id) ?? 0) !== modelIndex) continue;
      this.entityBounds.set(id, cloneBox(box, dx, dy, dz));
    }
  }

  removeEntity(expressId: number, translations?: ModelTranslations): boolean {
    if (this.batches.length === 0 && !this.entityBounds.has(expressId)) return false;
    let touched = this.entityBounds.delete(expressId);
    this.entityModels.delete(expressId);
    let sharedSurvives = false;
    for (let i = this.batches.length - 1; i >= 0; i--) {
      const b = this.batches[i]!;
      if (!b.expressIds.includes(expressId)) continue;
      touched = true;
      this.tombstonedIds.add(expressId);
      const remaining = b.expressIds.filter((id) => !this.tombstonedIds.has(id));
      if (remaining.length === 0) {
        destroyGpuResources(b);
        this.batches.splice(i, 1);
        this.batchSet.delete(b);
      } else {
        sharedSurvives = true;
        const boxes: BoundingBox[] = [];
        for (const id of remaining) {
          const box = this.entityBounds.get(id);
          if (box) boxes.push(box);
        }
        const u = unionOfBoxes(boxes);
        if (u) {
          b.bounds = { min: [u.min.x, u.min.y, u.min.z], max: [u.max.x, u.max.y, u.max.z] };
          translations?.registerDrawable(b, b.modelIndices?.[0] ?? 0);
        }
      }
    }
    if (!touched) return false;
    if (!sharedSurvives) {
      // Prune tombstones no longer referenced by any surviving GPU batch.
      for (const tid of this.tombstonedIds) {
        if (!this.batches.some((b) => b.expressIds.includes(tid))) this.tombstonedIds.delete(tid);
      }
    }
    this.invalidateCache();
    return true;
  }

  mergeDeletedEntityIds(hiddenIds?: Set<number>): Set<number> | undefined {
    if (this.tombstonedIds.size === 0) return hiddenIds;
    if (!hiddenIds || hiddenIds.size === 0) return this.tombstonedIds;
    const out = new Set<number>(hiddenIds);
    for (const id of this.tombstonedIds) out.add(id);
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

  getEntityBoundsMap(): Map<number, BoundingBox> | null {
    return this.entityBounds.size > 0 ? this.entityBounds : null;
  }

  mergeEntityBounds(expressId: number, base: BoundingBox | null): BoundingBox | null {
    const gpu = this.entityBounds.get(expressId);
    if (!gpu) return base;
    return base ? mergeBox(base, gpu) : cloneBox(gpu);
  }

  mergedEntityBounds(base: Map<number, BoundingBox>): Map<number, BoundingBox> {
    if (this.entityBounds.size === 0) return base;
    const merged = new Map<number, BoundingBox>(base);
    for (const [id, box] of this.entityBounds) {
      const prev = merged.get(id);
      merged.set(id, prev ? mergeBox(prev, box) : cloneBox(box));
    }
    return merged;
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
    for (const box of this.entityBounds.values()) boxes.push(box);
    return unionOfBoxes(boxes);
  }

  appendExpressIds(ids: Set<number>): void {
    for (const b of this.batches) {
      for (const eid of b.expressIds) if (!this.tombstonedIds.has(eid)) ids.add(eid);
    }
  }

  clear(): void {
    for (const b of this.batches) destroyGpuResources(b);
    this.batches = [];
    this.batchSet.clear();
    this.entityBounds.clear();
    this.entityModels.clear();
    this.tombstonedIds.clear();
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.cachedBase = null;
    this.cachedBaseLen = -1;
    this.cachedCombined = null;
  }
}
