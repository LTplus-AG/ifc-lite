/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { withFileUnit } from './property-history-before.js';
import { removePropertyOverlay, writePropertyOverlay, type PropertyOverlayContext } from './property-overlay-ops.js';
import { propertyKey, type Mutation, type PropertyMutation, type PropertyValue } from './types.js';

type PropertyReplayTarget = {
  setProperty(entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType?: PropertyValueType, unit?: string | null, skipHistory?: boolean, dataType?: string): unknown;
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory?: boolean): unknown;
  getPropertyMutation?(entityId: number, psetName: string, propName: string): Readonly<PropertyMutation> | undefined;
  getBasePropertiesForEntity?(entityId: number): PropertySet[];
  removePropertyMutation?(entityId: number, psetName: string, propName: string): unknown;
  restoreRenamedRow?(mutation: Mutation, side: 'before' | 'after'): unknown;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: () => void): void;
};

/** Unit argument for a forward property replay: keeps a live renamed source's file unit when it still applies,
 * and falls back to the recorded unit when the source was deleted or changed (#14989). */
export function replayedPropertyUnit(
  target: Pick<PropertyReplayTarget, 'getPropertyMutation' | 'getBasePropertiesForEntity'>,
  { entityId, psetName, propName, unit, unitRemoved, unitFromFile }: Mutation,
): string | null | undefined {
  if (unitFromFile !== true || unit === undefined) return unitRemoved ? null : unit;
  const origin = psetName && propName
    ? target.getPropertyMutation?.(entityId, psetName, propName)?.renamedFrom
    : undefined;
  if (!origin) return unit;
  if (!origin.unitChanged && origin.property.unit === unit) return unitRemoved ? null : undefined;
  if (target.getBasePropertiesForEntity) {
    const file = withFileUnit(origin, target.getBasePropertiesForEntity(entityId));
    if (!file.unitChanged && file.property.unit === unit) return null;
  }
  return unit;
}

/** Undo or redo a single property edit with the type and unit its record names (#14668). */
export function replayPropertyMutation(
  target: PropertyReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  const write = () => writeReplayed(target, mutation, direction, skipHistory);
  if (skipHistory && target.replayRecord) target.replayRecord(mutation, direction, write);
  else write();
}

function writeReplayed(target: PropertyReplayTarget, mutation: Mutation, direction: 'undo' | 'redo', skipHistory: boolean): void {
  const { type, entityId, psetName, propName } = mutation, undo = direction === 'undo';
  if (!psetName || !propName) return;
  // A deletion or a value alone would lose the source of a renamed property, so its rows go back as they were (#14640).
  if (skipHistory && mutation.rows && target.restoreRenamedRow) {
    target.restoreRenamedRow(mutation, undo ? 'before' : 'after');
    return;
  }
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
      undo && mutation.oldUnit !== undefined ? mutation.oldUnit : replayedPropertyUnit(target, mutation), skipHistory, mutation.dataType);
  }
}

/** Put the overlay row of a renamed property back as it was before or after an edit. Without one, nothing of the session is left there. */
export function restorePropertyRow(ctx: PropertyOverlayContext, { entityId, psetName, propName, rows }: Mutation, side: 'before' | 'after'): void {
  const row = rows?.[side];
  if (row === undefined || !psetName || !propName) return;
  const key = propertyKey(entityId, psetName, propName);
  if (row?.operation === 'SET') {
    ctx.deletePropertyMutation(entityId, key);
    // Also writes the member of a set that was added in the session.
    writePropertyOverlay(ctx, entityId, psetName, propName, row.value ?? null, row.valueType ?? PropertyValueType.String, row.unit, true, row.dataType, row.renamedFrom);
  } else removePropertyOverlay(ctx, entityId, psetName, propName, true);
  if (row) ctx.setPropertyMutation(entityId, key, structuredClone(row), [psetName, propName]);
  else ctx.deletePropertyMutation(entityId, key);
}
