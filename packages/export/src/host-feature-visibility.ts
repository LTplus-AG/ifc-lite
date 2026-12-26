/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Carries visibility between a host element and its openings, projections and
 * surface features for a visible-only export. `getVisibleEntityIds` in
 * `./visible-entity-ids.ts` (STEP) and `buildIfc5VisibleSet` in
 * `./ifc5-entity-maps.ts` (IFCX) classify every entity first and call this last.
 */

import { flattenRelationshipEdges } from '@ifc-lite/data';
import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { getFeatureElementTypes, isUnconditionalRootType } from './entity-type-sets.js';
import { HOST_FEATURE_RELATIONS } from './host-feature-relations.js';
import { extractRelationshipListRefsIndexed, extractRelationshipRefGroupsIndexed } from './reference-line-filter.js';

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

/** Host and features of every parsed relation, for a store that has no STEP records to read them from. */
function graphRelations(dataStore: IfcDataStore): Map<number, { hostId: number; featureIds: number[] }> {
  const relations = new Map<number, { hostId: number; featureIds: number[] }>();
  const hosting = new Set(HOST_FEATURE_RELATIONS.map((relation) => relation.edge));
  for (const { type, sourceId, targetId, relationshipId } of flattenRelationshipEdges(dataStore.relationships.forward)) {
    if (!hosting.has(type)) continue;
    const relation = relations.get(relationshipId);
    if (relation) relation.featureIds.push(targetId);
    else relations.set(relationshipId, { hostId: sourceId, featureIds: [targetId] });
  }
  return relations;
}

/**
 * Propagate visibility from building elements to their hosted openings,
 * projections and surface features using indexed iterative O(V + E) SCC + BFS
 * traversal.
 *
 * Resolves the exact host/feature slots ({@link HOST_FEATURE_RELATIONS}) from
 * validated 6-slot STEP records and applies overlay mutations (both authored
 * and source-backed) via `effectiveAttributeRef` (#2347).
 *
 * A malformed or edited relation can hold a list where one reference belongs,
 * or one reference where a SET belongs. It still hides a feature when any host it names is hidden, but it
 * never brings one into the export, and it counts for nothing on a feature that
 * a valid relation to another known product hosts (#14411).
 */
export function propagateOpeningVisibility(
  dataStore: IfcDataStore,
  roots: Set<number>,
  hiddenProductIds: Set<number>,
  hiddenIds: Set<number>,
  isolatedIds: Set<number> | null,
  index?: EffectiveEntityIndex,
): Set<number> {
  const excludedSelected = new Set<number>();
  const dropFromRoots = (id: number): void => {
    const wasRoot = roots.delete(id);
    hiddenProductIds.add(id);
    if (wasRoot && isolatedIds !== null && isolatedIds.has(id) && !hiddenIds.has(id)) {
      excludedSelected.add(id);
    }
  };
  const source = dataStore.source;
  const sourceBytes = source && source.byteLength > 0 ? asSourceBytes(source) : null;
  // @raw-entity-enumeration-ok Step export supplies effective relationship buckets; MergeExporter reparses edits before this fallback
  const byType = index?.byType ?? dataStore.entityIndex.byType;
  const parsed = sourceBytes === null && dataStore.relationships ? graphRelations(dataStore) : null;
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

  for (const { type, hostAttr, featureAttr, featureIsSet } of HOST_FEATURE_RELATIONS) {
    const relIds = byType.get(type) ?? [];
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
        if (relatingElementId === undefined || relatedFeatureId === undefined) {
          listedHosts = index.effectiveAttributeListRefs?.(relId, hostAttr) ?? [];
          listedFeatures = index.effectiveAttributeListRefs?.(relId, featureAttr) ?? [];
        }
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
            if (relatingElementId === undefined || relatedFeatureId === undefined) {
              const lists = extractRelationshipListRefsIndexed(line);
              listedHosts = lists[4];
              listedFeatures = lists[5];
            }
          }
        } else {
          const relation = parsed?.get(relId);
          relatingElementId = relation?.hostId;
          if (featureIsSet) listedFeatures = relation?.featureIds ?? [];
          else relatedFeatureId = relation?.featureIds[0];
        }
        if (index && typeof index.effectiveAttributeRef === 'function' && index.hasSourceMutation?.(relId)) {
          relatingElementId = index.effectiveAttributeRef(relId, hostAttr, relatingElementId);
          relatedFeatureId = index.effectiveAttributeRef(relId, featureAttr, relatedFeatureId);
          if (relatingElementId === undefined || relatedFeatureId === undefined) {
            listedHosts = index.effectiveAttributeListRefs?.(relId, hostAttr, listedHosts) ?? listedHosts;
            listedFeatures = index.effectiveAttributeListRefs?.(relId, featureAttr, listedFeatures) ?? listedFeatures;
          }
        }
      }

      // Infrastructure, spatial structure, and relationship entities are never
      // valid IfcElement hosts; ignoring them prevents malformed records from
      // promoting unrelated products under isolation.
      const single = relatedFeatureId === undefined ? [] : [relatedFeatureId];
      const features = featureIsSet ? listedFeatures : single;
      if (relatingElementId !== undefined && features.length > 0) {
        if (isUnconditionalRoot(relatingElementId)) continue;
        nodes.add(relatingElementId);
        let outList = outgoing.get(relatingElementId);
        if (!outList) outgoing.set(relatingElementId, outList = []);
        for (const featureId of features) {
          const edge: HostFeatureEdge = { relId, hostId: relatingElementId, featureId };
          edges.push(edge);
          nodes.add(featureId);
          outList.push(edge);
          hostedFeatures.add(featureId);
        }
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

  if (edges.length === 0 && listedEdges.length === 0) return excludedSelected;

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
    dropFromRoots(featureId);
  }

  if (listedEdges.length > 0) {
    // A valid relation to another known product decides alone.
    const validHosts = new Map<number, number[]>();
    for (const { hostId, featureId } of edges) {
      if (hostId === featureId) continue;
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
        dropFromRoots(id);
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
  return excludedSelected;
}
