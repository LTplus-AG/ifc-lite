/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a move or a turn of a selection writes (charter #6232, C2), worked
 * out before anything is written.
 *
 * The moved set is the selection plus what it hosts: a host's openings and
 * the fillings in them, a filling's opening (a window moves with the void it
 * fills), through the same relationship walk the re-mesher uses
 * (`expandAffectedSet`, overlay relationships included).
 *
 * Only the ROOTS of that set are written. An element whose placement hangs,
 * however many hops up, from another moved element's placement already moves
 * with it — an opening placed relative to its wall, a door relative to its
 * opening — and writing it too would move it twice. A filling placed
 * relative to the storey instead is a root and is written like the host.
 *
 * Each root carries its parent placement's frame in its storey's frame, and
 * its own origin there, so a storey-frame move or turn can be written in the
 * frame `translateEntity` / `rotateEntity` work in. A root whose chain does
 * not reach its storey's placement is refused, never moved by a guess.
 */

import { IfcTypeEnum, IfcTypeEnumFromString } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveReferencers, expandAffectedSet, gridPlacementDependents } from '@ifc-lite/export';
import { getModelLengthUnitScale } from './edit/length-unit-scale.js';
import { placementGraph } from './edit/placement-graph.js';
import { elementLengthUnitScale } from './element-length-unit.js';
import { readPlacementAttributes } from './edit/placement-read.js';
import { asExpressIdRef } from './edit/placement-reference.js';
import { readWallJoinRels } from './wall-join-read.js';
import {
  IDENTITY_FRAME, applyFrame, frameInStorey, objectPlacementOf, placementAncestors, placementOrigin, uprightFrame,
  type PlacementReader, type PlanFrame,
} from './element-transform-frames.js';

type Vec2 = [number, number];

export interface TransformRoot {
  readonly expressId: number;
  readonly storeyId: number;
  /** The parent placement's frame in the storey frame (the identity under the storey). */
  readonly parent: PlanFrame;
  /** The element's placement origin in the storey frame, metres. */
  readonly origin: Vec2;
  /** Its own placement is upright (Z up), so it can be turned about Z. */
  readonly upright: boolean;
}

export interface TransformRefusal {
  readonly expressId: number;
  readonly reason: 'noStorey' | 'noPlacement' | 'offStorey';
}

export interface TransformPlan {
  readonly roots: readonly TransformRoot[];
  /** Moved with a root through their placement chain; re-meshed, never written. */
  readonly carried: readonly number[];
  readonly refused: readonly TransformRefusal[];
}

export interface TransformPlanInput {
  readonly dataStore: IfcDataStore;
  readonly view: MutablePropertyView;
  /** The selected elements (model-local express ids). */
  readonly selected: readonly number[];
  /** The storey an element sits on, or null. */
  storeyOf(expressId: number): number | null;
}

/** The effective IFC class (UPPERCASE): retypes, overlay creations, then the source index — which also knows non-products. */
function typeOf(input: Pick<TransformPlanInput, 'dataStore' | 'view'>, id: number): string {
  const { dataStore, view } = input;
  const edited = view.getEntityTypeMutation(id)?.newType ?? view.getNewEntity(id)?.type;
  if (edited) return edited.toUpperCase();
  // @raw-entity-enumeration-ok point lookup of one id's class; retypes and overlay creations are answered from the view above
  const source = dataStore.entityIndex.byId.get(id)?.type ?? dataStore.deferredEntityIndex?.get(id)?.type;
  return (source ?? dataStore.entities.getTypeName(id) ?? '').toUpperCase();
}

const isOpening = (type: string) => IfcTypeEnumFromString(type) === IfcTypeEnum.IfcOpeningElement;

/**
 * The moved set: each selected element and what moves with it, mapped to the
 * storey whose frame it is written in (the selected element's).
 */
function movedSet(input: TransformPlanInput, gridCarried: ReadonlySet<number>): Map<number, number | null> {
  const moved = new Map<number, number | null>();
  for (const id of input.selected) moved.set(id, input.storeyOf(id));
  for (const id of input.selected) {
    // A bare opening moves on its own: expanding it would take its host along.
    const type = typeOf(input, id);
    if (isOpening(type)) continue;
    const affected = expandAffectedSet(input.dataStore, input.view, [id], 'hostsChanged');
    // A grid's placement closure also contains hosts. Expand those hosts in
    // one batch so independently placed openings/fillings become move roots.
    const bound = type === 'IFCGRID' ? [...affected].filter(dependent => gridCarried.has(dependent)) : [];
    const dependents = bound.length ? expandAffectedSet(input.dataStore, input.view, [id, ...bound], 'hostsChanged') : affected;
    for (const dependent of dependents) {
      // The walk also returns what is not placed (a material relationship the
      // parser has no type name for): only placed products move.
      if (!moved.has(dependent) && (gridCarried.has(dependent) || placementOf(input, dependent) !== null)) moved.set(dependent, moved.get(id) ?? null);
    }
  }
  return moved;
}

/** A product's `ObjectPlacement` when it is an `IfcLocalPlacement`, else null. */
function placementOf(input: Pick<TransformPlanInput, 'dataStore' | 'view'>, productId: number): number | null {
  const placement = objectPlacementOf(input, productId);
  return placement !== null && typeOf(input, placement) === 'IFCLOCALPLACEMENT' ? placement : null;
}

export function planElementTransform(input: TransformPlanInput): TransformPlan {
  const reader: PlacementReader = { dataStore: input.dataStore, view: input.view };
  const grids = new Set(input.selected.filter(id => typeOf(input, id) === 'IFCGRID'));
  const gridCarried = grids.size ? gridPlacementDependents(input.dataStore, input.view, grids) : new Set<number>();
  const moved = movedSet(input, gridCarried);
  const placements = new Map<number, number>();
  for (const id of moved.keys()) {
    const placement = placementOf(input, id);
    if (placement !== null) placements.set(placement, id);
  }

  const roots: TransformRoot[] = [];
  const carried: number[] = [];
  const refused: TransformRefusal[] = [];
  for (const [expressId, storeyId] of moved) {
    if (gridCarried.has(expressId)) {
      carried.push(expressId);
      continue;
    }
    const placement = placementOf(input, expressId);
    if (placement === null) {
      refused.push({ expressId, reason: 'noPlacement' });
      continue;
    }
    const ancestors = placementAncestors(reader, placement);
    if (ancestors.some((p) => placements.has(p))) {
      carried.push(expressId);
      continue;
    }
    const current = readElementTransformPlacement(input, expressId, storeyId);
    if ('reason' in current) refused.push(current);
    else roots.push(current);
  }
  return { roots, carried, refused };
}

/**
 * A move, turn or Align can also carry products whose placements are nested
 * beneath the written roots. Keep the canonical plan for edits that need a
 * hosted or joined rebuild, or whose root shares writable placement records.
 */
export function planPlacementTransform(
  input: TransformPlanInput,
  operationForStorey: (storeyId: number) => 'move' | 'rotate',
): TransformPlan {
  const plan = planElementTransform(input);
  if (!plan.roots.length || plan.refused.length || input.dataStore.sourceKind === 'tabular') return plan;
  const roots = plan.roots.map(({ expressId }) => expressId);
  const rootByProduct = new Map(roots.map(id => [id, id] as const));
  const inherited = placementGraph(input.dataStore, input.view).dependents(roots, { includeSharedPlacement: false, rootByProduct });
  for (const id of plan.carried) inherited.delete(id);
  if (!inherited.size) return plan;

  const grid = (id: number) => typeOf(input, id) === 'IFCGRID';
  const context = expandAffectedSet(input.dataStore, input.view, inherited, 'hostsChanged');
  if (roots.some(grid) || [...context].some(grid) || readWallJoinRels(input.dataStore, input.view, inherited).length > 0
    || !hostedBranchesMoveTogether(input, roots, inherited, rootByProduct)
    || !independentPlacementWrites(input, plan.roots, (storeyId) => operationForStorey(storeyId) === 'rotate')) return plan;
  return { ...plan, carried: [...plan.carried, ...inherited] };
}

/**
 * A wall below a slab or assembly can carry its cuts without a rebuild only
 * when the host, opening and filling inherit the same transform. In particular
 * two different Align roots can move by different amounts. Never add a root
 * just because a relationship mentions it.
 *
 * A selected filling can already have its opening as the written root. Its
 * host stays still and gets re-cut by the normal opening remesh. Selecting
 * a bare opening must not start moving unselected fillings (#14992).
 */
function hostedBranchesMoveTogether(
  input: TransformPlanInput,
  roots: readonly number[],
  inherited: ReadonlySet<number>,
  rootByProduct: ReadonlyMap<number, number>,
): boolean {
  const { dataStore, view } = input;
  const selected = new Set(input.selected);
  if (roots.some(id => selected.has(id) && isOpening(typeOf(input, id)))) return false;

  const referrers = effectiveReferencers(dataStore, view);
  const checked = new Set<number>();
  for (const id of inherited) {
    for (const rel of referrers(id)) {
      if (checked.has(rel)) continue;
      checked.add(rel);
      const type = typeOf(input, rel);
      if (type !== 'IFCRELVOIDSELEMENT' && type !== 'IFCRELFILLSELEMENT') continue;
      // Both relationships have their two product references after IfcRoot.
      // Read the effective slots, including edits to a source relationship.
      const attrs = readPlacementAttributes(dataStore, view, view, rel);
      const from = asExpressIdRef(attrs?.[4]), to = asExpressIdRef(attrs?.[5]);
      if (from === null || to === null) return false;
      if (view.isDeleted(from) || view.isDeleted(to)) continue;
      const root = rootByProduct.get(from);
      if (root === undefined || root !== rootByProduct.get(to)) return false;
    }
  }
  return true;
}

/** An extra reference to a point, axis or direction could move a carried product twice. */
function independentPlacementWrites(
  input: TransformPlanInput,
  roots: readonly TransformRoot[],
  turns: (storeyId: number) => boolean,
): boolean {
  const { dataStore, view } = input, referrers = effectiveReferencers(dataStore, view);
  const read = (id: number) => readPlacementAttributes(dataStore, view, view, id);
  const usedElsewhere = (id: number, expected: number) => [...referrers(id)].some((other) => other !== expected);
  for (const { expressId, storeyId } of roots) {
    const local = placementOf(input, expressId);
    const axis = local === null ? null : asExpressIdRef(read(local)?.[1]);
    if (local === null || axis === null || usedElsewhere(axis, local)) return false;
    const attributes = read(axis);
    const point = asExpressIdRef(attributes?.[0]), direction = asExpressIdRef(attributes?.[2]);
    if (point === null || usedElsewhere(point, axis) || (turns(storeyId) && direction !== null && usedElsewhere(direction, axis))) return false;
  }
  return true;
}

/** Current native placement, independent of which other selected roots carry it.
 * Evidence can pin a carried member without treating it as a separately moved root. */
export function readElementTransformPlacement(
  input: Pick<TransformPlanInput, 'dataStore' | 'view'>,
  expressId: number,
  storeyId: number | null,
): TransformRoot | TransformRefusal {
  const placement = placementOf(input, expressId);
  if (placement === null) return { expressId, reason: 'noPlacement' };
  if (storeyId === null) return { expressId, reason: 'noStorey' };
  const lengthUnitScale = elementLengthUnitScale(input.dataStore, expressId, getModelLengthUnitScale(input.dataStore));
  if (lengthUnitScale === null) return { expressId, reason: 'offStorey' };
  const reader: PlacementReader = { dataStore: input.dataStore, view: input.view, lengthUnitScale };
  const ancestors = placementAncestors(reader, placement);
  const storeyPlacement = objectPlacementOf(reader, storeyId);
  const parentId = ancestors[0] ?? null;
  const parent = storeyPlacement === null || parentId === null
    ? null
    : parentId === storeyPlacement ? IDENTITY_FRAME : frameInStorey(reader, parentId, storeyPlacement);
  const local = placementOrigin(reader, placement);
  if (!parent || !local) return { expressId, reason: 'offStorey' };
  return { expressId, storeyId, parent, origin: applyFrame(parent, local), upright: uprightFrame(reader, placement) !== null };
}
