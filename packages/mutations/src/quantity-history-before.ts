/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { Mutation, QuantityMutation } from './types.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import { inheritedFileUnit } from './quantity-explicit-unit.js';
import { ownUnitSize } from './quantity-unit-size.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** Capture metadata before replacing an authored row, as well as its old value. */
export function quantityHistoryBefore(
  existingMutation: QuantityMutation | undefined,
  baseQsets: readonly QuantitySet[],
  authoredQuantity: Quantity | undefined,
  qsetName: string,
  quantName: string,
  /** The quantity as the file states it; none when its set was deleted. */
  own: Quantity | undefined,
): { oldValue: number | null; oldFromFile?: true; isUpdate: boolean; deleted: boolean; oldQuantityType?: number; oldUnit: string | null; oldUnitFromFile?: Mutation['oldUnitFromFile']; oldUnitSiScale?: number; oldUnitRemoved?: true; namedUnit?: string } {
  // Get old value for undo and to determine CREATE vs UPDATE. An overlay
  // mutation (a prior edit this session) wins; otherwise fall back to the
  // base quantity's own value — `qsetExistsInBase` alone is not enough,
  // since a *new* quantity name can be added to an already-existing qset.
  // Without the base-value fallback, the first edit of an existing base
  // quantity reported `oldValue: null` (UPDATE_QUANTITY with nothing to
  // restore), which is exactly the null the viewer's undo handler treats
  // as "nothing to revert to" — undo silently did nothing (#2297 shape).
  // A quantity deleted in this session is not there: writing it again creates it,
  // and undo deletes it again (#14666).
  const deleted = existingMutation?.operation === 'DELETE';
  const quantity = authoredQuantity ?? findQuantityInBaseSets(baseQsets, qsetName, quantName);
  const namedUnit = existingMutation?.unitRemoved ? undefined : existingMutation?.unit ?? quantity?.unit;
  const oldQuantityType = existingMutation?.quantityType ?? quantity?.type;
  // The unit a quantity has in the file is no unit of an edit, but undo has to leave it there (#14755), also while
  // another kind does not use it, or a set created over the one in the file has the value.
  // Before a source connects (#15109), carry the existing row's deferred `pendingUnit` into undo metadata as well.
  const pending = existingMutation?.pendingUnit;
  const pendingFromFile: Mutation['oldUnitFromFile'] = pending && !pending.named
    ? (pending.symbol === undefined ? 'unused' : true)
    : undefined;
  const inherited = inheritedFileUnit(own, oldQuantityType, namedUnit, existingMutation?.unitRemoved);
  const oldUnitFromFile = inherited?.fromFile ?? pendingFromFile;
  const oldUnit = namedUnit ?? inherited?.symbol ?? (typeof pending?.symbol === 'string' ? pending.symbol : null);
  const oldUnitSiScale = ownUnitSize(own, oldQuantityType, oldUnit)
    ?? (oldUnit !== null && oldUnit === pending?.symbol ? pending.siScale
      : oldUnit !== null && oldUnit === existingMutation?.unit ? existingMutation.unitSiScale : undefined);
  const oldUnitRemoved = existingMutation?.unitRemoved === true && !pendingFromFile;
  const missingMeasurement = !existingMutation && !authoredQuantity
    && quantity !== undefined && Reflect.get(quantity, MISSING_MEASUREMENT_SYMBOL) === true;
  return {
    oldValue: existingMutation ? existingMutation.value ?? null : missingMeasurement ? null : quantity?.value ?? null,
    ...(missingMeasurement ? { oldFromFile: true as const } : {}),
    isUpdate: !deleted && (existingMutation !== undefined || quantity !== undefined),
    deleted,
    oldQuantityType,
    oldUnit,
    oldUnitSiScale,
    ...(oldUnitFromFile ? { oldUnitFromFile } : {}),
    ...(oldUnitRemoved ? { oldUnitRemoved: true } : {}),
    namedUnit,
  };
}
