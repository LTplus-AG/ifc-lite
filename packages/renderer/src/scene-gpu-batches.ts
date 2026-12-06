/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ModelTranslations } from './model-translation.js';
import { raycastBoundingBoxes, type BoundingBox, type RaycastHit } from './scene-raycaster.js';
import { selectBoundingBoxesInRect, type RectangleRteFrame } from './scene-rect-select.js';
import { destroyGpuResources, unionOfBoxes } from './scene-geometry.js';
import type { BatchedMesh, PickClipState, Vec3 } from './types.js';

interface GpuBatchSpanMeta {
  device: GPUDevice;
  spans: Map<number, { indexOffset: number; indexCount: number }[]>;
  spanBounds: ReadonlyMap<number, readonly BoundingBox[]>;
}

const ZERO_INDICES = new Uint32Array(16384);
const batchSpanMeta = new WeakMap<BatchedMesh, GpuBatchSpanMeta>();

/** Internal hook called by `createGpuTessellatedBatchedMesh` to register per-entity GPU index spans and per-span analytical bounds. */
export function registerGpuBatchSpanMeta(
  batch: BatchedMesh,
  device: GPUDevice,
  spans: Map<number, { indexOffset: number; indexCount: number }[]>,
  spanBounds: ReadonlyMap<number, readonly BoundingBox[]>,
): void {
  batchSpanMeta.set(batch, { device, spans, spanBounds });
}

function sameBox(a: BoundingBox, b: BoundingBox): boolean {
  return a.min.x === b.min.x && a.min.y === b.min.y && a.min.z === b.min.z
    && a.max.x === b.max.x && a.max.y === b.max.y && a.max.z === b.max.z;
}

function zeroIndexSpan(device: GPUDevice, buffer: GPUBuffer, indexOffset: number, indexCount: number): void {
  let pos = indexOffset, rem = indexCount;
  while (rem > 0) {
    const chunk = Math.min(rem, ZERO_INDICES.length);
    const view = chunk === ZERO_INDICES.length ? ZERO_INDICES : ZERO_INDICES.subarray(0, chunk);
    device.queue.writeBuffer(buffer, pos * 4, view);
    pos += chunk; rem -= chunk;
  }
}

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
      const meta = batchSpanMeta.get(batch);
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
    const meta = batchSpanMeta.get(batch);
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

  translateModelBounds(modelIndex: number, from: readonly [number, number, number], to: readonly [number, number, number]): void {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    if (dx === 0 && dy === 0 && dz === 0) return;
    let moved = false;
    for (const b of this.batches) {
      if ((b.modelIndices?.[0] ?? 0) !== modelIndex) continue;
      const map = this.batchEntityBoxes.get(b);
      if (!map) continue;
      for (const [id, list] of map) map.set(id, list.map((box) => cloneBox(box, dx, dy, dz)));
      this.cachedRaycastLayers.delete(b);
      moved = true;
    }
    if (moved) this.cachedUnionBounds = null;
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
        batchSpanMeta.delete(b);
        this.batchEntityBoxes.delete(b);
        this.batches.splice(i, 1);
        this.batchSet.delete(b);
      } else {
        const meta = batchSpanMeta.get(b);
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

  /** Per-span bounding-box fallback raycast when GPU lane picking is unavailable (matches `geometryReleased` fidelity for zero-CPU-copy GPU batches). */
  raycast(
    rayOrigin: Vec3, rayDir: Vec3, rayDirInv: Vec3, rayDirSign: [number, number, number],
    hiddenIds?: Set<number>, isolatedIds?: Set<number> | null, clip?: PickClipState | null,
  ): RaycastHit | null {
    let best: RaycastHit | null = null;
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
        } else if (Math.abs(hit.distance - best.distance) <= eps && hit.expressId === best.expressId && best.modelIndex !== scope) {
          best = { expressId: best.expressId, distance: Math.min(best.distance, hit.distance) };
        } else if (hit.distance < best.distance) {
          best = scope !== undefined ? { ...hit, modelIndex: scope } : hit;
        }
      }
    }
    return best;
  }

  /** Merge a GPU fallback raycast against a CPU hit, preserving model ambiguity on same-entity equal-distance ties. */
  raycastAgainstCpu(
    cpuHit: RaycastHit | null,
    rayOrigin: Vec3, rayDir: Vec3, rayDirInv: Vec3, rayDirSign: [number, number, number],
    hiddenIds?: Set<number>, isolatedIds?: Set<number> | null, clip?: PickClipState | null,
  ): RaycastHit | null {
    const gpuHit = this.raycast(rayOrigin, rayDir, rayDirInv, rayDirSign, hiddenIds, isolatedIds, clip);
    if (!gpuHit) return cpuHit;
    if (!cpuHit) return gpuHit;
    const eps = 1e-9 * Math.max(1, Math.abs(cpuHit.distance), Math.abs(gpuHit.distance));
    if (gpuHit.expressId === cpuHit.expressId && Math.abs(gpuHit.distance - cpuHit.distance) <= eps) {
      const distance = Math.min(cpuHit.distance, gpuHit.distance);
      return gpuHit.modelIndex !== undefined && gpuHit.modelIndex === cpuHit.modelIndex
        ? { expressId: cpuHit.expressId, distance, modelIndex: cpuHit.modelIndex }
        : { expressId: cpuHit.expressId, distance };
    }
    return gpuHit.distance < cpuHit.distance ? gpuHit : cpuHit;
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

  clear(): void {
    for (const b of this.batches) {
      destroyGpuResources(b);
      batchSpanMeta.delete(b);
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
