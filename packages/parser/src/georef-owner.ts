/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IfcProject a georeference belongs to, in a file with more than one
 * project (#14634), and the length unit that goes with it.
 *
 * A map conversion reads local coordinates in the length unit of the project
 * that owns it: `Scale * mapUnit / projectLengthUnit`. The file's unit is the
 * first project's, which is wrong for the conversion of a later project in
 * another unit. Which project owns it:
 *
 * - `IfcMapConversion` / `IfcRigidOperation`: the project whose
 *   `RepresentationContexts` lists its `SourceCRS`, a sub-context by its
 *   `ParentContext`.
 * - IFC2X3 property sets: the project, or the project of the object, that
 *   `IfcRelDefinesByProperties` attaches the operation set to.
 * - The `IfcSite` fallback: the site's project.
 *
 * When no owner is found, the first project's unit applies, as before.
 */

import { EntityExtractor } from './entity-extractor.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { GeoreferenceInfo } from './georef-extractor.js';
import { computeTransformMatrix } from './georef-transform.js';
import { getReference, getString } from './attribute-helpers.js';
import { isCountedValue, unwrapNominalValue } from './georef-epset.js';
import { resolveOwningIfcProjectId } from './owning-project.js';
import { propertyDefinitionRefsOfValue } from './property-definition-value.js';
import { extractLengthUnitScale } from './unit-extractor.js';
import { extractProjectUnits } from './project-units.js';

type Entity = { type: string; attributes: unknown[] };
type Reader = (id: number) => Entity | null;

function projectIds(store: IfcDataStore): readonly number[] {
  // @raw-entity-enumeration-ok the georeference is read from the immutable source, like the rest of on-demand georeferencing
  return store.entityIndex?.byType.get('IFCPROJECT') ?? [];
}

function readerOf(store: IfcDataStore): Reader {
  const extractor = new EntityExtractor(store.source);
  return (id) => {
    // @raw-entity-enumeration-ok point read of a source record the georeference names
    const ref = store.entityIndex.byId.get(id);
    return ref ? extractor.extractEntity(ref) : null;
  };
}

/**
 * The project that lists representation context `contextId` (or the context it is a sub-context of): in the file, or in
 * `session`, the live projects and records of a caller that edits it.
 */
export function contextOwnerProject(
  store: IfcDataStore, contextId: number | undefined, session?: { projects: readonly number[]; read: Reader },
): number | undefined {
  const projects = session?.projects ?? projectIds(store);
  // One project left in a session is not always the first of the file, so it is looked up like any other.
  if ((!session && projects.length <= 1) || contextId === undefined || !store.source?.length || !store.entityIndex) return undefined;
  const read = session?.read ?? readerOf(store);
  // A visited set bounds the ParentContext walk, cycles included.
  const chain = new Set<number>();
  for (let id: number | undefined = contextId; id !== undefined && !chain.has(id);) {
    chain.add(id);
    const context = read(id);
    id = context?.type.toUpperCase() === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT' ? getReference(context.attributes[6]) : undefined;
  }
  for (const project of projects) {
    const contexts = read(project)?.attributes[7];
    if (Array.isArray(contexts) && contexts.some((ref) => chain.has(getReference(ref) ?? -1))) return project;
  }
  return undefined;
}

/** Whether `bytes` name `#id` as a whole reference, leading zeros included (`#000123` is 123, `#00` is 0). */
function namesReference(bytes: Uint8Array, id: number): boolean {
  const digits = String(id);
  outer: for (let i = bytes.indexOf(0x23); i >= 0; i = bytes.indexOf(0x23, i + 1)) {
    let at = i + 1;
    while (bytes[at] === 0x30 && bytes[at + 1] >= 0x30 && bytes[at + 1] <= 0x39) at++;
    for (let k = 0; k < digits.length; k++) if (bytes[at + k] !== digits.charCodeAt(k)) continue outer;
    const next = bytes[at + digits.length];
    if (next === undefined || next < 0x30 || next > 0x39) return true;
  }
  return false;
}

/**
 * The project of the object `IfcRelDefinesByProperties` attaches property set `psetId` to. Read from the relationship
 * records, not the parsed graph: the store the parser worker reads the georeference from has no property links yet.
 */
export function propertySetOwnerProject(store: IfcDataStore, psetId: number): number | undefined {
  const projects = projectIds(store);
  if (projects.length <= 1 || !store.source?.length || !store.entityIndex) return undefined;
  const read = readerOf(store);
  // @raw-entity-enumeration-ok the relationships of the immutable source, scanned only for a file with several projects
  for (const relId of store.entityIndex.byType.get('IFCRELDEFINESBYPROPERTIES') ?? []) {
    // @raw-entity-enumeration-ok point read of a source record
    const ref = store.entityIndex.byId.get(relId);
    if (!ref || !namesReference(store.source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength), psetId)) continue;
    const rel = read(relId);
    // One set, or several in an IfcPropertySetDefinitionSet.
    if (!propertyDefinitionRefsOfValue(rel?.attributes[5], (ref) => getReference(ref) ?? null).includes(psetId)) continue;
    const objects = rel?.attributes[4];
    for (const object of Array.isArray(objects) ? objects : []) {
      const id = getReference(object);
      if (id === undefined) continue;
      if (projects.includes(id)) return id;
      const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, id);
      if (owner !== undefined) return owner;
    }
  }
  return undefined;
}

/** The project a read georeference belongs to; `undefined` for a file with one project, or none found. */
export function georeferenceOwnerProject(store: IfcDataStore, info: GeoreferenceInfo): number | undefined {
  const operation = info.mapConversion;
  if (!operation || projectIds(store).length <= 1) return undefined;
  switch (info.source) {
    case 'mapConversion': case 'rigidOperation': return contextOwnerProject(store, operation.sourceCRS);
    case 'ePSetMapConversion': return propertySetOwnerProject(store, operation.id);
    case 'siteLocation': return resolveOwningIfcProjectId(store.entityIndex, store.relationships, operation.id);
    default: return undefined;
  }
}

/**
 * Metres per length unit of `projectId`; `null` when its length unit cannot be read, `undefined` when it declares
 * none (the file's unit then holds). The rule of `elementLengthUnitScale` in `@ifc-lite/create`.
 */
export function projectLengthUnitScale(store: IfcDataStore, projectId: number): number | null | undefined {
  const units = extractProjectUnits(store.source, store.entityIndex, projectId);
  if (units.isUnreadable('LENGTHUNIT')) return null;
  if (units.resolvedForUnitType('LENGTHUNIT') === undefined) return undefined;
  const scale = extractLengthUnitScale(store.source, store.entityIndex, projectId);
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Whether `projectId` is a later project that declares a length unit which cannot be read (#14634). Numbers in its unit
 * can be neither read nor written. A later project that declares none is in the first project's unit, and the first
 * project itself keeps the file's.
 */
export function hasUnreadableLengthUnit(store: IfcDataStore, projectId: number | undefined): boolean {
  const projects = projectIds(store);
  return projectId !== undefined && projects.indexOf(projectId) > 0 && projectLengthUnitScale(store, projectId) === null;
}

/**
 * Whether a number in the file's length unit means the same for `projectId`: the first project, one that declares no
 * unit of its own, or one in the same unit. A new georeference, which belongs to no project yet, is in that unit (#14634).
 * `firstDeleted`: a session deleted the first project, so one that declares no unit is then read in metres.
 */
export function hasFileLengthUnit(store: IfcDataStore, projectId: number | undefined, firstDeleted = false): boolean {
  if (projectId === undefined || projectIds(store).indexOf(projectId) <= 0) return true;
  const declared = projectLengthUnitScale(store, projectId);
  const own = declared === undefined && firstDeleted ? 1 : declared;
  if (own === undefined) return true;
  const file = fileLengthUnitScale(store);
  return own !== null && Math.abs(own - file) <= 1e-9 * Math.max(own, file);
}

function fileLengthUnitScale(store: IfcDataStore): number {
  const stated = store.lengthUnitScale;
  return typeof stated === 'number' && Number.isFinite(stated) && stated > 0 ? stated : extractLengthUnitScale(store.source, store.entityIndex);
}

/**
 * Whether property sets `a` and `b` belong to projects in the same length unit, so the numbers of one can complete the
 * other's. Their offsets and Scale are in the unit of their own project.
 */
export function propertySetsShareLengthUnit(store: IfcDataStore, a: number, b: number): boolean {
  const projects = projectIds(store);
  if (projects.length <= 1) return true;
  const [one, other] = [a, b].map((id) => propertySetOwnerProject(store, id) ?? projects[0]);
  if (one === other) return true;
  // `null` is a declared unit that cannot be read: it equals no other, and the file's placeholder does not stand in for it.
  const inherit = (own: number | null | undefined, from: () => number | null | undefined) => (own === undefined ? from() : own);
  const [left, right] = [one, other].map((id) =>
    inherit(projectLengthUnitScale(store, id), () => inherit(projectLengthUnitScale(store, projects[0]), () => fileLengthUnitScale(store))) ?? null);
  return left !== null && right !== null && Math.abs(left - right) <= 1e-9 * Math.max(left, right);
}

/**
 * The project whose plane-angle unit a rigid operation belonging to `owner` is read in: the owner's own when it
 * declares one, else the first project's, the rule the owner's objects follow (#14634). `unreadable` when a later
 * owner declares one that cannot be read.
 */
export function planeAngleUnitProject(store: IfcDataStore, owner: number | undefined): { project: number | undefined; unreadable: boolean } {
  const first = projectIds(store)[0];
  if (owner === undefined || owner === first) return { project: first, unreadable: false };
  const units = extractProjectUnits(store.source, store.entityIndex, owner);
  if (units.isUnreadable('PLANEANGLEUNIT')) return { project: owner, unreadable: true };
  return { project: units.resolvedForUnitType('PLANEANGLEUNIT') === undefined ? first : owner, unreadable: false };
}

/**
 * Whether a rigid operation stated in property sets is in the plane-angle unit of a project: `operation` states plane
 * angles, and `crs`, its `ePSet_GeographicCRS`, no AngleUnit (an unset or empty one is none). The last copy of a
 * property that has a value counts, as the reader takes them.
 */
export function needsProjectAngleUnit(
  operation: Pick<Entity, 'attributes'> | undefined, crs: Pick<Entity, 'attributes'> | undefined,
  read: (id: number) => Pick<Entity, 'attributes'> | undefined,
): boolean {
  const valueOf = (set: Pick<Entity, 'attributes'> | undefined, name: string): unknown => {
    const members = set?.attributes[4];
    return (Array.isArray(members) ? members : []).map((ref) => read(getReference(ref) ?? -1)?.attributes)
      .filter((member) => getString(member?.[0]) === name && isCountedValue(unwrapNominalValue(member?.[2]))).at(-1)?.[2];
  };
  const first = valueOf(operation, 'FirstCoordinate');
  return Array.isArray(first) && String(first[0]).toUpperCase() === 'IFCPLANEANGLEMEASURE' && valueOf(crs, 'AngleUnit') === undefined;
}

/**
 * The georeference of a later project whose units cannot be read, with nothing guessed: the coordinate operation is
 * dropped and its CRS kept, and the site fallback keeps its latitude and longitude without the elevation.
 */
export function refusedForOwnerUnits(info: GeoreferenceInfo, owner: number, unit: 'length' | 'plane-angle'): GeoreferenceInfo {
  console.warn(`[georef-extractor] the ${unit} unit of IfcProject #${owner}, which the georeference belongs to, cannot be read; ` +
    (info.source === 'siteLocation' ? 'the site elevation is left out.' : 'the coordinate operation is not used.'));
  if (info.source === 'siteLocation' && info.mapConversion) {
    const unstated = [...new Set([...(info.mapConversion.unstated ?? []), 'orthogonalHeight' as const])];
    const mapConversion = { ...info.mapConversion, orthogonalHeight: 0, unstated };
    return { ...info, mapConversion, transformMatrix: computeTransformMatrix(mapConversion), projectLengthUnitScale: null };
  }
  const projectedCRS = info.projectedCRS;
  return { hasGeoreference: Boolean(projectedCRS?.name?.trim()), ...(projectedCRS ? { projectedCRS } : {}), projectLengthUnitScale: null };
}

/**
 * `info` with `projectLengthUnitScale` when it belongs to a later project in another length unit, or
 * {@link refusedForOwnerUnits} when that project's length unit cannot be read.
 */
export function withOwnerLengthUnit(store: IfcDataStore, info: GeoreferenceInfo): GeoreferenceInfo {
  const projects = projectIds(store);
  const owner = georeferenceOwnerProject(store, info);
  if (owner === undefined || owner === projects[0]) return info;
  const scale = projectLengthUnitScale(store, owner);
  if (scale === undefined) return info;
  if (scale === null) return refusedForOwnerUnits(info, owner, 'length');
  const file = fileLengthUnitScale(store);
  // The file's unit is a placeholder when the first project's cannot be read: this project's own is then named, equal or not.
  if (projectLengthUnitScale(store, projects[0]) === null) return { ...info, projectLengthUnitScale: scale };
  return Math.abs(scale - file) <= 1e-9 * Math.max(scale, file) ? info : { ...info, projectLengthUnitScale: scale };
}

/**
 * Metres per local length unit for `info`'s coordinate operation: the unit of the project it belongs to, else the
 * file's `fileScale`. Use this, not the file's unit, wherever a map conversion and a length unit meet.
 */
export function georeferenceLengthUnitScale(
  info: Pick<GeoreferenceInfo, 'projectLengthUnitScale'> | null | undefined,
  fileScale: number,
): number {
  return info?.projectLengthUnitScale ?? fileScale;
}
