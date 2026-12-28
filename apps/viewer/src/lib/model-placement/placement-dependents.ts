/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { gridPlacementDependents } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph as graph } from '../../../../../packages/create/src/in-store/edit/placement-graph.js';
import { effectiveGridPlacementOwner } from '../../../../../packages/export/src/entity-subgraph.js';

/** The shared placement traversal with the viewer's implicit grid bindings. */
export function placementGraph(store: IfcDataStore, view: MutablePropertyView | null) {
  let owner: ReturnType<typeof effectiveGridPlacementOwner> | undefined;
  return graph(store, view, {
    dependents: (gridIds) => gridPlacementDependents(store, view, gridIds),
    owner: (placementId) => (owner ??= effectiveGridPlacementOwner(store, view))(placementId),
  });
}
