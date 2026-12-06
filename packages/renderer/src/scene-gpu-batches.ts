/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { BoundingBox } from './scene-raycaster.js';
import { destroyGpuResources, unionOfBoxes } from './scene-geometry.js';
import type { BatchedMesh } from './types.js';

function mergeBox(a: BoundingBox, b: BoundingBox): BoundingBox {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
  };
}

function cloneBox(b: BoundingBox): BoundingBox {
  return { min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } };
}

/**
 * Owns opt-in GPU-tessellated batches, their dedicated per-entity bounds (isolated
 * from CPU `boundingBoxes` invalidations), and a zero-allocation cached combined batch view.
 */
export class SceneGpuBatches {
  private batches: BatchedMesh[] = [];
  private readonly entityBounds = new Map<number, BoundingBox>();
  private cachedBase: BatchedMesh[] | null = null;
  private cachedBaseLen = -1;
  private cachedCombined: BatchedMesh[] | null = null;

  hasBatches(): boolean {
    return this.batches.length > 0;
  }

  add(batch: BatchedMesh, assignId: () => number, bounds?: ReadonlyMap<number, BoundingBox>): boolean {
    if (batch.indexCount === 0 || batch.expressIds.length === 0) return false;
    batch.id = assignId();
    this.batches.push(batch);
    this.invalidateCache();
    if (bounds) {
      for (const [id, box] of bounds) {
        const prev = this.entityBounds.get(id);
        this.entityBounds.set(id, prev ? mergeBox(prev, box) : cloneBox(box));
      }
    } else if (batch.bounds) {
      const uniqueIds = new Set(batch.expressIds);
      if (uniqueIds.size === 1) {
        const id = batch.expressIds[0]!;
        const box: BoundingBox = {
          min: { x: batch.bounds.min[0], y: batch.bounds.min[1], z: batch.bounds.min[2] },
          max: { x: batch.bounds.max[0], y: batch.bounds.max[1], z: batch.bounds.max[2] },
        };
        const prev = this.entityBounds.get(id);
        this.entityBounds.set(id, prev ? mergeBox(prev, box) : cloneBox(box));
      }
    }
    return true;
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
      for (const eid of b.expressIds) ids.add(eid);
    }
  }

  clear(): void {
    for (const b of this.batches) destroyGpuResources(b);
    this.batches = [];
    this.entityBounds.clear();
    this.invalidateCache();
  }

  private invalidateCache(): void {
    this.cachedBase = null;
    this.cachedBaseLen = -1;
    this.cachedCombined = null;
  }
}
