/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Consistent vertical ordering for storeys (#15348): reuses `storeyPlanFrame`
 * to read composed placement-chain IFC Z in world-frame metres. If every
 * storey of a building carries a usable placement and no two storeys with
 * distinct `Elevation` (> 1 mm) collapse onto one placeholder Z (< 0.1 mm),
 * that building orders and measures by placement Z; otherwise that whole
 * building falls back to `IfcBuildingStorey.Elevation`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { AnchorEntityReader } from '../resolve-anchor.js';
import { storeyPlanFrames } from '../storey-plan-frame.js';
import type { StoreyInventory, StoreyRecord } from './storey-model.js';
import type { StoreyRefusal } from './storey-validation.js';

/** Below `MIN_STOREY_SPACING` (1 mm) so an exact 1 mm gap is never treated as collapsed. */
export const PLACEHOLDER_Z_EPS = 1e-4;
/** Strictly below `MIN_STOREY_SPACING` (1 mm) so a legal 1 mm Elevation gap keeps placeholder fallback. */
const DISTINCT_ELEVATION_EPS = 1e-4;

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
  /** True when EVERY storey of the building shares one placeholder placement Z. */
  readonly collapsedPlaceholderZ: boolean;
}

const placeholderRecords = new WeakSet<StoreyRecord>();
const rawPlacementRecords = new WeakMap<StoreyRecord, number | null>();
const cachedBuildingSiblings = new WeakMap<StoreyInventory, Map<number, readonly StoreyRecord[]>>();

export function markPlaceholderFallbackStorey(record: StoreyRecord, collapsed: boolean, rawPlacement: number | null = null): StoreyRecord {
  if (collapsed) placeholderRecords.add(record);
  rawPlacementRecords.set(record, rawPlacement);
  return record;
}

/** True when `record` belongs to a building where every storey shares one placeholder placement Z. */
export function isPlaceholderFallbackStorey(record: StoreyRecord): boolean {
  return placeholderRecords.has(record);
}

/**
 * In a building that fell back to `Elevation` because a subset of its storeys
 * share one placement Z (e.g. structural and finished floor records), refuse
 * edits that eliminate the last coincident pair: doing so would flip the
 * building to placement ordering and change or invert the saved gap on reread.
 */
export function splitCollapsedPairRefusal(inventory: StoreyInventory, deltas: ReadonlyMap<number, number>): StoreyRefusal | null {
  const hasAnyBuilding = inventory.storeys.some((s) => s.parentId !== null);
  const byGroup = new Map<number | string, StoreyRecord[]>();
  for (const s of inventory.storeys) {
    if (s.usesPlacementElevation || isPlaceholderFallbackStorey(s)) continue;
    if (s.parentId === null && hasAnyBuilding) continue;
    const key = s.parentId !== null ? s.parentId : 'unparented';
    const list = byGroup.get(key);
    if (list) list.push(s); else byGroup.set(key, [s]);
  }
  for (const group of byGroup.values()) {
    const before = group.map((s) => ({
      row: { expressId: s.expressId, elevation: s.elevation, parentId: s.parentId },
      rawPlacement: rawPlacementRecords.get(s) ?? null,
    }));
    // A building with an unplaced storey stays on Elevation regardless of edits.
    if (!before.every((item) => item.rawPlacement !== null)) continue;
    if (!hasCollapsedPlaceholderZ(before)) continue;
    const after = before.map((item) => {
      const d = deltas.get(item.row.expressId) ?? 0;
      return {
        row: { ...item.row, elevation: item.row.elevation + d },
        rawPlacement: item.rawPlacement! + d,
      };
    });
    if (hasCollapsedPlaceholderZ(after)) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (Math.abs(before[i].row.elevation - before[j].row.elevation) > DISTINCT_ELEVATION_EPS
          && Math.abs(before[i].rawPlacement! - before[j].rawPlacement!) < PLACEHOLDER_Z_EPS) {
          return {
            code: 'dependent',
            elementIds: [group[i].expressId, group[j].expressId],
            message: `${group[i].Name} and ${group[j].Name} share one placement height despite different Elevation values; moving them by different amounts would make their saved placement gap disagree with their Elevation gap`,
          };
        }
      }
    }
  }
  return null;
}

function finiteElevation(z: number | undefined): number | null {
  return typeof z === 'number' && Number.isFinite(z) ? z : null;
}

function hasCollapsedPlaceholderZ(
  items: ReadonlyArray<{ readonly row: PlacementOrderInput; readonly rawPlacement: number | null }>,
): boolean {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (Math.abs(items[i].row.elevation - items[j].row.elevation) > DISTINCT_ELEVATION_EPS
        && Math.abs(items[i].rawPlacement! - items[j].rawPlacement!) < PLACEHOLDER_Z_EPS) return true;
    }
  }
  return false;
}

function allShareOnePlaceholderZ(
  items: ReadonlyArray<{ readonly row: PlacementOrderInput; readonly rawPlacement: number | null }>,
): boolean {
  if (items.length < 2) return false;
  const first = items[0].rawPlacement!;
  return items.every((item) => Math.abs(item.rawPlacement! - first) < PLACEHOLDER_Z_EPS);
}

/**
 * Compute consistent `placementElevation` and `usesPlacementElevation` per
 * building for a model's storeys, plus whether every storey in the model uses
 * placement elevations.
 */
export function resolveStoreyPlacementHeights<T extends PlacementOrderInput>(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  rows: readonly T[],
  reader?: AnchorEntityReader,
): { readonly entries: Array<T & PlacementOrderOutput>; readonly allModelPlaced: boolean } {
  const frames = storeyPlanFrames(store, rows.map((row) => row.expressId), view, reader);
  const raw = rows.map((row) => ({
    row,
    rawPlacement: finiteElevation(frames.get(row.expressId)?.elevation),
  }));

  const byBuilding = new Map<number, typeof raw>();
  let hasAnyBuilding = false;
  for (const item of raw) {
    if (item.row.parentId === null) continue;
    hasAnyBuilding = true;
    const list = byBuilding.get(item.row.parentId);
    if (list) list.push(item); else byBuilding.set(item.row.parentId, [item]);
  }

  const buildingState = new Map<number, { usesPlacement: boolean; collapsed: boolean }>();
  for (const [parentId, items] of byBuilding) {
    const allPlaced = items.every((item) => item.rawPlacement !== null);
    const hasCollapsedPair = allPlaced && hasCollapsedPlaceholderZ(items);
    const collapsed = hasCollapsedPair && allShareOnePlaceholderZ(items);
    buildingState.set(parentId, { usesPlacement: allPlaced && !hasCollapsedPair, collapsed });
  }
  const unparentedAllPlaced = !hasAnyBuilding && raw.every((item) => item.rawPlacement !== null);
  const unparentedCollapsedPair = unparentedAllPlaced && hasCollapsedPlaceholderZ(raw);
  const unparentedCollapsed = unparentedCollapsedPair && allShareOnePlaceholderZ(raw);

  const entries = raw.map(({ row, rawPlacement }) => {
    let usesPlacementElevation: boolean;
    let collapsedPlaceholderZ = false;
    if (row.parentId !== null) {
      const state = buildingState.get(row.parentId)!;
      usesPlacementElevation = state.usesPlacement;
      collapsedPlaceholderZ = state.collapsed;
    } else if (hasAnyBuilding) {
      usesPlacementElevation = rawPlacement !== null;
    } else {
      usesPlacementElevation = unparentedAllPlaced && !unparentedCollapsedPair;
      collapsedPlaceholderZ = unparentedCollapsed;
    }
    return {
      ...row,
      rawPlacement,
      usesPlacementElevation,
      collapsedPlaceholderZ,
      placementElevation: usesPlacementElevation ? rawPlacement! : row.elevation,
    };
  });
  const allModelPlaced = entries.every((entry) => entry.usesPlacementElevation);

  return { entries, allModelPlaced };
}

/**
 * Sort storeys bottom-to-top. When every building uses placement heights, all
 * storeys sort globally by `placementElevation`; when any building falls back,
 * each building still keeps its own internal `placementElevation` order so a
 * placed building is never inverted by another building's fallback.
 */
export function sortStoreysConsistently<T extends Pick<StoreyRecord, 'expressId' | 'elevation' | 'placementElevation' | 'parentId'>>(
  storeys: readonly T[],
  allModelPlaced: boolean,
): T[] {
  const byPlacement = (a: T, b: T) => a.placementElevation - b.placementElevation || a.expressId - b.expressId;
  if (allModelPlaced) return [...storeys].sort(byPlacement);
  const groups = new Map<number | string, T[]>();
  for (const storey of storeys) {
    const key = storey.parentId !== null ? storey.parentId : `orphan:${storey.expressId}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(storey); else groups.set(key, [storey]);
  }
  const orderedGroups = [...groups.values()].map((bucket) => {
    const sorted = [...bucket].sort(byPlacement);
    let minElev = Infinity;
    for (const s of sorted) if (s.elevation < minElev) minElev = s.elevation;
    return { sorted, minElev, firstId: sorted[0].expressId };
  }).sort((a, b) => a.minElev - b.minElev || a.firstId - b.firstId);
  return orderedGroups.flatMap((group) => group.sorted);
}

/** Cached per-building sibling lists in consistent vertical order. */
export function sortedBuildingSiblings(inventory: StoreyInventory, parentId: number): readonly StoreyRecord[] {
  let byParent = cachedBuildingSiblings.get(inventory);
  if (!byParent) {
    byParent = new Map();
    const grouped = new Map<number, StoreyRecord[]>();
    for (const storey of inventory.storeys) {
      if (storey.parentId === null) continue;
      const list = grouped.get(storey.parentId);
      if (list) list.push(storey); else grouped.set(storey.parentId, [storey]);
    }
    for (const [id, list] of grouped) {
      list.sort((a, b) => a.placementElevation - b.placementElevation || a.expressId - b.expressId);
      byParent.set(id, list);
    }
    cachedBuildingSiblings.set(inventory, byParent);
  }
  return byParent.get(parentId) ?? [];
}
