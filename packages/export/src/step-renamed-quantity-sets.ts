/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import { readLeadingGuid } from './merged-guid.js';
import { currentSetLine, decodeNativeSetLine, setNameOfLine } from './step-native-set-record.js';
import { entityLineText, getElementQuantityName, getPropertyIdsInSet, type PropertySetContext } from './step-property-set-readers.js';
import { copySetIdentity, setRecordId } from './step-overlay-property-base.js';

/**
 * `sets` of an element under the names the session gives them (#14842).
 *
 * A caller's own quantity extractor may read the file alone. It then still
 * answers with the old name of a renamed set, and the edits made under the new
 * name stand in a second set beside it. The export replaces a set by its current
 * name, so the two become one here: every quantity of the file with the edits on
 * top. An extractor that reads the session gives nothing to bring together.
 *
 * `edited` holds the names the session edited. An edit made under the old name
 * counts for the renamed set, so its current name is added. A set recorded as
 * deleted under its new name is gone, whatever the extractor says.
 */
export function withCurrentSetNames(
  ctx: PropertySetContext,
  entityId: number,
  relationships: readonly { readonly psetId: number }[] | undefined,
  edited: Set<string>,
  sets: QuantitySet[],
): QuantitySet[] {
  let result = sets;
  const setIds = [...new Set(relationships?.map(({ psetId }) => psetId))];
  const renamed = setIds.flatMap(setId => {
    const line = entityLineText(ctx, setId);
    if (line === null) return [];
    // The view lists a set without a name under the empty one.
    const before = setNameOfLine(line, 'IFCELEMENTQUANTITY') ?? '';
    const name = getElementQuantityName(ctx, setId);
    const globalId = readLeadingGuid(line);
    if (name === null || name === before || globalId === null) return [];
    const stale = sets.find(set => set.name === before && set.globalId === globalId);
    return stale ? [{ setId, before, name, stale, owns: new Set(ownNames(ctx, setId)) }] : [];
  });
  for (const { setId, before, name, stale } of renamed) {
    // Such a view gives the edits under the new name to a set that has it in the file.
    const namesakes = setIds.filter(id => !ctx.mutationView?.isQuantitySetDeleted?.(entityId, name, id))
      .map(id => entityLineText(ctx, id))
      .filter(text => text !== null && setNameOfLine(text, 'IFCELEMENTQUANTITY') === name).map(text => memberNames(ctx, text!));
    if (!namesakes.length && ctx.mutationView?.isQuantitySetDeleted?.(entityId, name, setId)) {
      result = result.filter(set => set !== stale);
      continue;
    }
    // Otherwise to one of the sets that got the name: the first one with the quantity, or else the first one.
    const rivals = renamed.filter(other => other.name === name);
    const isOwner = (quantity: string) => (rivals.find(({ owns }) => owns.has(quantity)) ?? rivals[0]).setId === setId;
    // Without a GlobalId it holds the session's edits only, not another set of the file with that name.
    const edits = namesakes.length ? undefined : result.find(set => set.name === name && !set.globalId);
    const quantities = new Map(stale.quantities.map(quantity => [quantity.name, quantity]));
    // One deleted under the new name in another session is still among those of the file.
    for (const quantity of quantities.keys()) {
      if (isOwner(quantity) && !namesakes.some(names => names.has(quantity))
        && ctx.mutationView?.getQuantityMutation?.(entityId, name, quantity)?.operation === 'DELETE') quantities.delete(quantity);
    }
    for (const quantity of edits?.quantities ?? []) if (isOwner(quantity.name)) quantities.set(quantity.name, quantity);
    // A whole-set deletion also touches the old name. Its surviving sibling stays in place (#15076).
    if (edited.has(before) && !ctx.mutationView?.isQuantitySetDeleted?.(entityId, before)) edited.add(name);
    const renamedSet = copySetIdentity(stale, { ...stale, name, quantities: [...quantities.values()] });
    if (setRecordId(renamedSet) === undefined) Object.defineProperty(renamedSet, 'expressId', { value: setId });
    result = result.filter(set => set !== edits || rivals.at(-1)?.setId !== setId)
      .map(set => set === stale ? renamedSet : set);
  }
  return result;
}

/** The names the quantities of a set have now. */
function ownNames(ctx: PropertySetContext, setId: number): unknown[] {
  try {
    return getPropertyIdsInSet(ctx, setId).map(id => {
      const line = currentSetLine(ctx, id);
      return line === null ? undefined : decodeNativeSetLine(line, id).attributes[0];
    });
  } catch {
    // swallow-ok: a record with an edit that cannot be written is refused where it is written (#12585)
    return [];
  }
}

/** The names of the quantities a set record lists, as the file has them. */
function memberNames(ctx: PropertySetContext, setLine: string): Set<unknown> {
  const members = decodeNativeSetLine(setLine, 0).attributes[5];
  return new Set((Array.isArray(members) ? members : []).map(member => {
    const line = typeof member === 'number' ? entityLineText(ctx, member) : null;
    return line === null ? undefined : decodeNativeSetLine(line, member as number).attributes[0];
  }));
}

/**
 * Whether the session deleted the quantity set `setId` of an element. Its name
 * now is `name`, and `sets` are the sets the element still has.
 *
 * A deletion under the old name counts too when the set still had it then
 * (#14842): the rename does not bring the set back. A view that reads the file
 * alone goes on using the old name after the rename, so there the deletion also
 * counts when the view no longer gives the set, unless another set has the old
 * name (`names` are those of the element's sets): then it was about that one.
 */
export function quantitySetDeleted(
  ctx: PropertySetContext,
  entityId: number,
  setId: number,
  name: string | null,
  sets: readonly QuantitySet[],
  names: ReadonlySet<string | null>,
  empty = false,
): boolean {
  if (!name) return ctx.mutationView?.isQuantitySetDeleted?.(entityId, '', setId) === true;
  const deleted = (setName: string) => ctx.mutationView?.isQuantitySetDeleted?.(entityId, setName, setId) === true;
  const line = entityLineText(ctx, setId);
  const before = setNameOfLine(line, 'IFCELEMENTQUANTITY');
  if (line === null || !before || before === name) {
    return deleted(name) || (empty && ctx.mutationView?.isQuantitySetDeleted?.(entityId, name) === true);
  }
  const globalId = readLeadingGuid(line);
  const given = sets.some(set => globalId === null ? set.name === name : set.globalId === globalId);
  if (deleted(name) && !given) return true;
  return (deleted(before) || (empty && ctx.mutationView?.isQuantitySetDeleted?.(entityId, before) === true))
    && (deletedBeforeRename(ctx, entityId, setId, before) || (!given && !names.has(before)));
}

/** Whether the journal has the deletion of `name` ahead of the first new name for the set `setId`. */
function deletedBeforeRename(ctx: PropertySetContext, entityId: number, setId: number, name: string): boolean {
  for (const row of ctx.mutationView?.getMutations?.() ?? []) {
    if (row.entityId === entityId && row.type === 'DELETE_QUANTITY_SET' && row.psetName === name) return true;
    if (row.entityId === setId && (row.attributeName === 'Name' || row.attributeName === '@2')) return false;
  }
  return false;
}
