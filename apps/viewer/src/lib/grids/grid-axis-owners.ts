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

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { derivedState } from '@/lib/derived-state';
import { isAsyncHydratingDataStore } from '@/lib/unbounded/use-unbounded-hydration';

/** A value authored this session as `{ literal }` reads as its text, as in the parser's `resolveEffectiveEntityRecord`. */
function readLiteral(value: unknown): unknown {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string' ? value.literal : value;
}

/** Same ref decoding as `@ifc-lite/create`'s `asExpressIdRef`, kept local so grid reads stay off `@ifc-lite/create`. */
function asExpressIdRef(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.startsWith('#')) {
    const id = parseInt(value.slice(1), 10);
    return Number.isFinite(id) ? id : null;
  }
  return null;
}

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
const GRID_NAMED_SLOTS: Readonly<Record<string, number>> = { UAxes: 7, VAxes: 8, WAxes: 9 };

const NO_GRIDS: GridAxisOwners = { axesOf: new Map(), gridOf: new Map() };

const unedited = new WeakMap<IfcDataStore, GridAxisOwners>();

/**
 * Schema-free effective read of `IfcGrid` (slots 7/8/9) and `IfcGridAxis`
 * (slot 0), matching `readEffectiveEntity` without pulling `ifc-schema.ts` /
 * `schema-tables` into symbolic overlays or hierarchy trees.
 */
function readEffectiveGridOrAxis(
  store: IfcDataStore,
  entityId: number,
  view: MutablePropertyView | null,
): { type: string; attributes: unknown[] } | null {
  if (view?.isDeleted?.(entityId)) return null;
  const created = view?.readNewEntity?.(entityId) ?? view?.getNewEntity?.(entityId) ?? null;
  const base = created ?? store.getEntity(entityId);
  if (!base) return null;
  if (!view) return base;
  const retype = view.getEntityTypeMutation?.(entityId)?.newType;
  const named = view.getAttributeMutationsForEntity?.(entityId) ?? [];
  const positional = view.getPositionalMutationsForEntity?.(entityId);
  if (!retype && named.length === 0 && (!positional || positional.size === 0)) return base;

  const srcUpper = base.type.toUpperCase();
  const effType = retype ?? base.type;
  const effUpper = effType.toUpperCase();
  const knownInSchema = (srcUpper in IFC_ENTITY_NAMES) && (effUpper in IFC_ENTITY_NAMES);
  // Neither IfcGrid's axis lists nor IfcGridAxis.AxisTag exist on any other IFC class.
  const attrs = (!retype || srcUpper === effUpper || !knownInSchema)
    ? [...base.attributes]
    : new Array<unknown>(Math.max(base.attributes.length, 10)).fill(null);

  if (effUpper === 'IFCGRID') {
    for (const { name, value } of named) {
      const slot = GRID_NAMED_SLOTS[name];
      if (slot !== undefined) attrs[slot] = value;
    }
  } else if (effUpper === 'IFCGRIDAXIS') {
    for (const { name, value } of named) {
      if (name === 'AxisTag') attrs[0] = value;
    }
  }
  if (positional) {
    for (const [slot, value] of positional) attrs[slot] = value;
  }
  return { type: effType, attributes: attrs };
}

function readOwners(store: IfcDataStore, view: MutablePropertyView | null): GridAxisOwners {
  const axesOf = new Map<number, readonly GridAxisMember[]>();
  const gridOf = new Map<number, number>();
  for (const { expressId: gridId } of iterateEffectiveEntityIds(store, view, ['IFCGRID'])) {
    const grid = readEffectiveGridOrAxis(store, gridId, view);
    if (!grid) continue;
    const axes: GridAxisMember[] = [];
    for (const slot of AXIS_LIST_SLOTS) {
      const list = grid.attributes[slot];
      if (!Array.isArray(list)) continue;
      for (const ref of list) {
        const axisId = asExpressIdRef(readLiteral(ref));
        if (axisId === null || gridOf.has(axisId)) continue;
        const axis = readEffectiveGridOrAxis(store, axisId, view);
        if (axis?.type.toUpperCase() !== 'IFCGRIDAXIS') continue;
        const tag = readLiteral(axis.attributes[0]);
        gridOf.set(axisId, gridId);
        axes.push({ expressId: axisId, AxisTag: typeof tag === 'string' ? tag : '' });
      }
    }
    axesOf.set(gridId, axes);
  }
  return { axesOf, gridOf };
}

/** One model's grids, and how its ids map into the federated id space. */
export interface GridModel {
  store: IfcDataStore | null | undefined;
  view: MutablePropertyView | null | undefined;
  toGlobal: (expressId: number) => number;
}

/**
 * Whether a grid line is off screen, the one rule for every view that draws
 * them (3D and drawing overlays, the 2D drawing, the plan): its own axis or the
 * grid that owns it is hidden. Isolation plays no part, grids are a reference
 * layer (#8767). `isHidden` and the result take this model's express ids; an
 * owner that is not a grid axis answers for itself alone.
 */
export function gridLineHidden(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  isHidden: (expressId: number) => boolean,
): (ownerId: number) => boolean {
  const { gridOf } = gridAxisOwners(store, view);
  return (ownerId) => {
    const grid = gridOf.get(ownerId);
    return isHidden(ownerId) || (grid !== undefined && isHidden(grid));
  };
}

/** Every grid of `models` with its axes, in global ids. */
function* globalGrids(models: Iterable<GridModel>): Generator<{ grid: number; axes: number[] }> {
  for (const { store, view, toGlobal } of models) {
    if (!store) continue;
    for (const [gridId, axes] of gridAxisOwners(store, view).axesOf) {
      yield { grid: toGlobal(gridId), axes: axes.map((axis) => toGlobal(axis.expressId)) };
    }
  }
}

/** The ids of every grid and grid axis: what isolation does not take off screen. */
export function gridReferenceIds(models: Iterable<GridModel>): ReadonlySet<number> {
  const ids = new Set<number>();
  for (const { grid, axes } of globalGrids(models)) {
    ids.add(grid);
    for (const axis of axes) ids.add(axis);
  }
  return ids;
}

/**
 * The effective grid visibility every tree reads: `hidden`, plus each axis whose
 * grid is hidden, plus each grid whose axes are all hidden. A line is drawn only
 * while neither its axis nor its grid is hidden, so a row that looked at its own
 * id alone would offer Hide for something already off screen. Returns `hidden`
 * itself when there is nothing to add.
 */
export function effectiveGridHides(hidden: ReadonlySet<number>, models: Iterable<GridModel>): ReadonlySet<number> {
  if (hidden.size === 0) return hidden;
  const added: number[] = [];
  for (const { grid, axes } of globalGrids(models)) {
    if (hidden.has(grid)) added.push(...axes.filter((id) => !hidden.has(id)));
    else if (axes.length > 0 && axes.every((id) => hidden.has(id))) added.push(grid);
  }
  return added.length > 0 ? new Set([...hidden, ...added]) : hidden;
}

/**
 * What a Show of `ids` does to the hidden set. A grid brings its axes back with
 * it. An axis of a hidden grid needs the grid shown too, so the hide moves from
 * the grid to the axes nobody asked for, and they stay off screen.
 */
export function gridShowPlan(
  ids: readonly number[],
  hidden: ReadonlySet<number>,
  models: Iterable<GridModel>,
): { show: number[]; hide: number[] } {
  const asked = new Set(ids);
  const show = new Set(ids);
  const hide: number[] = [];
  for (const { grid, axes } of globalGrids(models)) {
    if (asked.has(grid)) {
      for (const id of axes) show.add(id);
    } else if (hidden.has(grid) && axes.some((id) => asked.has(id))) {
      show.add(grid);
      hide.push(...axes.filter((id) => !asked.has(id)));
    }
  }
  return { show: [...show], hide };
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
