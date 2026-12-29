/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';
import { readPlacementAttributes } from './placement-read.js';
import { asExpressIdRef } from './placement-reference.js';
import { placementHolders, prefetchHolders } from './record-holder-classes.js';

interface PlacementGridLinks {
  dependents(gridIds: ReadonlySet<number>): Iterable<number>;
  owner(placementId: number): number | null;
}

/** A synchronous view of the placement graph, including overlay reference edits. */
export function placementGraph(store: IfcDataStore, view: MutablePropertyView | null, gridLinks?: PlacementGridLinks) {
  let referencers: ReturnType<typeof placementHolders> | undefined;
  const referrers = (id: number) => (referencers ??= placementHolders(store, view))(id);
  const rows = new Map<number, { object: number | null; parent: number | null; type?: string }>();
  function row(id: number) {
    const cached = rows.get(id);
    if (cached) return cached;
    const source = store.getEntity(id);
    const type = view?.getEntityTypeMutation(id)?.newType ?? view?.getNewEntity(id)?.type ?? source?.type;
    const names = type ? getAttributeNamesForSchema(type, store.schemaVersion) : [];
    const object = names.indexOf('ObjectPlacement'), parent = names.indexOf('PlacementRelTo');
    const attrs = object < 0 && parent < 0 ? null
      : view ? readPlacementAttributes(store, view, view, id) : source?.attributes;
    const result = { object: asExpressIdRef(attrs?.[object]), parent: asExpressIdRef(attrs?.[parent]), type: type?.toUpperCase() };
    rows.set(id, result);
    return result;
  }

  return {
    /** Products that share a target's placement or stand below it, excluding the targets. */
    dependents(ids: Iterable<number>, options: {
      includeSharedPlacement?: boolean;
      /** Label placement descendants by the root whose edit they inherit, for multi-root transforms. */
      rootByProduct?: Map<number, number>;
    } = {}): Set<number> {
      const { includeSharedPlacement = true, rootByProduct } = options;
      const rootByPlacement = rootByProduct ? new Map<number, number>() : undefined;
      const roots = new Set(ids), found = new Set<number>(), seen = new Set<number>();
      const grids = new Set<number>(), rootPlacements = new Set<number>();
      const queue: number[] = [];
      const enqueue = (id: number, root: number | undefined) => {
        if (seen.has(id)) return;
        seen.add(id);
        if (root !== undefined) rootByPlacement?.set(id, root);
        queue.push(id);
      };
      for (const root of roots) {
        const { object: placement, type } = row(root);
        if (placement !== null && !view?.isDeleted(placement)) {
          rootPlacements.add(placement);
          enqueue(placement, root);
        }
        if (type === 'IFCGRID' && !view?.isDeleted(root)) grids.add(root);
      }
      for (let i = 0, read = 0; i < queue.length; i++) {
        if (i === read) {
          // A large resident file is read once per nesting level, not once per placement (#15459).
          prefetchHolders(store, view, queue.slice(read).map((id): [number] => [id]));
          read = queue.length;
        }
        const placement = queue[i];
        const root = rootByPlacement?.get(placement);
        for (const id of referrers(placement)) {
          const { object, parent, type } = row(id);
          if (parent === placement) enqueue(id, root);
          if (object !== placement || roots.has(id) || (!includeSharedPlacement && rootPlacements.has(placement))) continue;
          found.add(id);
          if (root !== undefined) rootByProduct?.set(id, root);
          if (type === 'IFCGRID') grids.add(id);
        }
      }
      if (gridLinks && grids.size) for (const id of gridLinks.dependents(grids)) if (!roots.has(id)) found.add(id);
      return found;
    },
    /** The products along the same placement chain that can move this one. */
    carriers(id: number): Iterable<number> {
      const found = new Set<number>(), seen = new Set<number>();
      let placement = row(id).object;
      while (placement !== null && !seen.has(placement) && !view?.isDeleted(placement)) {
        seen.add(placement);
        for (const other of referrers(placement)) if (other !== id && row(other).object === placement) found.add(other);
        const { type, parent } = row(placement);
        if (gridLinks && type === 'IFCGRIDPLACEMENT') {
          const grid = gridLinks.owner(placement);
          if (grid !== null && grid !== id) {
            found.add(grid);
            placement = row(grid).object;
            continue;
          }
        }
        placement = parent;
      }
      return found;
    },
  };
}
