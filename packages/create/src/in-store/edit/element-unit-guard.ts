/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one answer to "may the lengths of this element be written?" in a file
 * with more than one IfcProject (#14634).
 *
 * Every geometry and placement edit converts between metres and the file's
 * lengths with the unit of the FIRST project (`getModelLengthUnitScale`). An
 * element of a later project with another length unit would be read and written
 * wrong by the ratio of the two: a move by 1 m becomes one by 1 mm. Until the
 * edits convert per project, such an element is refused, and nothing is written.
 *
 * The readers the edits start from (`resolvePlacementChain`, the wall reader)
 * read such an element as "not editable"; the entry points say why.
 */

import {
  declaredProjectUnits, extractProjectUnits, REL_TYPE_MAP, resolveOwningIfcProjectId, type IfcDataStore,
} from '@ifc-lite/parser';
import { edgeSurvives } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { safeLengthUnitScale } from '../length-unit-scale.js';
import { ProjectUnitRefusalError } from '../project-measure-scales.js';
import { effectiveSpatialContext } from './effective-storey.js';
import { getModelLengthUnitScale } from './length-unit-scale.js';

type View = MutablePropertyView | null | undefined;
type RelatedLookup = NonNullable<Parameters<typeof resolveOwningIfcProjectId>[1]>;

/** Two factors to metres closer than this, relative to each other, are one unit. */
const SAME_UNIT = 1e-9;
const NONE: ReadonlySet<number> = new Set();
const refusedProjects = new WeakMap<IfcDataStore, ReadonlySet<number>>();
const graphs = new WeakMap<MutablePropertyView, { store: IfcDataStore; revision: number; graph: RelatedLookup }>();

/** The later projects of the file whose length unit is not the first one's, or cannot be read. */
function projectsInAnotherUnit(store: IfcDataStore): ReadonlySet<number> {
  // @raw-entity-enumeration-ok the unit assignments belong to the projects of the parsed file; a session creates no project
  const projects = store.entityIndex?.byType?.get('IFCPROJECT') ?? [];
  if (projects.length <= 1) return NONE;
  const known = refusedProjects.get(store);
  if (known) return known;
  const refused = new Set(projects.slice(1).filter((id) => !hasFirstUnit(store, id)));
  refusedProjects.set(store, refused);
  return refused;
}

function hasFirstUnit(store: IfcDataStore, projectId: number): boolean {
  // A model without records of its own, such as an IFCX file or a shared one, states one unit for all of it.
  if (store.sourceKind === 'tabular' || declaredProjectUnits(store.entityIndex)) return true;
  if (!store.source?.length) return false;
  const units = extractProjectUnits(store.source, store.entityIndex, projectId);
  if (units.isUnreadable('LENGTHUNIT')) return false;
  // A project that declares no length unit has the first one's, as in `resolveEntityLengthUnitScale`.
  if (units.resolvedForUnitType('LENGTHUNIT') === undefined) return true;
  const own = safeLengthUnitScale(store.source, store.entityIndex, 'elementUnitRefusal', projectId);
  return own !== null && Math.abs(own / getModelLengthUnitScale(store) - 1) <= SAME_UNIT;
}

/** The parsed relationships with the session's edits on top, built once per state of the session. */
function currentGraph(store: IfcDataStore, view: View): RelatedLookup {
  if (!view?.hasPendingChanges()) return store.relationships;
  const revision = view.getMutationRevision();
  const cached = graphs.get(view);
  if (cached?.store === store && cached.revision === revision) return cached.graph;
  const context = effectiveSpatialContext(store, view);
  if (!context) return store.relationships;
  const { relationships, isDeleted } = context;
  const superseded = (id: number) => isDeleted(id) || relationships.supersededSourceIds.has(id);
  const edited = new Map<string, number[]>();
  const add = (key: string, target: number) => {
    const targets = edited.get(key);
    if (targets) targets.push(target); else edited.set(key, [target]);
  };
  for (const { relationshipType, relating, related } of relationships.relationships) {
    const type = REL_TYPE_MAP[relationshipType.toUpperCase()];
    if (type === undefined) continue;
    for (const parent of relating) for (const child of related) {
      add(`${parent}|${type}|forward`, child);
      add(`${child}|${type}|inverse`, parent);
    }
  }
  const graph: RelatedLookup = {
    getRelated: (id, type, direction) => store.relationships[direction].getEdges(id, type)
      .filter((edge) => edgeSurvives(edge, superseded))
      .map((edge) => edge.target)
      .concat(edited.get(`${id}|${type}|${direction}`) ?? [])
      .filter((target) => !isDeleted(target)),
  };
  graphs.set(view, { store, revision, graph });
  return graph;
}

/**
 * Why the geometry and placement of the elements cannot be edited, or null
 * when they can. Also answers for a storey or building something is to be
 * placed in. A file with one project, or with one length unit, costs a lookup.
 */
export function elementUnitRefusal(store: IfcDataStore, view: View, expressIds: number | Iterable<number>): string | null {
  const refused = projectsInAnotherUnit(store);
  if (refused.size === 0 || !store.relationships) return null;
  const graph = currentGraph(store, view);
  const ownerOf = (id: number) => resolveOwningIfcProjectId(store.entityIndex, graph, id);
  for (const id of typeof expressIds === 'number' ? [expressIds] : expressIds) {
    // A copy that has no place yet belongs where its source does.
    const owner = ownerOf(id) ?? ownerOf(view?.resolveBaseEntityId(id) ?? id);
    if (owner !== undefined && refused.has(owner)) {
      return `#${id} belongs to a project of this file whose length unit differs from the first project's or cannot be read. `
        + 'Its geometry and placement cannot be edited, because the lengths would be written in the wrong unit. Nothing was changed.';
    }
  }
  return null;
}

/** `elementUnitRefusal` for writers that refuse by throwing. */
export function assertElementUnit(store: IfcDataStore, view: View, expressIds: number | Iterable<number>): void {
  const refusal = elementUnitRefusal(store, view, expressIds);
  if (refusal) throw new ProjectUnitRefusalError(refusal);
}
