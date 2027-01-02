/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a rename took from a set that the element or type no longer has (#15377).
 *
 * A set `P` is renamed to `Q`, or one of its properties is moved out before `P`
 * is deleted. Then another set `P` is attached and edited. The first set is
 * detached by its record, so it is not among the sources that the writer finds
 * by name, and the name `P` now means the other set. The moved properties are
 * found by their record ids here, and `Q` keeps the identity of the first set.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { isEditedMember, memberRecord, type LiveMember, type UnwritableMember } from './step-pset-live-members.js';
import { getPropertyIdsInSet, type PropertySetContext } from './step-property-set-readers.js';
import type { SetOffer } from './step-reattached-psets.js';

const PROPERTY_CLASS = /^IFC(PROPERTY\w+VALUE|COMPLEXPROPERTY)$/i;

interface DetachedSource { readonly name: string; readonly setId: number; readonly relIds: number[] }

export interface DetachedRenameSources {
  /** The record `id` of a property that had the name `name` when a rename moved it. */
  member(id: number, name: string, setName: string): LiveMember | undefined;
  /** Only these names need detached-record recovery instead of ordinary scalar fallback. */
  readonly detachedNames: ReadonlySet<string>;
  /** Name of a set that was renamed as a whole → the detached set it was. */
  readonly whole: ReadonlyMap<string, DetachedSource>;
  /** Earlier names of such sets that now belong to another set. */
  readonly reusedNames: ReadonlySet<string>;
  /** Edits of the moved records that cannot be written, by set name. */
  readonly unwritable: ReadonlyMap<string, readonly UnwritableMember[]>;
}

/** `offers`: the sets that were detached from `entityId` by record. `sets`: those to write. */
export function detachedRenameSources(
  ctx: PropertySetContext, view: MutablePropertyView, entityId: number,
  sets: ReturnType<MutablePropertyView['getForEntity']>, offers: readonly SetOffer[],
): DetachedRenameSources {
  const unwritable = new Map<string, UnwritableMember[]>();
  const refuse = (setName: string, entry: UnwritableMember) => {
    const entries = unwritable.get(setName);
    if (entries) entries.push(entry);
    else unwritable.set(setName, [entry]);
  };

  const byRecord = new Map<number, DetachedSource>();
  for (const [name, setId, relId] of offers) {
    let source = byRecord.get(setId);
    if (!source) byRecord.set(setId, source = { name, setId, relIds: [] });
    if (relId !== undefined) source.relIds.push(relId);
  }

  // A journal can come from a different file with the same record numbers.
  // Index only members of sets actually detached from this owner.
  const members = new Map<string, Set<number>>();
  function belongsTo(id: number, name: string): boolean {
    let ids = members.get(name);
    if (!ids) {
      ids = new Set<number>();
      for (const source of byRecord.values()) {
        if (source.name !== name) continue;
        try {
          for (const memberId of getPropertyIdsInSet(ctx, source.setId)) ids.add(memberId);
        } catch (error) {
          refuse(name, { id: source.setId, name: '', setLevel: true, error });
        }
      }
      members.set(name, ids);
    }
    return ids.has(id);
  }

  const whole = new Map<string, DetachedSource>(), reusedNames = new Set<string>();
  for (const set of sets) {
    const from = set.renamedFrom;
    if (!from) continue;
    const namesakes = [...byRecord.values()].filter(source => source.name === from);
    // Replacing HasPropertySets can leave the mask in place even when the
    // original set has been removed from the type's current list.
    if (!namesakes.length && view.isPropertySetDeleted?.(entityId, from) !== false) continue;
    const moved = new Set<number>();
    for (const { name } of set.properties) {
      const origin = view.getPropertyMutation?.(entityId, set.name, name)?.renamedFrom;
      if (origin?.psetName === from && origin.sourceId !== undefined) moved.add(origin.sourceId);
    }
    const own = namesakes.filter(({ setId }) => {
      if (!moved.size) return true;
      try {
        return getPropertyIdsInSet(ctx, setId).some(id => moved.has(id));
      } catch (error) {
        // swallow-ok: preserved on unwritable so refuseUnwritableMembers refuses if regenerated on an emitted host (#12585)
        if (namesakes.length === 1) refuse(from, { id: setId, name: '', setLevel: true, error });
        return namesakes.length === 1;
      }
    });
    // A type can replace P before renaming the replacement. If none of
    // the moved members belong to the removed P, keep the live P → Q map.
    if (namesakes.length && !own.length) continue;
    reusedNames.add(from);
    if (own.length === 1) whole.set(set.name, own[0]);
  }

  const member = (id: number, name: string, setName: string): LiveMember | undefined => {
    const extractor = ctx.entityExtractor;
    if (!extractor || view.isDeleted?.(id) === true || !belongsTo(id, setName)) return undefined;
    const edited = isEditedMember(view, id);
    const read = memberRecord(ctx, extractor, view, id, edited);
    if (!read.record || !PROPERTY_CLASS.test(read.record.type)) return undefined;
    // An id alone could be one of another file.
    if (read.name !== name && !(edited && memberRecord(ctx, extractor, view, id, false).name === name)) return undefined;
    if (read.error !== undefined) {
      // The unedited record identifies the failed edit. Reusing it would suppress the error in a delta (#13362).
      refuse(setName, { id, name: read.name, error: read.error });
      return undefined;
    }
    return { id, name: read.name, record: read.record, ...(view.getNewEntity?.(id) && { reusable: false }) };
  };
  return { member, whole, reusedNames, unwritable, detachedNames: new Set(offers.map(([name]) => name)) };
}
