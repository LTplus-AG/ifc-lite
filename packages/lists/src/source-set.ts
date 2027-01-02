/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ListDataProvider, ListDefinition, PropertyCondition } from './types.js';

// ============================================================================
// Source Set Resolution
// ============================================================================

function uniqueIds(ids: readonly number[]): number[] {
  if (ids.length <= 1) return ids.length === 0 ? [] : [ids[0]];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function resolveSourceSet(
  definition: ListDefinition,
  provider: ListDataProvider,
  modelId: string,
  createMatcher: (conditions: PropertyCondition[], provider: ListDataProvider) => (id: number) => boolean,
  capturedExpressIds?: ReadonlySet<number>,
): number[] {
  const { entityTypes, legacyConditions = [], expressIdsByModel } = definition;

  let entityIds: number[];
  if (expressIdsByModel) {
    // Explicit snapshot scope (e.g. from a filter result) — target exactly
    // the ids captured FOR THIS model. Keyed by model so a federated list
    // never picks up a foreign model's element that happens to share a
    // local express ID. Deduplicate in first-seen order before validating.
    const snapshot = uniqueIds(expressIdsByModel[modelId] ?? []);
    entityIds = snapshot.filter((id) => provider.getEntityTypeName(id) !== '');
  } else if (entityTypes.length === 0) {
    // No class constraint — target every element in the model. Requires
    // the provider to enumerate all ids; older providers without it
    // resolve to an empty set rather than throwing.
    entityIds = uniqueIds(provider.getAllEntityIds?.() ?? []);
  } else {
    // Collect unique entity IDs in first-seen order across selected types.
    const seenTypes = new Set<number>();
    const seenIds = new Set<number>();
    entityIds = [];
    for (const type of entityTypes) {
      if (seenTypes.has(type)) continue;
      seenTypes.add(type);
      for (const id of provider.getEntitiesByType(type)) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        entityIds.push(id);
      }
    }
  }

  if (definition.capturedScope) {
    const captured = capturedExpressIds ?? provider.resolveCapturedScope?.(definition.capturedScope, modelId);
    if (!captured) throw new Error('This provider cannot resolve the captured file and entity scope. Nothing was run.');
    entityIds = entityIds.filter(id => captured.has(id));
  }

  // Apply conditions as filters
  if (legacyConditions.length === 0) {
    return entityIds;
  }

  const matches = createMatcher(legacyConditions, provider);
  return entityIds.filter(matches);
}
