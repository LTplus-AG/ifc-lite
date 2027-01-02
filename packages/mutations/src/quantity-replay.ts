/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import type { Mutation } from './types.js';
import { findQuantityForUnitWrite, findQuantityInBaseSets } from './base-qset-lookup.js';
import { symbolKeepsSize, type RecordedUnit } from './quantity-unit-size.js';

type QuantityReplayTarget = {
  getQuantitiesForEntity?(entityId: number): QuantitySet[];
  setQuantity(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, unit?: string | null, skipHistory?: boolean): unknown;
  deleteQuantity?(entityId: number, qsetName: string, name: string, skipHistory?: boolean, markDeleted?: boolean): unknown;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: (known?: boolean) => void): void;
  /** Sets the value in the unit of a record. Throws if the file has no such unit there and the symbol would mean another size. */
  setQuantityInFileUnit?(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, unit: RecordedUnit, skipHistory?: boolean): unknown;
  removeQuantityMutation?(entityId: number, qsetName: string, name: string): unknown;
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
  if (!psetName || !propName) return;
  const replay = (write: (known?: boolean) => void, forceRecord = false) => (skipHistory || forceRecord) && target.replayRecord
    ? target.replayRecord(mutation, direction, write) : write(false);
  // Restoring an omitted (`$`) file quantity removes the overlay write so the file's
  // missing-measurement placeholder shows again instead of writing a fabricated 0.
  if (undo && mutation.oldFromFile && value === null) {
    if (!target.removeQuantityMutation) return;
    replay(() => {
      target.removeQuantityMutation?.(entityId, psetName, propName);
    }, true);
    return;
  }
  // There was no quantity before: it was new, or deleted in the session. Earlier
  // versions recorded the second case as an update without an old value (#14666).
  if (undo && (mutation.type === 'CREATE_QUANTITY' || value === null)) {
    // An early history, which names no old unit, may just not know the old value: then nothing is deleted.
    if (mutation.type !== 'CREATE_QUANTITY' && mutation.oldUnit === undefined) return;
    // One that was not deleted before goes with its own row: a reader that came later may show one of
    // the file, which must stay. One that was is marked as deleted again, also without a reader.
    const wasDeleted = Boolean(mutation.oldDeleted) || (mutation.type !== 'CREATE_QUANTITY' && value === null);
    const onlyRow = mutation.type === 'CREATE_QUANTITY' && !wasDeleted
      && target.removeQuantityMutation !== undefined;
    replay((known = false) => {
      const quiet = skipHistory || known;
      if (wasDeleted && target.deleteQuantity) {
        target.deleteQuantity(entityId, psetName, propName, quiet, true);
        return;
      }
      // `null`: neither the file nor an added set has it.
      if (onlyRow || !target.deleteQuantity || target.deleteQuantity(entityId, psetName, propName, quiet) === null) {
        target.removeQuantityMutation?.(entityId, psetName, propName);
      }
    }, true);
    return;
  }
  if (value === undefined) return;
  if (value === null) {
    // A change set saved before #15630 lost NaN and Infinity this way. `Number(null)` would write a valid 0.
    console.warn(`[applyMutations] Skipped quantity "${psetName}.${propName}" on #${entityId}: the record has no value`);
    return;
  }
  const needsCurrent = undo
    ? mutation.oldQuantityType === undefined || mutation.oldUnit === undefined
    : mutation.quantityType === undefined;
  const sets = needsCurrent ? target.getQuantitiesForEntity?.(entityId) : undefined;
  const current = sets && findQuantityInBaseSets(sets, psetName, propName);
  // Older history never captured prior metadata. Restoring its value retains
  // the current class/unit; a prior type change cannot be reconstructed.
  const type = ((undo ? mutation.oldQuantityType : mutation.quantityType) ?? current?.type ?? QuantityType.Count) as QuantityType;
  const recorded = undo ? mutation.oldUnit : mutation.unit;
  const fromFile = undo ? mutation.oldUnitFromFile : mutation.unitFromFile;
  const siScale = undo ? mutation.oldUnitSiScale : mutation.unitSiScale;
  // An edit that repeated the symbol of the file's unit meant that unit, so its size counts too.
  const repeated = !fromFile && typeof recorded === 'string' && siScale !== undefined;
  if ((fromFile || repeated) && target.setQuantityInFileUnit) {
    const unit: RecordedUnit = { symbol: fromFile === 'unused' ? undefined : recorded ?? null, siScale, ...(repeated && { named: true }) };
    return replay(() => target.setQuantityInFileUnit?.(entityId, psetName, propName, Number(value), type, unit, skipHistory));
  }
  if ((fromFile || repeated) && fromFile !== 'unused') {
    const refuse = (why: string): never => { throw new Error(`Cannot restore the unit of quantity "${psetName}.${propName}" on #${entityId}: ${why}.`); };
    // Its symbol means the file's unit as well. Without one, a plain write would keep the edit's unit without a word.
    if (typeof recorded !== 'string') return refuse("the file's unit has no readable symbol and the target has no setQuantityInFileUnit");
    const own = findQuantityForUnitWrite(sets ?? target.getQuantitiesForEntity?.(entityId) ?? [], psetName, propName);
    if (!symbolKeepsSize(own, type, { symbol: recorded, siScale }, true)) {
      refuse(`the recorded "${recorded}" is ${siScale} in SI units, and the target has no setQuantityInFileUnit to keep that size`);
    }
  }
  const unit = fromFile === 'unused' ? null : undo
    ? recorded === null ? null : recorded ?? current?.unit
    : mutation.unitRemoved ? null : mutation.quantityType === undefined ? recorded ?? current?.unit : recorded;
  replay(() => target.setQuantity(entityId, psetName, propName, Number(value), type, unit, skipHistory));
}
