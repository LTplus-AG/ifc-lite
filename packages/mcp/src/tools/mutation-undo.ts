/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Revert recorded compound commits and raw mutation operations (#6232 D5). */
import { PropertyValueType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { undoRecordedMutationOperations, type MutablePropertyView, type Mutation, type PropertyValue } from '@ifc-lite/mutations';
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
 * when no recorded compound inverse is present (e.g. a restored serialized
 * overlay or a direct unrecorded `view.setProperty` call).
 *
 * `Mutation` records only the new edit's `valueType`, not the prior value's
 * type. Replaying an incompatible `oldValue` under `mutation.valueType` would
 * silently corrupt the overlay and STEP export (such as a label/real written
 * under Integer becoming `$` or `IFCINTEGER(0)`). Refusing incompatible shapes
 * lets `undoRecordedMutationOperations` roll back atomically without corruption.
 *
 * `null` fits every `PropertyValueType`: an absent STEP value (`$`) is valid
 * for any property type, while `Logical` serializes `null` back to
 * `IFCLOGICAL(.U.)`.
 *
 * Existing limitation: raw or deserialized overlays whose `oldValue` still fits
 * the new `valueType` (e.g. integer-valued Real `2.` -> Integer `1`, or
 * `IFCLOGICAL(.U.)` vs absent `$`, which both record `oldValue: null`) cannot
 * be distinguished across a type change until prior-type metadata is persisted
 * on `Mutation`. Live MCP property writes avoid raw replay via
 * `recordCompoundMutation`.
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
      if (mutation.psetName && mutation.propName) {
        view.deleteProperty(mutation.entityId, mutation.psetName, mutation.propName, true);
      }
      return;
    case 'UPDATE_PROPERTY':
    case 'DELETE_PROPERTY':
      if (mutation.psetName && mutation.propName && mutation.oldValue !== undefined) {
        const isDelete = mutation.type === 'DELETE_PROPERTY';
        if (!isDelete && !rawOldValueFitsType(mutation.oldValue, mutation.valueType)) {
          throw new ToolExecutionError({
            code: ToolErrorCode.INVALID_INPUT,
            message: `mutation_undo: cannot safely revert unrecorded type-changing property update on ${mutation.psetName}.${mutation.propName} without compound undo metadata.`,
          });
        }
        view.setProperty(
          mutation.entityId,
          mutation.psetName,
          mutation.propName,
          mutation.oldValue,
          mutation.valueType,
          isDelete ? mutation.unit : undefined, // a deleted property's unit
          true,
          isDelete ? mutation.dataType : mutation.oldDataType, // the row's measure type before the edit
        );
      }
      return;
    case 'UPDATE_ATTRIBUTE':
      if (mutation.attributeName) {
        if (mutation.oldValue !== undefined && mutation.oldValue !== null) {
          view.setAttribute(mutation.entityId, mutation.attributeName, String(mutation.oldValue), undefined, true);
        } else {
          view.removeAttributeMutation(mutation.entityId, mutation.attributeName);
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
  return undoRecordedMutationOperations(view, n, revertMutation);
}
