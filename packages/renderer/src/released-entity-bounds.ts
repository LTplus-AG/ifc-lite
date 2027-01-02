/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BoundingBox } from './scene-raycaster.js';
import { worldAabbFromPieces } from './scene-geometry.js';

/**
 * Visit each entity's world-space AABB within `mesh`. Color-merged meshes carry
 * per-vertex `entityIds`, so vertices are grouped by owner in one pass; single-
 * owner meshes fall back to `worldAabbFromPieces([mesh])` under `mesh.expressId`
 * (keeping compact pieces undecoded).
 */
export function forEachMeshEntityWorldAabb(
  mesh: MeshData,
  visit: (expressId: number, box: BoundingBox) => void,
): void {
  const ids = mesh.entityIds;
  if (!ids || ids.length === 0) {
    const box = worldAabbFromPieces([mesh]);
    if (box) visit(mesh.expressId, box);
    return;
  }
  const positions = mesh.positions;
  const ox = mesh.origin ? mesh.origin[0] : 0;
  const oy = mesh.origin ? mesh.origin[1] : 0;
  const oz = mesh.origin ? mesh.origin[2] : 0;
  const vertexCount = Math.min(ids.length, Math.floor(positions.length / 3));
  const boxes = new Map<number, BoundingBox>();
  let lastEid = -1;
  let lastBox: BoundingBox | undefined;
  for (let v = 0, i = 0; v < vertexCount; v++, i += 3) {
    const x = positions[i] + ox;
    const y = positions[i + 1] + oy;
    const z = positions[i + 2] + oz;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const eid = ids[v];
    let box = eid === lastEid ? lastBox : boxes.get(eid);
    if (!box) {
      box = { min: { x, y, z }, max: { x, y, z } };
      boxes.set(eid, box);
    } else {
      if (x < box.min.x) box.min.x = x;
      if (y < box.min.y) box.min.y = y;
      if (z < box.min.z) box.min.z = z;
      if (x > box.max.x) box.max.x = x;
      if (y > box.max.y) box.max.y = y;
      if (z > box.max.z) box.max.z = z;
    }
    lastEid = eid;
    lastBox = box;
  }
  for (const [eid, box] of boxes) visit(eid, box);
}

/**
 * Grow each entity's cached world box by these (placed) meshes. Ephemeral
 * streaming (#10264 released-geometry replay) keeps no CPU pieces to derive
 * boxes from at finish, and one entity's pieces can span several batches, so
 * boxes are unioned as the batches pass instead of computed once.
 */
export function unionEntityWorldBounds(
  cache: Map<number, BoundingBox>,
  meshes: readonly MeshData[],
  meshDataMap?: ReadonlyMap<number, unknown>,
  coldBuckets?: ReadonlySet<string>,
  unfolded?: Set<number>,
): void {
  const hasCold = (coldBuckets?.size ?? 0) > 0;
  for (const mesh of meshes) {
    forEachMeshEntityWorldAabb(mesh, (eid, box) => {
      const prior = cache.get(eid);
      if (!prior && (hasCold || meshDataMap?.has(eid))) unfolded?.add(eid);
      cache.set(eid, prior ? unionBox(prior, box) : box);
    });
  }
}

export function unionBox(a: BoundingBox, b: BoundingBox): BoundingBox {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y), z: Math.min(a.min.z, b.min.z) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y), z: Math.max(a.max.z, b.max.z) },
  };
}

/** Shift a world/source bounding box by a model translation offset. */
export function shiftBoundingBox(box: BoundingBox, delta: readonly [number, number, number]): BoundingBox {
  return {
    min: { x: box.min.x + delta[0], y: box.min.y + delta[1], z: box.min.z + delta[2] },
    max: { x: box.max.x + delta[0], y: box.max.y + delta[1], z: box.max.z + delta[2] },
  };
}

export type ReleasedEntityBoundsMap = Map<number, Map<number, BoundingBox>>;
export type ReleasedEntityPiecesMap = Map<number, Map<number, BoundingBox[]>>;
export interface ReleasedPieceMapRegistry {
  get(key: ReleasedEntityBoundsMap): ReleasedEntityPiecesMap | undefined;
  set(key: ReleasedEntityBoundsMap, value: ReleasedEntityPiecesMap): unknown;
  delete(key: ReleasedEntityBoundsMap): boolean;
}

/** Record one source flat piece box in both the per-model union map and (when multi-piece) the per-piece map. */
export function recordReleasedSourceBox(
  entities: ReleasedEntityBoundsMap,
  pieceMapRegistry: WeakMap<ReleasedEntityBoundsMap, ReleasedEntityPiecesMap>,
  id: number,
  index: number,
  box: BoundingBox,
): void {
  let groups = entities.get(id);
  if (!groups) entities.set(id, groups = new Map());
  const prior = groups.get(index);
  groups.set(index, prior ? unionBox(prior, box) : box);
  if (!prior) return;
  let map = pieceMapRegistry.get(entities);
  if (!map) pieceMapRegistry.set(entities, map = new Map());
  let byModel = map.get(id);
  if (!byModel) map.set(id, byModel = new Map());
  const pieces = byModel.get(index);
  if (pieces) pieces.push(box);
  else byModel.set(index, [prior, box]);
}

/** Copy or merge staged per-piece boxes for `(id, index)` into the live map's WeakMap entry on replay commit. */
export function mergeReleasedPieceBoxes(
  liveEntities: ReleasedEntityBoundsMap,
  pieceMapRegistry: ReleasedPieceMapRegistry,
  stagedEntities: ReleasedEntityBoundsMap,
  id: number,
  index: number,
  prior: BoundingBox | undefined,
  box: BoundingBox,
): void {
  const stagedPieces = pieceMapRegistry.get(stagedEntities)?.get(id)?.get(index);
  if (!prior && !stagedPieces) return;
  let liveMap = pieceMapRegistry.get(liveEntities);
  if (!liveMap) pieceMapRegistry.set(liveEntities, liveMap = new Map());
  let byModel = liveMap.get(id);
  if (!byModel) liveMap.set(id, byModel = new Map());
  const existing = byModel.get(index);
  if (existing) {
    if (stagedPieces) existing.push(...stagedPieces);
    else existing.push(box);
  } else if (prior) {
    byModel.set(index, stagedPieces ? [prior, ...stagedPieces] : [prior, box]);
  } else if (stagedPieces) {
    byModel.set(index, [...stagedPieces]);
  }
}

/** Aggregate union AABB across surviving released models for `id`, placed at current model offsets. */
export function placedReleasedUnion(
  entities: ReleasedEntityBoundsMap,
  id: number,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
  hiddenModels?: ReadonlySet<number>,
): BoundingBox | undefined {
  const groups = entities.get(id);
  if (!groups) return undefined;
  let merged: BoundingBox | undefined;
  for (const [index, box] of groups) {
    if (hiddenModels?.has(index)) continue;
    const shifted = shiftBoundingBox(box, offsetOf(index));
    merged = merged ? unionBox(merged, shifted) : shifted;
  }
  return merged;
}

/** Per-piece/per-model placed released flat bounds for `id`, or `undefined` when `id` has no retained entries. */
export function placedReleasedBoxes(
  entities: ReleasedEntityBoundsMap,
  pieceMap: ReleasedEntityPiecesMap | undefined,
  id: number,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
  hiddenModels?: ReadonlySet<number>,
): BoundingBox[] | undefined {
  const groups = entities.get(id);
  if (!groups) return undefined;
  const byModel = pieceMap?.get(id);
  const boxes: BoundingBox[] = [];
  for (const [index, box] of groups) {
    if (hiddenModels?.has(index)) continue;
    const delta = offsetOf(index);
    const pieces = byModel?.get(index);
    if (pieces) {
      for (const piece of pieces) boxes.push(shiftBoundingBox(piece, delta));
    } else {
      boxes.push(shiftBoundingBox(box, delta));
    }
  }
  return boxes;
}

export interface ColdBoundsBucket {
  readonly coldMembers?: {
    readonly ids: ReadonlySet<number>;
    worldBoundsOf(
      id: number,
      offsetOf: (modelIndex: number) => readonly [number, number, number],
      hiddenModels?: ReadonlySet<number>,
    ): BoundingBox | null;
    worldBoxesOf?(
      id: number,
      offsetOf: (modelIndex: number) => readonly [number, number, number],
      hiddenModels?: ReadonlySet<number>,
    ): BoundingBox[] | undefined;
    hasModel?(id: number, modelIndex: number): boolean;
    sourceBoundsEntries?(): Iterable<[number, ReadonlyMap<number, BoundingBox>]>;
    sourcePieceBoundsOf?(id: number): ReadonlyMap<number, readonly BoundingBox[]> | undefined;
  };
}

/** Merge two optional bounding boxes. */
export function mergeOptionalBoxes(a: BoundingBox | null | undefined, b: BoundingBox | null | undefined): BoundingBox | null {
  if (a && b) return unionBox(a, b);
  return a ?? b ?? null;
}

/** Placed world AABB across all cold buckets for `id`, or `null` when none hold it. */
export function coldFlatBoundsOf(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  id: number,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
  hiddenModels?: ReadonlySet<number>,
): BoundingBox | null {
  if (coldBuckets.size === 0) return null;
  let merged: BoundingBox | null = null;
  for (const key of coldBuckets) {
    const box = buckets.get(key)?.coldMembers?.worldBoundsOf(id, offsetOf, hiddenModels);
    if (box) merged = merged ? unionBox(merged, box) : box;
  }
  return merged;
}

/** Union world AABB across every cold bucket at current model offsets, or `null` when no cold buckets hold bounds. */
export function coldFlatSceneBounds(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
): BoundingBox | null {
  if (coldBuckets.size === 0) return null;
  let merged: BoundingBox | null = null;
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    for (const eid of members.ids) {
      const box = members.worldBoundsOf(eid, offsetOf);
      if (box) merged = merged ? unionBox(merged, box) : box;
    }
  }
  return merged;
}

/** Per-piece/per-model placed world AABBs across all cold buckets for `id`, or `undefined` when none hold it. */
export function coldFlatBoxesOf(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  id: number,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
  hiddenModels?: ReadonlySet<number>,
): BoundingBox[] | undefined {
  if (coldBuckets.size === 0) return undefined;
  let boxes: BoundingBox[] | undefined;
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    const part = members.worldBoxesOf
      ? members.worldBoxesOf(id, offsetOf, hiddenModels)
      : (() => { const b = members.worldBoundsOf(id, offsetOf); return b ? [b] : undefined; })();
    if (!part) continue;
    if (!boxes) boxes = [...part];
    else boxes.push(...part);
  }
  return boxes;
}

/** Per-piece/per-model placed released and cold flat bounds for `id`, or `undefined` when neither holds it. */
export function retainedFlatBoxesOf(
  translations: {
    get(modelIndex?: number): readonly [number, number, number];
    releasedEntityBoxes(id: number, hiddenModels?: ReadonlySet<number>): BoundingBox[] | undefined;
  },
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  id: number,
  hiddenModels?: ReadonlySet<number>,
): BoundingBox[] | undefined {
  const released = translations.releasedEntityBoxes(id, hiddenModels);
  const cold = coldBuckets.size > 0
    ? coldFlatBoxesOf(buckets, coldBuckets, id, (m) => translations.get(m), hiddenModels)
    : undefined;
  if (!released && !cold) return undefined;
  if (!cold) return released;
  if (!released) return cold;
  return [...released, ...cold];
}

/** Express ids holding cold flat pieces owned by `modelIndex`. */
export function coldFlatEntityIds(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  modelIndex: number,
): number[] {
  if (coldBuckets.size === 0) return [];
  const ids: number[] = [];
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members?.hasModel) continue;
    for (const eid of members.ids) {
      if (members.hasModel(eid, modelIndex)) ids.push(eid);
    }
  }
  return ids;
}

/** Preserve cold flat source bounds into released-entity tracking and fold placed boxes into `bounds` before CPU release. */
export function retainColdFlatBounds(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  bounds: Pick<Map<number, BoundingBox>, 'get' | 'set'>,
  translations: {
    get(modelIndex?: number): readonly [number, number, number];
    unionReleasedSourceBounds(
      id: number,
      byModel: ReadonlyMap<number, BoundingBox>,
      piecesByModel?: ReadonlyMap<number, readonly BoundingBox[]>,
    ): void;
  },
): void {
  if (coldBuckets.size === 0) return;
  const offsetOf = (m: number) => translations.get(m);
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    if (members.sourceBoundsEntries) {
      for (const [eid, byModel] of members.sourceBoundsEntries()) {
        translations.unionReleasedSourceBounds(eid, byModel, members.sourcePieceBoundsOf?.(eid));
      }
    }
    for (const eid of members.ids) {
      const box = members.worldBoundsOf(eid, offsetOf);
      if (!box) continue;
      const existing = bounds.get(eid);
      bounds.set(eid, existing ? unionBox(existing, box) : box);
    }
  }
}

/** Fold every cold bucket's placed flat bounds into `bounds` for non-suppressed instanced entities. */
export function restoreColdInstancedFlatBounds(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  instanced: ReadonlyMap<number, unknown>,
  suppressed: { has(id: number): boolean },
  bounds: Pick<Map<number, BoundingBox>, 'get' | 'set'>,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
): void {
  if (coldBuckets.size === 0) return;
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    for (const eid of members.ids) {
      if (!instanced.has(eid) || suppressed.has(eid)) continue;
      const box = members.worldBoundsOf(eid, offsetOf);
      if (!box) continue;
      const existing = bounds.get(eid);
      bounds.set(eid, existing ? unionBox(existing, box) : box);
    }
  }
}
