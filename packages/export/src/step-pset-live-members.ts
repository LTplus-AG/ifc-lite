/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The live members of each source property set an export regenerates
 * (#12585): every member the set lists once the session's edits apply
 * (`getPropertyIdsInSet`), less the ones it deleted, each read from the record
 * the export writes for it (`nativeSetLine`, a created member's included), so its name, class, value, data type and unit are
 * the edited ones. A member with no Name is not a property and is left out.
 * Base rows carry no member ids, and a host's base may read the source rather
 * than the edits, so the rows of a set whose membership or members the session
 * edited are rebuilt from these records by id. The reused atoms, enumerations
 * and units are collected from the same list, so every row lines up with the
 * member it came from. Twin of `rust/export/src/step_log/live_members.rs`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySet } from '@ifc-lite/data';
import { type EntityExtractor, type IfcEntity, extractPsetMemberRows } from '@ifc-lite/parser';
import { type PropertySetContext, getPropertyIdsInSet } from './step-property-set-readers.js';
import { decodeNativeSetLine, nativeSetLine } from './step-native-set-record.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { attributeEdit } from './step-pset-copy-on-write.js';

/** `IfcPropertySet.HasProperties`: an edit of this slot changes the set's membership. */
const HAS_PROPERTIES_SLOT = 4;

/** A live member of a set: its express id, its Name and its record as the export writes it. */
export interface LiveMember { readonly id: number; readonly name: string; readonly record: IfcEntity }

/** Set name → its live members in set order. A set name left out reuses nothing from its source. */
export type LiveMembers = ReadonlyMap<string, readonly LiveMember[]>;

/**
 * Member `id` as the export writes it, as `currentSetLine` reads a set; `null`
 * when it is unreadable. A source member whose edits cannot be written reads as
 * its source record, so it stays referenced and the writer reports the edit.
 */
function memberRecord(ctx: PropertySetContext, extractor: EntityExtractor, view: MutablePropertyView, id: number, edited: boolean): IfcEntity | null {
  // @raw-entity-enumeration-ok point lookup: an unedited source member is its own source record
  const ref = ctx.dataStore.entityIndex.byId.get(id);
  const source = () => (ref && ctx.isReadableSourceRef(ref) ? extractor.extractEntity(ref) : null);
  if (!edited) return source();
  try {
    const named = new Map((view.getAttributeMutationsForEntity?.(id) ?? []).map((m) => [m.name, m.value]));
    return decodeNativeSetLine(nativeSetLine(ctx, id, ctx.dataStore.schemaVersion as IfcSchemaVersion, named), id);
  } catch {
    // swallow-ok: an edit with no STEP spelling fails the export where the member is written, not here
    return source();
  }
}

/**
 * The live members of each set name one source set carries among `offers`,
 * and the base of `entityId`'s sets (`sourceBase`, else the view's own) with
 * the rows of every set whose membership, or one of whose members, the
 * session edited or deleted rebuilt from those members. A set whose name the
 * base lists twice is left out, so it reuses nothing.
 */
export function liveSetMembers(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  offers: ReadonlyArray<readonly [string, number]>,
  sourceBase: PropertySet[] | undefined,
): { base: PropertySet[] | undefined; live: LiveMembers } {
  const live = new Map<string, LiveMember[]>();
  const extractor = ctx.entityExtractor;
  if (!extractor) return { base: sourceBase, live };
  const readBase = typeof view.getBasePropertiesForEntity === 'function' ? () => view.getBasePropertiesForEntity(entityId) : null;
  const deleted = (id: number) => typeof view.isDeleted === 'function' && view.isDeleted(id);
  // A created member, or one the session retyped or edited by name or position. Probed: callers pass partial, duck-typed views.
  const edited = (id: number) => !!view.getNewEntity?.(id) || !!view.getEntityTypeMutation?.(id)
    || (view.getAttributeMutationsForEntity?.(id).length ?? 0) > 0 || (view.getPositionalMutationsForEntity?.(id)?.size ?? 0) > 0;
  const sets = new Map<string, number | null>();
  for (const [name, id] of offers) sets.set(name, sets.has(name) && sets.get(name) !== id ? null : id);
  let base: PropertySet[] | undefined;
  for (const [setName, setId] of sets) {
    if (setId === null) continue;
    const members: LiveMember[] = [];
    let touched = attributeEdit(view, setId, HAS_PROPERTIES_SLOT, 'HasProperties') !== undefined;
    for (const id of getPropertyIdsInSet(ctx, setId)) {
      const gone = deleted(id);
      const changed = !gone && edited(id);
      touched ||= gone || changed;
      const record = gone ? null : memberRecord(ctx, extractor, view, id, changed);
      const name = record?.attributes[0];
      if (record && typeof name === 'string' && name !== '') members.push({ id, name, record });
    }
    if (touched) {
      const current = base ?? sourceBase ?? readBase?.();
      if (!current) continue;
      base ??= [...current];
      const at = base.findIndex((set) => set.name === setName);
      if (at < 0 || base.some((set, i) => i > at && set.name === setName)) continue;
      base[at] = { ...base[at], properties: extractPsetMemberRows(ctx.dataStore, extractor, setId, members.map((m) => m.record)) };
    }
    // The Rust writer offers only source sets, so a created set reuses none of the members created with it.
    live.set(setName, view.getNewEntity?.(setId) ? members.filter((m) => !view.getNewEntity?.(m.id)) : members);
  }
  return { base: base ?? sourceBase, live };
}
