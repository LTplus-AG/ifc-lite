/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drops the member rows of a set added in the session that a new set of the
 * same name replaces. A row left behind counts as the earlier value of a member
 * added later, and undo then writes the replaced set's value into the new one
 * (#14667). The replacement's undo snapshot is taken before, with every row.
 *
 * While the file shows a set of that name, the rows are edits of the file's
 * members, and all of them stay.
 */

import { isReadOnly } from './detached-sets.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';
import { targetedMutation } from './same-name-set-claims.js';
import { propertyKey, quantityKey } from './types.js';

export function dropReplacedProperties(ctx: PropertyOverlayContext, entityId: number, psetName: string): void {
  const replaced = ctx.newPsets.get(entityId)?.get(psetName);
  if (!replaced || !ctx.hasPropertyBase()) return;
  // A read-only set stands beside an ordinary one of its name.
  const inFile = ctx.getBasePropertiesForEntity(entityId).filter(set => set.name === psetName && !isReadOnly('property', set));
  if (inFile.length && !ctx.deletedPsets.has(`${entityId}:${psetName}`)) return;
  for (const { name } of replaced.properties) {
    const key = propertyKey(entityId, psetName, name);
    const row = targetedMutation(ctx.propertyMutations, ctx.propertyTargets, key, psetName);
    if (!row) continue;
    // What the row hides besides its own value stays hidden, as a member renamed to this name left it.
    const { renameRemoval, removedId, removedIds, deleteAll } = row;
    const hides = renameRemoval !== undefined || removedId !== undefined || removedIds !== undefined || deleteAll === true;
    // As `deletePropertySet` left it: a member of the file's deleted set stays deleted.
    if (hides || inFile.some(set => set.properties.some(property => property.name === name))) {
      ctx.setPropertyMutation(entityId, key, {
        operation: 'DELETE', ...(renameRemoval && { renameRemoval }), ...(removedId !== undefined && { removedId }),
        ...(removedIds && { removedIds }), ...(deleteAll && { deleteAll }),
      }, [psetName, name]);
    } else ctx.deletePropertyMutation(entityId, key);
  }
}

export function dropReplacedQuantities(ctx: QuantityOverlayContext, entityId: number, qsetName: string): void {
  const replaced = ctx.newQsets.get(entityId)?.get(qsetName);
  if (!replaced || !ctx.hasQuantityBase()) return;
  const inFile = ctx.getBaseQuantitiesForEntity(entityId).filter(set => set.name === qsetName);
  if (inFile.length && !ctx.deletedQsets.has(`${entityId}:${qsetName}`)) return;
  for (const { name } of replaced.quantities) {
    const key = quantityKey(entityId, qsetName, name);
    // `Q:X` with `A` has the key of `Q` with `X:A`, and may have written the row since.
    if ((ctx.quantityTargets.get(key)?.[0] ?? qsetName) !== qsetName) continue;
    if (inFile.some(set => set.quantities.some(quantity => quantity.name === name))) ctx.setQuantityMutation(entityId, key, { operation: 'DELETE' }, [qsetName, name]);
    else ctx.deleteQuantityMutation(entityId, key);
  }
}
