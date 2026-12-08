/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The live members of each source property set an export regenerates
 * (#12585): every member the session did not delete, in set order, under the
 * name the session gives it (a Name edit, by name or by position, renames it;
 * one that clears the Name leaves the source name on a member that is no
 * longer the property it names). Base rows carry no member ids, and whether a base lists a deleted or renamed
 * member depends on the extractor that read it, so the rows of a set the
 * session renamed or deleted a member of are rebuilt from these members by id.
 * The reused atoms, enumerations and units are collected from the same list,
 * so every row lines up with the member it came from. Twin of
 * `rust/export/src/step_log/live_members.rs`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySet } from '@ifc-lite/data';
import { extractPsetMemberRows } from '@ifc-lite/parser';
import { type PropertySetContext, getPropertyIdsInSet } from './step-property-set-readers.js';
import { attributeEdit } from './step-pset-copy-on-write.js';

/** `IfcProperty.Name`: a positional edit of this slot renames the member. */
const PROPERTY_NAME_SLOT = 0;

/** A live source member of a set: its express id, the name its regenerated row carries, and whether the session cleared its Name. */
export interface LiveMember { readonly id: number; readonly name: string; readonly cleared: boolean }

/** Set name → its live members in set order. A set name left out reuses nothing from its source. */
export type LiveMembers = ReadonlyMap<string, readonly LiveMember[]>;

/**
 * The live members of each set name one source set carries among `offers`,
 * and the base of `entityId`'s sets (`sourceBase`, else the view's own) with
 * the rows of every set the session renamed or deleted a member of rebuilt
 * from those members. A set whose name the base lists twice is left out, so
 * it reuses nothing.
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
  const sets = new Map<string, number | null>();
  for (const [name, id] of offers) sets.set(name, sets.has(name) && sets.get(name) !== id ? null : id);
  let base: PropertySet[] | undefined;
  for (const [setName, setId] of sets) {
    if (setId === null) continue;
    const members: LiveMember[] = [];
    let touched = false;
    for (const id of getPropertyIdsInSet(ctx, setId)) {
      // @raw-entity-enumeration-ok point lookup for a source member's decoded Name
      const ref = ctx.dataStore.entityIndex.byId.get(id);
      const record = ref && ctx.isReadableSourceRef(ref) ? extractor.extractEntity(ref) : null;
      if (!record) continue;
      const source = record.attributes[0];
      const edit = attributeEdit(view, id, PROPERTY_NAME_SLOT, 'Name');
      const cleared = edit !== undefined && (typeof edit !== 'string' || edit === '');
      const name = edit === undefined || cleared ? source : edit;
      const gone = deleted(id);
      touched ||= edit !== undefined || gone;
      if (!gone && typeof name === 'string' && name !== '') members.push({ id, name, cleared });
    }
    if (touched) {
      const current = base ?? sourceBase ?? readBase?.();
      if (!current) continue;
      base ??= [...current];
      const at = base.findIndex((set) => set.name === setName);
      if (at < 0 || base.some((set, i) => i > at && set.name === setName)) continue;
      base[at] = { ...base[at], properties: extractPsetMemberRows(ctx.dataStore, extractor, setId, members) };
    }
    live.set(setName, members);
  }
  return { base: base ?? sourceBase, live };
}
