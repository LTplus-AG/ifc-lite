/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Redirect incoming remote property/quantity edits addressed by a set's old
 * name when that set record was already renamed locally (#15089).
 */

import { getPriorSetNames, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

/**
 * Resolve the target set name for an incoming remote edit on `entityId`.
 * When no live set currently bears `setName`, check whether uniquely one live
 * set on `entityId` was renamed away from `setName` (either from its original
 * file name or across a multi-hop rename chain) and return its current name.
 */
export function resolveRemoteRenamedSetName(
  view: MutablePropertyView | null | undefined,
  store: IfcDataStore,
  entityId: number,
  setName: string,
  kind: 'property' | 'quantity',
): string {
  if (!view || !setName) return setName;
  const liveSets = kind === 'property'
    ? view.getForEntity(entityId).filter(set => !set.predefined)
    : view.getQuantitiesForEntity(entityId);
  if (liveSets.some(set => set.name === setName)) return setName;

  const matchedNames = new Set<string>();
  for (const set of liveSets) {
    const id = (set as { expressId?: number }).expressId;
    if (typeof id !== 'number') continue;
    const prior = getPriorSetNames(view, id);
    // STEP set records are indexed outside the entity table. A rename before
    // the first member edit has no pending row to remember the old name.
    const renamed = view.getPositionalMutationsForEntity(id)?.has(2)
      || view.getAttributeMutationsForEntity(id).some(edit => edit.name === 'Name');
    const fileName = store.entities?.getName?.(id) || (renamed ? store.getEntity(id)?.attributes[2] : undefined);
    if (prior.has(setName) || fileName === setName) {
      matchedNames.add(set.name);
    }
  }
  return matchedNames.size === 1 ? [...matchedNames][0] : setName;
}
