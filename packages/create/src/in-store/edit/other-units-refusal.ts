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

/**
 * The projects `id` may be drawn in the units of: up the strongest links of
 * each object, as the engine walks. Among equal ones, such as the wall and the
 * room of one covering, the engine takes the first in the file. The graph no
 * longer knows that order, so all of them count.
 */
function owningProjects(store: IfcDataStore, id: number): number[] {
  // @raw-entity-enumeration-ok the file's own IfcProjects decide which units the engine drew it in
  const projects = new Set(store.entityIndex.byType.get('IFCPROJECT'));
  // A set visits what is added while it is walked, and each id once.
  const reached = new Set([id]);
  for (const current of reached) {
    if (projects.has(current)) continue;
    for (const equals of OWNERSHIP_LINKS) {
      const owners = equals.flatMap(([type, direction]) => store.relationships.getRelated(current, type, direction));
      for (const owner of owners) reached.add(owner);
      if (owners.length > 0) break;
    }
  }
  return [...reached].filter((owner) => projects.has(owner));
}

/** The first of `ids` (elements or storeys) whose geometry cannot be edited, or null. Null at once for a file in one set of units. */
export function idInOtherUnits(store: IfcDataStore, view: MutablePropertyView | null | undefined, ids: Iterable<number>): number | null {
  const others = projectsInOtherUnits(store);
  if (others.size === 0) return null;
  for (const id of ids) {
    // As the file has it, and where this session put it: an element created or moved here has the storey's project.
    const projects = owningProjects(store, id);
    const storey = effectiveStoreyId(store, view, id);
    if (storey !== undefined) projects.push(...owningProjects(store, storey));
    if (projects.some((project) => others.has(project))) return id;
  }
  return null;
}

/** Why the geometry of one of `ids` cannot be edited, or null. */
export function otherUnitsRefusal(store: IfcDataStore, view: MutablePropertyView | null | undefined, ids: Iterable<number>): string | null {
  const id = idInOtherUnits(store, view, ids);
  return id === null ? null
    : `#${id} belongs to a project in other units than the file's first project, so its geometry cannot be edited`;
}

/** Throws {@link otherUnitsRefusal}. */
export function assertFirstProjectUnits(store: IfcDataStore, view: MutablePropertyView | null | undefined, ids: Iterable<number>): void {
  const refusal = otherUnitsRefusal(store, view, ids);
  if (refusal) throw new Error(refusal);
}
