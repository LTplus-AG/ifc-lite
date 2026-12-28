/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units one entity's numbers are written in (#14634). A file merged from
 * several models can keep one `IfcProject` per model, each with its own unit
 * assignment, and an element is written in the units of the project it belongs
 * to. A file with one project has one answer, found without reading any
 * relationship.
 */

import { edgeSurvives, RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractProjectUnits, ProjectUnits, REL_TYPE_MAP, resolveOwningIfcProjectId, type CurrentProjectUnitResult, type IfcDataStore,
} from '@ifc-lite/parser';
import { effectiveSpatialContext } from '@/lib/effective-storey';
import { currentProjectUnitContext } from './current-project-unit-context';

type View = MutablePropertyView | null | undefined;
type RelatedLookup = NonNullable<Parameters<typeof resolveOwningIfcProjectId>[1]>;

/** The units of a file and of each entity in it, as the session was when this was made. */
export interface EntityUnits<Units> {
  /** The first project's units: what a value without an entity is read in. */
  readonly file: Units;
  /** The units of the entity's own project; `file` itself when that project is the first, is not known, or declares none. A
   *  project without a length unit takes the file's unit for every kind it leaves out. */
  of(expressId: number): Units;
}

/** The parsed relationships with the session's edits on top. */
function currentRelationships(store: IfcDataStore, view: View): RelatedLookup {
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
    for (const parent of relating) {
      for (const child of related) {
        add(`${parent}|${type}|forward`, child);
        add(`${child}|${type}|inverse`, parent);
      }
    }
  }
  return {
    getRelated: (id, type, direction) => store.relationships[direction].getEdges(id, type)
      .filter((edge) => edgeSurvives(edge, superseded))
      .map((edge) => edge.target)
      .concat(edited.get(`${id}|${type}|${direction}`) ?? [])
      .filter((target) => !isDeleted(target)),
  };
}

/** The project whose units an entity needs, or undefined where the first project's answer for it. */
function owningProjectOf(store: IfcDataStore | null, view: View): (expressId: number) => number | undefined {
  // @raw-entity-enumeration-ok the unit assignments belong to the projects of the file; a session creates no project
  const parsed = store?.entityIndex?.byType?.get('IFCPROJECT') ?? [];
  if (!store?.relationships || parsed.length <= 1) return () => undefined;
  const projects = view ? parsed.filter((id) => !view.isDeleted(id)) : parsed;
  const index = { byId: new Map<number, never>(), byType: new Map([['IFCPROJECT', projects]]) };
  const owners = new Map<number, number | undefined>();
  let graph: RelatedLookup | undefined;
  const resolve = (expressId: number): number | undefined => {
    if (projects.length === 1) return projects[0];
    const lookup = graph ??= currentRelationships(store, view);
    const owner = resolveOwningIfcProjectId(index, lookup, expressId);
    const base = view?.resolveBaseEntityId(expressId) ?? expressId;
    // A copy that has no place yet is written in the units of what it was copied from.
    return owner === undefined && base !== expressId
      && !lookup.getRelated(expressId, RelationshipType.ContainsElements, 'inverse').length
      && !lookup.getRelated(expressId, RelationshipType.Aggregates, 'inverse').length
      ? resolveOwningIfcProjectId(index, lookup, base) : owner;
  };
  return (expressId) => {
    if (!owners.has(expressId)) {
      const owner = resolve(expressId);
      owners.set(expressId, owner === parsed[0] ? undefined : owner);
    }
    return owners.get(expressId);
  };
}

function unitsByOwner<Units extends object>(
  ownerOf: (expressId: number) => number | undefined,
  read: (projectId?: number) => Units,
  inFile: (own: Units, file: Units) => Units,
): EntityUnits<Units> {
  let first: Units | undefined;
  const file = () => (first ??= read());
  const byProject = new Map<number, Units>();
  return {
    get file() { return file(); },
    of: (expressId) => {
      const owner = ownerOf(expressId);
      if (owner === undefined) return file();
      let own = byProject.get(owner);
      if (!own) {
        byProject.set(owner, own = inFile(read(owner), file()));
      }
      return own;
    },
  };
}

/** The units the file itself declares, without unit edits of the session. No units where the store has no source. */
export function entityProjectUnits(store: IfcDataStore, view?: View): EntityUnits<ProjectUnits> {
  return unitsByOwner(
    owningProjectOf(store, view),
    (projectId) => store.source?.length && store.entityIndex
      ? extractProjectUnits(store.source, store.entityIndex, projectId) : ProjectUnits.empty(),
    (own, file) => own.withFileUnits(file),
  );
}

/** The current units with the session's edits, or why they are not available. */
export function entityUnitContexts(
  store: IfcDataStore | null,
  view: View,
  read: (store: IfcDataStore, view: MutablePropertyView | undefined, projectId?: number) => CurrentProjectUnitResult = currentProjectUnitContext,
): EntityUnits<CurrentProjectUnitResult> {
  return unitsByOwner(
    owningProjectOf(store, view),
    (projectId) => store ? read(store, view ?? undefined, projectId) : currentProjectUnitContext(null, view),
    (own, file) => {
      if (!own.value?.isOmitted('LENGTHUNIT')) return own;
      const value = file.value && own.value.withFileUnits(file.value);
      return value && value !== file.value ? { ...own, value } : file;
    },
  );
}
