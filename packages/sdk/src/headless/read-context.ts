/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight read-only query context over a freshly parsed `IfcDataStore`.
 *
 * Exposes the exact read/query surface of `BimContext` backed by
 * `createQueryAdapter` (no mutation overlay, no authoring/export/geometry
 * namespaces), so read-only CLI commands avoid loading the full SDK graph.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { QueryReader, type QueryBuilder } from '../namespaces/query.js';
import type {
  ClassificationData,
  DocumentData,
  EntityAttributeData,
  EntityData,
  EntityRef,
  EntityRelationshipsData,
  MaterialData,
  PropertySetData,
  QuantitySetData,
  TypePropertiesData,
} from '../types.js';
import { createQueryAdapter } from './backend-query.js';

export interface HeadlessReadBimOptions {
  paginationError?: new (message: string) => Error;
  normalizeTypePropertyValue?: (value: unknown) => string | number | boolean | null;
}

export interface HeadlessReadBim {
  query(): QueryBuilder;
  matchingActiveFilter(): EntityData[] | null;
  entity(ref: EntityRef): EntityData | null;
  attributes(ref: EntityRef): EntityAttributeData[];
  properties(ref: EntityRef): PropertySetData[];
  quantities(ref: EntityRef): QuantitySetData[];
  classifications(ref: EntityRef): ClassificationData[];
  materials(ref: EntityRef): MaterialData | null;
  typeProperties(ref: EntityRef): TypePropertiesData | null;
  documents(ref: EntityRef): DocumentData[];
  relationships(ref: EntityRef): EntityRelationshipsData;
  related(ref: EntityRef, relType: string, direction: 'forward' | 'inverse'): EntityData[];
  containedIn(ref: EntityRef): EntityData | null;
  contains(ref: EntityRef): EntityData[];
  decomposedBy(ref: EntityRef): EntityData | null;
  /**
   * Parts of `ref` via `IfcRelAggregates` and `IfcRelNests`. Without options,
   * returns direct parts (a direct self-link is kept as today). Pass
   * `{ transitive: true }` for every level, nearest first, omitting `ref`
   * itself, each descendant once (cycles ended quietly). Does not follow
   * spatial containment or openings/voids.
   */
  decomposes(ref: EntityRef): EntityData[];
  decomposes(ref: EntityRef, options?: { transitive?: boolean }): EntityData[];
  storey(ref: EntityRef): EntityData | null;
  path(ref: EntityRef): EntityData[];
  storeys(): EntityData[];
}

export function createHeadlessReadBim(
  store: IfcDataStore,
  modelId = 'default',
  options: HeadlessReadBimOptions = {},
): HeadlessReadBim {
  const queryAdapter = createQueryAdapter(store, modelId, () => null, () => null, options);
  const core = new QueryReader({ query: queryAdapter });
  return {
    query: () => core.create(),
    matchingActiveFilter: () => core.matchingActiveFilter(),
    entity: (ref) => core.entity(ref),
    attributes: (ref) => core.attributes(ref),
    properties: (ref) => core.properties(ref),
    quantities: (ref) => core.quantities(ref),
    classifications: (ref) => core.classifications(ref),
    materials: (ref) => core.materials(ref),
    typeProperties: (ref) => core.typeProperties(ref),
    documents: (ref) => core.documents(ref),
    relationships: (ref) => core.relationships(ref),
    related: (ref, relType, direction) => core.related(ref, relType, direction),
    containedIn: (ref) => core.containedIn(ref),
    contains: (ref) => core.contains(ref),
    decomposedBy: (ref) => core.decomposedBy(ref),
    decomposes: (ref: EntityRef, options?: { transitive?: boolean }): EntityData[] => core.decomposes(ref, options),
    storey: (ref) => core.storey(ref),
    path: (ref) => core.path(ref),
    storeys: () => core.storeys(),
  };
}
