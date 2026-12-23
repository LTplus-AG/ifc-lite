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
  /** Sets the value and takes back any unit an edit named or removed. Needed for a unit of the file without a symbol. */
  setQuantityInFileUnit?(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, skipHistory?: boolean): unknown;
};

/** Replay a single quantity value edit with its recorded metadata (#6232). */
export function replayQuantityMutation(
  target: QuantityReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  const { entityId, psetName, propName } = mutation, undo = direction === 'undo';
  const value = undo ? mutation.oldValue : mutation.newValue;
  if (!psetName || !propName || value === undefined || (undo && value === null)) return;
  const needsCurrent = undo
    ? mutation.oldQuantityType === undefined || mutation.oldUnit === undefined
    : mutation.quantityType === undefined;
  const current = needsCurrent && target.getQuantitiesForEntity
    ? findQuantityInBaseSets(target.getQuantitiesForEntity(entityId), psetName, propName)
    : undefined;
  // Older history never captured prior metadata. Restoring its value retains
  // the current class/unit; a prior type change cannot be reconstructed.
  const type = ((undo ? mutation.oldQuantityType : mutation.quantityType) ?? current?.type ?? QuantityType.Count) as QuantityType;
  const recorded = undo ? mutation.oldUnit : mutation.unit;
  if (undo ? mutation.oldUnitFromFile : mutation.unitFromFile) {
    if (target.setQuantityInFileUnit) {
      target.setQuantityInFileUnit(entityId, psetName, propName, Number(value), type, skipHistory);
      return;
    }
    // Its symbol means the file's unit as well. Without one, a plain write would keep the edit's unit without a word.
    if (typeof recorded !== 'string') {
      throw new Error(`Cannot restore the unit of quantity "${psetName}.${propName}" on #${entityId}: the file's unit has no readable symbol and the target has no setQuantityInFileUnit.`);
    }
  }
  const unit = undo
    ? recorded === null ? null : recorded ?? current?.unit
    : mutation.unitRemoved ? null : mutation.quantityType === undefined ? recorded ?? current?.unit : recorded;
  target.setQuantity(entityId, psetName, propName, Number(value), type, unit, skipHistory);
}
