/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType } from '@ifc-lite/data';
import { fileMemberOf, withFileUnit } from './property-history-before.js';
import { dropsSourceUnit, overlayProperty } from './overlay-property.js';
import { removePropertyOverlay, writePropertyOverlay, type PropertyOverlayContext } from './property-overlay-ops.js';
import { keepsPropertyDataType } from './property-unit-kind.js';
import {
  effectiveNamedScale, hasValidPropertySiUnits, validateOverlayRowSiUnits,
  validatePropertySetOverlay, validatePropertySiUnits, validatePropertyUnitMarks, validateRestoredCreatedSets,
} from './property-unit-validation.js';
import { withLaterSets } from './later-sets.js';
import { overlayRowKey } from './overlay-row-key.js';
import { ownRows } from './stored-set-rows.js';
import type { Mutation, PropertyMutation, PropertyValue } from './types.js';

export {
  effectiveNamedScale, hasValidPropertySiUnits, validatePropertySetOverlay,
  validatePropertySiUnits, validatePropertyUnitMarks, validateRestoredCreatedSets,
};

type PropertyReplayTarget = {
  setProperty(entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType?: PropertyValueType, unit?: string | null, skipHistory?: boolean, dataType?: string): unknown;
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory?: boolean): unknown;
  getPropertyMutation?(entityId: number, psetName: string, propName: string): Readonly<PropertyMutation> | undefined;
  removePropertyMutation?(entityId: number, psetName: string, propName: string, skipHistory?: boolean): unknown;
  restoreRenamedRow?(mutation: Mutation, side: 'before' | 'after'): unknown;
  replayFileUnitProperty?(mutation: Mutation, skipHistory?: boolean): boolean;
  replayRecord?(record: Mutation, direction: 'undo' | 'redo', write: () => void): void;
};

/** Find the renamed source row removed by the most recent live deletion of `(psetName, propName)` on `entityId` (#14989). */
export function deletedRenamedRow(
  history: readonly Mutation[],
  entityId: number,
  psetName: string,
  propName: string,
): Readonly<PropertyMutation> | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i];
    if (row.undone || row.entityId !== entityId || row.psetName !== psetName) continue;
    if (row.type === 'DELETE_PROPERTY' && row.propName === propName) {
      return row.rows?.before?.renamedFrom ? row.rows.before : undefined;
    }
    if (row.type === 'DELETE_PROPERTY_SET' && row.setOverlay?.before.kind === 'property') {
      const found = ownRows(row.setOverlay.before).find(([member]) => member === propName)?.[1] as PropertyMutation | undefined;
      return found?.renamedFrom ? found : undefined;
    }
    if (row.type === 'CREATE_PROPERTY_SET' || ((row.type === 'CREATE_PROPERTY' || row.type === 'UPDATE_PROPERTY') && row.propName === propName)) {
      return undefined;
    }
  }
  return undefined;
}

/** Whether replaying `mutation` needs the renamed-property replay path: either restoring a deleted renamed origin
 * (`unitFromFile`, or a renamed named-unit `UPDATE_PROPERTY`), or applying an explicit recorded `unitSiScale` /
 * `unitUnscaled` mark onto a live renamed row without guessing from the replay predecessor (#14989). */
export function shouldReplayRenamedOverlay(
  current: Readonly<PropertyMutation> | undefined,
  mutation: Mutation,
): boolean {
  if (!current?.renamedFrom) {
    return mutation.unitFromFile === true
      || mutation.unitDropped === true
      || (mutation.type === 'UPDATE_PROPERTY' && mutation.propertyRename === true && mutation.unit !== undefined);
  }
  return effectiveNamedScale(mutation) !== undefined;
}

/** Whether `mutation` has either a live or deleted renamed-property source row to replay against (#14989). */
export function hasRenamedSource(
  current: Readonly<PropertyMutation> | undefined,
  history: readonly Mutation[],
  mutation: Mutation,
): boolean {
  if (current?.renamedFrom) return true;
  return Boolean(mutation.psetName && mutation.propName
    && deletedRenamedRow(history, mutation.entityId, mutation.psetName, mutation.propName));
}

/** Replay a renamed-property edit while preserving inherited source data (`renamedFrom`, `unitSiScale`, `unitSiOffset`)
 * or explicit `unitUnscaled` status without guessing from the replay predecessor (#14989). */
export function replayFileUnitPropertyOverlay(
  ctx: PropertyOverlayContext,
  history: readonly Mutation[],
  mutation: Mutation,
  skipHistory: boolean,
): boolean {
  validatePropertyUnitMarks(mutation);
  const { entityId, psetName, propName, newValue, valueType, dataType, unitRemoved } = mutation;
  if (!psetName || !propName || newValue === undefined) return false;
  ctx = withLaterSets(ctx, entityId, psetName);
  const key = overlayRowKey(entityId, psetName, propName);
  const current = ctx.propertyMutations.get(key);
  const sourceRow = current?.renamedFrom ? current : deletedRenamedRow(history, entityId, psetName, propName);
  if (!sourceRow?.renamedFrom) return false;
  const fromFile = mutation.unitFromFile === true;
  const baseSets = [...ctx.getBasePropertiesForEntity(entityId), ...ctx.originalPropertySets(entityId)];
  const origin = fromFile
    ? withFileUnit(structuredClone(sourceRow.renamedFrom), baseSets)
    : structuredClone(sourceRow.renamedFrom);
  const fileProp = fileMemberOf(origin, baseSets);
  const sourceProp = fileProp ?? (fromFile || unitRemoved ? withFileUnit(origin, []).property : origin.property);
  const priorProp = sourceRow.renamedFrom.property;
  const namedUnit = fromFile ? undefined : mutation.unit;
  const effectiveType = valueType ?? sourceProp.type;
  let effectiveDataType = dataType;
  if (effectiveDataType === undefined && keepsPropertyDataType(priorProp.type, effectiveType, undefined, priorProp.dataType)) {
    effectiveDataType = sourceRow.dataType;
  }
  const property = overlayProperty(
    sourceProp.name,
    { operation: 'SET', value: newValue, valueType: effectiveType, unit: namedUnit, dataType: effectiveDataType },
    sourceProp,
  );
  const scale = fromFile ? undefined : effectiveNamedScale(mutation);
  if (scale?.unitSiScale !== undefined) {
    property.unitSiScale = scale.unitSiScale;
    if (scale.unitSiOffset !== undefined) property.unitSiOffset = scale.unitSiOffset;
    else delete property.unitSiOffset;
  } else if (scale?.unitUnscaled === true) {
    delete property.unitSiScale;
    delete property.unitSiOffset;
  }
  const dropped = dropsSourceUnit(sourceProp, effectiveType, effectiveDataType, newValue);
  const renamedFrom = {
    ...origin,
    property,
    edited: true,
    unitChanged: fromFile ? dropped : namedUnit !== undefined || dropped,
  };
  const prior = current ?? null;
  const written = writePropertyOverlay(
    ctx, entityId, psetName, propName, newValue, effectiveType,
    fromFile ? (unitRemoved ? null : undefined) : namedUnit,
    skipHistory, effectiveDataType, renamedFrom,
    Boolean(sourceRow.renameDestination), sourceRow.blindRename === true, sourceRow.blindFrom, sourceRow.blindDetached,
  );
  if (!skipHistory) {
    // Replaying an edit of a deleted renamed property is an UPDATE_PROPERTY (not a rename-pair CREATE_PROPERTY);
    // keep its type, scale marks, and rows so re-exporting and undoing on the imported view stay valid (#14989).
    if (written.type === 'CREATE_PROPERTY') {
      written.type = 'UPDATE_PROPERTY';
      if (mutation.oldValue !== undefined) written.oldValue = mutation.oldValue;
      if (mutation.oldValueType !== undefined) written.oldValueType = mutation.oldValueType;
      if (mutation.oldUnit !== undefined) written.oldUnit = mutation.oldUnit;
      if (mutation.oldDataType !== undefined) written.oldDataType = mutation.oldDataType;
    }
    if (!fromFile && namedUnit !== undefined) {
      if (renamedFrom.property.unitSiScale !== undefined) {
        written.unitSiScale = renamedFrom.property.unitSiScale;
        if (renamedFrom.property.unitSiOffset !== undefined) written.unitSiOffset = renamedFrom.property.unitSiOffset;
      } else {
        written.unitUnscaled = true;
      }
    }
    written.rows ??= structuredClone({ before: prior, after: ctx.propertyMutations.get(key) ?? null });
  }
  return true;
}

/** Unit argument for replaying a property write: when the record inherited a file unit (`unitFromFile`),
 * preserve live `renamedFrom` provenance if still attached, otherwise write the recorded unit (#14989). */
export function replayedPropertyUnit(
  target: Pick<PropertyReplayTarget, 'getPropertyMutation'>,
  mutation: Mutation,
): string | null | undefined {
  if (mutation.unitFromFile === true) {
    const origin = mutation.psetName && mutation.propName
      ? target.getPropertyMutation?.(mutation.entityId, mutation.psetName, mutation.propName)?.renamedFrom
      : undefined;
    if (origin) return mutation.unitRemoved || origin.unitChanged ? null : undefined;
    return mutation.unit ?? (mutation.unitRemoved ? null : undefined);
  }
  return mutation.unitRemoved ? null : mutation.unit;
}

/** Undo or redo a single property edit with the type and unit its record names (#14668). */
export function replayPropertyMutation(
  target: PropertyReplayTarget,
  mutation: Mutation,
  direction: 'undo' | 'redo' = 'redo',
  skipHistory = false,
): void {
  validatePropertyUnitMarks(mutation);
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
    if (undo && skipHistory && target.removePropertyMutation) target.removePropertyMutation(entityId, psetName, propName, true);
    else target.deleteProperty(entityId, psetName, propName, skipHistory);
    return;
  }
  // The type decides, not `oldValue === null`: a property can exist without a value (#1107).
  const value = undo ? mutation.oldValue : mutation.newValue;
  if (value === undefined) return;
  if (undo && mutation.oldFromFile && target.removePropertyMutation) {
    target.removePropertyMutation(entityId, psetName, propName);
    return;
  }
  if (!undo && shouldReplayRenamedOverlay(target.getPropertyMutation?.(entityId, psetName, propName), mutation)
    && target.replayFileUnitProperty?.(mutation, skipHistory)) {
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
export function restorePropertyRow(ctx: PropertyOverlayContext, mutation: Mutation, side: 'before' | 'after'): void {
  const { entityId, psetName, propName, rows, type, renamedPath } = mutation;
  const row = rows?.[side];
  if (row === undefined || !psetName || !propName) return;
  ctx = withLaterSets(ctx, entityId, psetName);
  validatePropertyUnitMarks(mutation);
  if (row !== null) validateOverlayRowSiUnits(row);
  const key = overlayRowKey(entityId, psetName, propName);
  // A rename destination was not a visible member before the rename, so undoing it must not re-add a replaced member to `newPsets`.
  if (row?.operation === 'SET' && !(side === 'before' && renamedPath !== undefined && type !== 'DELETE_PROPERTY')) {
    ctx.deletePropertyMutation(entityId, key);
    // Also writes the member of a set that was added in the session.
    writePropertyOverlay(ctx, entityId, psetName, propName, row.value ?? null, row.valueType ?? PropertyValueType.String, row.unit, true, row.dataType, row.renamedFrom);
  } else removePropertyOverlay(ctx, entityId, psetName, propName, true);
  if (row) ctx.setPropertyMutation(entityId, key, structuredClone(row), [psetName, propName]);
  else ctx.deletePropertyMutation(entityId, key);
}
