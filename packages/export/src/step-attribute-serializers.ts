/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two per-slot serialize helpers `step-attribute-mutations.ts`'s
 * source-buffer pipeline and `step-overlay-attribute-overrides.ts`'s
 * overlay-created pipeline both go through — the single point where a named
 * or positional override becomes a STEP token. Split out of
 * `step-attribute-mutations.ts` (#3184).
 */

import { earlierSelect, type SelectSource } from './step-earlier-select.js';
import type { NoteWhole } from './rounded-records.js';
import { IFC_ENTITY_NAMES, isCompleteStepNumericLiteral } from '@ifc-lite/data';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { getAggregateSlots, getEnumTypedSlots, getNonemptyListSlots, getOptionalListSlots, getRefListTypedSlots, getStringTypedSlots, serializeEnumToken, serializeStringSlot } from './attribute-slot-types.js';
import { getWholeTypedSlots, isLiteralMarker, isTypedMarker, negativeQuantitySlot, notANumberReason, typeRegistry } from './attribute-real-slots.js';
import { serializeNamedSelectSlot, serializeAuthoredSelectSlot } from './select-qualification.js';
import {
  toStepReal,
  serializeAttributeValue,
  serializeSlotValue,
  stepIntegerDigits,
  tokenIsRealLiteral,
} from './step-serialization.js';
import type { IfcSchemaVersion } from './schema-converter.js';

/** Told of an attribute edit that was not written, and why. The reason starts with the value. */
export type OnRejected = (attrName: string, reason: string) => void;

/** The reason for a value {@link serializeNamedAttribute} or {@link serializePositionalOverride} refuses. */
export function notANumber(value: unknown, real: boolean): string {
  return notANumberReason(value, real);
}

/** The reason for a value refused by a schema LIST/SET/ARRAY entity-reference slot (#15337). */
export function invalidRefList(value: string): string {
  return `${JSON.stringify(value)} is not a valid STEP reference list`;
}

function normalizeStepRef(token: string): string | null {
  if (!/^#\d+$/.test(token)) return null;
  return token.replace(/^#0+(?=\d)/, '#');
}

function serializeRefListSlot(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '*') return '*';
  const single = normalizeStepRef(trimmed);
  if (single !== null) return `(${single})`;
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return '()';
    const items: string[] = [];
    for (const part of inner.split(',')) {
      const normalized = normalizeStepRef(part.trim());
      if (normalized === null) return null;
      items.push(normalized);
    }
    return `(${items.join(',')})`;
  }
  return null;
}

/** The reason for a name the class does not have in the schema of the file (#14967). */
export function noSuchAttribute(value: string, entityType: string, schemaVersion: IfcSchemaVersion): string {
  return `${JSON.stringify(value)} has no place, because ${IFC_ENTITY_NAMES[entityType.toUpperCase()] ?? entityType} has no such attribute in ${schemaVersion}`;
}

/**
 * Serialize one NAMED attribute override into its slot — the single point
 * both the source-buffer rewrite and the overlay-created rewrite go through.
 *
 * `serializeAttributeValue` decides the STEP form by reading the token being
 * replaced, which is sound only while that token carries type information. A
 * `$` slot carries none, and both paths have plenty: a source record's
 * optional attributes are `$`, and overlay-created records pad missing slots
 * with `$`. So the declared type decides first, and inference is the fallback
 * for slots the schema does not classify (references, SELECTs, numerics),
 * where reading the old token is exactly the right heuristic.
 *
 * Before this REAL check existed, "the declared type decides first" was true
 * for enum/string slots only — a REAL-backed slot (`IfcMapConversion.
 * OrthogonalHeight`, any other `IfcLengthMeasure`/`IfcReal`-typed attribute)
 * fell straight to `serializeAttributeValue`'s token inference, which quotes
 * anything it cannot recognize as numeric. A schema-legal `$` placeholder
 * carries no digits to recognize, so setting such a field for the first time
 * wrote `'12345'` in a slot ISO 10303-21 requires to be an unquoted REAL —
 * silently invalid output (#2724, LTplus-AG/ifc-lite#2475).
 */
export function serializeNamedAttribute(
  entityType: string,
  index: number,
  value: string,
  currentToken: string,
  realSlots: ReadonlySet<number>,
  schemaVersion: IfcSchemaVersion,
  note?: NoteWhole,
  countSchema?: IfcSchemaVersion,
  onReason?: (reason: string) => void,
): string | null {
  // The named API supplies a string. Only a list of references has an
  // unambiguous spelling here. Other lists need a positional array (#15337).
  if (getAggregateSlots(entityType, schemaVersion).has(index)) {
    const refuse = (reason: string) => onReason?.(`${reason}. An earlier value may be missing if the edit history is incomplete.`);
    const points = entityType.toUpperCase() === 'IFCOFFSETCURVEBYDISTANCES' && index === 1;
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === '$') {
      if (getOptionalListSlots(entityType, schemaVersion).has(index)) return '$';
      refuse(`${JSON.stringify(value)} cannot clear a required list`);
      return null;
    }
    if (!points && getRefListTypedSlots(entityType, schemaVersion).has(index)) {
      const token = serializeRefListSlot(value);
      if (token === '()' && getNonemptyListSlots(entityType, schemaVersion).has(index)) {
        refuse(`${JSON.stringify(value)} is empty and this list requires entries`);
        return null;
      }
      if (token === null) refuse(invalidRefList(value));
      return token;
    }
    // Retain the diagnostic for refused numeric edits and OffsetValues (#15069).
    if ((points || realSlots.has(index)) && !Number.isFinite(Number(value))) refuse(notANumber(value, true));
    else refuse(`${JSON.stringify(value)} is not a STEP list; use a positional array`);
    return null;
  }
  const reason = negativeQuantitySlot(entityType, index, value);
  if (reason) {
    onReason?.(reason);
    return null;
  }
  if (getEnumTypedSlots(entityType, schemaVersion).has(index)) return serializeEnumToken(value);
  if (getStringTypedSlots(entityType, schemaVersion).has(index)) return serializeStringSlot(value);
  const selectResult = serializeNamedSelectSlot(entityType, index, value, {
    note,
    registry: typeRegistry(schemaVersion, countSchema),
  });
  if (selectResult.kind === 'written') return selectResult.token;
  if (selectResult.kind === 'rejected') {
    onReason?.(selectResult.reason);
    return null;
  }
  if (realSlots.has(index)) {
    const trimmed = value.trim();
    if (trimmed === '') return '$';
    const numberValue = Number(trimmed);
    if (Number.isFinite(numberValue)) return toStepReal(numberValue);
    // A non-numeric value in a REAL slot used to fall through and be QUOTED,
    // producing the same ISO 10303-21 violation #2725 exists to prevent
    // (#2741). `StoreEditor.setAttribute` takes a string, so any UI text
    // field bound to a georeferencing REAL can deliver one; it does not need
    // a corrupt file.
    //
    // `null` means "leave the slot as the file had it". Simply returning
    // `currentToken` here would stop the invalid output but SILENTLY DISCARD
    // the edit - the exporter would then claim a modification it did not
    // carry, which is the exact misreport #2723/#2724/#2726 were written to
    // pin. The caller turns this into a warning, so a dropped edit is visible
    // rather than inferred from absence.
    onReason?.(notANumber(value, true));
    return null;
  }
  const whole = getWholeTypedSlots(entityType, schemaVersion, countSchema).get(index) === 'scalar';
  // Before IFC4X3 a count may have a fraction, but it is a number there too.
  if (whole || getWholeTypedSlots(entityType, schemaVersion, 'IFC4X3').get(index) === 'scalar') {
    const trimmed = value.trim();
    if (trimmed === '') return '$';
    if (trimmed === '$' || trimmed === '*') return trimmed;
    // Text is refused as in a REAL slot, and the slot stays as it was (#15053).
    if (!isCompleteStepNumericLiteral(trimmed)) {
      onReason?.(notANumber(value, false));
      return null;
    }
    // No double holds `1e400`: refused, as in a REAL slot.
    if (!whole && !Number.isFinite(Number(trimmed))) {
      onReason?.(notANumber(value, false));
      return null;
    }
    // Only a number tells how to write another one: `$` would have it quoted.
    if (!whole) return serializeAttributeValue(value, isCompleteStepNumericLiteral(currentToken.trim()) ? currentToken : '0.', note);
    const digits = stepIntegerDigits(trimmed);
    // From 1e21 on only a REAL could be written, which is not valid here (#14817).
    if (digits === null) throw new Error(`Cannot write ${Number(value)} as a STEP INTEGER: it is not a finite value below 1e21`);
    note?.(value, digits);
    return digits;
  }
  return serializeAttributeValue(value, currentToken, note);
}

/**
 * Serialize one positional override, composing the schema-aware passes:
 * explicit `{ real }`/`{ typed }` marker → SELECT auto-qualification
 * (`IFCBOOLEAN(.T.)`) → REAL forcing. For REAL forcing the current source
 * token is a secondary signal: replacing a value that was already a REAL
 * (`0.4`, `1.5E-7`) keeps it REAL even for entities the XSD index doesn't
 * cover, so a whole-number edit can't silently downgrade the slot.
 */
export function serializePositionalOverride(
  entityType: string,
  index: number,
  value: IfcAttributeValue,
  currentToken: string,
  realSlots: ReadonlySet<number>,
  schemaVersion: IfcSchemaVersion,
  note?: NoteWhole,
  countSchema?: IfcSchemaVersion,
  onRejected?: (reason: string) => void,
  source?: SelectSource,
): string | null {
  const reason = negativeQuantitySlot(entityType, index, value);
  if (reason) {
    onRejected?.(reason);
    return null;
  }
  const form = { note, registry: typeRegistry(schemaVersion, countSchema) };
  const qualified = serializeAuthoredSelectSlot(entityType, index, value, form);
  if (qualified.kind === 'written') return qualified.token;
  if (qualified.kind === 'rejected') {
    onRejected?.(qualified.reason);
    return earlierSelect(source, entityType, index, value, form);
  }
  if (isTypedMarker(value) && !isLiteralMarker(value)) return serializeSlotValue(value, form);
  const whole = getWholeTypedSlots(entityType, schemaVersion, countSchema).has(index);
  const real = !whole && (realSlots.has(index) || tokenIsRealLiteral(currentToken));
  const number = !whole && !real && getWholeTypedSlots(entityType, schemaVersion, 'IFC4X3').has(index);
  let rejected: { value: unknown } | undefined;
  const token = serializeSlotValue(value, {
    ...form,
    real,
    whole,
    number,
    reject: (bad) => { if (!rejected) rejected = { value: bad }; },
  });
  if (rejected) {
    onRejected?.(notANumber(rejected.value, realSlots.has(index)));
    return null;
  }
  return token;
}
