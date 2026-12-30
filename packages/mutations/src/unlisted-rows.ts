/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edits that a set created again replaced, but whose rows had to stay (#14735).
 *
 * Without a reader the session cannot tell whether the file has the set. If it
 * has, the earlier edits of its other members still count, so
 * `replaced-set-members.ts` keeps their rows. Until the file shows the set, a
 * lookup must not find them: the list has only the members of the new set.
 * Nothing is written here, so a reader that comes later decides anew.
 */

import { isBaseSetMasked } from './deleted-set-records.js';
import { isReadOnly } from './detached-sets.js';
import { findNamedMember, type NamedMember } from './overlay-member-index.js';
import { overlayRowKey } from './overlay-row-key.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';

type Rows = ReadonlyMap<string, { operation: 'SET' | 'DELETE' }>;

/** The rows whose file sets are being read for a lookup. */
const reading = new WeakSet<Rows>();

/** A reader can look up the edits of the view it reads for. It gets the row as stored, so that the question ends there. */
function ask(rows: Rows, fileShowsSet: () => boolean): boolean {
  if (reading.has(rows)) return true;
  reading.add(rows);
  try {
    return fileShowsSet();
  } finally {
    reading.delete(rows);
  }
}

/** Reads the sets of the file only where the answer depends on them: not for a plain edit of a set in the file. */
function isUnlisted(
  rows: Rows, key: string, created: readonly NamedMember[] | undefined, name: string, hasReader: boolean, fileShowsSet: () => boolean,
): boolean {
  if (rows.get(key)?.operation !== 'SET' || findNamedMember(created, name)) return false;
  if (!created && hasReader) return false;
  return !ask(rows, fileShowsSet);
}

/** Whether the overlay has a value for a property that `getForEntity` does not list. */
export function isUnlistedProperty(
  { propertyMutations, newPsets }: Pick<PropertyOverlayContext, 'propertyMutations' | 'newPsets'>, context: () => PropertyOverlayContext,
  entityId: number, psetName: string, propName: string, hasReader: boolean,
): boolean {
  const created = newPsets.get(entityId)?.get(psetName)?.properties;
  return isUnlisted(propertyMutations, overlayRowKey(entityId, psetName, propName), created, propName, hasReader, () => {
    const ctx = context();
    return ctx.getBasePropertiesForEntity(entityId, name => name === psetName)
      .some(set => set.name === psetName && !isReadOnly('property', set) && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, set));
  });
}

/** Whether the overlay has a value for a quantity that `getQuantitiesForEntity` does not list. */
export function isUnlistedQuantity(
  { quantityMutations, newQsets }: Pick<QuantityOverlayContext, 'quantityMutations' | 'newQsets'>, context: () => QuantityOverlayContext,
  entityId: number, qsetName: string, quantName: string, hasReader: boolean,
): boolean {
  const created = newQsets.get(entityId)?.get(qsetName)?.quantities;
  return isUnlisted(quantityMutations, overlayRowKey(entityId, qsetName, quantName), created, quantName, hasReader, () => {
    const ctx = context();
    return ctx.getBaseQuantitiesForEntity(entityId)
      .some(set => set.name === qsetName && !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, set));
  });
}
