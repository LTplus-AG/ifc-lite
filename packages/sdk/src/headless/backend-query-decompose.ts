/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-walk decomposition traversal for headless query backends (#16138).
 *
 * Resolves unsaved relationship edits once at the start of the call, indexes
 * forward `IfcRelAggregates` and `IfcRelNests` edges into call-local maps,
 * walks breadth-first without `.includes()`, and drops every temporary index
 * when the call returns.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractExactRelatedIds,
  resolveEffectiveRelationshipOverlay,
  type EffectiveRelationshipOverlay,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { EntityRef } from '../types.js';

export function resolveHeadlessDecomposeOverlay(
  store: IfcDataStore,
  view: MutablePropertyView | null,
): EffectiveRelationshipOverlay | null {
  if (!view || !view.hasPendingChanges()) return null;
  return resolveEffectiveRelationshipOverlay(store, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => view.getEffectiveChanges().map((change) => change.entityId),
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  });
}

export function walkDecomposes(
  store: IfcDataStore,
  ref: EntityRef,
  overlay: EffectiveRelationshipOverlay | null,
  isDeleted: (expressId: number) => boolean,
): EntityRef[] {
  if (isDeleted(ref.expressId)) return [];

  const aggOverlay = new Map<number, number[]>();
  const nestOverlay = new Map<number, number[]>();
  if (overlay && overlay.relationships.length > 0) {
    for (const rel of overlay.relationships) {
      const upper = rel.relationshipType.toUpperCase();
      const bucket = upper === 'IFCRELAGGREGATES'
        ? aggOverlay
        : upper === 'IFCRELNESTS'
          ? nestOverlay
          : null;
      if (!bucket) continue;
      const seenRelating = rel.relating.length > 1 ? new Set<number>() : null;
      for (const parentId of rel.relating) {
        if (seenRelating) {
          if (seenRelating.has(parentId)) continue;
          seenRelating.add(parentId);
        }
        let targets = bucket.get(parentId);
        if (!targets) {
          targets = [];
          bucket.set(parentId, targets);
        }
        for (const childId of rel.related) {
          if (!isDeleted(childId)) targets.push(childId);
        }
      }
    }
  }

  const superseded = overlay?.supersededSourceIds;
  const isDeletedRel = superseded && superseded.size > 0
    ? (id: number) => isDeleted(id) || superseded.has(id)
    : isDeleted;

  const visited = new Set<number>([ref.expressId]);
  const queue: number[] = [ref.expressId];
  const out: EntityRef[] = [];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];
    for (const [relType, overlayMap] of [
      ['IfcRelAggregates', aggOverlay],
      ['IfcRelNests', nestOverlay],
    ] as const) {
      for (const target of extractExactRelatedIds(store, current, relType, 'forward', isDeletedRel)) {
        if (isDeleted(target) || visited.has(target)) continue;
        visited.add(target);
        out.push({ modelId: ref.modelId, expressId: target });
        queue.push(target);
      }
      const overlayTargets = overlayMap.get(current);
      if (overlayTargets) {
        for (const target of overlayTargets) {
          if (visited.has(target)) continue;
          visited.add(target);
          out.push({ modelId: ref.modelId, expressId: target });
          queue.push(target);
        }
      }
    }
  }

  return out;
}

/** The same walk through `related`, for a pending overlay that comes without a mutation view. */
export function walkRelatedParts(
  ref: EntityRef,
  related: (ref: EntityRef, relType: string, direction: 'forward' | 'inverse') => EntityRef[],
): EntityRef[] {
  const visited = new Set<number>([ref.expressId]);
  const queue: EntityRef[] = [ref];
  const out: EntityRef[] = [];
  for (let head = 0; head < queue.length; head++) {
    for (const relType of ['IfcRelAggregates', 'IfcRelNests']) {
      for (const part of related(queue[head], relType, 'forward')) {
        if (visited.has(part.expressId)) continue;
        visited.add(part.expressId);
        out.push(part);
        queue.push(part);
      }
    }
  }
  return out;
}
