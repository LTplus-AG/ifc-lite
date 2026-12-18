/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which IfcGridAxis belongs to which IfcGrid (#14108).
 *
 * An IfcGridAxis is not an IfcRoot: it has no GlobalId, no row in the entity
 * table and no IfcRelAggregates edge to its grid. The only link is the grid's
 * own UAxes / VAxes / WAxes lists. The symbolic overlay draws and names the
 * AXIS as the owner of every line and bubble, while the trees and the spatial
 * structure hold the GRID, so both sides need this map: the class tree to list
 * a grid's axes, and the overlay to drop them when their grid is hidden.
 */

import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { derivedState } from '@/lib/derived-state';
import { asExpressIdRef } from '@/lib/placement-edit';
import { isAsyncHydratingDataStore } from '@/lib/unbounded/use-unbounded-hydration';
import { readEffectiveEntity } from '@/hooks/levelStoreys';

export interface GridAxisMember {
  expressId: number;
  /** IfcGridAxis.AxisTag ('A', '1'); empty when unauthored. */
  AxisTag: string;
}

export interface GridAxisOwners {
  /** IfcGrid express id to its axes, in UAxes, VAxes, WAxes order. */
  axesOf: ReadonlyMap<number, readonly GridAxisMember[]>;
  /** IfcGridAxis express id to the IfcGrid that lists it. */
  gridOf: ReadonlyMap<number, number>;
}

/** IfcGrid.UAxes, VAxes, WAxes: the same positions in every schema version. */
const AXIS_LIST_SLOTS = [7, 8, 9] as const;

const NO_GRIDS: GridAxisOwners = { axesOf: new Map(), gridOf: new Map() };

const unedited = new WeakMap<IfcDataStore, GridAxisOwners>();

function readOwners(store: IfcDataStore, view: MutablePropertyView | null): GridAxisOwners {
  const axesOf = new Map<number, readonly GridAxisMember[]>();
  const gridOf = new Map<number, number>();
  for (const { expressId: gridId } of iterateEffectiveEntityIds(store, view, ['IFCGRID'])) {
    const grid = readEffectiveEntity(store, gridId, view);
    if (!grid) continue;
    const axes: GridAxisMember[] = [];
    for (const slot of AXIS_LIST_SLOTS) {
      const list = grid.attributes[slot];
      if (!Array.isArray(list)) continue;
      for (const ref of list) {
        const axisId = asExpressIdRef(ref);
        if (axisId === null || gridOf.has(axisId)) continue;
        const axis = readEffectiveEntity(store, axisId, view);
        if (axis?.type.toUpperCase() !== 'IFCGRIDAXIS') continue;
        const tag = axis.attributes[0];
        gridOf.set(axisId, gridId);
        axes.push({ expressId: axisId, AxisTag: typeof tag === 'string' ? tag : '' });
      }
    }
    axesOf.set(gridId, axes);
  }
  return { axesOf, gridOf };
}

/** The grid/axis ownership of one model's current session. Computed once per
 *  store and edit state, so a tree build or a hide costs no source re-read. A
 *  store without an index, or that hydrates on demand, lists none. */
export function gridAxisOwners(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): GridAxisOwners {
  if (!store.entityIndex || isAsyncHydratingDataStore(store)) return NO_GRIDS;
  if (view) return derivedState(store, view, 'grid-axis-owners', (tracked) => readOwners(store, tracked));
  let owners = unedited.get(store);
  if (!owners) unedited.set(store, owners = readOwners(store, null));
  return owners;
}
