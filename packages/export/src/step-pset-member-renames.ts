/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Source property members the session RENAMED or DELETED (#12585). A Name edit
 * on an `IfcProperty` record (named `Name`, or positional slot 0) changes which
 * property the member is: the regenerated set lists it under its new name, an
 * edit under its old name is a different property, and an edit under its new
 * name is this one. A deleted member is not listed at all, so the set's rows follow
 * the live members its reused atoms and units are collected from. Twin of
 * `rust/export/src/step_log/renames.rs`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySet } from '@ifc-lite/data';
import { type PropertySetContext, getPropertyIdsInSet } from './step-property-set-readers.js';
import { PROPERTY_NAME_SLOT, attributeEdit } from './step-pset-copy-on-write.js';

/** Set name → source member id → the Name the session gave it. */
export type MemberRenames = ReadonlyMap<string, ReadonlyMap<number, string>>;

/** The Name the session gave member `id`, when its Name edit is a non-empty string. */
function renamedTo(view: MutablePropertyView, id: number): string | undefined {
  const value = attributeEdit(view, id, PROPERTY_NAME_SLOT, 'Name');
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The base of `entityId`'s sets (`sourceBase`, else the view's own, read only
 * when a member was renamed or deleted) with the renamed members of each
 * edited set listed under their new names and the deleted ones left out, and
 * the renames that applied. Only a set name one source set carries among
 * `offers` is changed, and only when the base lists that set's readable, named
 * members in set order, each under its source name or its new one (a
 * view-aware extractor already reads the new one and leaves out the deleted);
 * any other set keeps its rows as the base lists them.
 */
export function renameBaseMembers(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  offers: ReadonlyArray<readonly [string, number]>,
  sourceBase: PropertySet[] | undefined,
): { base: PropertySet[] | undefined; renames: MemberRenames } {
  const renames = new Map<string, Map<number, string>>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPositionalMutationsForEntity !== 'function'
    || typeof view.getAttributeMutationsForEntity !== 'function'
    || typeof view.getBasePropertiesForEntity !== 'function') return { base: sourceBase, renames };
  const deleted = (id: number) => typeof view.isDeleted === 'function' && view.isDeleted(id);
  const sets = new Map<string, number | null>();
  for (const [name, id] of offers) sets.set(name, sets.has(name) && sets.get(name) !== id ? null : id);
  let base: PropertySet[] | undefined;
  for (const [setName, setId] of sets) {
    if (setId === null) continue;
    const ids = getPropertyIdsInSet(ctx, setId);
    const newNames = ids.map((id) => renamedTo(view, id));
    if (ids.every((id, i) => newNames[i] === undefined && !deleted(id))) continue;
    let members: Array<{ id: number; source: string; name: string | undefined }> = [];
    ids.forEach((id, i) => {
      // @raw-entity-enumeration-ok point lookup for a source member's decoded Name
      const ref = ctx.dataStore.entityIndex.byId.get(id);
      const source = ref && ctx.isReadableSourceRef(ref) ? extractor.extractEntity(ref)?.attributes[0] : undefined;
      if (typeof source === 'string' && source !== '') members.push({ id, source, name: newNames[i] });
    });
    base ??= [...(sourceBase ?? view.getBasePropertiesForEntity(entityId))];
    const at = base.findIndex((set) => set.name === setName);
    const set = base[at];
    if (!set || base.some((s, i) => i > at && s.name === setName)) continue;
    // A view-aware base leaves out the members the session deleted; a source base lists them.
    if (set.properties.length !== members.length) members = members.filter((m) => !deleted(m.id));
    if (set.properties.length !== members.length
      || set.properties.some((p, i) => p.name !== members[i].source && p.name !== members[i].name)) continue;
    const rows = set.properties.map((p, i) => ({ p, m: members[i] })).filter(({ m }) => !deleted(m.id));
    base[at] = { ...set, properties: rows.map(({ p, m }) => ({ ...p, name: m.name ?? m.source })) };
    const renamed = members.filter((m) => m.name !== undefined && !deleted(m.id));
    if (renamed.length > 0) renames.set(setName, new Map(renamed.map((m) => [m.id, m.name!])));
  }
  return { base: base ?? sourceBase, renames };
}
