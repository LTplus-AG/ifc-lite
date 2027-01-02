/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { normalizeMapUnitName } from './map-unit-label.js';

export { normalizeMapUnitName } from './map-unit-label.js';
/** Whether the record is a length unit of that name, as {@link normalizeMapUnitName} spells it. */
export function isLengthUnitNamed({ type, attributes }: { type: string; attributes: readonly unknown[] }, name: string): boolean {
  // An empty label is not a unit name, and `normalizeMapUnitName('')` is `''`.
  // The comparison below folds an SI unit without a name to `''` too, so without
  // this an empty label binds to whichever unit has no name rather than to nothing (#3274).
  if (name === '') return false;
  const token = (value: unknown) => typeof value === 'string' ? value.replace(/\./g, '').toUpperCase() : '';
  if (token(attributes[1]) !== 'LENGTHUNIT') return false;
  const typeName = type.toUpperCase();
  // The prefix is part of the unit, so it is part of the comparison. The
  // old test asked only whether the preferred name was `METRE` and the
  // file's unit was a metre of any prefix, which both missed a reusable
  // `.MILLI.` unit and would have matched one for a plain-metre request
  // had the prefix been read (#3274).
  if (typeName === 'IFCSIUNIT') return normalizeMapUnitName(`${token(attributes[2])}${token(attributes[3])}`) === name;
  return typeName === 'IFCCONVERSIONBASEDUNIT' && typeof attributes[2] === 'string' && normalizeMapUnitName(attributes[2]) === name;
}

/** Resolve only an assigned source length unit, matching STEP writer eligibility.
 * Overlay-created projects/assignments/units cannot supply source STEP bytes;
 * `projectIds` must already contain only current effective IfcProject ids,
 * with deleted/retyped projects excluded (use iterateEffectiveEntities).
 * `isDeleted` filters assignment/unit references, not the project inventory.
 * Deleted references and unsupported names return null. #7355 */
export function findSourceProjectLengthUnit(preferredUnitName: string, store: IfcDataStore, projectIds: readonly number[], isDeleted: (id: number) => boolean): number | null {
  const extractor = new EntityExtractor(store.source);
  // Only source records carry the bytes `extractEntity` reads, so an
  // overlay-created project is skipped rather than shadowing the file's own.
  // @raw-entity-enumeration-ok the effective project set is filtered to source records because this fallback must decode source STEP bytes
  const projectId = projectIds.find((id) => store.entityIndex.byId.has(id));
  // @raw-entity-enumeration-ok point lookup for the chosen source project's byte span
  const projectRef = projectId !== undefined ? store.entityIndex.byId.get(projectId) : undefined;
  const project = projectRef ? extractor.extractEntity(projectRef) : null;
  const unitAssignmentId = project?.attributes?.[8];
  if (typeof unitAssignmentId !== 'number' || isDeleted(unitAssignmentId)) return null;

  // @raw-entity-enumeration-ok point lookup for the source UnitAssignment referenced by that project
  const unitAssignmentRef = store.entityIndex.byId.get(unitAssignmentId);
  const unitAssignment = unitAssignmentRef ? extractor.extractEntity(unitAssignmentRef) : null;
  const units = unitAssignment?.attributes?.[0];
  if (!Array.isArray(units)) return null;

  for (const unitId of units) {
    if (typeof unitId !== 'number' || isDeleted(unitId)) continue;
    // @raw-entity-enumeration-ok point lookup for each referenced source unit after effective deletion filtering
    const unitRef = store.entityIndex.byId.get(unitId);
    const unit = unitRef ? extractor.extractEntity(unitRef) : null;
    if (unit && isLengthUnitNamed({ type: unit.type, attributes: unit.attributes ?? [] }, preferredUnitName)) return unitId;
  }

  return null;
}
