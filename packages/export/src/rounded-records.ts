/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The whole numbers a STEP export wrote for a directly edited or created
 * record and that are not the value given (#14819). The serializers note each
 * one in the slot they write; an edit of the slot replaces its notes. A
 * property of a regenerated set is `changed-integer-values.ts`.
 *
 * A schema conversion or a merge can still drop a slot or a whole record, so
 * there the finished records decide: a value is listed only if the attribute
 * of that name holds it.
 */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { getAttributeNamesAcrossSchemas, getAttributeNamesForSchema } from '@ifc-lite/parser';
import { changedValueMessage, isGivenValue, type ChangedValue } from './changed-integer-values.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { readStepSlots } from './step-argument-parser.js';
import { stepRecordId } from './step-record-frame.js';
import type { ExportPass } from './step-export-types.js';

/** A given value and the whole number written for it. */
export interface RoundedValue { given: unknown; digits: string }
/** The rounded values of one record, by the slot they were written to. */
export type RoundedSlots = Map<number, RoundedValue[]>;
/** Told of each whole number the serializers write, with the value given for it. */
export type NoteWhole = (given: unknown, digits: string) => void;

/** Writes one slot with `serialize` and keeps what it rounded, instead of what the slot held before. */
export function noteSlot<T extends string | null>(rounded: RoundedSlots | undefined, index: number, serialize: (note: NoteWhole) => T): T {
  const values: RoundedValue[] = [];
  const token = serialize((given, digits) => { if (!isGivenValue(given, digits)) values.push({ given, digits }); });
  // `null`: the edit was refused and the slot stays as it is.
  if (token !== null && rounded) {
    if (values.length > 0) rounded.set(index, values);
    else rounded.delete(index);
  }
  return token;
}

/** The one whole-number attribute with another name in IFC2X3: `IfcStairFlight.NumberOfRiser`. */
const sameName = (name: string): string => (name === 'NumberOfRiser' ? 'NumberOfRisers' : name);

function attributeNames(type: string, schema: IfcSchemaVersion): string[] {
  const names = getAttributeNamesForSchema(type, schema);
  return names.length > 0 ? names : getAttributeNamesAcrossSchemas(type);
}

/** `rounded` in the slots a retype moves its attributes to; one the new class lacks is dropped. */
export function retypeRoundedSlots(rounded: RoundedSlots, from: string, to: string, schema: IfcSchemaVersion): RoundedSlots {
  const [before, after] = [attributeNames(from, schema), attributeNames(to, schema)];
  return new Map([...rounded].flatMap(([index, values]) => {
    const target = after.indexOf(before[index]);
    return target < 0 ? [] : [[target, values] as const];
  }));
}

/** Notes the rounded values of a record this export writes. `type` is its class as written, in the source schema. */
export function noteRoundedRecord(pass: ExportPass, id: number, type: string, rounded: RoundedSlots | undefined): void {
  if (!rounded?.size) return;
  const names = attributeNames(type, pass.sourceSchema);
  for (const [index, values] of rounded) {
    const attribute = names[index] ?? String(index);
    const where = `Attribute ${attribute} of #${id} (${IFC_ENTITY_NAMES[type.toUpperCase()] ?? type})`;
    for (const { given, digits } of values) {
      pass.roundedValues.push({
        entityId: id, recordId: id, attribute, written: digits, message: changedValueMessage(where, given, digits, 'attribute'),
      });
    }
  }
}

/** The changes that are still in the finished `lines`, in the order given. `idOf` is the id a change's record has there. */
export function changesInFile<T extends ChangedValue>(changes: readonly T[], lines: Iterable<string>, schema: IfcSchemaVersion, idOf: (change: T) => number): T[] {
  if (changes.length === 0) return [];
  const wanted = new Set(changes.map(idOf));
  /** Record and attribute → how often the slot holds each whole number (`null`: it has no value). */
  const slots = new Map<number, Map<string, string>>();
  for (const line of lines) {
    const id = stepRecordId(line);
    if (id === null || !wanted.has(id)) continue;
    const record = readStepSlots(line);
    if (record) slots.set(id, new Map(attributeNames(record.type, schema).map((name, index) => [sameName(name), record.slots[index] ?? ''])));
  }
  const held = new Map<string, Map<string, number>>();
  return changes.filter((change) => {
    const id = idOf(change);
    const slot = slots.get(id)?.get(sameName(change.attribute));
    if (slot === undefined) return false;
    if (change.written === null) return slot.trim() === '$';
    const key = `${id} ${change.attribute}`;
    let counts = held.get(key);
    if (!counts) {
      held.set(key, counts = new Map());
      for (const [digits] of slot.replace(/'(?:[^']|'')*'/g, "''").matchAll(/(?<![\w#.+-])[+-]?\d+(?![\w.])/g)) counts.set(digits, (counts.get(digits) ?? 0) + 1);
    }
    const left = counts.get(change.written) ?? 0;
    counts.set(change.written, left - 1);
    return left > 0;
  });
}

/** Adds the rounded values of the finished file to its warnings. */
export function reportRoundedRecords(pass: ExportPass): void {
  const changes = pass.converting ? changesInFile(pass.roundedValues, pass.entities, pass.schema, (change) => change.recordId) : pass.roundedValues;
  for (const change of changes) {
    pass.warnings.push(change.message);
    pass.changedValues.push(change);
  }
}
