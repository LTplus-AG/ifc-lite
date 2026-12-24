/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refuses to edit the geometry of an element whose project is in other units
 * than the file's first one (#14634).
 *
 * Every edit converts metres with one scale per file, the first project's
 * (`getModelLengthUnitScale`). In a project in other units that would write a
 * wall a thousand times too long, so such an edit is refused with a reason
 * until the conversion knows the element's own units.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';
import { projectsInOtherUnits } from '../project-units-in-file.js';
import { effectiveStoreyId } from './effective-storey.js';

/** What an element without a place of its own hangs on, in the engine's order (`per_project.rs`). */
const HOSTS = [
  RelationshipType.VoidsElement, RelationshipType.ProjectsElement, RelationshipType.CoversBldgElements,
  RelationshipType.CoversSpaces, RelationshipType.AdheresToElement, RelationshipType.FillsElement,
];

/** The project whose units `id` is drawn in: where it stands, else its host's. */
function owningProject(store: IfcDataStore, id: number): number | undefined {
  const visited = new Set<number>();
  let current: number | undefined = id;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    const project = resolveOwningIfcProjectId(store.entityIndex, store.relationships, current);
    if (project !== undefined) return project;
    const from: number = current;
    current = HOSTS.flatMap((relation) => store.relationships.getRelated(from, relation, 'inverse'))[0];
  }
  return undefined;
}

/** Why the geometry of one of `ids` (elements or storeys) cannot be edited, or null. Null at once for a file in one set of units. */
export function otherUnitsRefusal(store: IfcDataStore, view: MutablePropertyView | null | undefined, ids: Iterable<number>): string | null {
  const others = projectsInOtherUnits(store);
  if (others.size === 0) return null;
  for (const id of ids) {
    // As the file has it, and where this session put it: an element created or moved here has the storey's project.
    const projects = [owningProject(store, id)];
    const storey = effectiveStoreyId(store, view, id);
    if (storey !== undefined) projects.push(owningProject(store, storey));
    if (projects.some((project) => project !== undefined && others.has(project))) {
      return `#${id} belongs to a project in other units than the file's first project, so its geometry cannot be edited`;
    }
  }
  return null;
}

/** Throws {@link otherUnitsRefusal}. */
export function assertFirstProjectUnits(store: IfcDataStore, view: MutablePropertyView | null | undefined, ids: Iterable<number>): void {
  const refusal = otherUnitsRefusal(store, view, ids);
  if (refusal) throw new Error(refusal);
}
