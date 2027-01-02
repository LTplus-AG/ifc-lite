/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The length unit an element is drawn in, in a file with more than one
 * IfcProject (#14634). Geometry meshes each project in its own unit, so a
 * reader that places something in the scene must scale it the same way.
 *
 * Ownership is read from the parsed relationships. Session edits cannot change
 * the answer, because an edit that would put an element into a project with
 * another length unit is refused.
 */

import { projectLengthUnitScale, resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';

type UnitSource = Partial<Pick<IfcDataStore, 'source' | 'entityIndex' | 'relationships'>>;

/** `projectLengthUnitScale` of the later projects asked for, per file. */
const projectScales = new WeakMap<object, Map<number, number | null | undefined>>();

function projectIds(store: UnitSource): readonly number[] {
  // @raw-entity-enumeration-ok the unit assignments belong to the projects of the parsed file; a session creates no project
  return store.entityIndex?.byType?.get('IFCPROJECT') ?? [];
}

/** Whether the file has a project beside the first one, whose units then hold for its contents only. */
export function hasSeveralProjects(store: UnitSource): boolean {
  return projectIds(store).length > 1;
}

/**
 * Metres per length unit of `expressId`. `fileScale` is the caller's scale of
 * the file, which is that of the first project: it holds for a file with one
 * project, for an element no later project owns, and for a project that
 * declares no length unit. `null` when the owning project's unit cannot be
 * read; such an element is not drawn either.
 */
export function elementLengthUnitScale(store: UnitSource, expressId: number, fileScale: number): number | null {
  const { source, entityIndex, relationships } = store;
  if (!hasSeveralProjects(store) || !source?.length || !entityIndex || !relationships) return fileScale;
  const owner = resolveOwningIfcProjectId(entityIndex, relationships, expressId);
  if (owner === undefined || owner === projectIds(store)[0]) return fileScale;
  let known = projectScales.get(entityIndex);
  if (!known) projectScales.set(entityIndex, known = new Map());
  if (!known.has(owner)) known.set(owner, projectLengthUnitScale({ source, entityIndex }, owner));
  const scale = known.get(owner);
  return scale === undefined ? fileScale : scale;
}
