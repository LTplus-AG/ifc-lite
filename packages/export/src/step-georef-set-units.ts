/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasUnreadableLengthUnit, inferMapUnitScaleFromLabel, resolveOwningIfcProjectId, type IfcAttributeValue } from '@ifc-lite/parser';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportPass } from './step-exporter.js';
import { decodeNativeSetLine, nativeSetLine } from './step-native-set-record.js';
import { georefRefusal } from './export-warning-details.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';

type WrittenRecord = ReturnType<typeof decodeNativeSetLine>;

interface LengthUnit { label: string | null; metres: number }

/** Record as written, including generated records and positional overrides. */
export function finalLine(pass: ExportPass, ctx: PropertySetContext, id: number): string | null {
  const written = pass.newGeorefLines.find(line => line.startsWith('#' + id + '='));
  if (written) return written;
  if (!pass.willBeEmitted(id) || (!pass.isOverlayCreated(id) && entityLineText(ctx, id) === null)) return null;
  return nativeSetLine(ctx, id, pass.sourceSchema as IfcSchemaVersion, pass.modifiedAttributes.get(id));
}

function finalRecord(pass: ExportPass, ctx: PropertySetContext, id: IfcAttributeValue | undefined): WrittenRecord | null {
  if (typeof id !== 'number') return null;
  const line = finalLine(pass, ctx, id);
  if (line === null) return null;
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

/**
 * The project property set `setId` belongs to (#14634): the object `IfcRelDefinesByProperties` attaches it to, or that
 * object's project. An object in no project is passed over. The first project when there is one, or none is found.
 * The rule readers use (`propertySetOwnerProject` in `@ifc-lite/parser`), on the relationships as written.
 */
export function propertySetProject(pass: ExportPass, ctx: PropertySetContext, setId: number): number | undefined {
  const projects = pass.effective.byType.get('IFCPROJECT') ?? [];
  if (projects.length <= 1) return projects[0];
  const names = new RegExp(`#0*${setId}(?!\\d)`);
  for (const relId of pass.effective.byType.get('IFCRELDEFINESBYPROPERTIES') ?? []) {
    // The source text rules out a relationship only where the session did not edit it: an edit can attach the set.
    const edited = pass.isOverlayCreated(relId) || pass.modifiedAttributes.has(relId) || (ctx.mutationView?.getPositionalMutationsForEntity?.(relId)?.size ?? 0) > 0;
    if (!edited && !names.test(entityLineText(ctx, relId) ?? '')) continue;
    const rel = finalRecord(pass, ctx, relId);
    if (rel?.attributes[5] !== setId) continue;
    for (const object of Array.isArray(rel.attributes[4]) ? rel.attributes[4] : []) {
      if (typeof object !== 'number') continue;
      if (projects.includes(object)) return object;
      const owner = resolveOwningIfcProjectId(ctx.dataStore.entityIndex, ctx.dataStore.relationships, object);
      if (owner !== undefined) return owner;
    }
  }
  return projects[0];
}

/** The length unit `project` declares: `undefined` when it declares none, `null` when that cannot be read. */
function declaredLengthUnit(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): LengthUnit | null | undefined {
  const units = finalRecord(pass, ctx, project)?.attributes[8];
  if (typeof units !== 'number') return undefined;
  const assignment = finalRecord(pass, ctx, units);
  if (assignment?.type.toUpperCase() !== 'IFCUNITASSIGNMENT') return null;
  let declared = false;
  for (const id of Array.isArray(assignment.attributes[0]) ? assignment.attributes[0] : []) {
    if (typeof id !== 'number') continue;
    const unit = lengthUnit(pass, ctx, id);
    if (unit) return unit;
    declared ||= token(finalRecord(pass, ctx, id)?.attributes[1]) === 'LENGTHUNIT';
  }
  return declared ? null : undefined;
}

/**
 * Whether `project` is a later project with a length unit that cannot be read, neither as the readers read the file nor
 * as it is written: a repair in this session counts (#14634).
 */
export function isUnitUnreadable(pass: ExportPass, ctx: PropertySetContext, project: number | undefined): boolean {
  if (project === undefined || project === pass.effective.byType.get('IFCPROJECT')?.[0]) return false;
  return (pass.isOverlayCreated(project) || hasUnreadableLengthUnit(ctx.dataStore, project)) && declaredLengthUnit(pass, ctx, project) === null;
}

/** Refuse edits of map conversion `conversionId` when it belongs to a project in such a unit: they would be in a unit nobody stated. */
export function refuseUnreadableUnit(pass: ExportPass, ctx: PropertySetContext, conversionId: number | undefined): void {
  if (conversionId === undefined || (pass.effective.byType.get('IFCPROJECT')?.length ?? 0) <= 1) return;
  const sourceCrs = finalRecord(pass, ctx, conversionId)?.attributes[0];
  if (typeof sourceCrs === 'number' && isUnitUnreadable(pass, ctx, contextProject(pass, ctx, sourceCrs))) throw georefRefusal('georefUnreadableUnit');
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
