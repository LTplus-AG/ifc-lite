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
  deleteQuantity?(entityId: number, qsetName: string, name: string, skipHistory?: boolean): unknown;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: () => void): void;
};

/** Replay a single quantity value edit with its recorded metadata (#6232). */
export function replayQuantityMutation(
  target: QuantityReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  const value = direction === 'undo' ? mutation.oldValue : mutation.newValue;
  if (!mutation.psetName || !mutation.propName || value === undefined) return;
  // Only a deleted quantity has no old value. An early history, which names no old unit, may just not know it.
  const wasDeleted = direction === 'undo' && value === null;
  if (wasDeleted && (mutation.oldUnit === undefined || !target.deleteQuantity)) return;
  const needsCurrent = direction === 'undo'
    ? mutation.oldQuantityType === undefined || mutation.oldUnit === undefined
    : mutation.quantityType === undefined;
  const current = needsCurrent && target.getQuantitiesForEntity
    ? findQuantityInBaseSets(target.getQuantitiesForEntity(mutation.entityId), mutation.psetName, mutation.propName)
    : undefined;
  // Older history never captured prior metadata. Restoring its value retains
  // the current class/unit; a prior type change cannot be reconstructed.
  const type = direction === 'undo' ? mutation.oldQuantityType ?? current?.type : mutation.quantityType ?? current?.type;
  const unit = direction === 'undo'
    ? mutation.oldUnit === null ? null : mutation.oldUnit ?? current?.unit
    : mutation.unitRemoved ? null : mutation.quantityType === undefined ? mutation.unit ?? current?.unit : mutation.unit;
  const { entityId, psetName, propName } = mutation;
  const write = () => {
    if (wasDeleted) target.deleteQuantity?.(entityId, psetName, propName, skipHistory);
    else target.setQuantity(entityId, psetName, propName, Number(value), (type ?? QuantityType.Count) as QuantityType, unit, skipHistory);
  };
  if (skipHistory && target.replayRecord) target.replayRecord(mutation, direction, write);
  else write();
}
