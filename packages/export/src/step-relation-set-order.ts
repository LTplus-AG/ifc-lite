/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What bringing the relations of one set together for IFC2X3 can cost, said in
 * the export's warnings (#14635): two sets of an element that have the same name
 * change places (a reader takes the sets in the order of their relations, and an
 * edit by name reaches the first one), or a relation goes that the session edited.
 */

import { getCurrentQuantitySetName, getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';
import { attributeEdit } from './step-native-set-record.js';
import { setLabel } from './relation-set-settlement.js';

/** {@link setLabel} for a set of the session, its edits included. */
export const currentSetLabel = (ctx: PropertySetContext) => (setId: number): string | null => {
  const property = getPropertySetName(ctx, setId);
  if (property !== null) return setLabel('property', property);
  const quantity = getCurrentQuantitySetName(ctx, setId);
  return quantity === null ? null : setLabel('quantity', quantity);
};

/** The warning for relation `relId`, which is not written, when that loses a Name or Description the session gave it; else `null`. */
export function droppedRelationEditWarning(ctx: PropertySetContext, relId: number): string | null {
  const view = ctx.mutationView;
  if (view === null) return null;
  const lost = ([[2, 'Name'], [3, 'Description']] as const).flatMap(([slot, name]) => {
    const value = attributeEdit(view, relId, slot, name);
    return typeof value === 'string' && value !== '' ? [`${name} ${JSON.stringify(value)}`] : [];
  });
  return lost.length === 0 ? null
    : `IFC2X3 lets only one relation name a set, so #${relId} was joined with another relation. Its edited ${lost.join(' and ')} ${lost.length > 1 ? 'were' : 'was'} not written.`;
}
