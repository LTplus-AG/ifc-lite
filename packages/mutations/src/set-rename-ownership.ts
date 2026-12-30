/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { isBaseSetMasked } from './deleted-set-records.js';
import { recordId } from './detached-sets.js';
import { upsertNamedMember } from './overlay-member-index.js';
import { overlayRowKey } from './overlay-row-key.js';
import { memberHiddenByRemoval, memberId, removedIdentity, removedMemberIds } from './rename-member-visibility.js';
import { computeSetClaims, hiddenIdsForSet } from './same-name-set-claims.js';
import type { SetRenameContext } from './set-rename-edits.js';
import type { PropertyMutation, QuantityMutation } from './types.js';

/** Resolve an edit once to a native quantity set. A file reader can
 * still name a record that has moved away. Prefer a record that kept the
 * address, then one that took it, then the file record if the name is free. */
export function quantityOwners(sets: readonly QuantitySet[], override: (id: number) => string | undefined) {
  const records = new Map<number, QuantitySet>();
  const file = new Map<string, QuantitySet[]>();
  const kept = new Map<string, QuantitySet[]>();
  const moved = new Map<string, QuantitySet[]>();
  function add(index: Map<string, QuantitySet[]>, name: string, set: QuantitySet) {
    const owners = index.get(name);
    if (owners) owners.push(set);
    else index.set(name, [set]);
  }
  for (const set of sets) {
    const id = recordId(set);
    if (id !== undefined) records.set(id, set);
    const name = id === undefined ? set.name : override(id) ?? set.name;
    add(file, set.name, set);
    add(name === set.name ? kept : moved, name, set);
  }
  return {
    file,
    stale: moved.size > 0,
    owner(name: string, member: string, retainedSetId?: number) {
      if (retainedSetId !== undefined) return records.get(retainedSetId);
      const candidates = kept.get(name) ?? moved.get(name) ?? file.get(name);
      return candidates?.find(set => set.quantities.some(q => q.name === member)) ?? candidates?.[0];
    },
  };
}

/** A file-only reader has no base at a moved edit's new address. List the
 * edit there just as setQuantity would, so STEP can join it to the record. */
export function moveFileQuantity(
  ctx: SetRenameContext, owner: number, from: string, to: string, name: string,
  edit: QuantityMutation, base: QuantitySet,
): void {
  let sets = ctx.newQsets.get(owner);
  const previous = sets?.get(from);
  // Even a first edit under a temporary name leaves a synthetic member
  // behind when the set returns to its native name.
  if (sets && previous) {
    previous.quantities = previous.quantities.filter(q => q.name !== name);
    if (!previous.quantities.length) sets.delete(from);
    if (!sets.size) ctx.newQsets.delete(owner);
  }
  if (base.name === to || edit.operation !== 'SET' || edit.value === undefined) return;
  if (!sets) sets = new Map();
  ctx.newQsets.set(owner, sets);
  const target: QuantitySet = sets.get(to) ?? { name: to, quantities: [] };
  const native = base.quantities.find(q => q.name === name);
  upsertNamedMember(target.quantities, {
    name, value: edit.value, type: edit.quantityType ?? native?.type ?? QuantityType.Count,
    unit: edit.unitRemoved ? undefined : edit.unit ?? native?.unit,
  });
  sets.set(to, target);
}

/** A single row may hide a native member on one set and edit a visible namesake on another (#15089). */
export function* propertyRenameEntries(
  ctx: SetRenameContext, owner: number, base: PropertySet[], setId: number, oldName: string,
) {
  const sets = base.filter(s => (recordId(s) === setId || s.name === oldName)
    && !s.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, owner, s));
  const target = sets.find(s => recordId(s) === setId);
  if (!target) return;
  const hidden = hiddenIdsForSet(owner, oldName, ctx.propertyKeysByEntity, ctx.propertyMutations);
  const claims = computeSetClaims(sets, s => s.properties, undefined,
    (_, p) => memberHiddenByRemoval(ctx.propertyMutations.get(overlayRowKey(owner, oldName, p.name)), memberId(p), oldName, hidden));
  const ids = new Set(target.properties.map(memberId));
  for (const key of ctx.propertyKeysByEntity.get(owner) ?? []) {
    const address = ctx.propertyTargets.get(key);
    if (!address || address[0] !== oldName) continue;
    const memberName = address[1];
    const row = ctx.propertyMutations.get(key);
    if (!row) continue;
    const claimant = claims.claimingInstanceForMember.get(oldName)?.get(memberName)
      ?? claims.hiddenOwnerForMember?.get(oldName)?.get(memberName)
      ?? sets[0];
    const removed = removedMemberIds(row);
    if (sets.length === 1 || !removed?.length || !row.renameRemoval) {
      if (claimant === target) yield { key, memberName, propertyMut: row };
      continue;
    }
    // Keep each removal with the record that contains its native id. A SET
    // at the same address follows the reader's visible claimant independently.
    const part = (moving: boolean): PropertyMutation | undefined => {
      const mask = removedIdentity(removed.filter(id => ids.has(id) === moving));
      if ((claimant === target) === moving && (row.operation === 'SET' || row.deleteAll)) {
        const value = { ...row };
        delete value.removedId;
        delete value.removedIds;
        if (!mask) delete value.renameRemoval;
        return { ...value, ...mask };
      }
      return mask && { operation: 'DELETE', renameRemoval: row.renameRemoval, ...mask };
    };
    const propertyMut = part(true);
    if (propertyMut) yield { key, memberName, propertyMut, remaining: part(false) };
  }
}
