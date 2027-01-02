/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-walk decomposition traversal for the viewer's query adapter (#16138).
 *
 * Resolves unsaved relationship edits once at the start of the call via
 * `effectiveMutationRelationships`, indexes forward `IfcRelAggregates` and
 * `IfcRelNests` edges in call-local maps without `.includes()`, walks
 * breadth-first, and drops all temporary state on return.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractExactRelatedIds, type IfcDataStore } from '@ifc-lite/parser';
import type { EntityRef } from '@ifc-lite/sdk';
import { effectiveMutationRelationships } from './query-overlay-relations.js';

export function walkViewerDecomposition(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  ref: EntityRef,
  options?: { transitive?: boolean },
): EntityRef[] {
  if (view?.isDeleted(ref.expressId)) return [];
  const transitive =
    options !== null &&
    typeof options === 'object' &&
    !Array.isArray(options) &&
    options.transitive === true;

  const isDeleted = view ? (id: number) => view.isDeleted(id) : () => false;
  const effective = view ? effectiveMutationRelationships(store, view) : null;

  const aggOverlay = new Map<number, number[]>();
  const nestOverlay = new Map<number, number[]>();
  if (effective && effective.relationships.length > 0) {
    for (const rel of effective.relationships) {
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

  const superseded = effective?.supersededSourceIds;
  const isDeletedRel = superseded && superseded.size > 0
    ? (id: number) => isDeleted(id) || superseded.has(id)
    : isDeleted;

  const visited = new Set<number>(transitive ? [ref.expressId] : []);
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
        if (transitive) queue.push(target);
      }
      const overlayTargets = overlayMap.get(current);
      if (overlayTargets) {
        for (const target of overlayTargets) {
          if (visited.has(target)) continue;
          visited.add(target);
          out.push({ modelId: ref.modelId, expressId: target });
          if (transitive) queue.push(target);
        }
      }
    }
  }

  return out;
}
