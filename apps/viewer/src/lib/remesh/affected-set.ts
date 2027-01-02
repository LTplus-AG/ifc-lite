/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { expandAffectedSet as expandRemeshContext, type RemeshCause } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph } from '@/lib/model-placement/placement-dependents';

export type { RemeshCause };

export function expandAffectedSet(store: IfcDataStore, view: MutablePropertyView | null, ids: Iterable<number>, cause: RemeshCause): Set<number> {
  if (cause !== 'hostsChanged') return expandRemeshContext(store, view, ids, cause);
  const roots = [...ids];
  const carried = placementGraph(store, view).dependents(roots);
  return expandRemeshContext(store, view, [...roots, ...carried], cause);
}
