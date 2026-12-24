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

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { OWNERSHIP_LINKS, type IfcDataStore } from '@ifc-lite/parser';
import { projectsInOtherUnits } from '../project-units-in-file.js';
import { effectiveStoreyId } from './effective-storey.js';

/** The project whose units `id` is drawn in: the engine's walk up the strongest link of each object. */
function owningProject(store: IfcDataStore, id: number): number | undefined {
  // @raw-entity-enumeration-ok the file's own IfcProjects decide which units the engine drew it in
  const projects = new Set(store.entityIndex.byType.get('IFCPROJECT'));
  const visited = new Set<number>();
  let current: number | undefined = id;
  while (current !== undefined && !visited.has(current)) {
    if (projects.has(current)) return current;
    visited.add(current);
    const from: number = current;
    current = undefined;
    for (const [type, direction] of OWNERSHIP_LINKS) {
      current ??= store.relationships.getRelated(from, type, direction)[0];
    }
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
