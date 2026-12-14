/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The source enumeration an edited `IfcPropertyEnumeratedValue` keeps
 * (#12552): read from the live member the export writes, so the regenerated
 * member stays enumerated when its new value is one of the enumeration's.
 * Twin of `rust/export/src/step_log/cow.rs` (`edited_source_enumerations`).
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { escapeStepString } from './step-serialization.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { AMBIGUOUS_ENUM_MEMBER } from './step-property-set-generators.js';
import { attributeEdit } from './step-pset-copy-on-write.js';
import type { LiveMember } from './step-pset-live-members.js';

/** An edited `IfcPropertyEnumeratedValue`'s enumeration: its reference, member tokens, optional unedited Unit ref, and any edit-declared dataType. */
export interface SourceEnumeration {
  readonly ref: number;
  readonly tokens: ReadonlyMap<string, string>;
  /** Source `IfcPropertyEnumeration.Unit` reference (slot 2), when present and unedited. */
  readonly unitRef?: number;
  /** Explicit `IfcValue` wrapper declared by the edit (`mutation.dataType`, uppercase), or `null` when the edit declared none. */
  readonly declaredDataType?: string | null;
}

/** `IfcPropertyEnumeration.EnumerationValues`: a positional edit of this slot changes what the enumeration allows. */
const ENUMERATION_VALUES_SLOT = 1;
/** `IfcPropertyEnumeration.Unit`: a positional edit of this slot changes the enumeration's unit. */
const ENUMERATION_UNIT_SLOT = 2;
/** `IfcPropertyEnumeratedValue.EnumerationReference` in every bundled schema. */
const ENUMERATION_REFERENCE_SLOT = 3;

/** The session edited attribute `name` (slot `slot`) of `id`, positionally or by name. */
const attributeEdited = (view: MutablePropertyView, id: number, slot: number, name: string): boolean =>
  attributeEdit(view, id, slot, name) !== undefined;

/** The string-valued `IfcValue` wrappers an enumeration uses: the label, text and descriptive-measure types and the IFC4 date, time and duration types, all `STRING` in the schema. */
const STRING_ENUM_MEMBER = new Set(['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER', 'IFCDESCRIPTIVEMEASURE', 'IFCDATE', 'IFCDATETIME', 'IFCTIME', 'IFCDURATION']);

/**
 * The enumeration of each live member whose record is an `IfcPropertyEnumeratedValue`
 * the session EDITED, by property name. An edit changes the chosen value, not
 * the class: the regenerated member is written back as an enumerated value
 * naming the same `IfcPropertyEnumeration` when the new value is one of that
 * enumeration's values (`IfcPropertyEnumeratedValue` WR1). Only enumerations
 * of string members are carried; any other member kind, a missing
 * enumeration, or a name several live members share (one name-based edit
 * reaches all of them) leaves the property to the single-value path.
 */
export function editedSourceEnumerations(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  members: readonly LiveMember[],
): Map<string, SourceEnumeration> {
  const found = new Map<string, SourceEnumeration>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function'
    || typeof view.getPositionalMutationsForEntity !== 'function'
    || typeof view.getAttributeMutationsForEntity !== 'function'
    || typeof view.isDeleted !== 'function'
    || typeof view.getTypeMutations !== 'function') return found;
  const seen = new Set<string>();
  // getTypeMutations() copies the whole retype map, so take one snapshot per call and only once a member needs it.
  let retypes: ReturnType<MutablePropertyView['getTypeMutations']> | undefined;
  for (const { id: memberId, name, record, reusable, removed } of members) {
    if (removed) continue;
    const mutation = view.getPropertyMutation(entityId, setName, name);
    if (mutation?.renamedFrom?.sourceId !== undefined && mutation.renamedFrom.sourceId !== memberId) continue;
    // One name-based edit reaches every member of that name, so no one of them can say whose enumeration it keeps.
    if (seen.has(name)) { found.delete(name); continue; }
    seen.add(name);
    if (reusable === false) continue;
    if (mutation?.operation !== 'SET' || (mutation.deleteAll && !mutation.renamedFrom) || record.type.toUpperCase() !== 'IFCPROPERTYENUMERATEDVALUE') continue;
    const enumRef = record.attributes[ENUMERATION_REFERENCE_SLOT];
    if (typeof enumRef !== 'number') continue;
    // A member whose own EnumerationReference the session edited is not reused against an enumeration it was pointed at.
    if (attributeEdited(view, memberId, ENUMERATION_REFERENCE_SLOT, 'EnumerationReference')) continue;
    // A member the session retyped stays a single value, even one retyped into an enumerated value.
    if ((retypes ??= view.getTypeMutations()).has(memberId)) continue;
    // An enumeration whose values the same session edited, retyped or deleted is not the one in the source: its allowed values are not these.
    if (view.isDeleted(enumRef) || (retypes ??= view.getTypeMutations()).has(enumRef)
      || attributeEdited(view, enumRef, ENUMERATION_VALUES_SLOT, 'EnumerationValues')) continue;
    // @raw-entity-enumeration-ok point lookup of the source enumeration; a deleted, retyped or edited one was skipped on the lines above
    const enumEntry = ctx.dataStore.entityIndex.byId.get(enumRef);
    if (!enumEntry || !ctx.isReadableSourceRef(enumEntry)) continue;
    const enumAttrs = extractor.extractEntity(enumEntry)?.attributes;
    const members = enumAttrs?.[1];
    if (!Array.isArray(members)) continue;
    const unitRef = !attributeEdited(view, enumRef, ENUMERATION_UNIT_SLOT, 'Unit') && typeof enumAttrs?.[2] === 'number' ? enumAttrs[2] : undefined;
    const declaredDataType = mutation.dataType?.trim().toUpperCase() || null;
    const tokens = new Map<string, string>();
    let writable = true;
    for (const m of members) {
      if (!Array.isArray(m) || m.length !== 2 || typeof m[1] !== 'string'
        || !STRING_ENUM_MEMBER.has(String(m[0]).toUpperCase())) { writable = false; break; }
      const token = `${String(m[0]).toUpperCase()}('${escapeStepString(m[1])}')`;
      // One string under two wrappers (`IFCLABEL('ON')` and `IFCTEXT('ON')`) cannot say which member an edited value is:
      // only that string is marked, so a value naming another member still keeps the enumeration.
      const seenToken = tokens.get(m[1]);
      tokens.set(m[1], seenToken !== undefined && seenToken !== token ? AMBIGUOUS_ENUM_MEMBER : token);
    }
    if (writable && tokens.size > 0) found.set(name, { ref: enumRef, tokens, ...(unitRef !== undefined ? { unitRef } : {}), declaredDataType });
  }
  return found;
}
