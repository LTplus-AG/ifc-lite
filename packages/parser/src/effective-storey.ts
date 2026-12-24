/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpaceLikeSpatialTypeName, isSpatialStructureTypeName, isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
import { storeyThroughWholes } from './aggregate-parent.js';
import type { IfcDataStore } from './columnar-parser.js';
import { effectiveSpatialEdges, treeClimber } from './effective-spatial-edges.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';
import { normalizeIfcTypeName } from './ifc-schema.js';

/** Resolve a product's containing storey after queued containment and aggregate edits. */
export function effectiveStoreyId(
  store: IfcDataStore,
  expressId: number,
  context?: EffectiveSpatialContext | null,
): number | undefined {
  // A deleted product has no storey; answer before building the edited parent maps.
  if (context?.isDeleted(expressId)) return undefined;
  return effectiveStoreyResolver(store, context)(expressId);
}

/**
 * `effectiveStoreyId` for many products under one context: the edited parent
 * maps are built once, not per product. The resolver reads the context's
 * relationships when it is made, so make a new one after further edits.
 */
export function effectiveStoreyResolver(
  store: IfcDataStore,
  context?: EffectiveSpatialContext | null,
): (expressId: number) => number | undefined {
  const spatial = store.spatialHierarchy;
  if (!spatial) return () => undefined;
  if (!context) return (expressId) => spatial.elementToStorey.get(expressId);

  const isStorey = (id: number) => isStoreyLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));
  const isSpace = (id: number) => isSpaceLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));

  const isSpatial = (id: number) => isSpatialStructureTypeName(normalizeIfcTypeName(context.typeName(id)));
  const edges = effectiveSpatialEdges(store, context);
  const { containers, inProject, treeParent, wholeOf } = edges;
  /** A space that is part of the building, say, is on the first storey that contains it, as in `storeyContaining`. */
  const nearestStorey = treeClimber(isStorey, (id) => {
    const parent = treeParent(id);
    if (parent === undefined || !isSpace(id) || isSpace(parent) || isStorey(parent)) return parent;
    return containers(id).find((container) => isStorey(container) && inProject(container)) ?? parent;
  });
  const storeyOfSpace = (spaceId: number): number | undefined => {
    const storeyId = nearestStorey(spaceId);
    return storeyId !== undefined && inProject(storeyId) ? storeyId : undefined;
  };

  /** The storey that contains `id`, else the one that aggregates it when nothing contains it. */
  const storeyHolding = (id: number): number | undefined => {
    const holders = containers(id);
    const whole = holders.length === 0 && !isStorey(id) ? wholeOf(id) : undefined;
    return (whole === undefined ? holders : [whole]).find((holder) => isStorey(holder) && inProject(holder));
  };
  const lowest = (storeyIds: number[]) => storeyIds.reduce((a, b) => Math.min(a, b), Infinity);
  /** The storey of the rooms that hold `id`, by the same rule; the lowest express id, if several. */
  const storeyOfRooms = (id: number): number => {
    const holders = containers(id);
    const whole = holders.length === 0 ? wholeOf(id) : undefined;
    return lowest((whole === undefined ? holders : [whole]).filter(isSpace).map((room) => storeyOfSpace(room) ?? Infinity));
  };
  /**
   * Where an element's own wholes put it. A storey that holds it or one of them
   * wins, the nearest first; else the lowest storey a room holds one of them on.
   * `StoreyClaims` gives the parsed model the same answers from the top down.
   */
  const settled = new Map<number, { storeyId: number; room: boolean }>();
  const settle = (start: number): number | undefined => {
    const climbed: number[] = [];
    const onPath = new Set<number>();
    let id: number | undefined = start;
    while (id !== undefined && !settled.has(id) && !onPath.has(id)) {
      const storeyId = storeyHolding(id);
      if (storeyId !== undefined) settled.set(id, { storeyId, room: false });
      else {
        climbed.push(id);
        onPath.add(id);
        const whole = wholeOf(id);
        id = whole === undefined || isSpatial(whole) ? undefined : whole;
      }
    }
    let above = id === undefined ? undefined : settled.get(id);
    // Back at a whole already passed: the rooms of that loop count for all on it.
    if (id !== undefined && !above) above = { room: true, storeyId: lowest(climbed.slice(climbed.indexOf(id)).map(storeyOfRooms)) };
    for (const passed of climbed.reverse()) {
      if (above === undefined || above.room) above = { room: true, storeyId: Math.min(storeyOfRooms(passed), above?.storeyId ?? Infinity) };
      settled.set(passed, above);
    }
    const { storeyId } = settled.get(start)!;
    return Number.isFinite(storeyId) ? storeyId : undefined;
  };
  const storeyOf = storeyThroughWholes(settle, (id) => edges.wholes(id).filter((whole) => !isSpatial(whole)));

  return (expressId) => {
    if (context.isDeleted(expressId)) return undefined;
    return isSpace(expressId) ? storeyOfSpace(expressId) : storeyOf(expressId);
  };
}
