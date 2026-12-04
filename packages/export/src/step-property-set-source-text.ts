/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStepSlots } from './step-argument-parser.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { entityLineText, type PropertySetContext } from './step-property-set-readers.js';

/**
 * What a source set says about itself and the overlay does not carry: the raw
 * `Description` of an IfcPropertySet or IfcElementQuantity, and the raw
 * `MethodOfMeasurement` of the latter. Each is a STEP token (`'text'` with its
 * escapes, or `$`), copied as written so no decoding can change it.
 */
export interface SourceSetText {
  readonly description: string;
  readonly method?: string;
}

/**
 * The text of the source set record `setId`, or null when it cannot be read.
 * The record is read as the exporter would write it, so a `Description` or
 * `MethodOfMeasurement` the session edited (or cleared) on the set is the one
 * kept, not the source's.
 */
export function sourceSetText(ctx: PropertySetContext, setId: number, quantity: boolean): SourceSetText | null {
  const line = entityLineText(ctx, setId);
  let record = line === null ? null : readStepSlots(line);
  const edited = record === null ? undefined : ctx.mutationView?.getAttributeMutationsForEntity(setId);
  if (line !== null && record !== null && edited && edited.length > 0) {
    const named = new Map(edited.map(({ name, value }) => [name, value]));
    const schema = (ctx.dataStore.schemaVersion as IfcSchemaVersion | undefined) || 'IFC4';
    record = readStepSlots(ctx.applySourceLineMutations(setId, line, record.type, named, schema, true).text);
  }
  if (!record) return null;
  return quantity
    ? { description: record.slots[3] ?? '$', method: record.slots[4] ?? '$' }
    : { description: record.slots[3] ?? '$' };
}

/** Whether two source sets say the same thing about themselves: the one text a regenerated copy can keep. */
export function sameSourceText(a: SourceSetText | undefined, b: SourceSetText | null): boolean {
  return a !== undefined && b !== null && a.description === b.description && a.method === b.method;
}
