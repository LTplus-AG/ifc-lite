/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveEffectiveRelationshipOverlay, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';

/** The relationships this session created or edited, as an export writes them. Reads every one of them. */
export function effectiveRelationshipOverlay(
  store: IfcDataStore,
  view: MutablePropertyView,
  effective: EffectiveEntityIndex | null,
): EffectiveRelationshipOverlay {
  return resolveEffectiveRelationshipOverlay(store, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => {
      const ids = new Set<number>([
        ...view.getTypeMutations().keys(),
        ...view.getAttributeMutationsByEntity().keys(),
      ]);
      // Positional edits may deliberately skip undo history. Ask the live
      // overlay for each effective IfcRel record rather than replaying history.
      for (const [type, relationIds] of effective?.byType ?? []) {
        if (!type.startsWith('IFCREL')) continue;
        for (const id of relationIds) {
          if (view.getPositionalMutationsForEntity(id)?.size) ids.add(id);
        }
      }
      return [...ids].filter(id => !view.isDeleted(id));
    },
    namedAttributes: id => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: id => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: id => view.getEntityTypeMutation(id)?.newType,
    isDeleted: id => view.isDeleted(id),
  });
}
