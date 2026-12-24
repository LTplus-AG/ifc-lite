/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Quantity } from '@ifc-lite/data';
import { sameUnitSize, type RecordedUnit } from './quantity-unit-size.js';
import type { Mutation, QuantityMutation } from './types.js';

/**
 * The explicit `Unit` an edited quantity keeps (#11592). An edit changes the
 * number, not the unit it is measured in, so the base quantity's own `Unit`
 * and its SI scale stay with it, also when the edit repeats that unit's symbol.
 * They are dropped when the edit removes the unit, names another unit (a
 * symbol with no known scale) or changes the quantity type, because the base
 * unit no longer describes the value.
 */
export function keptExplicitUnit(base: Quantity, mutation: QuantityMutation): Pick<Quantity, 'explicitUnit' | 'explicitUnitSiScale' | 'explicitUnitUnresolved'> {
  const namesOtherUnit = mutation.unit !== undefined && mutation.unit !== base.explicitUnit;
  if (mutation.unitRemoved || namesOtherUnit || (mutation.quantityType !== undefined && mutation.quantityType !== base.type)) return {};
  const { explicitUnit, explicitUnitSiScale, explicitUnitUnresolved } = base;
  return {
    ...(explicitUnit !== undefined ? { explicitUnit } : {}),
    ...(explicitUnitSiScale !== undefined ? { explicitUnitSiScale } : {}),
    ...(explicitUnitUnresolved ? { explicitUnitUnresolved } : {}),
  };
}

export const statesUnit = (own: Quantity | undefined): own is Quantity =>
  own !== undefined && (own.explicitUnit !== undefined || own.explicitUnitUnresolved === true);

/**
 * What a history record says about the unit `own` has in the file while no edit names or removes one (#14755):
 * its symbol, if it can be read, or `'unused'` while an edit gives the quantity another kind. `undefined` if an
 * edit decides about the unit or the file states none.
 */
export function inheritedFileUnit(own: Quantity | undefined, type: Quantity['type'] | undefined, named: string | undefined, removed: boolean | undefined): { symbol?: string; fromFile: NonNullable<Mutation['unitFromFile']> } | undefined {
  if (named !== undefined || removed || !statesUnit(own)) return undefined;
  return own.type === type ? { symbol: own.explicitUnit, fromFile: true } : { fromFile: 'unused' };
}

/**
 * Whether a record made by {@link inheritedFileUnit} means the unit `own` has in this file. A journal can be replayed
 * on another file, where a unit that only happens to be there, or has the symbol but another size, would change the
 * size of the value.
 */
export function isRecordedFileUnit(own: Quantity | undefined, type: Quantity['type'], { symbol, siScale }: RecordedUnit): boolean {
  if (!statesUnit(own) || (own.type === type) === (symbol === undefined)) return false;
  if (typeof symbol !== 'string') return symbol === undefined || own.explicitUnitUnresolved === true;
  return own.explicitUnit === symbol
    && (siScale === undefined || (own.explicitUnitSiScale !== undefined && sameUnitSize(own.explicitUnitSiScale, siScale)));
}
