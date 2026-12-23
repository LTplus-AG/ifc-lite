/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { QuantityMutation } from './types.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import { keptExplicitUnit } from './quantity-explicit-unit.js';

/** Capture metadata before replacing an authored row, as well as its old value. */
export function quantityHistoryBefore(
  existingMutation: QuantityMutation | undefined,
  baseQsets: readonly QuantitySet[],
  authoredQuantity: Quantity | undefined,
  qsetName: string,
  quantName: string,
): { oldValue: number | null; isUpdate: boolean; oldQuantityType?: number; oldUnit: string | null; oldUnitFromFile?: true; namedUnit?: string } {
  // Get old value for undo and to determine CREATE vs UPDATE. An overlay
  // mutation (a prior edit this session) wins; otherwise fall back to the
  // base quantity's own value — `qsetExistsInBase` alone is not enough,
  // since a *new* quantity name can be added to an already-existing qset.
  // Without the base-value fallback, the first edit of an existing base
  // quantity reported `oldValue: null` (UPDATE_QUANTITY with nothing to
  // restore), which is exactly the null the viewer's undo handler treats
  // as "nothing to revert to" — undo silently did nothing (#2297 shape).
  const quantity = authoredQuantity ?? findQuantityInBaseSets(baseQsets, qsetName, quantName);
  const namedUnit = existingMutation?.unitRemoved ? undefined : existingMutation?.unit ?? quantity?.unit;
  // The unit a quantity has in the file is no unit of an edit, but undo has to leave it there (#14755).
  const { explicitUnit, explicitUnitUnresolved } = quantity ? keptExplicitUnit(quantity, existingMutation ?? { operation: 'SET' }) : {};
  return {
    oldValue: existingMutation ? existingMutation.value ?? null : quantity?.value ?? null,
    isUpdate: existingMutation !== undefined || quantity !== undefined,
    oldQuantityType: existingMutation?.quantityType ?? quantity?.type,
    oldUnit: namedUnit ?? explicitUnit ?? null,
    ...(namedUnit === undefined && (explicitUnit !== undefined || explicitUnitUnresolved) ? { oldUnitFromFile: true as const } : {}),
    namedUnit,
  };
}
