/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { inferMapUnitScaleFromLabel, type IfcAttributeValue } from '@ifc-lite/parser';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportPass } from './step-exporter.js';
import { decodeNativeSetLine, nativeSetLine } from './step-native-set-record.js';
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
function contextProject(pass: ExportPass, ctx: PropertySetContext, sourceCrs: number | null): number | undefined {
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

/** The length unit of the project the map conversion on context `sourceCrs` belongs to. */
export function projectLengthUnit(pass: ExportPass, ctx: PropertySetContext, sourceCrs: number | null): LengthUnit | null {
  const project = finalRecord(pass, ctx, contextProject(pass, ctx, sourceCrs));
  const assignment = finalRecord(pass, ctx, project?.attributes[8]);
  if (assignment?.type.toUpperCase() !== 'IFCUNITASSIGNMENT') return null;
  const list = assignment.attributes[0];
  for (const id of Array.isArray(list) ? list : []) {
    const unit = typeof id === 'number' ? lengthUnit(pass, ctx, id) : null;
    if (unit) return unit;
  }
  return null;
}
