/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { georefPsetKey, hasUnreadableLengthUnit, inferMapUnitScaleFromLabel, laterGeoreferenceProject, propertyDefinitionRefsOfValue, resolveOwningIfcProjectId, type IfcAttributeValue } from '@ifc-lite/parser';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportPass } from './step-exporter.js';
import { decodeNativeSetLine, nativeSetLine } from './step-native-set-record.js';
import { georefRefusal } from './export-warning-details.js';
import { entityLineText, getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';

type WrittenRecord = ReturnType<typeof decodeNativeSetLine>;

interface LengthUnit { label: string | null; metres: number }

/** Record as written, including generated records and positional overrides. */
export function finalLine(pass: ExportPass, ctx: PropertySetContext, id: number): string | null {
  const written = pass.newGeorefLines.find(line => line.startsWith('#' + id + '='));
  if (written) return written;
  if (!pass.willBeEmitted(id) || (!pass.isOverlayCreated(id) && entityLineText(ctx, id) === null)) return null;
  return nativeSetLine(ctx, id, pass.sourceSchema as IfcSchemaVersion, pass.modifiedAttributes.get(id));
}

export function finalRecord(pass: ExportPass, ctx: PropertySetContext, id: IfcAttributeValue | undefined): WrittenRecord | null {
  if (typeof id !== 'number') return null;
  const line = finalLine(pass, ctx, id);
  return line === null ? null : recordOf(line, id);
}

function recordOf(line: string, id: number): WrittenRecord | null {
  try {
    return decodeNativeSetLine(line, id);
  } catch {
    // swallow-ok: An unreadable unit or assignment leaves the property sets intact and triggers their export warning.
    return null;
  }
}

const token = (value: IfcAttributeValue | undefined): string =>
  typeof value === 'string' ? value.replace(/\./g, '').toUpperCase() : '';

function siUnit(unit: WrittenRecord | null): LengthUnit | null {
  if (unit?.type.toUpperCase() !== 'IFCSIUNIT' ||
      token(unit.attributes[1]) !== 'LENGTHUNIT' || token(unit.attributes[3]) !== 'METRE') return null;
  const label = token(unit.attributes[2]) + 'METRE';
  const metres = inferMapUnitScaleFromLabel(label);
  return metres === undefined ? null : { label, metres };
}

/** Length of a written unit, with a label only when readers infer that same length. */
export function lengthUnit(pass: ExportPass, ctx: PropertySetContext, id: number): LengthUnit | null {
  const unit = finalRecord(pass, ctx, id);
  if (unit?.type.toUpperCase() !== 'IFCCONVERSIONBASEDUNIT') return siUnit(unit);
  if (token(unit.attributes[1]) !== 'LENGTHUNIT') return null;
  const measure = finalRecord(pass, ctx, unit.attributes[3]);
  if (measure?.type.toUpperCase() !== 'IFCMEASUREWITHUNIT') return null;
  const base = siUnit(finalRecord(pass, ctx, measure.attributes[1]));
  const raw = measure.attributes[0];
  const value = Array.isArray(raw) ? raw[1] : raw;
  if (!base || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const metres = value * base.metres;
  if (!Number.isFinite(metres) || metres <= 0) return null;
  const name = typeof unit.attributes[2] === 'string' ? unit.attributes[2] : '';
  const named = inferMapUnitScaleFromLabel(name);
  return { label: named !== undefined && Math.abs(named - metres) <= 1e-9 * named ? name : null, metres };
}

/**
 * The project whose `RepresentationContexts` lists context `sourceCrs`, or the one it is a sub-context of: the project
 * a map conversion belongs to (#14634). The first project when there is one, or none lists it.
 */
export function contextProject(pass: ExportPass, ctx: PropertySetContext, sourceCrs: number | null): number | undefined {
  const projects = pass.effective.byType.get('IFCPROJECT') ?? [];
  if (projects.length <= 1 || sourceCrs === null) return projects[0];
  // A visited set bounds the ParentContext walk, cycles included.
  const chain = new Set<number>();
  for (let id: IfcAttributeValue | undefined = sourceCrs; typeof id === 'number' && !chain.has(id);) {
    chain.add(id);
    const context = finalRecord(pass, ctx, id);
    id = context?.type.toUpperCase() === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT' ? context.attributes[6] : undefined;
  }
  const owner = projects.find((id) => {
    const contexts = finalRecord(pass, ctx, id)?.attributes[7];
    return Array.isArray(contexts) && contexts.some((ref) => typeof ref === 'number' && chain.has(ref));
  });
  return owner ?? projects[0];
}

/** Whether this session created or changed source record `id`. */
function isEdited(pass: ExportPass, ctx: PropertySetContext, id: number): boolean {
  return pass.isOverlayCreated(id) || pass.modifiedAttributes.has(id) || (ctx.mutationView?.getPositionalMutationsForEntity?.(id)?.size ?? 0) > 0;
}

/** The relationships `resolveOwningIfcProjectId` follows: the edge, and the slots of the relating and the related end. */
const OWNERSHIP: ReadonlyArray<readonly [type: string, edge: RelationshipType, relating: number, related: number]> = [
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', RelationshipType.ContainsElements, 5, 4],
  ['IFCRELAGGREGATES', RelationshipType.Aggregates, 4, 5],
  ['IFCRELNESTS', RelationshipType.Aggregates, 4, 5],
  ['IFCRELVOIDSELEMENT', RelationshipType.VoidsElement, 4, 5],
  ['IFCRELFILLSELEMENT', RelationshipType.FillsElement, 4, 5],
  ['IFCRELDECLARES', RelationshipType.Declares, 4, 5],
  ['IFCRELDEFINESBYTYPE', RelationshipType.DefinesByType, 5, 4],
  ['IFCRELASSIGNSTOGROUP', RelationshipType.AssignsToGroup, 6, 4],
  ['IFCRELASSIGNSTOGROUPBYFACTOR', RelationshipType.AssignsToGroup, 6, 4],
  ['IFCRELCONNECTSSTRUCTURALACTIVITY', RelationshipType.ConnectsStructuralActivity, 4, 5],
  ['IFCRELSERVICESBUILDINGS', RelationshipType.ServicesBuildings, 4, 5],
];

type Ownership = NonNullable<Parameters<typeof resolveOwningIfcProjectId>[1]>;

/** What places an object in a project, as written: the parsed graph, unless this session changed one of its relationships. */
function ownershipAsWritten(pass: ExportPass, ctx: PropertySetContext): Ownership {
  const idsOf = (type: string): readonly number[] => pass.effective.byType.get(type) ?? [];
  const changed = OWNERSHIP.some(([type]) => {
    // @raw-entity-enumeration-ok compared with the live ids to see whether the session removed or retyped one
    const inFile = ctx.dataStore.entityIndex.byType.get(type)?.length ?? 0;
    return idsOf(type).length !== inFile || idsOf(type).some((id) => isEdited(pass, ctx, id));
  });
  if (!changed) return ctx.dataStore.relationships;
  const edges = new Map<string, number[]>();
  const add = (key: string, id: number): void => {
    const ids = edges.get(key);
    if (ids) ids.push(id);
    else edges.set(key, [id]);
  };
  for (const [type, edge, relatingSlot, relatedSlot] of OWNERSHIP) for (const relId of idsOf(type)) {
    const attributes = finalRecord(pass, ctx, relId)?.attributes;
    const relating = attributes?.[relatingSlot];
    if (typeof relating !== 'number') continue;
    for (const related of [attributes?.[relatedSlot]].flat()) {
      if (typeof related !== 'number') continue;
      add(`${relating} ${edge} forward`, related);
      add(`${related} ${edge} inverse`, relating);
    }
  }
  return { getRelated: (id, edge, direction) => edges.get(`${id} ${edge} ${direction}`) ?? [] };
}

/**
 * The project property set `setId` belongs to (#14634): the object `IfcRelDefinesByProperties` attaches it to, or that
 * object's project. An object in no project is passed over. The first project when there is one, or none is found.
 * The rule readers use (`propertySetOwnerProject` in `@ifc-lite/parser`), on the relationships as written.
 */
export function propertySetProject(pass: ExportPass, ctx: PropertySetContext, setId: number): number | undefined {
  const projects = pass.effective.byType.get('IFCPROJECT') ?? [];
  if (projects.length <= 1) return projects[0];
  const names = new RegExp(`#0*${setId}(?!\\d)`);
  const ownerOf = objectProjects(pass, ctx, projects);
  for (const relId of pass.effective.byType.get('IFCRELDEFINESBYPROPERTIES') ?? []) {
    // The source text rules out a relationship only where the session did not edit it: an edit can attach the set.
    if (!isEdited(pass, ctx, relId) && !names.test(entityLineText(ctx, relId) ?? '')) continue;
    const rel = finalRecord(pass, ctx, relId);
    if (!rel || !propertyDefinitionRefsOfValue(rel.attributes[5], (ref) => (typeof ref === 'number' ? ref : null)).includes(setId)) continue;
    for (const object of Array.isArray(rel.attributes[4]) ? rel.attributes[4] : []) {
      const owner = typeof object === 'number' ? ownerOf(object) : undefined;
      if (owner !== undefined) return owner;
    }
  }
  return projects[0];
}

/** The project an object is, or is placed in, as written; `undefined` for an object in none. */
export function objectProjects(pass: ExportPass, ctx: PropertySetContext, projects: readonly number[]): (object: number) => number | undefined {
  let ownership: Ownership | undefined;
  return (object) => projects.includes(object) ? object
    : resolveOwningIfcProjectId({ ...ctx.dataStore.entityIndex, byType: pass.effective.byType }, ownership ??= ownershipAsWritten(pass, ctx), object);
}

/**
 * The project of the operation property set that places a file without a map conversion record, as written: the plain
 * set before the scaled one, as readers take them. A set this session edited is written anew for its object, and a set
 * it deleted places nothing. `undefined` in a file with one project, or without such a set.
 */
export function operationSetProject(pass: ExportPass, ctx: PropertySetContext): number | undefined {
  const projects = pass.effective.byType.get('IFCPROJECT') ?? [];
  if (projects.length <= 1) return undefined;
  const sets = (pass.effective.byType.get('IFCPROPERTYSET') ?? [])
    .filter((id) => !pass.skipPropertySetIds.has(id) && (pass.allowedEntityIds === null || pass.allowedEntityIds.has(id)))
    .map((id) => ({ id, key: georefPsetKey(getPropertySetName(ctx, id) ?? undefined) }));
  for (const key of ['mapConversion', 'mapConversionScaled'] as const) {
    const edited = pass.newPropertySets.find(({ psets }) => psets.some((set) => georefPsetKey(set.name) === key));
    if (edited) return objectProjects(pass, ctx, projects)(edited.entityId) ?? projects[0];
    const set = sets.find((candidate) => candidate.key === key);
    if (set) return propertySetProject(pass, ctx, set.id);
  }
  return undefined;
}

/** The length unit `project` declares: `undefined` when it declares none, `null` when that cannot be read. */
export function declaredLengthUnit(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): LengthUnit | null | undefined {
  const units = finalRecord(pass, ctx, project)?.attributes[8];
  if (typeof units !== 'number') return undefined;
  const assignment = finalRecord(pass, ctx, units);
  if (assignment?.type.toUpperCase() !== 'IFCUNITASSIGNMENT') return null;
  const members = Array.isArray(assignment.attributes[0]) ? assignment.attributes[0] : [];
  // As the readers take it: an empty list may have been meant to state one.
  let declared = members.length === 0;
  for (const id of members) {
    const unit = typeof id === 'number' ? lengthUnit(pass, ctx, id) : null;
    if (unit) return unit;
    declared ||= mayBeLengthUnit(finalRecord(pass, ctx, id));
  }
  return declared ? null : undefined;
}

/** The slot of each record of a length unit that names the next one. */
const UNIT_REFS: Readonly<Record<string, number>> = { IFCCONVERSIONBASEDUNIT: 3, IFCCONVERSIONBASEDUNITWITHOFFSET: 3, IFCMEASUREWITHUNIT: 1 };

/** Record `id` as the opened file states it. */
export function sourceRecord(ctx: PropertySetContext, id: IfcAttributeValue | undefined): WrittenRecord | null {
  const line = typeof id === 'number' ? entityLineText(ctx, id) : null;
  return line === null ? null : recordOf(line, id as number);
}

/**
 * Whether this session changed the length unit of `project` of the opened file, or a record it is made of. Its other
 * units do not count, unless one of them was or became the length unit.
 */
export function isLengthUnitEdited(pass: ExportPass, ctx: PropertySetContext, project: number): boolean {
  const read = (id: IfcAttributeValue | undefined) => finalRecord(pass, ctx, id);
  const written = lengthUnitMembers(read, project);
  const before = lengthUnitMembers((id) => sourceRecord(ctx, id), project);
  if (written.length !== before.length || written.some((id, at) => id !== before[at])) return true;
  const seen = new Set<number>();
  const edited = (id: IfcAttributeValue | undefined): boolean => {
    if (typeof id !== 'number' || seen.has(id)) return false;
    seen.add(id);
    if (finalLine(pass, ctx, id) !== entityLineText(ctx, id)) return true;
    const record = read(id);
    const slot = record ? UNIT_REFS[record.type.toUpperCase()] : undefined;
    return slot !== undefined && edited(record?.attributes[slot]);
  };
  return written.some(edited);
}

/** The members of the unit list of `project` that are, or may be, its length unit; what it names instead of a list. */
function lengthUnitMembers(read: (id: IfcAttributeValue | undefined) => WrittenRecord | null, project: number): IfcAttributeValue[] {
  const units = read(project)?.attributes[8] ?? null;
  const list = read(units);
  if (list?.type.toUpperCase() !== 'IFCUNITASSIGNMENT') return [units];
  const members = list.attributes[0];
  return Array.isArray(members) ? members.filter((id) => mayBeLengthUnit(read(id))) : [];
}

/** A member that does not say its kind may be a length unit, as the readers take it. */
function mayBeLengthUnit(member: WrittenRecord | null): boolean {
  return member?.type.toUpperCase() !== 'IFCMONETARYUNIT' && ['', 'LENGTHUNIT'].includes(token(member?.attributes[1]));
}

/**
 * Whether `project` is a later project with a length unit that cannot be read, neither as the readers read the file nor
 * as it is written: a repair in this session counts (#14634).
 */
export function isUnitUnreadable(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): boolean {
  if (project === undefined || project === pass.effective.byType.get('IFCPROJECT')?.[0]) return false;
  return (pass.isOverlayCreated(project) || hasUnreadableLengthUnit(ctx.dataStore, project)) && declaredLengthUnit(pass, ctx, project) === null;
}

/**
 * Whether a number in the file's length unit means the same for `project`, as written (`hasFileLengthUnit` in
 * `@ifc-lite/parser`): a georeference that belongs to no later project in another unit is in that unit, also where this
 * session deleted the first project, which names it.
 */
export function hasFileUnit(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): boolean {
  if (isUnitUnreadable(pass, ctx, project)) return false;
  const projects = pass.effective.byType.get('IFCPROJECT') ?? [];
  const first = fileProject(ctx) ?? projects[0];
  if (project === undefined || project === first) return true;
  const deleted = first !== undefined && !projects.includes(first);
  const declared = declaredLengthUnit(pass, ctx, project);
  if (declared === null) return !deleted;
  // Without the first project, one that declares no unit is read in metres.
  const own = declared?.metres ?? (deleted ? 1 : undefined);
  if (own === undefined) return true;
  const file = declaredLengthUnit(pass, ctx, first)?.metres ?? ctx.dataStore.lengthUnitScale ?? 1;
  return Math.abs(own - file) <= 1e-9 * Math.max(own, file);
}

/** The first project of the opened file, whatever this session deleted since. */
function fileProject(ctx: PropertySetContext): number | undefined {
  // @raw-entity-enumeration-ok the unit of the opened file is the one the values are in
  return ctx.dataStore.entityIndex.byType.get('IFCPROJECT')?.[0];
}

/** Whether this session deleted the project whose length unit the values of the georeference are in. */
export function isUnitProjectDeleted(pass: ExportPass, ctx: PropertySetContext): boolean {
  const project = laterGeoreferenceProject(ctx.dataStore) ?? fileProject(ctx);
  return project !== undefined && !(pass.effective.byType.get('IFCPROJECT') ?? []).includes(project);
}

/**
 * Refuse georeferencing edits of a file placed by a project in such a unit: they would be in a unit nobody stated.
 * `conversionId` is the map conversion they edit. Without one they create it, and the numbers they start from are those
 * of an operation property set; only a host that `planned` the write has chosen another project for them.
 */
export function refuseUnreadableUnit(pass: ExportPass, ctx: PropertySetContext, conversionId: number | undefined, planned: boolean): void {
  if ((pass.effective.byType.get('IFCPROJECT')?.length ?? 0) <= 1) return;
  const sourceCrs = conversionId === undefined ? undefined : finalRecord(pass, ctx, conversionId)?.attributes[0];
  const project = typeof sourceCrs === 'number' ? contextProject(pass, ctx, sourceCrs)
    : conversionId === undefined && !planned ? operationSetProject(pass, ctx) : undefined;
  if (isUnitUnreadable(pass, ctx, project)) throw georefRefusal('georefUnreadableUnit');
}

/**
 * The later project whose operation property set states the georeference, where this session repaired the length unit
 * the file states for it: {@link refuseUnreadableUnit} let the edit pass, and it is in the unit of that project.
 */
export function repairedSetProject(pass: ExportPass, ctx: PropertySetContext): number | undefined {
  const project = operationSetProject(pass, ctx);
  return hasUnreadableLengthUnit(ctx.dataStore, project) ? project : undefined;
}

/** The project whose length unit `project` is in: itself, or the first one when it declares none. */
export function lengthUnitProject(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): number | undefined {
  const first = pass.effective.byType.get('IFCPROJECT')?.[0];
  return project === first || declaredLengthUnit(pass, ctx, project) !== undefined ? project : first;
}

/** The length unit of `project`, which declares it itself ({@link lengthUnitProject}). */
export function projectLengthUnit(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): LengthUnit | null {
  return declaredLengthUnit(pass, ctx, project) ?? null;
}
