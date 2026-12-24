/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, type IfcEntity } from '@ifc-lite/parser';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { RoundedSlots } from './rounded-records.js';
import type { SourceLineMutations } from './step-export-types.js';
import { applySourceLineMutationsReported } from './step-attribute-mutations.js';
import { serializeEntityArgs } from './attribute-real-slots.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';
import { readStepSlots } from './step-argument-parser.js';

export function nativeSetLine(ctx: PropertySetContext, id: number, sourceSchema: IfcSchemaVersion,
  attributeMutations?: Map<string, string>, warnings: string[] = []): string {
  return nativeSetRecord(ctx, id, sourceSchema, attributeMutations, warnings).text;
}

/** {@link nativeSetLine} with the class it is written as and the values that were rounded in it. */
function nativeSetRecord(ctx: PropertySetContext, id: number, sourceSchema: IfcSchemaVersion,
  attributeMutations?: Map<string, string>, warnings: string[] = []): Pick<SourceLineMutations, 'text' | 'rounded'> {
  const rounded: RoundedSlots = new Map();
  const created = ctx.mutationView?.getNewEntity?.(id);
  const original = created
    ? `#${id}=${created.type.toUpperCase()}(${serializeEntityArgs(created.type, created.attributes, sourceSchema, rounded, ctx.countSchema)});`
    : entityLineText(ctx, id);
  if (original === null) throw new Error(`Type quantity source #${id} is unreadable`);
  // @raw-entity-enumeration-ok original source type for canonical mutation serialization; created records use their authored type above
  return applySourceLineMutationsReported(ctx.applySourceLineMutations, warnings, id,
    original, created?.type ?? ctx.dataStore.entityIndex.byId.get(id)?.type ?? '', attributeMutations,
    sourceSchema, ctx.mutationView !== null, rounded, ctx.countSchema);
}

export function decodeNativeSetLine(line: string, id: number): IfcEntity {
  const bytes = new TextEncoder().encode(line);
  const record = readStepSlots(line);
  if (!record) throw new Error(`Type quantity source #${id} has invalid STEP slots`);
  const entity = new EntityExtractor(bytes).extractEntity({ expressId: id, type: record.type,
    byteOffset: 0, byteLength: bytes.byteLength, lineNumber: 1 });
  if (!entity) throw new Error(`Type quantity source #${id} cannot be decoded`);
  return entity;
}

/** Fallback Name for a property set whose current STEP line cannot be serialized (e.g. unwritable HasProperties on a deleted/hidden set, #12585). */
function propertySetFallbackName(ctx: PropertySetContext, id: number): string | null | undefined {
  const view = ctx.mutationView;
  const positional = view?.getPositionalMutationsForEntity?.(id);
  const edited = positional?.has(2) ? positional.get(2)
    : view?.getAttributeMutationsForEntity?.(id).find((m) => m.name === 'Name')?.value;
  if (edited !== undefined) return typeof edited === 'string' ? edited : null;
  const created = view?.getNewEntity?.(id)?.attributes[2];
  return typeof created === 'string' ? created : undefined;
}

/** Source-line or fallback set name when `currentSetLine` cannot serialize an unwritable edit (#12585). */
export function currentSetLineOrFallbackName(ctx: PropertySetContext, id: number): { line: string | null; name?: string | null } {
  try {
    return { line: currentSetLine(ctx, id) };
  } catch {
    // swallow-ok: an unwritable attribute edit (e.g. HasProperties) must not hide the set's Name from deletion/omission checks (#12585)
    const name = propertySetFallbackName(ctx, id);
    return name !== undefined ? { line: null, name } : { line: entityLineText(ctx, id) };
  }
}

/** The current raw set may have been authored, renamed or retyped during this session (#9352). */
export function currentSetLine(ctx: PropertySetContext, id: number): string | null {
  return currentSetRecord(ctx, id)?.text ?? null;
}

/** {@link currentSetLine} with the values that were rounded in it. The edits it refused go to `refused`. */
export function currentSetRecord(ctx: PropertySetContext, id: number, refused?: string[]): Pick<SourceLineMutations, 'text' | 'rounded'> | null {
  const view = ctx.mutationView;
  const attributes = view?.getAttributeMutationsForEntity?.(id) ?? [];
  const edited = view?.getNewEntity?.(id) || view?.getPositionalMutationsForEntity?.(id)?.size || attributes.length;
  if (!edited) {
    const line = entityLineText(ctx, id);
    // A retype alone still goes through the overlay; an unreadable source stays null.
    if (line === null || !view?.getEntityTypeMutation?.(id)) return line === null ? null : { text: line };
  }
  return nativeSetRecord(ctx, id, ctx.dataStore.schemaVersion as IfcSchemaVersion, new Map(attributes.map(m => [m.name, m.value])), refused);
}
