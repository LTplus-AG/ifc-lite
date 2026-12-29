/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the product-oriented trees ("By Class", "By Type") list, and which ids
 * their rows act on. Extracted from `treeDataBuilder.ts` so the membership
 * rule and the id substitution sit together, away from the spatial tree.
 */

import { IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { ownedAggregationRelationships } from '@/utils/entity-ownership';
import { useViewerStore, type FederatedModel } from '@/store';
import {
  collectAggregatedDescendants,
  getAggregatedChildren,
  hasAggregatedGeometry,
} from '@/utils/aggregation';
import { isPhysicalObjectType } from '@/lib/physical-objects';
import { isProductTreeClass } from './productTreeClasses';
import { activeTreeView } from './treeOverlay.js';

const identityId = (expressId: number): number => expressId;
const EMPTY_ID_SET: ReadonlySet<number> = new Set<number>();

/** Hoist model membership and store lookup once per model-scoped tree walk. */
export function createTreeGlobalIdResolver(
  modelId: string,
  models: Map<string, FederatedModel>,
): (expressId: number) => number {
  if (modelId === 'legacy' || !models.has(modelId)) {
    return identityId;
  }
  const storeToGlobalId = useViewerStore.getState().toGlobalId;
  return (expressId: number) => storeToGlobalId(modelId, expressId);
}

/** Resolve a model-local express id to the federated global id the tree uses. */
export function resolveTreeGlobalId(
  modelId: string,
  expressId: number,
  models: Map<string, FederatedModel>
): number {
  if (modelId === 'legacy' || !models.has(modelId)) {
    return expressId;
  }

  return useViewerStore.getState().toGlobalId(modelId, expressId);
}

export type ProductTreeClassification = 'render' | 'other' | 'exclude';

/** Per-model view of "what renders" for the 3D-oriented class/type trees, with
 *  assemblies resolved to their `IfcRelAggregates` parts. */
export interface AssemblyGeometry {
  /** The entity belongs in a product tree AND passes the geometry filter (it
   *  renders, or an aggregated part does). `typeName` and `globalId` are the
   *  caller's already-resolved values — passed in rather than recomputed,
   *  because every caller needs both for the rows that survive. */
  renders(typeName: string, expressId: number, globalId: number): boolean;
  /**
   * A physical element that belongs in a product tree but has neither its
   * own geometry nor a geometry-bearing aggregated part — the row `renders`
   * drops. `false` while the geometry filter is inert (streaming): absence
   * is unanswerable until geometry is known, so nothing is "other" yet
   * (#4764's mid-load requirement — see `makeShapeTest`'s `geometryKnown`
   * gate, the same contract). A caller that gets `false` from BOTH `renders`
   * and `isOther` should drop the row entirely — it never belonged in a
   * products tree (not a product-tree class, or a non-physical class with no
   * geometry of its own).
   */
  isOther(typeName: string, expressId: number, globalId: number): boolean;
  /** Single-pass equivalent of `renders() ? 'render' : isOther() ? 'other' : 'exclude'`. */
  classify?(typeName: string, expressId: number, globalId: number): ProductTreeClassification;
  /** Geometry-bearing aggregated parts for a row whose own id carries none —
   *  what click / eye / isolate must act on instead (undefined if not an
   *  assembly, or if the row renders under its own id). `typeName` is the
   *  caller's already-looked-up class name (needed for every row that
   *  survives `renders`, so it costs nothing extra here). */
  parts(expressId: number, typeName: string): number[] | undefined;
}

/**
 * Admit geometry-less assemblies into the By-Class / By-Type trees (#1133
 * applied beyond the spatial tree).
 *
 * An `IfcElementAssembly` — and any element used as a decomposition container —
 * has no representation of its own; the meshes sit on its `IfcRelAggregates`
 * parts. The raw `geometricIds` test therefore dropped assemblies from the class
 * tree and reported their types as having 0 instances, even though the thing is
 * plainly visible in 3D. The filter itself stays: an entity with neither
 * geometry nor a geometry-bearing part (a property set, a relationship object,
 * a container holding nothing renderable) is still excluded, so the tree keeps
 * out non-renderable clutter.
 *
 * Spatial structure classes are deliberately NOT admitted this way: IfcProject
 * aggregates the site, building and storeys, so a descendant test would drag
 * the entire spatial skeleton into a tree that is meant to list products. The
 * guard applies in BOTH `renders` and `parts`, and independent of whether the
 * geometry filter itself is active — during initial streaming `geometricIds`
 * is empty (no filter yet), and without a filter-independent guard `parts`
 * would hand IfcProject the descendant ids of the entire spatial skeleton as
 * "aggregated parts" to isolate. The name check is case-insensitive
 * (`IfcTypeEnumFromString` upper-cases before lookup) because every current
 * caller already canonicalises the type string on the way in, but nothing
 * about this predicate should silently depend on that.
 *
 * `hasAggregatedGeometry` short-circuits and shares one memo per model per
 * rebuild, and the `parts` walk is gated behind a single direct-children lookup,
 * so a whole-model scan costs one map probe for the entities (the vast majority)
 * that decompose nothing.
 */
export function makeAssemblyGeometry(
  dataStore: IfcDataStore,
  modelId: string,
  models: Map<string, FederatedModel>,
  geometricIds: ReadonlySet<number> | undefined,
  geometryKnown = !!geometricIds && geometricIds.size > 0,
  view?: MutablePropertyView | null,
): AssemblyGeometry {
  const applyFilter = geometryKnown;
  const knownGeometryIds = geometricIds ?? EMPTY_ID_SET;
  const activeView = activeTreeView(view);
  const relationships = ownedAggregationRelationships(dataStore, activeView);
  const toGlobal = createTreeGlobalIdResolver(modelId, models);
  const cache = new Map<number, boolean>();
  const isSpatial = (typeName: string) => isSpatialStructureType(IfcTypeEnumFromString(typeName));
  const classify = (typeName: string, expressId: number, globalId: number): ProductTreeClassification => {
    if (!isProductTreeClass(typeName)) return 'exclude';
    const physical = isPhysicalObjectType(typeName);
    if (!applyFilter) return physical ? 'render' : 'exclude';
    if (knownGeometryIds.has(globalId)) return 'render';
    if (!physical) return 'exclude';
    return hasAggregatedGeometry(relationships, expressId, toGlobal, knownGeometryIds, cache)
      ? 'render'
      : 'other';
  };
  return {
    classify,
    renders(typeName, expressId, globalId) {
      return classify(typeName, expressId, globalId) === 'render';
    },
    isOther(typeName, expressId, globalId) {
      return classify(typeName, expressId, globalId) === 'other';
    },
    parts(expressId, typeName) {
      if (!relationships) return undefined;
      // Defence in depth: `renders` already keeps every spatial container out
      // unless it renders under its own id, and such a row returns below. The
      // guard stays because handing IfcProject the whole spatial skeleton as
      // "aggregated parts" to isolate is the failure it was written for.
      if (isSpatial(typeName)) return undefined;
      if (applyFilter && knownGeometryIds.has(toGlobal(expressId))) return undefined;
      if (getAggregatedChildren(relationships, expressId).length === 0) return undefined;
      const ids = collectAggregatedDescendants(relationships, expressId)
        .map(toGlobal)
        .filter((id) => !applyFilter || knownGeometryIds.has(id));
      return ids.length > 0 ? ids : undefined;
    },
  };
}

/** Ids to act on (class/type-group `globalIds`, click-to-isolate targets) for
 *  a set of rows: a geometry-less assembly stands in for its geometry-bearing
 *  parts, deduped across the whole set. Shared by `buildTypeTree`'s group node
 *  and `buildIfcTypeTree`'s class/type nodes — same substitution, same dedup. */
export function partsOrOwnIds(rows: readonly { globalId: number; parts?: number[] }[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const parts = row.parts;
    if (parts && parts.length > 0) {
      for (let j = 0; j < parts.length; j++) {
        const id = parts[j];
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
    } else {
      const id = row.globalId;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}
