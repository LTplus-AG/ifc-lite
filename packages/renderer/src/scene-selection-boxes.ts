/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visible selection-box resolution and per-piece iteration for CPU raycast and
 * rectangle selection across warm, cold, released, and instanced geometry.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { BoundingBox } from './scene-raycaster.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';
import { instanceWorldBox } from './scene-instance-bounds.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import type { ModelTranslations } from './model-translation.js';
import {
  coldFlatBoundsOf,
  mergeOptionalBoxes,
  retainedFlatBoxesOf,
  unionBox,
  type ColdBoundsBucket,
} from './released-entity-bounds.js';

const EMPTY_HIDDEN_MODELS: ReadonlySet<number> = new Set();

function allColdFlatEntityIds(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
): Set<number> {
  const ids = new Set<number>();
  if (coldBuckets.size === 0) return ids;
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    for (const eid of members.ids) ids.add(eid);
  }
  return ids;
}

/** Yield per-piece/per-model `[expressId, box]` entries across all cold buckets, respecting `hiddenModels`. */
export function* coldFlatBoxEntries(
  buckets: ReadonlyMap<string, ColdBoundsBucket>,
  coldBuckets: ReadonlySet<string>,
  offsetOf: (modelIndex: number) => readonly [number, number, number],
  hiddenModels?: ReadonlySet<number>,
): IterableIterator<readonly [number, BoundingBox]> {
  if (coldBuckets.size === 0) return;
  for (const key of coldBuckets) {
    const members = buckets.get(key)?.coldMembers;
    if (!members) continue;
    for (const eid of members.ids) {
      const boxes = members.worldBoxesOf
        ? members.worldBoxesOf(eid, offsetOf, hiddenModels)
        : (() => { const b = members.worldBoundsOf(eid, offsetOf, hiddenModels); return b ? [b] : undefined; })();
      if (!boxes) continue;
      for (const box of boxes) yield [eid, box];
    }
  }
}

export interface SelectionBoxSceneHost {
  readonly modelTranslations: ModelTranslations;
  readonly buckets: ReadonlyMap<string, ColdBoundsBucket>;
  readonly coldBuckets: ReadonlySet<string>;
}

/** Filter CPU selection bounding boxes to exclude occurrences belonging to hidden direct-snapshot models (before and after release). */
export function filterVisibleSelectionBoxes(
  boxes: Map<number, BoundingBox>,
  hiddenModels: ReadonlySet<number>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
  releasedFlat?: (id: number) => BoundingBox | undefined,
  hasRetainedFlat?: (id: number) => boolean,
  extraIds?: Iterable<number>,
): Map<number, BoundingBox> {
  const out = new Map<number, BoundingBox>();
  for (const [eid, box] of boxes) {
    const occ = instancedEntityMap.get(eid);
    const warmPieces = meshDataMap.get(eid);
    const hasHiddenOcc = occ?.some((o) => hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) ?? false;
    const hasHiddenWarm = warmPieces?.some((p) => hiddenModels.has(p.modelIndex ?? 0)) ?? false;
    if (!hasHiddenOcc && !hasHiddenWarm && !hasRetainedFlat?.(eid)) { out.set(eid, box); continue; }
    const warmBox = warmPieces ? worldAabbFromPieces(warmPieces.filter((p) => !hiddenModels.has(p.modelIndex ?? 0)), eid) : null;
    const releasedBox = releasedFlat?.(eid);
    const flatBox = warmBox && releasedBox ? unionBox(warmBox, releasedBox) : (warmBox ?? releasedBox);
    if (flatBox) out.set(eid, flatBox);
    if (occ) {
      for (const o of occ) {
        if (hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) continue;
        const cpu = cpuTemplates[o.templateIndex];
        if (!cpu) continue;
        instanceWorldBox(cpu, new DataView(cpu.instanceData), o.byteOffset, cpu.canonicalAnchors, out, eid);
      }
    }
  }
  if (extraIds && releasedFlat) {
    for (const eid of extraIds) {
      if (boxes.has(eid) || out.has(eid)) continue;
      const flatBox = releasedFlat(eid);
      if (flatBox) out.set(eid, flatBox);
    }
  }
  return out;
}

/**
 * Yield visible `[expressId, box]` entries for CPU raycast/rect selection,
 * keeping each surviving flat piece (warm, cold, or released) and visible
 * instanced occurrence as its own box so disjoint models or pieces sharing an
 * expressId do not form a single void-spanning AABB.
 */
export function* filterVisibleSelectionBoxEntries(
  boxes: Map<number, BoundingBox>,
  hiddenModels: ReadonlySet<number>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
  retainedFlatBoxes?: (id: number) => readonly BoundingBox[] | undefined,
  extraIds?: Iterable<number>,
): IterableIterator<readonly [number, BoundingBox]> {
  const scratch = new Map<number, BoundingBox>();
  for (const [eid, box] of boxes) {
    const warmPieces = meshDataMap.get(eid);
    const retainedFlat = retainedFlatBoxes?.(eid);
    const occ = instancedEntityMap.get(eid);
    const warmCount = warmPieces?.length ?? 0;
    const occCount = occ?.length ?? 0;
    if (warmCount === 0 && retainedFlat === undefined && occCount === 0) { yield [eid, box]; continue; }
    if (warmPieces && warmPieces.length === 1 && retainedFlat === undefined && occCount === 0 && !hiddenModels.has(warmPieces[0].modelIndex ?? 0)) {
      yield [eid, box];
      continue;
    }
    if (warmCount === 0 && retainedFlat === undefined && occ && occ.length === 1 && !hiddenModels.has(templates[occ[0].templateIndex]?.modelIndex ?? -1)) {
      yield [eid, box];
      continue;
    }
    if (warmPieces) {
      for (const piece of warmPieces) {
        if (hiddenModels.has(piece.modelIndex ?? 0)) continue;
        const pieceBox = worldAabbFromPieces([piece], eid);
        if (pieceBox) yield [eid, pieceBox];
      }
    }
    if (retainedFlat) {
      for (const flatBox of retainedFlat) yield [eid, flatBox];
    }
    if (occ) {
      for (const o of occ) {
        if (hiddenModels.has(templates[o.templateIndex]?.modelIndex ?? -1)) continue;
        const cpu = cpuTemplates[o.templateIndex];
        if (!cpu) continue;
        scratch.clear();
        instanceWorldBox(cpu, new DataView(cpu.instanceData), o.byteOffset, cpu.canonicalAnchors, scratch, eid);
        const occBox = scratch.get(eid);
        if (occBox) yield [eid, occBox];
      }
    }
  }
  if (extraIds && retainedFlatBoxes) {
    const seen = new Set<number>();
    for (const eid of extraIds) {
      if (boxes.has(eid) || seen.has(eid)) continue;
      seen.add(eid);
      const retainedFlat = retainedFlatBoxes(eid);
      if (!retainedFlat) continue;
      for (const flatBox of retainedFlat) yield [eid, flatBox];
    }
  }
}

/** Resolve visible selection boxes, including unprimed cold-only entities when `coldBuckets` is non-empty. */
export function resolveVisibleSelectionBoxes(
  scene: SelectionBoxSceneHost,
  hidden: ReadonlySet<number> | null,
  boxes: Map<number, BoundingBox>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
): Map<number, BoundingBox> {
  const hasCold = scene.coldBuckets.size > 0;
  if (!hidden && !hasCold) return boxes;
  const offsetOf = (m: number) => scene.modelTranslations.get(m);
  if (!hidden) {
    const out = new Map<number, BoundingBox>(boxes);
    for (const key of scene.coldBuckets) {
      const members = scene.buckets.get(key)?.coldMembers;
      if (!members) continue;
      for (const eid of members.ids) {
        const coldBox = members.worldBoundsOf(eid, offsetOf);
        if (!coldBox) continue;
        const prior = out.get(eid);
        out.set(eid, prior ? unionBox(prior, coldBox) : coldBox);
      }
    }
    return out;
  }
  const coldIds = hasCold ? allColdFlatEntityIds(scene.buckets, scene.coldBuckets) : undefined;
  return filterVisibleSelectionBoxes(
    boxes, hidden, meshDataMap, instancedEntityMap, templates, cpuTemplates,
    (id) => mergeOptionalBoxes(
      scene.modelTranslations.releasedEntityBounds(id, hidden),
      hasCold ? coldFlatBoundsOf(scene.buckets, scene.coldBuckets, id, offsetOf, hidden) : null,
    ) ?? undefined,
    (id) => scene.modelTranslations.hasReleasedEntity(id) || (coldIds?.has(id) ?? false),
    coldIds,
  );
}

/** Resolve per-piece visible selection entries across warm, cold, released, and instanced geometry. */
export function resolveVisibleSelectionBoxEntries(
  scene: SelectionBoxSceneHost,
  hidden: ReadonlySet<number> | null,
  boxes: Map<number, BoundingBox>,
  meshDataMap: ReadonlyMap<number, MeshData[]>,
  instancedEntityMap: ReadonlyMap<number, readonly InstancedOccurrence[]>,
  templates: readonly (InstancedTemplateGPU | undefined)[],
  cpuTemplates: readonly (InstancedTemplateCpu | undefined)[],
): Iterable<readonly [number, BoundingBox]> {
  const hasCold = scene.coldBuckets.size > 0;
  if (!hidden && !hasCold && !scene.modelTranslations.hasReleasedPieceBoxes(instancedEntityMap, meshDataMap)) return boxes;
  const hiddenSet = hidden ?? EMPTY_HIDDEN_MODELS;
  const hiddenArg = hidden ?? undefined;
  const coldIds = hasCold ? allColdFlatEntityIds(scene.buckets, scene.coldBuckets) : undefined;
  return filterVisibleSelectionBoxEntries(
    boxes, hiddenSet, meshDataMap, instancedEntityMap, templates, cpuTemplates,
    (id) => hasCold
      ? retainedFlatBoxesOf(scene.modelTranslations, scene.buckets, scene.coldBuckets, id, hiddenArg)
      : scene.modelTranslations.releasedEntityBoxes(id, hiddenArg),
    coldIds,
  );
}
