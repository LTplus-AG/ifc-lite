/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertyValueType } from '@ifc-lite/data';
import type { Mutation, PropertyValue } from './types.js';

type PropertyReplayTarget = {
  setProperty(entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType?: PropertyValueType, unit?: string | null, skipHistory?: boolean, dataType?: string): unknown;
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory?: boolean): unknown;
  removePropertyMutation?(entityId: number, psetName: string, propName: string): unknown;
};

/** Undo or redo a single property edit with the type and unit its record names (#14668). */
export function replayPropertyMutation(
  target: PropertyReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  const { type, entityId, psetName, propName } = mutation, undo = direction === 'undo';
  if (!psetName || !propName) return;
  if (type === (undo ? 'CREATE_PROPERTY' : 'DELETE_PROPERTY')) {
    target.deleteProperty(entityId, psetName, propName, skipHistory);
    return;
  }
  // The type decides, not `oldValue === null`: a property can exist without a value (#1107).
  const value = undo ? mutation.oldValue : mutation.newValue;
  if (value === undefined) return;
  if (undo && mutation.oldFromFile && target.removePropertyMutation) {
    target.removePropertyMutation(entityId, psetName, propName);
    return;
  }
  // Older history names no earlier type or unit: the value returns with the type of the edit.
  if (undo && type === 'UPDATE_PROPERTY') {
    target.setProperty(entityId, psetName, propName, value, mutation.oldValueType ?? mutation.valueType, mutation.oldUnit, skipHistory, mutation.oldDataType);
  } else {
    target.setProperty(entityId, psetName, propName, value, mutation.valueType,
      undo && mutation.oldUnit !== undefined ? mutation.oldUnit : mutation.unit, skipHistory, mutation.dataType);
  }
}
