/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractProjectUnits, resolveOwningIfcProjectId, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';

/**
 * The units each entity's numbers are in, for `diff` and `git-diff` (#14634).
 *
 * A file can hold several projects, each with its own units. An entity is in
 * the units of the project that owns it. One without a known owner is in the
 * units of the file's first project, and so is one whose own project declares
 * no length unit (#15690). Each project is read once per call.
 *
 * `packages/mcp/src/tools/diff-project-units.ts` is the same function, for the
 * reason given in `diff-fingerprints.ts` there. Its test compares the two.
 */
/** The first `IfcProject` by file position (`byteOffset`), matching Rust core (#16096). */
function firstProjectId(store: IfcDataStore): number | undefined {
  // @raw-entity-enumeration-ok the first parsed IfcProject is the one whose units are the file's
  const ids = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (ids.length <= 1) return ids[0];
  // @raw-entity-enumeration-ok immutable source byteOffset of a parsed IfcProject; file position is not a live-session mutation
  let best = ids[0], bestOff = store.entityIndex.byId.get(best)?.byteOffset ?? Infinity;
  for (let i = 1; i < ids.length; i++) {
    // @raw-entity-enumeration-ok immutable source byteOffset while choosing the earliest IfcProject in the file
    const off = store.entityIndex.byId.get(ids[i])?.byteOffset ?? Infinity;
    if (off < bestOff) { bestOff = off; best = ids[i]; }
  }
  return best;
}

export function projectUnitsByEntity(store: IfcDataStore): (expressId: number) => ProjectUnits {
  const file = extractProjectUnits(store.source, store.entityIndex);
  const first = firstProjectId(store);
  const byProject = new Map<number, ProjectUnits>();
  return (expressId) => {
    // Answers without a walk for a file with one project.
    const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, expressId);
    if (owner === undefined || owner === first) return file;
    let units = byProject.get(owner);
    if (!units) {
      units = extractProjectUnits(store.source, store.entityIndex, owner).withFileUnits(file);
      byProject.set(owner, units);
    }
    return units;
  };
}
