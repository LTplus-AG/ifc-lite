/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visibility classification for a visible-only STEP export: which entities
 * seed the reference closure (`roots`) and which hidden products it must not
 * walk into (`hiddenProductIds`), with hidden status carried from a building
 * element to its openings. The closure walk itself is
 * `collectReferencedEntityIds` in `./reference-collector.ts`, which
 * re-exports this module's entry point.
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { INFRASTRUCTURE_TYPES, getFeatureElementTypes, getProductTypes } from './entity-type-sets.js';
import { extractRelationshipListRefsIndexed, extractRelationshipRefGroupsIndexed } from './reference-line-filter.js';

/**
 * Spatial structure entity types — always included as roots.
 * Covers IFC4 and IFC4X3 (bridges, roads, railways, marine facilities).
 * Derived from all subtypes of IfcSpatialElement in the IFC schema,
 * excluding IfcSpace (which users can toggle visibility on).
 */
const SPATIAL_STRUCTURE_TYPES = new Set([
  'IFCPROJECT',
  // IFC4 spatial structure
  'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY',
  // IFC4X3 spatial structure (subtypes of IfcFacility / IfcSpatialElement)
  'IFCBRIDGE', 'IFCBRIDGEPART',
  'IFCFACILITY', 'IFCFACILITYPART', 'IFCFACILITYPARTCOMMON',
  'IFCMARINEFACILITY', 'IFCMARINEPART',
  'IFCRAILWAY', 'IFCRAILWAYPART',
  'IFCROAD', 'IFCROADPART',
  // Abstract spatial types (rarely instantiated but handle gracefully)
  'IFCSPATIALELEMENT', 'IFCSPATIALSTRUCTUREELEMENT', 'IFCSPATIALZONE',
  'IFCEXTERNALSPATIALELEMENT', 'IFCEXTERNALSPATIALSTRUCTUREELEMENT',
]);

// ---------------------------------------------------------------------------
// Visibility classification
// ---------------------------------------------------------------------------

function isUnconditionalRootType(typeUpper: string): boolean {
  return INFRASTRUCTURE_TYPES.has(typeUpper)
    || SPATIAL_STRUCTURE_TYPES.has(typeUpper)
    || typeUpper.startsWith('IFCREL');
}

/**
 * Compute the root entity set and hidden product IDs for a visible-only export.
 *
 * Returns:
 * - `roots`: Entity IDs that form the seed set for the reference closure.
 *   Includes infrastructure, spatial structure, relationship entities, and
 *   visible product entities.
 * - `hiddenProductIds`: Product entity IDs that are hidden/not isolated.
 *   These should be passed as `excludeIds` to `collectReferencedEntityIds`
 *   to prevent the closure from walking into hidden products' geometry.
 *
 * Also propagates hidden status from building elements to their openings
 * via IfcRelVoidsElement, so orphaned openings are excluded.
 *
 * Pass `index` (an `EffectiveEntityIndex`) to classify the model the session
 * will actually save: overlay-created entities become roots by the same type
 * rules as parsed ones, tombstoned entities are gone, and a retyped entity is
 * classified by its NEW class. Without it, classification runs over the source
 * buffer alone and a created wall can never be a root — it is not in the index,
 * and nothing in the source references it, so `visibleOnly` dropped it from the
 * file with no error and no warning (#2012).
 */
export function getVisibleEntityIds(
  dataStore: IfcDataStore,
  hiddenIds: Set<number>,
  isolatedIds: Set<number> | null,
  index?: EffectiveEntityIndex,
): { roots: Set<number>; hiddenProductIds: Set<number> } {
  const roots = new Set<number>();
  const hiddenProductIds = new Set<number>();
  // @raw-entity-enumeration-ok Step export supplies its effective index; this fallback serves baked MergeExporter inputs
  const entries: Iterable<[number, { type: string }]> = index ?? dataStore.entityIndex.byId;
  for (const [expressId, entityRef] of entries) {
    const typeUpper = index
      ? index.effectiveType(expressId, entityRef.type)
      : entityRef.type.toUpperCase();

    // Always include infrastructure (units, contexts, owner history), spatial
    // structure (project, site, building, storey, facility), and relationships
    // (relationships reference products, not vice versa, so they must be roots
    // for properties, materials, and type definitions to be reachable).
    if (isUnconditionalRootType(typeUpper)) {
      roots.add(expressId);
      continue;
    }

    // For product/element entities: check visibility
    if (getProductTypes().has(typeUpper)) {
      const isHidden = hiddenIds.has(expressId);
      const isNotIsolated = isolatedIds !== null && !isolatedIds.has(expressId);

      if (isHidden || isNotIsolated) {
        hiddenProductIds.add(expressId);
      } else {
        roots.add(expressId);
      }
      continue;
    }

    // Fallback: if the entity ID is explicitly hidden by the viewer, block it
    // even if its type isn't in PRODUCT_TYPES (catches future schema additions)
    if (hiddenIds.has(expressId)) {
      hiddenProductIds.add(expressId);
      continue;
    }

    // Fallback: if isolation is active and this entity IS isolated, it must be
    // a product the user wants to see — make it a root
    if (isolatedIds !== null && isolatedIds.has(expressId)) {
      roots.add(expressId);
      continue;
    }

    // All other entity types (geometry, properties, materials, type objects, etc.)
    // are NOT roots. They will only be included if transitively referenced by
    // a root entity during the closure walk. This ensures hidden products'
    // exclusively-referenced geometry is excluded.
  }

  // Propagate visibility between host elements and their hosted features
  // (openings via IfcRelVoidsElement, projections via IfcRelProjectsElement):
  // under isolation, a visible host carries its non-hidden features; when a
  // host is hidden, its hosted features are excluded unless another visible
  // host supports them.
  propagateOpeningVisibility(dataStore, roots, hiddenProductIds, hiddenIds, isolatedIds, index);

  return { roots, hiddenProductIds };
}

const HOST_FEATURE_RELATIONS: ReadonlyArray<readonly [type: string, hostAttr: string, featureAttr: string]> = [
  ['IFCRELVOIDSELEMENT', 'RelatingBuildingElement', 'RelatedOpeningElement'],
  ['IFCRELPROJECTSELEMENT', 'RelatingElement', 'RelatedFeatureElement'],
];

interface HostFeatureEdge {
  readonly relId: number;
  readonly hostId: number;
  readonly featureId: number;
}

/**
 * Iterative Tarjan SCC decomposition in O(V + E), emitting components in
 * reverse topological order without recursion so deep chains and malformed
 * cycles cannot overflow the call stack or spin.
 */
function computeSccs(
  nodes: Iterable<number>,
  outgoing: ReadonlyMap<number, readonly HostFeatureEdge[]>,
): { sccs: number[][]; compOf: Map<number, number> } {
  let nextIndex = 0;
  const indexOf = new Map<number, number>();
  const lowLink = new Map<number, number>();
  const onStack = new Set<number>();
  const tarjanStack: number[] = [];
  const sccs: number[][] = [];
  const compOf = new Map<number, number>();
  const callStack: Array<{ node: number; edgeIdx: number }> = [];
  const enter = (node: number): void => {
    indexOf.set(node, nextIndex);
    lowLink.set(node, nextIndex++);
    tarjanStack.push(node);
    onStack.add(node);
    callStack.push({ node, edgeIdx: 0 });
  };

  for (const start of nodes) {
    if (indexOf.has(start)) continue;
    enter(start);
    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const u = frame.node;
      const out = outgoing.get(u);
      if (out && frame.edgeIdx < out.length) {
        const w = out[frame.edgeIdx++].featureId;
        const wIndex = indexOf.get(w);
        if (wIndex === undefined) {
          enter(w);
        } else if (onStack.has(w) && wIndex < (lowLink.get(u) ?? 0)) {
          lowLink.set(u, wIndex);
        }
        continue;
      }
      callStack.pop();
      const uLow = lowLink.get(u) ?? 0;
      if (uLow === indexOf.get(u)) {
        const compId = sccs.length;
        const comp: number[] = [];
        while (tarjanStack.length > 0) {
          const member = tarjanStack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          compOf.set(member, compId);
          comp.push(member);
          if (member === u) break;
        }
        sccs.push(comp);
      }
      if (callStack.length > 0) {
        const parent = callStack[callStack.length - 1].node;
        if (uLow < (lowLink.get(parent) ?? 0)) lowLink.set(parent, uLow);
      }
    }
  }
  return { sccs, compOf };
}

/**
 * Propagate visibility from building elements to their hosted openings and
 * projections using indexed iterative O(V + E) SCC + BFS traversal.
 *
 * Resolves exact host/feature slots (`RelatingBuildingElement` /
 * `RelatedOpeningElement`, `RelatingElement` / `RelatedFeatureElement`) from
 * validated 6-slot STEP records and applies overlay mutations (both authored
 * and source-backed) via `effectiveAttributeRef` (#2347).
 *
 * An edited, created or retyped relation can hold a list where one reference
 * belongs. Such a list still hides a feature when any host it names is hidden,
 * but it never brings one into the export, and it counts for nothing on a
 * feature that a valid relation hosts (#14411).
 */
function propagateOpeningVisibility(
  dataStore: IfcDataStore,
  roots: Set<number>,
  hiddenProductIds: Set<number>,
  hiddenIds: Set<number>,
  isolatedIds: Set<number> | null,
  index?: EffectiveEntityIndex,
): void {
  const source = dataStore.source;
  const sourceBytes = source && source.byteLength > 0 ? asSourceBytes(source) : null;
  // @raw-entity-enumeration-ok Step export supplies effective relationship buckets; MergeExporter reparses edits before this fallback
  const byType = index?.byType ?? dataStore.entityIndex.byType;
  const effectiveTypeOf = (id: number): string | undefined => {
    if (index) {
      if (typeof index.typeOf === 'function') return index.typeOf(id);
      const ref = index.get(id);
      return ref ? index.effectiveType(id, ref.type) : undefined;
    }
    // @raw-entity-enumeration-ok fallback serves baked MergeExporter inputs without an overlay index
    return dataStore.entityIndex.byId.get(id)?.type.toUpperCase();
  };
  const isUnconditionalRoot = (id: number): boolean => {
    const t = effectiveTypeOf(id);
    return t !== undefined && isUnconditionalRootType(t);
  };
  const featureTypes = isolatedIds !== null ? getFeatureElementTypes() : null;
  const isFeatureElement = (id: number): boolean => {
    if (!featureTypes) return true;
    const t = effectiveTypeOf(id);
    return t !== undefined && featureTypes.has(t);
  };

  const edges: HostFeatureEdge[] = [];
  const listedEdges: HostFeatureEdge[] = [];
  const outgoing = new Map<number, HostFeatureEdge[]>();
  const hostedFeatures = new Set<number>();
  const nodes = new Set<number>();

  for (const [relType, hostAttr, featureAttr] of HOST_FEATURE_RELATIONS) {
    const relIds = byType.get(relType) ?? [];
    for (const relId of relIds) {
      // @raw-entity-enumeration-ok selected ids come from the effective bucket or a baked merge input above
      const entityRef = index ? index.get(relId) : dataStore.entityIndex.byId.get(relId);
      if (!entityRef) continue;

      let relatingElementId: number | undefined;
      let relatedFeatureId: number | undefined;
      let listedHosts: readonly number[] = [];
      let listedFeatures: readonly number[] = [];

      const authored = index?.refsOf(relId);
      if (authored && index && typeof index.effectiveAttributeRef === 'function') {
        relatingElementId = index.effectiveAttributeRef(relId, hostAttr);
        relatedFeatureId = index.effectiveAttributeRef(relId, featureAttr);
        listedHosts = index.effectiveAttributeListRefs?.(relId, hostAttr) ?? [];
        listedFeatures = index.effectiveAttributeListRefs?.(relId, featureAttr) ?? [];
      } else if (authored) {
        // Fallback for a create-only test double that only answers `refsOf`.
        if (authored.length >= 2) {
          relatingElementId = authored[authored.length - 2];
          relatedFeatureId = authored[authored.length - 1];
        }
      } else {
        if (
          sourceBytes !== null
          && entityRef.byteOffset >= 0
          && entityRef.byteLength > 0
          && entityRef.byteOffset + entityRef.byteLength <= sourceBytes.byteLength
        ) {
          const line = sourceBytes.decodeUtf8(entityRef.byteOffset, entityRef.byteOffset + entityRef.byteLength);
          const slots = extractRelationshipRefGroupsIndexed(line);
          if (slots.length === 6) {
            if (typeof slots[4] === 'number') relatingElementId = slots[4];
            if (typeof slots[5] === 'number') relatedFeatureId = slots[5];
            // Retyped from a relation whose attributes do hold lists.
            if (entityRef.type.toUpperCase() !== relType) {
              const lists = extractRelationshipListRefsIndexed(line);
              listedHosts = lists[4];
              listedFeatures = lists[5];
            }
          }
        }
        if (index && typeof index.effectiveAttributeRef === 'function' && index.hasSourceMutation?.(relId)) {
          relatingElementId = index.effectiveAttributeRef(relId, hostAttr, relatingElementId);
          relatedFeatureId = index.effectiveAttributeRef(relId, featureAttr, relatedFeatureId);
          listedHosts = index.effectiveAttributeListRefs?.(relId, hostAttr, listedHosts) ?? listedHosts;
          listedFeatures = index.effectiveAttributeListRefs?.(relId, featureAttr, listedFeatures) ?? listedFeatures;
        }
      }

      // Infrastructure, spatial structure, and relationship entities are never
      // valid IfcElement hosts; ignoring them prevents malformed records from
      // promoting unrelated products under isolation.
      if (relatingElementId !== undefined && relatedFeatureId !== undefined) {
        if (isUnconditionalRoot(relatingElementId)) continue;
        const edge: HostFeatureEdge = { relId, hostId: relatingElementId, featureId: relatedFeatureId };
        edges.push(edge);
        nodes.add(relatingElementId);
        nodes.add(relatedFeatureId);
        const outList = outgoing.get(relatingElementId);
        if (outList) outList.push(edge);
        else outgoing.set(relatingElementId, [edge]);
        hostedFeatures.add(relatedFeatureId);
        continue;
      }
      for (const hostId of relatingElementId === undefined ? listedHosts : [relatingElementId]) {
        if (isUnconditionalRoot(hostId)) continue;
        for (const featureId of relatedFeatureId === undefined ? listedFeatures : [relatedFeatureId]) {
          listedEdges.push({ relId, hostId, featureId });
        }
      }
    }
  }

  if (edges.length === 0 && listedEdges.length === 0) return;

  const { sccs, compOf } = computeSccs(nodes, outgoing);
  const compCount = sccs.length;
  const activeComp = new Uint8Array(compCount);
  const hasExternalHost = new Uint8Array(compCount);
  const supported = new Set<number>();
  const queue: number[] = [];

  // Tarjan emits SCCs in reverse topological order, so walking downward visits
  // every host component before any component it points into: both activeComp
  // and hasExternalHost are final when component c is reached. Seed iterative
  // reachability from active source SCCs (unhosted visible hosts, or pure
  // unpoisoned cycles with a visible member and no explicitly hidden member).
  for (let c = compCount - 1; c >= 0; c--) {
    const members = sccs[c];
    if (activeComp[c] === 0 && members.some((id) => roots.has(id) || hiddenProductIds.has(id) || hiddenIds.has(id))) {
      activeComp[c] = 1;
    }
    if (activeComp[c] === 0) continue;
    if (hasExternalHost[c] === 0 && !members.some((id) => hiddenIds.has(id))) {
      for (const id of members) {
        if (roots.has(id) && !hiddenProductIds.has(id)) {
          supported.add(id);
          queue.push(id);
        }
      }
    }
    for (const id of members) {
      for (const edge of outgoing.get(id) ?? []) {
        const targetComp = compOf.get(edge.featureId);
        if (targetComp !== undefined && targetComp !== c) {
          activeComp[targetComp] = 1;
          hasExternalHost[targetComp] = 1;
        }
      }
    }
  }

  for (let head = 0; head < queue.length; head++) {
    for (const edge of outgoing.get(queue[head]) ?? []) {
      const featureId = edge.featureId;
      if (supported.has(featureId) || hiddenIds.has(featureId)) continue;
      if (!roots.has(featureId) && !hiddenProductIds.has(featureId)) continue;
      if (hiddenProductIds.has(featureId) && (isolatedIds === null || !isFeatureElement(featureId))) continue;
      supported.add(featureId);
      queue.push(featureId);
    }
  }

  // Under isolation, promote non-hidden hosted features reachable from a visible host.
  if (isolatedIds !== null) {
    for (const id of supported) {
      if (hiddenProductIds.has(id) && !hiddenIds.has(id) && isFeatureElement(id)) {
        hiddenProductIds.delete(id);
        roots.add(id);
      }
    }
  }

  // Exclude hosted products with no surviving visible host, never poisoning
  // unconditional roots or non-product entities (placements, properties, etc.).
  for (const featureId of hostedFeatures) {
    const comp = compOf.get(featureId);
    if (comp === undefined || activeComp[comp] === 0) continue;
    if (supported.has(featureId) || isUnconditionalRoot(featureId)) continue;
    if (!roots.has(featureId) && !hiddenProductIds.has(featureId)) continue;
    hiddenProductIds.add(featureId);
    roots.delete(featureId);
  }

  if (listedEdges.length > 0) {
    // A valid relation to a known product decides alone.
    const validHosts = new Map<number, number[]>();
    for (const { hostId, featureId } of edges) {
      if (!roots.has(hostId) && !hiddenProductIds.has(hostId)) continue;
      const hosts = validHosts.get(featureId);
      if (hosts) hosts.push(hostId);
      else validHosts.set(featureId, [hostId]);
    }
    const listedOutgoing = new Map<number, number[]>();
    for (const { hostId, featureId } of listedEdges) {
      if (validHosts.has(featureId)) continue;
      const features = listedOutgoing.get(hostId);
      if (features) features.push(featureId);
      else listedOutgoing.set(hostId, [featureId]);
    }
    // Hiding a feature hides what only it hosts, through either kind of relation.
    const hidden = [...listedOutgoing.keys()].filter((id) => hiddenProductIds.has(id));
    const seen = new Set(hidden);
    for (let head = 0; head < hidden.length; head++) {
      const orphaned = (outgoing.get(hidden[head]) ?? [])
        .map((edge) => edge.featureId)
        .filter((id) => validHosts.get(id)?.every((host) => hiddenProductIds.has(host)));
      for (const id of [...(listedOutgoing.get(hidden[head]) ?? []), ...orphaned]) {
        if (seen.has(id) || isUnconditionalRoot(id) || (!roots.has(id) && !hiddenProductIds.has(id))) continue;
        hiddenProductIds.add(id);
        roots.delete(id);
        seen.add(id);
        hidden.push(id);
      }
    }
  }

  // Drop host-feature relations left without a visible host and feature.
  const pairs = [...edges, ...listedEdges];
  const visibleRelations = new Set<number>();
  for (const { relId, hostId, featureId } of pairs) {
    if (!hiddenProductIds.has(hostId) && !hiddenProductIds.has(featureId)) visibleRelations.add(relId);
  }
  for (const { relId } of pairs) if (!visibleRelations.has(relId)) roots.delete(relId);
}
