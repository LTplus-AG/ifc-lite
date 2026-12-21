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

import type { IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { INFRASTRUCTURE_TYPES, getProductTypes } from './entity-type-sets.js';
import { extractRefsFromBytes } from './reference-byte-scan.js';
import { stepArgumentListOpenInBytes } from './step-record-frame.js';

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
  const unconditionalRoots = new Set<number>();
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
    if (
      INFRASTRUCTURE_TYPES.has(typeUpper)
      || SPATIAL_STRUCTURE_TYPES.has(typeUpper)
      || typeUpper.startsWith('IFCREL')
    ) {
      roots.add(expressId);
      unconditionalRoots.add(expressId);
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
  propagateOpeningVisibility(dataStore, roots, hiddenProductIds, unconditionalRoots, hiddenIds, isolatedIds, index);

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
 * projections using indexed iterative O(V + E) graph traversal.
 *
 * Uses byte-level scanning on `IfcRelVoidsElement` / `IfcRelProjectsElement`
 * (via byType index) to extract the last two #ID refs (host, feature).
 *
 * An overlay-created relation cannot use that last-two-of-the-bytes trick
 * (there are no bytes), nor can it safely use the last two of `refsOf` --
 * `refsOf` is a UNION of the creation payload and every queued mutation ref
 * (see its own doc), so once the relation is edited after creation a
 * mutation ref lands after BOTH creation-payload refs, and "last two" no
 * longer lines up with (RelatingBuildingElement, RelatedOpeningElement)
 * (#2347). For those, resolve each end BY ATTRIBUTE NAME via
 * `effectiveAttributeRef`, which reads the current override for that named
 * slot instead of a positional guess out of the union.
 */
function propagateOpeningVisibility(
  dataStore: IfcDataStore,
  roots: Set<number>,
  hiddenProductIds: Set<number>,
  unconditionalRoots: ReadonlySet<number>,
  hiddenIds: Set<number>,
  isolatedIds: Set<number> | null,
  index?: EffectiveEntityIndex,
): void {
  const source = dataStore.source;
  // Deliberately NOT an early return on an empty source. The overlay-authored
  // branch below reads no bytes at all -- it serves refs straight from the
  // creation payload -- so bailing here would drop opening-exclusion
  // propagation for relations that exist only in an overlay. The guard this
  // replaced (`if (!source) return`) never fired in practice, because even a
  // zero-length Uint8Array is truthy; keeping the byte check scoped to the byte
  // scan is what preserves that behaviour. See #2339.
  // @raw-entity-enumeration-ok Step export supplies effective relationship buckets; MergeExporter reparses edits before this fallback
  const byType = index?.byType ?? dataStore.entityIndex.byType;
  const edges: HostFeatureEdge[] = [];
  const outgoing = new Map<number, HostFeatureEdge[]>();
  const incoming = new Map<number, HostFeatureEdge[]>();
  const nodes = new Set<number>();
  const refs: number[] = [];

  for (const [relType, hostAttr, featureAttr] of HOST_FEATURE_RELATIONS) {
    const relIds = byType.get(relType) ?? [];
    for (const relId of relIds) {
      // @raw-entity-enumeration-ok selected ids come from the effective bucket or a baked merge input above
      const entityRef = index ? index.get(relId) : dataStore.entityIndex.byId.get(relId);
      if (!entityRef) continue;

      let relatingElementId: number | undefined;
      let relatedFeatureId: number | undefined;

      const authored = index?.refsOf(relId);
      if (authored && index && typeof index.effectiveAttributeRef === 'function') {
        relatingElementId = index.effectiveAttributeRef(relId, hostAttr);
        relatedFeatureId = index.effectiveAttributeRef(relId, featureAttr);
      } else if (authored) {
        // Fallback for an index that only answers `refsOf` (e.g. a
        // create-only test double). Exact as long as the relation was never
        // edited after creation -- the same last-two rule the byte scan uses.
        refs.length = 0;
        refs.push(...authored);
        if (refs.length >= 2) {
          relatingElementId = refs[refs.length - 2];
          relatedFeatureId = refs[refs.length - 1];
        }
      } else {
        // Only the byte scan needs bytes.
        if (source.byteLength === 0) continue;
        // Hand the byte scan an already-narrowed record, as the closure walk
        // does. `slice` is a `subarray` on a contiguous source, so this is the
        // same zero-copy read, and the scan below indexes the span from 0.
        const span = source.slice(entityRef.byteOffset, entityRef.byteOffset + entityRef.byteLength);
        // Skip the leading #ID=TYPE( (a head comment may hold a `(`, #13707).
        const parenPos = stepArgumentListOpenInBytes(span);
        if (parenPos === -1) continue;
        refs.length = 0;
        extractRefsFromBytes(span, parenPos, span.length - parenPos, refs);
        if (refs.length >= 2) {
          relatingElementId = refs[refs.length - 2];
          relatedFeatureId = refs[refs.length - 1];
        }
      }

      if (relatingElementId !== undefined && relatedFeatureId !== undefined) {
        const edge: HostFeatureEdge = { relId, hostId: relatingElementId, featureId: relatedFeatureId };
        edges.push(edge);
        nodes.add(relatingElementId);
        nodes.add(relatedFeatureId);
        const outList = outgoing.get(relatingElementId);
        if (outList) outList.push(edge);
        else outgoing.set(relatingElementId, [edge]);
        const inList = incoming.get(relatedFeatureId);
        if (inList) inList.push(edge);
        else incoming.set(relatedFeatureId, [edge]);
      }
    }
  }

  if (edges.length === 0) return;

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
      if (isolatedIds === null && hiddenProductIds.has(featureId)) continue;
      supported.add(featureId);
      queue.push(featureId);
    }
  }

  // Under isolation, promote non-hidden hosted features reachable from a visible host.
  if (isolatedIds !== null) {
    for (const id of supported) {
      if (hiddenProductIds.has(id) && !hiddenIds.has(id)) {
        hiddenProductIds.delete(id);
        roots.add(id);
      }
    }
  }

  // Exclude hosted features with no surviving visible host, preserving
  // unconditional roots and unclassified non-products hosted by a supported node.
  for (const [featureId, inEdges] of incoming) {
    const comp = compOf.get(featureId);
    if (comp === undefined || activeComp[comp] === 0) continue;
    if (supported.has(featureId) || unconditionalRoots.has(featureId)) continue;
    if (!roots.has(featureId) && !hiddenProductIds.has(featureId) && inEdges.some((e) => supported.has(e.hostId))) {
      continue;
    }
    hiddenProductIds.add(featureId);
    roots.delete(featureId);
  }

  // Drop host-feature relations whose host ended up hidden.
  for (const edge of edges) {
    if (hiddenProductIds.has(edge.hostId)) roots.delete(edge.relId);
  }
}
