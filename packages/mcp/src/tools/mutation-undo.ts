/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Revert recorded compound commits and raw mutation operations (#6232 D5). */
import { largeIntegerDigits, PropertyValueType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { replayPropertyMutation, undoRecordedMutationOperations, type MutablePropertyView, type Mutation, type PropertyValue } from '@ifc-lite/mutations';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';

type MutationView = MutablePropertyView;

function numberFitsIfcScalar(value: number, dataType: 'IFCREAL' | 'IFCINTEGER'): boolean {
  try {
    validatePropertyDataType(value, dataType);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a raw `UPDATE_PROPERTY` entry's `oldValue` fits `mutation.valueType`
 * in a history of an earlier version, which has no `oldValueType` (#14668),
 * and without a recorded compound inverse.
 *
 * Replaying an incompatible `oldValue` under `mutation.valueType` would
 * silently corrupt the overlay and STEP export (such as a label/real written
 * under Integer becoming `$` or `IFCINTEGER(0)`). Refusing incompatible shapes
 * lets `undoRecordedMutationOperations` roll back atomically without corruption.
 *
 * `null` fits every `PropertyValueType`: an absent STEP value (`$`) is valid
 * for any property type, while `Logical` serializes `null` back to
 * `IFCLOGICAL(.U.)`.
 *
 * In such a history an `oldValue` that still fits the new `valueType` (e.g.
 * integer-valued Real `2.` -> Integer `1`, or `IFCLOGICAL(.U.)` vs absent `$`,
 * which both record `oldValue: null`) comes back with the new type.
 */
function rawOldValueFitsType(oldValue: PropertyValue, valueType: PropertyValueType | undefined): boolean {
  if (valueType === undefined) return true;
  if (Array.isArray(oldValue)) return valueType === PropertyValueType.List;
  if (oldValue === null) {
    return true;
  }
  if (typeof oldValue === 'boolean') {
    return valueType === PropertyValueType.Boolean || valueType === PropertyValueType.Logical;
  }
  if (typeof oldValue === 'number') {
    if (valueType === PropertyValueType.Real) return numberFitsIfcScalar(oldValue, 'IFCREAL');
    if (valueType === PropertyValueType.Integer) return numberFitsIfcScalar(oldValue, 'IFCINTEGER');
    return false;
  }
  if (typeof oldValue === 'string') {
    // Wide IFC integers travel as their exact digits. Replay the string without rounding it (#14356).
    if (valueType === PropertyValueType.Integer) return largeIntegerDigits(oldValue) !== null;
    return valueType === PropertyValueType.String
      || valueType === PropertyValueType.Label
      || valueType === PropertyValueType.Identifier
      || valueType === PropertyValueType.Text
      || valueType === PropertyValueType.Enum
      || valueType === PropertyValueType.Reference;
  }
  return false;
}

/**
 * Apply the inverse of one mutation-history entry to the live overlay.
 *
 * `MutablePropertyView.mutationHistory` is deliberately append-only (see the
 * package's own docs on `getMutations()` / `hasChanges()`) — popping it, on
 * its own, reverts nothing. This mirrors the inverse-mutation dispatch the
 * viewer's undo stack applies (`apps/viewer/src/store/slices/mutationSlice.ts`),
 * scoped to the mutation types this package's own tools can produce.
 * `skipHistory: true` throughout so reverting a mutation does not itself
 * grow the history mutation_undo just trimmed it from.
 */
function revertMutation(view: MutationView, mutation: Mutation): void {
  switch (mutation.type) {
    case 'SESSION_EDIT':
      // Recorded session edits have no IFC mutation to reverse.
      return;
    case 'CREATE_PROPERTY':
    case 'UPDATE_PROPERTY':
    case 'DELETE_PROPERTY':
      if (mutation.type === 'UPDATE_PROPERTY' && mutation.oldValueType === undefined && mutation.oldValue !== undefined
        && !rawOldValueFitsType(mutation.oldValue, mutation.valueType)) {
        throw new ToolExecutionError({
          code: ToolErrorCode.INVALID_INPUT,
          message: `mutation_undo: cannot safely revert unrecorded type-changing property update on ${mutation.psetName}.${mutation.propName} without compound undo metadata.`,
        });
      }
      replayPropertyMutation(view, mutation, 'undo', true);
      return;
    case 'UPDATE_ATTRIBUTE':
      if (mutation.attributeName) {
        const displaced = mutation.displacedAttribute;
        if (displaced && 'index' in displaced) {
          view.setPositionalAttribute(mutation.entityId, displaced.index, displaced.value, true);
        } else if (
          mutation.oldValue === undefined
          || mutation.oldValue === null
          || (mutation.oldFromFile && typeof mutation.oldValue === 'string' && mutation.oldValue.trim() === '$')
        ) {
          view.removeAttributeMutation(mutation.entityId, mutation.attributeName);
        } else {
          view.setAttribute(mutation.entityId, mutation.attributeName, String(mutation.oldValue), undefined, true);
        }
      }
      return;
    case 'CREATE_ENTITY':
      view.deleteEntity(mutation.entityId);
      return;
    case 'DELETE_ENTITY':
      view.restoreFromTombstone(mutation.entityId);
      return;
    default:
      // Types this package's tools never emit (quantities, positional attrs,
      // retype) — surfaced rather than silently dropped, so a future tool
      // that starts emitting one of these does not get a no-op undo.
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: `mutation_undo: '${mutation.type}' mutations are not revertible by this tool.`,
      });
  }
}

export function undoPendingMutations(view: MutationView, n: number): number {
  return undoRecordedMutationOperations(view, n, (draft, mutation) => draft.replayRecord(mutation, 'undo', () => revertMutation(draft, mutation)));
}
