/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Uuid → NodeLocation` lookups over a `NodeIndex`, plus the invariant
 * check behind "every node in `doc.ids` has exactly one Uuid" (§2 inv. 3).
 *
 * The lookup map is derived lazily and cached per `NodeIndex` object. The
 * reducer never mutates a `NodeIndex` (structural sharing), so the cache
 * can never go stale.
 */

import type { IDSFacet } from '@ifc-lite/ids';
import type { Uuid } from '../uuid.js';
import { presentFields, type FacetFieldName } from './fields.js';
import type { FacetNodes, NodeIndex, NodeLocation, Section, SpecNodes, StudioDocument } from './types.js';

interface FullLookup {
  map: Map<Uuid, NodeLocation>;
  hasDuplicates: boolean;
}

interface SpecDelta {
  /** Base `NodeIndex` that owns a full lookup without duplicates. */
  base: NodeIndex;
  baseMap: Map<Uuid, NodeLocation>;
  specIndex: number;
  oldSpec: SpecNodes;
  newSpec: SpecNodes;
  /** Lazily built lookup for `newSpec` only. */
  added: Map<Uuid, NodeLocation> | undefined;
}

const LOOKUP_CACHE = new WeakMap<NodeIndex, FullLookup>();
const DELTA_CACHE = new WeakMap<NodeIndex, SpecDelta>();

function addSpecToMap(map: Map<Uuid, NodeLocation>, spec: SpecNodes, specIndex: number): number {
  let writes = 0;
  map.set(spec.id, { kind: 'spec', specIndex, specId: spec.id });
  writes++;
  const addSection = (section: Section, facets: readonly FacetNodes[]): void => {
    const kind = section === 'applicability' ? 'applicabilityFacet' : 'requirement';
    for (let facetIndex = 0; facetIndex < facets.length; facetIndex++) {
      const facet = facets[facetIndex];
      map.set(facet.id, { kind, specIndex, specId: spec.id, section, facetIndex });
      writes++;
      for (const [field, cid] of Object.entries(facet.constraints)) {
        if (!cid) continue;
        map.set(cid, {
          kind: 'constraint',
          specIndex,
          specId: spec.id,
          section,
          facetIndex,
          facetId: facet.id,
          field: field as FacetFieldName,
        });
        writes++;
      }
    }
  };
  addSection('applicability', spec.applicability);
  addSection('requirements', spec.requirements);
  return writes;
}

function buildLookup(nodes: NodeIndex): FullLookup {
  const map = new Map<Uuid, NodeLocation>();
  map.set(nodes.document, { kind: 'document' });
  let writes = 1;
  for (let specIndex = 0; specIndex < nodes.specs.length; specIndex++) {
    writes += addSpecToMap(map, nodes.specs[specIndex], specIndex);
  }
  return { map, hasDuplicates: writes !== map.size };
}

function fullLookup(nodes: NodeIndex): FullLookup {
  let full = LOOKUP_CACHE.get(nodes);
  if (!full) {
    full = buildLookup(nodes);
    LOOKUP_CACHE.set(nodes, full);
    DELTA_CACHE.delete(nodes);
  }
  return full;
}

/**
 * Internal structural-sharing helper for single-spec updates (`reducer/edit.ts`).
 * Shares `prev` when `nextSpec` is identical, and otherwise records a 1-spec
 * delta against an already-indexed base so `locateNode` avoids an O(N) rebuild.
 */
export function replaceSpecNodes(prev: NodeIndex, specIndex: number, nextSpec: SpecNodes): NodeIndex {
  if (prev.specs[specIndex] === nextSpec) return prev;
  const specs = prev.specs.slice();
  specs[specIndex] = nextSpec;
  const next: NodeIndex = { ...prev, specs };
  if (specIndex < 0 || specIndex >= prev.specs.length) return next;
  const prevDelta = DELTA_CACHE.get(prev);
  if (prevDelta) {
    if (
      prevDelta.specIndex === specIndex &&
      prev.document === prevDelta.base.document &&
      prev.specs.length === prevDelta.base.specs.length &&
      prev.specs[specIndex] === prevDelta.newSpec &&
      prevDelta.base.specs[specIndex] === prevDelta.oldSpec
    ) {
      DELTA_CACHE.set(next, {
        base: prevDelta.base,
        baseMap: prevDelta.baseMap,
        specIndex,
        oldSpec: prevDelta.oldSpec,
        newSpec: nextSpec,
        added: undefined,
      });
    }
    return next;
  }
  const prevFull = LOOKUP_CACHE.get(prev);
  if (prevFull && !prevFull.hasDuplicates) {
    DELTA_CACHE.set(next, {
      base: prev,
      baseMap: prevFull.map,
      specIndex,
      oldSpec: prev.specs[specIndex],
      newSpec: nextSpec,
      added: undefined,
    });
  }
  return next;
}

function lookupDelta(nodes: NodeIndex, delta: SpecDelta, id: Uuid): NodeLocation | undefined {
  if (delta.newSpec === delta.oldSpec) return delta.baseMap.get(id);
  let added = delta.added;
  if (!added) {
    added = new Map();
    addSpecToMap(added, delta.newSpec, delta.specIndex);
    delta.added = added;
  }
  const hit = added.get(id);
  if (hit) {
    const baseLoc = delta.baseMap.get(id);
    if (baseLoc && baseLoc.kind !== 'document' && baseLoc.specIndex > delta.specIndex) {
      return baseLoc;
    }
    return hit;
  }
  const baseLoc = delta.baseMap.get(id);
  if (!baseLoc) return undefined;
  if (baseLoc.kind !== 'document' && baseLoc.specIndex === delta.specIndex) return undefined;
  return baseLoc;
}

/** Where node `id` currently lives, or `undefined` for an unknown id. */
export function locateNode(doc: StudioDocument, id: Uuid): NodeLocation | undefined {
  const nodes = doc.nodes;
  const full = LOOKUP_CACHE.get(nodes);
  if (full) return full.map.get(id);
  const delta = DELTA_CACHE.get(nodes);
  if (
    delta &&
    nodes.document === delta.base.document &&
    nodes.specs.length === delta.base.specs.length &&
    nodes.specs[delta.specIndex] === delta.newSpec &&
    delta.base.specs[delta.specIndex] === delta.oldSpec
  ) {
    return lookupDelta(nodes, delta, id);
  }
  return fullLookup(nodes).map.get(id);
}

/** Every node id of the document, in document order. */
export function allNodeIds(doc: StudioDocument): Uuid[] {
  return [...fullLookup(doc.nodes).map.keys()];
}

export interface FacetLocation {
  specIndex: number;
  specId: Uuid;
  section: Section;
  facetIndex: number;
}

export function locateFacet(doc: StudioDocument, facetId: Uuid): FacetLocation | undefined {
  const loc = locateNode(doc, facetId);
  if (!loc || (loc.kind !== 'applicabilityFacet' && loc.kind !== 'requirement')) return undefined;
  return { specIndex: loc.specIndex, specId: loc.specId, section: loc.section, facetIndex: loc.facetIndex };
}

export function locateSpec(doc: StudioDocument, specId: Uuid): number | undefined {
  const loc = locateNode(doc, specId);
  return loc?.kind === 'spec' ? loc.specIndex : undefined;
}

/** The IDS facet a `FacetLocation` points at. */
export function facetAt(doc: StudioDocument, loc: FacetLocation): IDSFacet {
  const spec = doc.ids.specifications[loc.specIndex];
  return loc.section === 'applicability'
    ? spec.applicability.facets[loc.facetIndex]
    : spec.requirements[loc.facetIndex].facet;
}

export function facetNodesAt(doc: StudioDocument, loc: FacetLocation): FacetNodes {
  const spec = doc.nodes.specs[loc.specIndex];
  return loc.section === 'applicability' ? spec.applicability[loc.facetIndex] : spec.requirements[loc.facetIndex];
}

/**
 * Check that `nodes` mirrors `ids` exactly and that every id is unique.
 * Returns human-readable problems; an empty list means the invariants hold.
 */
export function verifyNodeIndex(doc: StudioDocument): string[] {
  const problems: string[] = [];
  const seen = new Set<Uuid>();
  const claim = (id: Uuid, what: string): void => {
    if (seen.has(id)) problems.push(`duplicate node id ${id} (${what})`);
    seen.add(id);
  };
  claim(doc.nodes.document, 'document');
  const specs = doc.ids.specifications;
  if (specs.length !== doc.nodes.specs.length) {
    problems.push(`spec count ${specs.length} != node count ${doc.nodes.specs.length}`);
    return problems;
  }
  specs.forEach((spec, i) => {
    const sn = doc.nodes.specs[i];
    claim(sn.id, `spec ${i}`);
    if (spec.id !== sn.id) problems.push(`spec ${i}: ids.id ${spec.id} != node ${sn.id}`);
    const check = (facets: readonly IDSFacet[], nodes: readonly FacetNodes[], label: string): void => {
      if (facets.length !== nodes.length) {
        problems.push(`spec ${i} ${label}: ${facets.length} facets != ${nodes.length} nodes`);
        return;
      }
      facets.forEach((facet, j) => {
        const fn = nodes[j];
        claim(fn.id, `spec ${i} ${label} ${j}`);
        const present = presentFields(facet);
        const indexed = Object.keys(fn.constraints).filter((k) => fn.constraints[k as FacetFieldName]);
        if (present.length !== indexed.length || present.some((f) => !fn.constraints[f])) {
          problems.push(`spec ${i} ${label} ${j}: constraint ids [${indexed}] != fields [${present}]`);
        }
        for (const f of present) {
          const cid = fn.constraints[f];
          if (cid) claim(cid, `spec ${i} ${label} ${j} ${f}`);
        }
      });
    };
    check(spec.applicability.facets, sn.applicability, 'applicability');
    check(spec.requirements.map((r) => r.facet), sn.requirements, 'requirements');
    spec.requirements.forEach((req, j) => {
      const fn = sn.requirements[j];
      if (fn && req.id !== fn.id) problems.push(`spec ${i} requirement ${j}: ids.id ${req.id} != node ${fn.id}`);
    });
  });
  return problems;
}
