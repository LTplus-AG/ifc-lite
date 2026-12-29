/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ModelMetadataPanel`'s "Elements with Geometry" number, pulled out so it
 * can be unit-tested without a DOM.
 *
 * The row is labeled "Elements with Geometry", so it must answer the same
 * question every other object count in the app answers
 * (`lib/object-count.ts`): a physical `IfcElement` (schema test) that
 * produced a mesh, directly or through `IfcRelAggregates` (shape test).
 * Before this, it summed `spatialHierarchy.byStorey` array lengths — raw
 * `IfcRelContainedInSpatialStructure` membership, no schema filter and no
 * geometry filter — so a storey holding an `IfcBuildingElementProxy` with
 * `Representation = $` (no shape) read one higher than the hierarchy trees
 * and the StatusBar, which both apply the filter the label claims.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { countEffectiveEntityTypes } from '@ifc-lite/data';
import { collectEffectivePhysicalEntityIds } from '@/lib/physical-objects';
import { countShapedObjects, sharedMeshedIds } from '@/lib/object-count';
import { ownedAggregationRelationships } from '@/utils/entity-ownership';
import type { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store';

export interface ModelStats {
  storeys: number;
  elementsWithGeometry: number;
}

export interface ModelStatsGeometryContext {
  /** The displayed model's live mutation view, when it has one. */
  mutationView?: MutablePropertyView | null;
  /** Stable membership prepared by the panel across geometry-only renders. */
  physicalIds?: ReadonlySet<number>;
  /** Whether an empty geometry result is authoritative rather than provisional. */
  geometryReady: boolean;
  /** Resolve a renderer/global id only when it belongs to the displayed model. */
  toLocalId: (globalId: number) => number | undefined;
}

/**
 * `dataStore`'s spatial/type indices are model-local express ids while a
 * federated `geometryResult` uses renderer/global ids. The caller supplies a
 * FederationRegistry-backed resolver so ownership and the single-model
 * fallback stay canonical; IDs belonging to another model are ignored.
 */
export function computeModelStats(
  dataStore: IfcDataStore | null | undefined,
  geometryResult: GeometryResult | null | undefined,
  geometry: ModelStatsGeometryContext,
): ModelStats {
  if (!dataStore?.spatialHierarchy) {
    return { storeys: 0, elementsWithGeometry: 0 };
  }
  const storeys = countEffectiveEntityTypes(dataStore, geometry.mutationView).get('IFCBUILDINGSTOREY') ?? 0;
  const meshedIds = new Set<number>();
  for (const globalId of geometryResult ? sharedMeshedIds(geometryResult) : []) {
    const localId = geometry.toLocalId(globalId);
    if (localId !== undefined) meshedIds.add(localId);
  }
  const physicalIds = geometry.physicalIds ?? collectEffectivePhysicalEntityIds(dataStore, geometry.mutationView);
  const elementsWithGeometry = countShapedObjects(physicalIds, {
    relationships: ownedAggregationRelationships(dataStore, geometry.mutationView),
    meshedIds,
    // A still-streaming model may have no geometry result yet; the shape
    // test must then stand aside (see `object-count.ts`'s "Before geometry
    // exists") rather than read as zero.
    geometryReady: geometry.geometryReady,
  });
  return { storeys, elementsWithGeometry };
}

export interface StreamingModelStats {
  entities: number;
  /** Absent when the scan hit its cap on spatial containers, so the tree holds only some storeys. */
  storeys?: number;
  maxExpressId: number;
}

/**
 * What a streamed model's finished index knows about the whole file, or null
 * until the background scan has installed it. The store holds no entity lists,
 * so counting them as {@link computeModelStats} does reads as zero.
 */
export function streamingModelStats(dataStore: object | null | undefined): StreamingModelStats | null {
  if (!dataStore || !('isUnboundedStore' in dataStore)) return null;
  const store = dataStore as UnboundedDataStore;
  const tree = store.spatialHierarchy;
  if (!store.isIndexReady() || !tree) return null;
  return {
    entities: store.entityCount,
    ...(tree.truncated ? {} : { storeys: tree.byStorey.size }),
    maxExpressId: store.blocks.maxId,
  };
}
