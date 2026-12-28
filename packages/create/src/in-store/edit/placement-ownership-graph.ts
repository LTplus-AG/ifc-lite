/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cached IFC ownership-descendant lookup for placement copy-on-write (#15403):
 * openings, fillings, projections, surface features, ports, nests, assemblies,
 * coverings, and spatial contents when the root owner is a spatial structure.
 */

import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { readRelationAttributes } from './placement-read.js';
import { asExpressIdRef } from './placement-reference.js';
import { ownershipRelations } from './record-holder-classes.js';
import { hasSourceIndex, liveReferencers } from './record-ownership.js';

const SPATIAL_TYPES = new Set([
  'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCSPACE', 'IFCFACILITY', 'IFCFACILITYPART', 'IFCSPATIALZONE',
]);
const isSpatialType = (type: string): boolean =>
  Boolean(type) && (SPATIAL_TYPES.has(type) || getInheritanceChainAcrossSchemas(type).includes('IfcSpatialElement'));

function refList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    const id = asExpressIdRef(item);
    if (id !== null) out.push(id);
  }
  return out;
}

export function createOwnedDescendantsLookup(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  referencers?: (id: number) => readonly number[],
): {
  readonly typeOf: (id: number) => string;
  readonly liveRefs: (id: number) => readonly number[];
  readonly directOwnedChildren: (ownerId: number) => readonly number[];
  readonly ownedDescendants: (ownerId: number) => Set<number>;
} {
  const typeCache = new Map<number, string>();
  const typeOf = (id: number): string => {
    const cached = typeCache.get(id);
    if (cached !== undefined) return cached;
    const t = editor.getEntityType?.(id)?.toUpperCase()
      ?? view.getEntityTypeMutation(id)?.newType?.toUpperCase()
      ?? view.getNewEntity(id)?.type?.toUpperCase()
      ?? dataStore.getEntity?.(id)?.type?.toUpperCase()
      ?? '';
    typeCache.set(id, t);
    return t;
  };
  const liveRefs = liveReferencers(dataStore, view, referencers);
  const relationsOf = referencers || !hasSourceIndex(dataStore) ? liveRefs : ownershipRelations(dataStore, view);
  const relAttrsCache = new Map<number, readonly unknown[] | null>();
  const readRel = (relId: number): readonly unknown[] | null => {
    if (relAttrsCache.has(relId)) return relAttrsCache.get(relId)!;
    const attrs = readRelationAttributes(dataStore, view, editor, relId);
    relAttrsCache.set(relId, attrs);
    return attrs;
  };
  const directCache = new Map<number, readonly number[]>();
  const directOwnedChildren = (current: number): readonly number[] => {
    const cached = directCache.get(current);
    if (cached) return cached;
    const currentIsSpatial = isSpatialType(typeOf(current));
    const seen = new Set<number>([current]);
    const children: number[] = [];
    const pushChild = (child: number | null, allowSpatial: boolean): void => {
      if (child === null || seen.has(child) || view.isDeleted?.(child)) return;
      if (!allowSpatial && isSpatialType(typeOf(child))) return;
      seen.add(child);
      children.push(child);
    };
    for (const relId of relationsOf(current)) {
      const relType = typeOf(relId);
      if (relType === 'IFCRELVOIDSELEMENT' || relType === 'IFCRELFILLSELEMENT' || relType === 'IFCRELPROJECTSELEMENT') {
        const attrs = readRel(relId);
        if (attrs && asExpressIdRef(attrs[4]) === current) pushChild(asExpressIdRef(attrs[5]), false);
      } else if (relType === 'IFCRELCONNECTSPORTTOELEMENT') {
        // IFC EXPRESS: [4] RelatingPort, [5] RelatedElement.
        const attrs = readRel(relId);
        if (attrs && asExpressIdRef(attrs[5]) === current) pushChild(asExpressIdRef(attrs[4]), false);
      } else if (relType === 'IFCRELADHERESTOELEMENT' || relType === 'IFCRELCOVERSBLDGELEMENTS' || relType === 'IFCRELCOVERSSPACES') {
        const attrs = readRel(relId);
        if (attrs && asExpressIdRef(attrs[4]) === current) {
          for (const child of refList(attrs[5])) pushChild(child, false);
        }
      } else if (relType === 'IFCRELAGGREGATES' || relType === 'IFCRELNESTS') {
        const attrs = readRel(relId);
        if (attrs && asExpressIdRef(attrs[4]) === current) {
          for (const child of refList(attrs[5])) pushChild(child, currentIsSpatial);
        }
      } else if (relType === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && currentIsSpatial) {
        // IFC EXPRESS: [4] RelatedElements, [5] RelatingStructure.
        const attrs = readRel(relId);
        if (attrs && asExpressIdRef(attrs[5]) === current) {
          for (const child of refList(attrs[4])) pushChild(child, true);
        }
      }
    }
    directCache.set(current, children);
    return children;
  };
  const ownedCache = new Map<number, Set<number>>();
  const ownedDescendants = (ownerId: number): Set<number> => {
    const cached = ownedCache.get(ownerId);
    if (cached) return cached;
    const owned = new Set<number>();
    const queue = [ownerId];
    const visited = new Set<number>([ownerId]);
    while (queue.length > 0) {
      const current = queue.pop()!;
      for (const child of directOwnedChildren(current)) {
        if (visited.has(child)) continue;
        visited.add(child);
        owned.add(child);
        queue.push(child);
      }
    }
    ownedCache.set(ownerId, owned);
    return owned;
  };
  return { typeOf, liveRefs, directOwnedChildren, ownedDescendants };
}
