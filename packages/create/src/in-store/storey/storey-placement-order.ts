/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Consistent vertical ordering for storeys (#15348): reuses `storeyPlanFrame`
 * to read composed placement-chain IFC Z in world-frame metres. If every
 * storey of a building carries a usable placement, that building orders and
 * measures by placement Z; if any storey in the building lacks one (unplaced,
 * tilted, cyclic, or unreadable), that whole building falls back to
 * `IfcBuildingStorey.Elevation` so the two height systems are never mixed.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { storeyPlanFrame } from '../storey-plan-frame.js';

export interface PlacementOrderInput {
  readonly expressId: number;
  readonly elevation: number;
  readonly parentId: number | null;
}

export interface PlacementOrderOutput {
  readonly placementElevation: number;
  readonly usesPlacementElevation: boolean;
  /** Raw composed placement Z in world-frame metres when usable, else null. */
  readonly rawPlacement: number | null;
}

function rawPlacementZ(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  storeyId: number,
): number | null {
  const z = storeyPlanFrame(store, storeyId, view)?.elevation;
  return typeof z === 'number' && Number.isFinite(z) ? z : null;
}

/**
 * Compute consistent `placementElevation` and `usesPlacementElevation` per
 * building for a model's storeys, plus whether every storey in the model has a
 * usable placement (so cross-building ordering never mixes height systems).
 */
export function resolveStoreyPlacementHeights<T extends PlacementOrderInput>(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  rows: readonly T[],
): { readonly entries: Array<T & PlacementOrderOutput>; readonly allModelPlaced: boolean } {
  const raw = rows.map((row) => ({
    row,
    rawPlacement: rawPlacementZ(store, view, row.expressId),
  }));

  const byBuilding = new Map<number, typeof raw>();
  let hasAnyBuilding = false;
  for (const item of raw) {
    if (item.row.parentId === null) continue;
    hasAnyBuilding = true;
    const list = byBuilding.get(item.row.parentId);
    if (list) list.push(item); else byBuilding.set(item.row.parentId, [item]);
  }
  const hasCollapsedPlaceholderZ = (items: typeof raw): boolean => {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (Math.abs(items[i].row.elevation - items[j].row.elevation) > 1e-3
          && Math.abs(items[i].rawPlacement! - items[j].rawPlacement!) <= 1e-3) return true;
      }
    }
    return false;
  };
  const buildingUsesPlacement = new Map<number, boolean>();
  for (const [parentId, items] of byBuilding) {
    buildingUsesPlacement.set(
      parentId,
      items.every((item) => item.rawPlacement !== null) && !hasCollapsedPlaceholderZ(items),
    );
  }
  const allUnparentedUsable = raw.every((item) => item.rawPlacement !== null) && !hasCollapsedPlaceholderZ(raw);

  const entries = raw.map(({ row, rawPlacement }) => {
    const usesPlacementElevation = row.parentId !== null
      ? Boolean(buildingUsesPlacement.get(row.parentId))
      : (hasAnyBuilding ? rawPlacement !== null : allUnparentedUsable);
    return {
      ...row,
      rawPlacement,
      usesPlacementElevation,
      placementElevation: usesPlacementElevation ? rawPlacement! : row.elevation,
    };
  });
  const allModelPlaced = entries.every((entry) => entry.usesPlacementElevation);

  return { entries, allModelPlaced };
}
