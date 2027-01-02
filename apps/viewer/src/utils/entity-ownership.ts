/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, RelationshipType } from '@ifc-lite/data';
import { storeHasSourceEntity, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  isMutationRuntimeBridgeLoaded,
  readEffectiveMutationRelationships,
} from '@/store/slices/mutationRuntimeBridge.entry';
import type { AggregationRelationships } from './aggregation.js';

// Source tables are immutable across overlay edits. Reuse their row domain
// across per-row traversals; membership must not depend on a display class.
const tableDomains = new WeakMap<Uint32Array, { count: number; ids: ReadonlySet<number> }>();
const emptySourceEntities = new Map<number, never>();

function tableOwns(store: IfcDataStore, id: number): boolean {
  const table = store.entities;
  if (!table?.expressId) return false;
  let domain = tableDomains.get(table.expressId);
  if (!domain || domain.count !== table.count) {
    const ids = new Set<number>();
    // @raw-entity-enumeration-ok exact source-table membership for IFCX/server stores without a STEP byte index; overlays are handled separately
    for (let row = 0; row < table.count; row++) ids.add(table.expressId[row]);
    domain = { count: table.count, ids };
    tableDomains.set(table.expressId, domain);
  }
  return domain.ids.has(id);
}

/** File-authored references do not establish entity ownership (#7890). */
export function entityOwnership(
  store: IfcDataStore | null | undefined,
  view?: Pick<MutablePropertyView, 'getNewEntity' | 'isDeleted'> | null,
): (id: number) => boolean {
  // Table-backed/partial stores may omit the STEP index while retaining a
  // deferred source domain. Normalize only the missing half of the union.
  // @raw-entity-enumeration-ok immutable source membership only; the predicate below separately checks live tombstones and newly created entities
  const source = {
    entityIndex: { byId: store?.entityIndex?.byId ?? emptySourceEntities },
    deferredEntityIndex: store?.deferredEntityIndex,
  };
  return (id: number): boolean => {
    if (!store || !Number.isSafeInteger(id) || id <= 0 || view?.isDeleted(id)) return false;
    if (view?.getNewEntity(id)) return true;
    if (storeHasSourceEntity(source, id)) return true;
    return tableOwns(store, id);
  };
}

interface OverlayEdges {
  forward: Map<number, number[]>;
  inverse: Map<number, number[]>;
}

/** The session's own `IfcRelAggregates` and containment edges, and the parsed rows they replace. */
interface OverlayRelations {
  store: IfcDataStore;
  revision: number;
  hasChanges: boolean;
  aggregates: OverlayEdges;
  containment: OverlayEdges;
  supersededSourceIds: ReadonlySet<number>;
}

const overlayRelationsByView = new WeakMap<MutablePropertyView, OverlayRelations>();

function pushEdge(edges: Map<number, number[]>, from: number, to: number): void {
  const targets = edges.get(from);
  if (targets) targets.push(to);
  else edges.set(from, [to]);
}

/** One resolve per overlay revision: the trees ask once per row, and resolving walks the whole overlay. */
function overlayRelationsOf(store: IfcDataStore, view: MutablePropertyView): OverlayRelations {
  const revision = view.getMutationRevision();
  const known = overlayRelationsByView.get(view);
  if (known?.store === store && known.revision === revision) return known;
  const empty: OverlayRelations = {
    store,
    revision,
    hasChanges: false,
    aggregates: { forward: new Map(), inverse: new Map() },
    containment: { forward: new Map(), inverse: new Map() },
    supersededSourceIds: new Set(),
  };
  if (!view.hasPendingChanges()) {
    overlayRelationsByView.set(view, empty);
    return empty;
  }
  const bridgeReady = isMutationRuntimeBridgeLoaded();
  const overlay = readEffectiveMutationRelationships(store, view);
  const aggregates: OverlayEdges = { forward: new Map(), inverse: new Map() };
  const containment: OverlayEdges = { forward: new Map(), inverse: new Map() };
  for (const relation of overlay.relationships) {
    const type = relation.relationshipType.toUpperCase();
    // Match the parser (`columnar-parser-indexes.ts`), which files IfcRelNests under Aggregates.
    const edges = type === 'IFCRELAGGREGATES' || type === 'IFCRELNESTS' ? aggregates
      : type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' ? containment : null;
    if (!edges) continue;
    for (const parent of relation.relating) {
      for (const child of relation.related) {
        pushEdge(edges.forward, parent, child);
        pushEdge(edges.inverse, child, parent);
      }
    }
  }
  const resolved = { store, revision, hasChanges: true, aggregates, containment, supersededSourceIds: overlay.supersededSourceIds };
  // Never poison-cache an empty fallback computed before the lazy mutation bridge hydrated.
  if (bridgeReady) overlayRelationsByView.set(view, resolved);
  return resolved;
}

/**
 * Everything in the session that can change which entity holds which: the
 * folded edges, the parsed rows they replace, deletions, and the class of a
 * created or retyped entity. Equal keys mean equal spatial structure (#14428).
 */
export function spatialEditKey(store: IfcDataStore, view: MutablePropertyView): string {
  const { aggregates, containment, supersededSourceIds } = overlayRelationsOf(store, view);
  return JSON.stringify([
    [...aggregates.forward], [...aggregates.inverse], [...containment.forward], [...containment.inverse],
    [...supersededSourceIds], [...view.getTombstones()],
    [...view.getTypeMutations()].map(([id, { newType }]) => [id, newType]),
    Array.from(view.readNewEntityKinds(), ({ expressId, type }) => [expressId, type]),
  ]);
}

/**
 * The model's `IfcRelAggregates` graph as edited: live unmeshed descendants are
 * retained, missing and deleted endpoints excluded, and an aggregate written
 * this session counts. The parsed graph never receives authored edges, so a
 * curtain wall, whose meshes all sit on its overlay-aggregated parts, otherwise
 * reads as a shapeless element (#9026). Containment edges are folded the same
 * way: a room can hang off its storey by containment alone (#1075, #14240).
 */
export function ownedAggregationRelationships(
  store: IfcDataStore | null | undefined,
  view?: MutablePropertyView | null,
): AggregationRelationships | undefined {
  if (!store?.relationships) return undefined;
  const relationships = store.relationships;
  const owns = entityOwnership(store, view);

  return {
    getRelated(id, type, direction) {
      if (!owns(id)) return [];
      const folded = type === RelationshipType.Aggregates ? 'aggregates'
        : type === RelationshipType.ContainsElements ? 'containment' : null;
      const overlay = folded && view
        ? (typeof view.getMutationRevision === 'function'
          ? overlayRelationsOf(store, view)
          : (view.hasPendingChanges() ? overlayRelationsOf(store, view) : null))
        : null;
      if (!folded || !overlay?.hasChanges) {
        const raw = relationships.getRelated(id, type, direction);
        return raw.length === 0 ? raw : raw.filter(owns);
      }
      const superseded = (relationshipId: number) =>
        view!.isDeleted(relationshipId) || overlay.supersededSourceIds.has(relationshipId);
      const source = (direction === 'forward' ? relationships.forward : relationships.inverse)
        .getEdges(id, type)
        .filter((edge) => edgeSurvives(edge, superseded))
        .map((edge) => edge.target);
      const authored = overlay[folded][direction].get(id) ?? [];
      return [...new Set([...source, ...authored])].filter(owns);
    },
  };
}
