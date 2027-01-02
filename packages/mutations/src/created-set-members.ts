/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Members of the property sets that this session created or renamed. */
import type { Property } from '@ifc-lite/data';
import { findMemberIndex } from './overlay-member-index.js';
import { overlayRowKey } from './overlay-row-key.js';
import type { OverlayPropertySet, PropertyOverlayContext } from './property-overlay-ops.js';

/** A set that was renamed without a property reader may have more in the file. It is kept, unseen, so that an export can tell (#14977). */
export const emptiedBlind = (ctx: Pick<PropertyOverlayContext, 'hasPropertyBase'>, set: OverlayPropertySet) => set.renamedFrom !== undefined && !set.properties.length && (set.blindRename === true || !ctx.hasPropertyBase());

// V1 snapshots may contain duplicates. Only the edited name collapses, at its last slot.
// Indexed writes never introduce duplicates. Filtering or restoring gives us a fresh array.
const duplicateSlots = new WeakMap<Property[], Map<string, number>>();
function lastDuplicateSlot(members: Property[], name: string): number | undefined {
  let slots = duplicateSlots.get(members);
  if (!slots) {
    slots = new Map<string, number>();
    for (const [i, p] of members.entries()) {
      if (findMemberIndex(members, p.name) !== i) slots.set(p.name, i);
    }
    duplicateSlots.set(members, slots);
  }
  return slots.get(name);
}

/** Before an edit of `name`: keep only its last slot. */
export function collapseDuplicateMember(set: OverlayPropertySet, name: string): void {
  const members = set.properties, last = lastDuplicateSlot(members, name);
  if (last !== undefined) set.properties = members.filter((p, i) => p.name !== name || i === last);
}

/** Keep the created set in sync with its member rows. Return whether the set was authored here. */
export function removeCreatedProperty(
  sets: PropertyOverlayContext['newPsets'], entityId: number, psetName: string, propName: string, hasPropertyBase: () => boolean,
): boolean {
  const owner = sets.get(entityId), set = owner?.get(psetName);
  if (!owner || !set) return false;
  set.properties = set.properties.filter(p => p.name !== propName);
  if (!set.properties.length && !emptiedBlind({ hasPropertyBase }, set)) {
    owner.delete(psetName);
    if (!owner.size) sets.delete(entityId);
  }
  return true;
}

/** Drop the row of one member, and with a written row the member of a created set. Takes only what it needs, so that an undo does not build the whole overlay context (#15033). */
export function forgetPropertyRow(ctx: Pick<PropertyOverlayContext, 'newPsets' | 'hasPropertyBase' | 'deletePropertyMutation'>, entityId: number, psetName: string, propName: string, written: boolean): void {
  if (written) removeCreatedProperty(ctx.newPsets, entityId, psetName, propName, ctx.hasPropertyBase);
  ctx.deletePropertyMutation(entityId, overlayRowKey(entityId, psetName, propName));
}
