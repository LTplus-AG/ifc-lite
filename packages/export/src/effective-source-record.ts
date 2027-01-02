/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One source record as `StepExporter` will write it: the view's pending
 * retype, named and positional edits applied by THE exporter pipeline
 * (`applySourceLineMutations`), not by a second serializer.
 *
 * A read model that wants to agree with `bim.export.ifc()` byte for byte
 * (the cost read model, #4857) reads this text instead of re-deriving what
 * each edit kind serializes to — an enum slot written `.ADD.`, a positional
 * `AppliedValue`, a retyped class keyword, the `index >= args.length` skip on
 * a truncated record. Every one of those is decided here, once.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { applySourceLineMutations } from './step-attribute-mutations.js';
import { serializeAttributeSlot, serializeEntityArgs } from './attribute-real-slots.js';
import { noteSlot, refuseUnwritable, retypeRoundedSlots, type RoundedSlots } from './rounded-records.js';
import { namedAfterRetype, positionalsAfterRetype, retypeArgTokens } from './retype.js';
import { applyOverlayEntityOverrides } from './step-overlay-attribute-overrides.js';
import type { IfcSchemaVersion } from './schema-converter.js';

export interface EffectiveSourceRecord {
  /** The record text the exporter writes (the source text when no edit reaches it). */
  text: string;
  /**
   * Pending edits the exporter DECLINES to write for this record, each as the
   * reason it gives: a record whose argument list does not scan, a
   * non-numeric value for a REAL-typed slot, or a name the class does not have
   * in the schema of the file. The exporter keeps the source
   * slot and warns; a reader must say so too rather than report the source
   * value as if no edit were pending.
   */
  notWritten: string[];
  /**
   * True when the source record had pending edits that the exporter dropped
   * because the record's argument list does not scan (`undefined` means `false`).
   */
  unreadable?: boolean;
}

export function effectiveSourceRecord(
  view: MutablePropertyView,
  expressId: number,
  sourceText: string,
  sourceType: string,
  schemaVersion: string | undefined,
): EffectiveSourceRecord {
  const named = new Map(view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => [name, value]));
  const notWritten: string[] = [];
  const result = applySourceLineMutations(
    view,
    expressId,
    sourceText,
    sourceType,
    named,
    (schemaVersion as IfcSchemaVersion | undefined) || 'IFC4',
    true,
    (name, reason) => notWritten.push(`${name} = ${reason}`),
  );
  if (result.unreadable) notWritten.push('the record\'s argument list does not scan, so no pending edit can be placed');
  return { text: result.text, notWritten, unreadable: result.unreadable };
}

/**
 * An overlay-CREATED entity's record, exactly as `StepExporter` — via
 * `writeOverlayCreatedEntities` — will write it: the authored attributes,
 * re-laid-out for a pending retype, then every attribute/positional edit made
 * AFTER the create applied on top. Extracted from `effectiveAppearanceRecord`
 * (#4857 PR A) so a reader that wants an overlay-created entity to read
 * exactly as the exported file will state it — the cost read model
 * (`CostMutationOverlay.created()`), so an authored `IfcCostItem` is visible
 * to `bim.cost` before the model is ever exported — goes through the same one
 * writer `effectiveAppearanceRecord` already used, rather than a second
 * re-implementation of retype + override layering.
 *
 * Returns `null` when `expressId` names no overlay-created entity (nothing to
 * report — the caller falls back to the source-record path). Throws when an
 * authored argument list with post-create overrides does not scan into slots,
 * matching `writeOverlayCreatedEntities`.
 */
export function effectiveCreatedRecord(
  view: MutablePropertyView,
  expressId: number,
  schemaVersion: string | undefined,
): { type: string; text: string; notWritten: string[] } | null {
  const created = view.readNewEntity?.(expressId) ?? view.getNewEntity(expressId);
  if (!created) return null;
  const schema = (schemaVersion as IfcSchemaVersion | undefined) || 'IFC4';
  const named = new Map(view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => [name, value]));
  let positional = typeof view.getPositionalMutationsForEntity === 'function'
    ? view.getPositionalMutationsForEntity(expressId)
    : null;
  const retype = view.getEntityTypeMutation(expressId);
  const type = retype?.newType ?? created.type;
  let args: string;
  let rounded: RoundedSlots = new Map();
  const notWritten: string[] = [];
  const reportRejected = (name: string, reason: string): void => { notWritten.push(`${name} = ${reason}`); };
  if (retype) {
    // Match writeOverlayCreatedEntities: serialize each slot against the authored
    // class before retypeArgTokens so discarded excess tokens do not break scanning.
    const slots = created.attributes.map(
      (value, i) => noteSlot(rounded, i, (note) => serializeAttributeSlot(created.type, i, value, schema, note, undefined, reportRejected)),
    );
    args = retypeArgTokens(slots, created.type, type, retype.predefinedType, schema, reportRejected).tokens.join(',');
    rounded = retypeRoundedSlots(rounded, created.type, type, schema);
    positional = positionalsAfterRetype(positional, retype.newType, schema, reportRejected);
  } else {
    args = serializeEntityArgs(created.type, created.attributes, schema, rounded, undefined, reportRejected);
  }
  if (named.size > 0 || (positional && positional.size > 0)) {
    args = applyOverlayEntityOverrides(
      args, type, retype ? namedAfterRetype(named, retype, schema, reportRejected) : named, positional, schema,
      reportRejected,
      rounded,
      undefined,
      { view, id: expressId },
    );
  }
  refuseUnwritable(rounded);
  const upper = type.toUpperCase();
  return { type: upper, text: `#${expressId}=${upper}(${args});`, notWritten };
}
