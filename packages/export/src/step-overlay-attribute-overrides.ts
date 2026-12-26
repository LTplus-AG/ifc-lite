/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Apply overlay attribute + positional overrides to an OVERLAY-CREATED
 * entity's argument list (#2006) — the sibling of `step-attribute-
 * mutations.ts`'s source-buffer pipeline that shares its two serialize
 * helpers (`step-attribute-serializers.ts`). Split out of
 * `step-attribute-mutations.ts` (#3184).
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { schemaAttributeNames } from './schema-attribute-names.js';
import { earlierList } from './step-earlier-list.js';
import { getRealTypedSlots } from './attribute-real-slots.js';
import { noteSlot, type RoundedSlots } from './rounded-records.js';
import { noSuchAttribute, notANumber, serializeNamedAttribute, serializePositionalOverride, type OnRejected } from './step-attribute-serializers.js';
import type { IfcSchemaVersion } from './schema-converter.js';

/**
 * Apply overlay attribute + positional overrides to an OVERLAY-CREATED
 * entity's argument list (#2006).
 *
 * Distinct from {@link applyAttributeMutations} / {@link applyPositionalMutations},
 * which rewrite a line read out of the source buffer. Here the whole line is
 * ours: it was serialized moments ago from the creation payload, so the
 * argument list is the authoring payload's, not the file's. That difference
 * is why this PADS — `entity_create` takes whatever positional list the
 * caller passes, so a wall authored with three arguments still has a real
 * `Tag` slot at index 7, and dropping the edit because the payload was short
 * would be the very data loss this fixes. The source-buffer path must not
 * pad: there a short line means a different schema, and growing a record we
 * did not author would corrupt it.
 *
 * Named and positional overrides resolve to a slot index up front and share
 * ONE padding rule. Two padding rules on one record is how the next bug
 * starts, and the argument for padding — the class is fixed at creation time,
 * so a short payload is partial authoring — never depended on which of the
 * two APIs queued the edit.
 */
export function applyOverlayEntityOverrides(
  argsText: string,
  entityType: string,
  attributeOverrides: Map<string, string> | null,
  positionalOverrides: Map<number, IfcAttributeValue> | null,
  schemaVersion: IfcSchemaVersion,
  onRejected?: OnRejected,
  rounded?: RoundedSlots,
  countSchema?: IfcSchemaVersion,
  source?: { view: MutablePropertyView | null; id: number },
): string {
  const parsed = splitTopLevelStepArguments(argsText);
  if (parsed === null) {
    throw Object.assign(
      new Error('Cannot apply an overlay override to an invalid STEP argument list.'),
      { code: 'STEP_OVERLAY_INVALID_ARGS' as const },
    );
  }
  const args = parsed;
  // By the schema of the file: IFC2X3 orders some classes differently (#14967).
  const attrNames = schemaAttributeNames(entityType, schemaVersion);

  const named: Array<[number, string]> = [];
  for (const [attrName, value] of attributeOverrides ?? []) {
    const index = attrNames.indexOf(attrName);
    if (index >= 0) named.push([index, value]);
    else onRejected?.(attrName, noSuchAttribute(value, entityType, schemaVersion));
  }

  // Grow to the class's FULL declared arity as soon as any override names a
  // declared slot the creation payload never reached. Growing only as far as
  // the edited slot would emit eight arguments for an IfcWall that declares
  // nine: this parser tolerates the truncated record, a schema-validating
  // consumer rejects the file.
  //
  // An index PAST the declared layout is not a slot at all, so it cannot
  // justify growing the record and stays dropped — as does any override on a
  // class neither schema source knows, where there is no arity to grow to.
  let needsPad = named.some(([index]) => index >= args.length);
  if (!needsPad && positionalOverrides) {
    for (const [index] of positionalOverrides) {
      if (index >= args.length && index < attrNames.length) {
        needsPad = true;
        break;
      }
    }
  }
  if (needsPad) {
    while (args.length < attrNames.length) args.push('$');
  }

  // Every `named` index is < attrNames.length by construction, and padding
  // has taken args.length to at least that, so each one lands.
  const realSlots = getRealTypedSlots(entityType, schemaVersion);
  for (const [index, value] of named) {
    let reason: string | undefined;
    const serialized = noteSlot(rounded, index, (note) =>
      serializeNamedAttribute(entityType, index, value, args[index], realSlots, schemaVersion, note, countSchema, (r) => { reason = r; }));
    // Overlay-created entities take the same rejection: a non-numeric REAL is
    // invalid STEP whoever authored the record. The slot keeps the `$` this
    // path padded it with, rather than gaining a quoted string.
    if (serialized === null) {
      onRejected?.(attrNames[index], reason ?? notANumber(value, realSlots.has(index)));
      const list = source && earlierList(source.view, source.id, entityType, schemaVersion, attrNames[index], index);
      if (list !== undefined && !positionalOverrides?.has(index)) {
        positionalOverrides = new Map(positionalOverrides).set(index, list);
      }
      continue;
    }
    args[index] = serialized;
  }

  if (positionalOverrides && positionalOverrides.size > 0) {
    for (const [index, value] of positionalOverrides) {
      if (index < 0 || index >= args.length) continue;
      let rejected: { value: unknown } | undefined;
      const serialized = noteSlot(rounded, index, (note) =>
        serializePositionalOverride(entityType, index, value, args[index], realSlots, schemaVersion, note, countSchema, (bad) => { rejected = { value: bad }; }));
      if (serialized === null) {
        if (rejected) onRejected?.(attrNames[index] ?? String(index), notANumber(rejected.value, realSlots.has(index)));
        continue;
      }
      args[index] = serialized;
    }
  }

  return args.join(',');
}
