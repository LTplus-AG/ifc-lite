/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import type { EntityRef, FederatedModel } from '@/store/types';

/** A search hit can outlive its model. Its local id can also exist in the next active model. */
export function selectedParametricScene(
  selected: EntityRef | null,
  models: ReadonlyMap<string, FederatedModel>,
  activeStore: IfcDataStore | null | undefined,
) {
  if (!selected) return undefined;
  const store = selected.modelId === 'legacy'
    ? (models.size === 0 ? activeStore : undefined)
    : models.get(selected.modelId)?.ifcDataStore;
  const scene = (store as IfcxDataStore | null | undefined)?.parametric;
  return scene?.expressIds.has(selected.expressId) ? scene : undefined;
}
