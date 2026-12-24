/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import type { Mutation } from './types.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';

type QuantityReplayTarget = {
  getQuantitiesForEntity?(entityId: number): QuantitySet[];
  setQuantity(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, unit?: string | null, skipHistory?: boolean): unknown;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: () => void): void;
  deleteQuantity?(entityId: number, qsetName: string, name: string, skipHistory?: boolean, markDeleted?: boolean): unknown;
  removeQuantityMutation?(entityId: number, qsetName: string, name: string): unknown;
};

/** Replay a single quantity value edit with its recorded metadata (#6232). */
export function replayQuantityMutation(
  target: QuantityReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  const value = direction === 'undo' ? mutation.oldValue : mutation.newValue;
  const { entityId, psetName, propName } = mutation;
  if (!psetName || !propName) return;
  const replay = (write: () => void) => {
    if (skipHistory && target.replayRecord) target.replayRecord(mutation, direction, write);
    else write();
  };
  // There was no quantity before: it was new, or deleted in the session. Earlier
  // versions recorded the second case as an update without an old value (#14666).
  if (direction === 'undo' && (mutation.type === 'CREATE_QUANTITY' || value === null)) {
    // One that was not deleted before goes with its own row: a reader that came later may show one of
    // the file, which must stay. One that was is marked as deleted again, also without a reader.
    const onlyRow = skipHistory && mutation.type === 'CREATE_QUANTITY' && !mutation.oldDeleted
      && target.removeQuantityMutation !== undefined;
    replay(() => {
      if (mutation.oldDeleted && target.deleteQuantity) {
        target.deleteQuantity(entityId, psetName, propName, skipHistory, true);
        return;
      }
      // `null`: neither the file nor an added set has it.
      if (onlyRow || !target.deleteQuantity || target.deleteQuantity(entityId, psetName, propName, skipHistory) === null) {
        target.removeQuantityMutation?.(entityId, psetName, propName);
      }
    });
    return;
  }
  if (value === undefined) return;
  const needsCurrent = direction === 'undo'
    ? mutation.oldQuantityType === undefined || mutation.oldUnit === undefined
    : mutation.quantityType === undefined;
  const current = needsCurrent && target.getQuantitiesForEntity
    ? findQuantityInBaseSets(target.getQuantitiesForEntity(entityId), psetName, propName)
    : undefined;
  // Older history never captured prior metadata. Restoring its value retains
  // the current class/unit; a prior type change cannot be reconstructed.
  const type = direction === 'undo' ? mutation.oldQuantityType ?? current?.type : mutation.quantityType ?? current?.type;
  const unit = direction === 'undo'
    ? mutation.oldUnit === null ? null : mutation.oldUnit ?? current?.unit
    : mutation.unitRemoved ? null : mutation.quantityType === undefined ? mutation.unit ?? current?.unit : mutation.unit;
  replay(() => { target.setQuantity(entityId, psetName, propName, Number(value), (type ?? QuantityType.Count) as QuantityType, unit, skipHistory); });
}
