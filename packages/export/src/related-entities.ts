/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `collectRelatedEntities` (#2934, "anonymized isolated export"): given a
 * caller-picked seed selection, walks `store.relationships`
 * (`RelationshipGraph`, `@ifc-lite/data`) outward by relationship kind to
 * find the context a bug reproduction needs — host walls, openings/fillers,
 * projections, surface features, aggregate parents/children, type objects,
 * materials, the spatial containment chain up to `IfcProject`, and (bounded)
 * structurally-connected neighbours — without pulling in the rest of the model.
 *
 * The result feeds `StepExportOptions.subsetEntityIds` (`step-export-types.ts`)
 * via `RelatedEntities.all`; `subset-roots.ts`'s `getSubsetEntityIds` then
 * decides which of those ids may seed the export closure and which
 * `IfcRoot`/identifying-type ids elsewhere in the model must be excluded.
 *
 * Iterative BFS with a single shared work budget and a global visited set —
 * per AGENTS.md "Bounding walks over file-supplied references", membership
 * in `all` is a pure function of "was this id reached", so a global/
 * memoising visited set is correct (not path-scoped): the same id reached
 * two different ways is still one entity, not two pieces of accumulated
 * output. The budget bounds legitimate acyclic fan-out (a long
 * `IfcRelAggregates` chain, or a model with fan-out no depth cap would
 * catch); the visited set alone stops cycles (a self-referential
 * `IfcRelAggregates`) and revisits. Iterative, not recursive: there is no
 * call stack for a pathological chain to overflow.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { RelatedEntities, RelatedEntityGroup, RelatedEntityOptions } from './anonymize-types.js';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { HOST_FEATURE_RELATIONS } from './host-feature-relations.js';
import { isPropertySetDefinitionClass, readSourceTypeOwnedPsetIds } from './type-owned-psets.js';

/**
 * Total entity expansions (BFS node visits, across every phase of one
 * `collectRelatedEntities` call) before the walk gives up and reports
 * `truncated: true`. Generous for the handful-to-low-hundreds of entities a
 * real "reproduce this bug" selection touches, while still bounding a
 * pathological or adversarial chain (#2866-class input) to a fixed, finite
 * amount of work instead of walking an entire multi-million-entity file.
 */
const WORK_BUDGET = 5000;

/**
 * Spatial-structure types the unconditional "climb to `IfcProject`" step
 * (triggered by `IfcRelContainedInSpatialStructure`) is allowed to walk
 * `IfcRelAggregates`-inverse FROM. Mirrors `entity-type-sets.ts`'s
 * (module-private) `SPATIAL_STRUCTURE_TYPES` minus `IfcProject` (the climb's
 * destination, not a step of it) and `IfcSpace` (a container's CONTENTS, not
 * an ancestor to climb through) — kept local rather than imported because
 * gating a `IfcRelAggregates`-inverse walk to "spatial types only" is a
 * concern specific to this climb, not a general product/spatial
 * classification the rest of the package would also need.
 */
const SPATIAL_ANCESTOR_TYPES = new Set([
  'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY',
  'IFCFACILITY', 'IFCFACILITYPART', 'IFCFACILITYPARTCOMMON',
  'IFCBRIDGE', 'IFCBRIDGEPART',
  'IFCMARINEFACILITY', 'IFCMARINEPART',
  'IFCRAILWAY', 'IFCRAILWAYPART',
  'IFCROAD', 'IFCROADPART',
]);

function withDefaults(options: RelatedEntityOptions): Required<RelatedEntityOptions> {
  return {
    IfcRelVoidsElement: options.IfcRelVoidsElement ?? true,
    IfcRelProjectsElement: options.IfcRelProjectsElement ?? true,
    IfcRelAdheresToElement: options.IfcRelAdheresToElement ?? true,
    IfcRelFillsElement: options.IfcRelFillsElement ?? true,
    IfcRelAggregates: options.IfcRelAggregates ?? 'both',
    IfcRelNests: options.IfcRelNests ?? 'down',
    IfcRelDefinesByType: options.IfcRelDefinesByType ?? true,
    IfcRelAssociatesMaterial: options.IfcRelAssociatesMaterial ?? true,
    IfcRelContainedInSpatialStructure: options.IfcRelContainedInSpatialStructure ?? true,
    includeSpatialAggregates: options.includeSpatialAggregates ?? true,
    IfcRelDefinesByProperties: options.IfcRelDefinesByProperties ?? false,
    IfcRelConnectsPathElementsDepth: options.IfcRelConnectsPathElementsDepth ?? 0,
  };
}

/** One (relationship, role) walk rule: which typed graph edges to follow
 *  from a frontier id, how to report them, and whether the target end is
 *  itself an object to expand further (or, for materials, just a rel id to
 *  keep — see the `includeTargets: false` case at its call site). */
interface EdgeRule {
  relType: RelationshipType;
  direction: 'forward' | 'inverse';
  relationship: string;
  role: string;
  /** `RelationshipType.Aggregates` covers both `IfcRelAggregates` and
   *  `IfcRelNests` edges (the parser folds them into one graph edge kind);
   *  set to split by the REL ENTITY's own type name so the two EXPRESS
   *  relationships stay independently toggleable. */
  relEntityTypeFilter?: string;
  includeTargets: boolean;
  typeGate?: (id: number) => boolean;
}

interface MutableGroup {
  relationship: string;
  role: string;
  expressIds: Set<number>;
  relationshipIds: Set<number>;
}

/**
 * Expand a caller-picked seed selection into the related entities a bug
 * reproduction needs, per `options` (unset fields default to the value
 * documented on `RelatedEntityOptions`). See the module doc for the
 * termination guarantees.
 */
export function collectRelatedEntities(
  store: IfcDataStore,
  seeds: Iterable<number>,
  options: RelatedEntityOptions = {},
): RelatedEntities {
  const opts = withDefaults(options);
  const seedArr = Array.from(new Set(seeds));
  const all = new Set<number>(seedArr);
  const expanded = new Set<number>();
  const groups = new Map<string, MutableGroup>();
  let budget = WORK_BUDGET;
  let truncated = false;

  const groupFor = (relationship: string, role: string): MutableGroup => {
    const key = `${relationship}|${role}`;
    let group = groups.get(key);
    if (!group) {
      group = { relationship, role, expressIds: new Set(), relationshipIds: new Set() };
      groups.set(key, group);
    }
    return group;
  };

  // Nothing in EXPRESS forbids two `IfcRel*` instances from naming the same
  // triple (#3760); `RelationshipGraphBuilder.addEdge` collapses the repeat
  // to one edge and keeps the extra express ids on `shadowedRelationshipIds`
  // rather than dropping them. Each one is still a real STEP record in the
  // source file — closing over only `edge.relationshipId` would silently
  // drop the shadowed `IfcRel*` entity from the anonymized subset even
  // though nothing else in this walk ever reaches it (#3782 review).
  const addRelIds = (group: MutableGroup, edge: { relationshipId: number; shadowedRelationshipIds?: number[] }): void => {
    group.relationshipIds.add(edge.relationshipId);
    all.add(edge.relationshipId);
    if (edge.shadowedRelationshipIds) {
      for (const id of edge.shadowedRelationshipIds) {
        group.relationshipIds.add(id);
        all.add(id);
      }
    }
  };

  // This collector is used by the source-byte anonymized export. That export
  // constructs its own fresh edit view and emits a subset of the original
  // records; it deliberately does not carry a live session's relationships.
  // Keep project discovery in that same source domain so its preview and
  // exported STEP file agree, including when a viewer overlay exists.
  // IfcProject is always in the result regardless of every other toggle — a
  // STEP file with no project is not a valid reproduction of anything.
  // @raw-entity-enumeration-ok source-only anonymized export discovers the project from parsed records
  for (const id of store.entityIndex.byType.get('IFCPROJECT') ?? []) all.add(id);

  const pending: number[] = [];
  const enqueue = (id: number): void => {
    if (!all.has(id)) {
      all.add(id);
      pending.push(id);
    }
  };

  const consumeBudget = (): boolean => {
    if (budget <= 0) {
      truncated = true;
      return false;
    }
    budget--;
    return true;
  };

  const rules: EdgeRule[] = [];
  for (const { name, edge, role } of HOST_FEATURE_RELATIONS) {
    if (!opts[name]) continue;
    rules.push({ relType: edge, direction: 'forward', relationship: name, role, includeTargets: true });
    rules.push({ relType: edge, direction: 'inverse', relationship: name, role: 'host', includeTargets: true });
  }
  if (opts.IfcRelFillsElement) {
    rules.push({ relType: RelationshipType.FillsElement, direction: 'forward', relationship: 'IfcRelFillsElement', role: 'filler', includeTargets: true });
    rules.push({ relType: RelationshipType.FillsElement, direction: 'inverse', relationship: 'IfcRelFillsElement', role: 'opening', includeTargets: true });
  }
  if (opts.IfcRelAggregates === 'down' || opts.IfcRelAggregates === 'both') {
    rules.push({ relType: RelationshipType.Aggregates, direction: 'forward', relationship: 'IfcRelAggregates', role: 'child', relEntityTypeFilter: 'IFCRELAGGREGATES', includeTargets: true });
  }
  if (opts.IfcRelAggregates === 'up' || opts.IfcRelAggregates === 'both') {
    rules.push({ relType: RelationshipType.Aggregates, direction: 'inverse', relationship: 'IfcRelAggregates', role: 'parent', relEntityTypeFilter: 'IFCRELAGGREGATES', includeTargets: true });
  }
  if (opts.IfcRelNests === 'down' || opts.IfcRelNests === 'both') {
    rules.push({ relType: RelationshipType.Aggregates, direction: 'forward', relationship: 'IfcRelNests', role: 'child', relEntityTypeFilter: 'IFCRELNESTS', includeTargets: true });
  }
  if (opts.IfcRelNests === 'up' || opts.IfcRelNests === 'both') {
    rules.push({ relType: RelationshipType.Aggregates, direction: 'inverse', relationship: 'IfcRelNests', role: 'parent', relEntityTypeFilter: 'IFCRELNESTS', includeTargets: true });
  }
  if (opts.IfcRelDefinesByType) {
    rules.push({ relType: RelationshipType.DefinesByType, direction: 'inverse', relationship: 'IfcRelDefinesByType', role: 'type', includeTargets: true });
  }
  if (opts.IfcRelDefinesByProperties) {
    rules.push({ relType: RelationshipType.DefinesByProperties, direction: 'inverse', relationship: 'IfcRelDefinesByProperties', role: 'propertySet', includeTargets: true });
  }
  if (opts.IfcRelAssociatesMaterial) {
    // Target NOT included: `IfcMaterial*` is not an `IfcRoot` descendant, so
    // `subset-roots.ts` never excludes it — once the rel entity id below is
    // in `all` (a root of the subset export), `collectReferencedEntityIds`'s
    // forward closure reaches the material through the rel's own
    // `RelatingMaterial` reference. Listing it here too would just be a
    // second, redundant path to the same id.
    rules.push({ relType: RelationshipType.AssociatesMaterial, direction: 'inverse', relationship: 'IfcRelAssociatesMaterial', role: 'material', includeTargets: false });
  }
  if (opts.IfcRelContainedInSpatialStructure) {
    rules.push({ relType: RelationshipType.ContainsElements, direction: 'inverse', relationship: 'IfcRelContainedInSpatialStructure', role: 'container', includeTargets: true });
    // Spatial ancestor climb (storey -> building -> site -> project): typed
    // separately from the general `IfcRelAggregates` parent/child toggle
    // above (same graph edge kind, different role) and gated to spatial
    // types only, so it climbs the containment chain without also chasing
    // an unrelated `IfcRelAggregates` parent of every non-spatial entity
    // this walk happens to reach.
    if (opts.includeSpatialAggregates) rules.push({
      relType: RelationshipType.Aggregates,
      direction: 'inverse',
      relationship: 'IfcRelAggregates',
      role: 'spatial ancestor',
      relEntityTypeFilter: 'IFCRELAGGREGATES',
      includeTargets: true,
      typeGate: (id) => SPATIAL_ANCESTOR_TYPES.has(store.entities.getTypeName(id).toUpperCase()),
    });
  }

  const seedSet = new Set(seedArr);
  const sourceIndex = opts.IfcRelDefinesByProperties ? getCompleteEntityIndex(store) : null;
  const isSpatial = (id: number): boolean =>
    SPATIAL_ANCESTOR_TYPES.has(store.entities.getTypeName(id).toUpperCase());

  const applyRules = (id: number): void => {
    for (const rule of rules) {
      if (rule.typeGate && !rule.typeGate(id)) continue;
      // A spatial container reached by the ancestor climb (the seed's storey,
      // its building, the site) is context, not a seed: descending its
      // decomposition would pull in EVERY sibling storey of the building and
      // every building on the site — the whole model's skeleton, with all
      // its storey names. Only a spatial element the caller seeded directly
      // expands downward.
      if (rule.role === 'child' && !seedSet.has(id) && isSpatial(id)) continue;
      const edges = rule.direction === 'forward'
        ? store.relationships.forward.getEdges(id, rule.relType)
        : store.relationships.inverse.getEdges(id, rule.relType);
      for (const edge of edges) {
        if (rule.relEntityTypeFilter
          && store.entities.getTypeName(edge.relationshipId).toUpperCase() !== rule.relEntityTypeFilter) {
          continue;
        }
        const group = groupFor(rule.relationship, rule.role);
        addRelIds(group, edge);
        if (rule.includeTargets) {
          group.expressIds.add(edge.target);
          enqueue(edge.target);
        }
      }
    }

    // Type objects own property definitions directly via `HasPropertySets`
    // (slot 5) rather than `IfcRelDefinesByProperties`. When property retention
    // is enabled, expand those source-domain `IfcPropertySetDefinition` targets
    // into `{ relationship: 'IfcRelDefinesByProperties', role: 'propertySet' }`
    // (with empty `relationshipIds` when no `IfcRel*` entity contributed) so
    // callers keyed on `'IfcRelDefinesByProperties'` count and list them
    // uniformly.
    //
    // Budget & leaf semantics: each inspected `HasPropertySets` entry consumes
    // 1 unit of `WORK_BUDGET` (stopping and reporting `truncated = true` when
    // exhausted), and valid targets are added directly to `all` without being
    // enqueued onto `pending` because `IfcPropertySetDefinition` is a leaf in
    // this walk — avoiding a redundant second budget pop per definition.
    //
    // Preview asymmetry note: targets are classified via `getCompleteEntityIndex`
    // (source STEP index), whereas `store.entities.getTypeName(id)` omits
    // property definitions on columnar-parsed models and returns `'Unknown'`.
    if (sourceIndex) {
      const psetIds = readSourceTypeOwnedPsetIds(store, sourceIndex, id);
      if (psetIds) {
        for (const psetId of psetIds) {
          if (!consumeBudget()) return;
          const targetType = sourceIndex.get(psetId)?.type.toUpperCase();
          if (!isPropertySetDefinitionClass(targetType)) continue;
          const group = groupFor('IfcRelDefinesByProperties', 'propertySet');
          group.expressIds.add(psetId);
          all.add(psetId);
        }
      }
    }
  };

  // Connected-path BFS, seeded from the caller's ORIGINAL selection only, to
  // a fixed hop count both directions — bounded by depth rather than walked
  // to a fixpoint like every other group, because `IfcRelConnectsPathElements`
  // can span a whole building's structural network and "the wall's context"
  // does not mean "the entire frame". Anything it finds still feeds the main
  // walk below (a connected wall's own openings/storey/etc. are still
  // wanted), via the same `enqueue`.
  if (opts.IfcRelConnectsPathElementsDepth > 0) {
    let frontier = seedArr.slice();
    const seen = new Set(seedArr);
    outer: for (let hop = 0; hop < opts.IfcRelConnectsPathElementsDepth; hop++) {
      const next: number[] = [];
      for (const id of frontier) {
        if (!consumeBudget()) break outer;
        for (const direction of ['forward', 'inverse'] as const) {
          const edges = direction === 'forward'
            ? store.relationships.forward.getEdges(id, RelationshipType.ConnectsPathElements)
            : store.relationships.inverse.getEdges(id, RelationshipType.ConnectsPathElements);
          for (const edge of edges) {
            const group = groupFor('IfcRelConnectsPathElements', 'connected');
            addRelIds(group, edge);
            group.expressIds.add(edge.target);
            enqueue(edge.target);
            if (!seen.has(edge.target)) {
              seen.add(edge.target);
              next.push(edge.target);
            }
          }
        }
      }
      frontier = next;
    }
  }

  // Main fixpoint BFS: every other enabled relationship kind, walked until
  // nothing new is found or the shared budget runs out.
  let frontier = seedArr.concat(pending.splice(0, pending.length));
  while (frontier.length > 0 && !truncated) {
    for (const id of frontier) {
      if (expanded.has(id)) continue;
      if (!consumeBudget()) break;
      expanded.add(id);
      applyRules(id);
      if (truncated) break;
    }
    frontier = pending.splice(0, pending.length);
  }

  const finalizedGroups: RelatedEntityGroup[] = [];
  for (const group of groups.values()) {
    finalizedGroups.push({
      relationship: group.relationship,
      role: group.role,
      expressIds: [...group.expressIds].sort((a, b) => a - b),
      relationshipIds: [...group.relationshipIds].sort((a, b) => a - b),
    });
  }

  return { seeds: seedArr, groups: finalizedGroups, all, truncated };
}
