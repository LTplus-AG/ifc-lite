/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import type { Mutation } from './types.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import { symbolKeepsSize, type RecordedUnit } from './quantity-unit-size.js';

type QuantityReplayTarget = {
  getQuantitiesForEntity?(entityId: number): QuantitySet[];
  setQuantity(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, unit?: string | null, skipHistory?: boolean): unknown;
  deleteQuantity?(entityId: number, qsetName: string, name: string, skipHistory?: boolean): unknown;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: () => void): void;
  /** Sets the value in the unit of a record. Throws if the file has no such unit there and the symbol would mean another size. */
  setQuantityInFileUnit?(entityId: number, qsetName: string, name: string, value: number,
    type: QuantityType, unit: RecordedUnit, skipHistory?: boolean): unknown;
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
  if (!psetName || !propName || value === undefined) return;
  const replay = (write: () => void) => skipHistory && target.replayRecord ? target.replayRecord(mutation, direction, write) : write();
  if (undo && value === null) {
    // Only a deleted quantity has no old value. An early history, which names no old unit, may just not know it.
    if (mutation.oldUnit !== undefined && target.deleteQuantity) replay(() => target.deleteQuantity?.(entityId, psetName, propName, skipHistory));
    return;
  }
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
    // This target cannot check a size, so the symbol has to say it, or the unit that the target shows there.
    const own = findQuantityInBaseSets(target.getQuantitiesForEntity?.(entityId) ?? [], psetName, propName);
    if (!symbolKeepsSize(own, type, { symbol: recorded, siScale }, true)) {
      refuse(`the recorded "${recorded}" is ${siScale} in SI units, and the target has no setQuantityInFileUnit to keep that size`);
    }
  }
  const unit = fromFile === 'unused' ? null : undo
    ? recorded === null ? null : recorded ?? current?.unit
    : mutation.unitRemoved ? null : mutation.quantityType === undefined ? recorded ?? current?.unit : recorded;
  replay(() => target.setQuantity(entityId, psetName, propName, Number(value), type, unit, skipHistory));
}
