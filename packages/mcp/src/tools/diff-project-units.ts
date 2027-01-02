/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractProjectUnits, resolveOwningIfcProjectId, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';

/**
 * The units each entity's numbers are in, for `model_diff` (#14634). The same
 * as `packages/cli/src/commands/diff-project-units.ts`, see the module note in
 * `diff-fingerprints.ts`.
 *
 * An entity is in the units of the project that owns it. One without a known
 * owner, such as one created in this session, is in the units of the file's
 * first project, and so is one whose project declares no length unit (#15690).
 */
export function projectUnitsByEntity(store: IfcDataStore): (expressId: number) => ProjectUnits {
  const file = extractProjectUnits(store.source, store.entityIndex);
  const byProject = new Map<number, ProjectUnits>();
  return (expressId) => {
    // Answers without a walk for a file with one project.
    const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, expressId);
    // @raw-entity-enumeration-ok the first parsed IfcProject is the one whose units are the file's
    if (owner === undefined || owner === store.entityIndex.byType.get('IFCPROJECT')?.[0]) return file;
    let units = byProject.get(owner);
    if (!units) {
      units = extractProjectUnits(store.source, store.entityIndex, owner).withFileUnits(file);
      byProject.set(owner, units);
    }
    return units;
  };
}
