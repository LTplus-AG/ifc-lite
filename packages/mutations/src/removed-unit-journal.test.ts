/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14640: the journal tells a quantity whose unit an edit removed from one that has the unit of the file. */
import { describe, expect, it } from 'vitest';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';

const SET = 'Qto_Own', { Length } = QuantityType;
const FILE_UNIT = { explicitUnit: 'mm', explicitUnitSiScale: 1e-3 };

function open(unit: Partial<Quantity>) {
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(() => [{ name: SET, quantities: [{ name: 'L', type: Length, value: 1, ...unit }, { name: 'W', type: Length, value: 2 }] }]);
  return view;
}
const shown = (view: MutablePropertyView) => view.getQuantitiesForEntity(1);
/** What the exported journal gives in the same file. */
function replayed(view: MutablePropertyView, unit: Partial<Quantity>) {
  const fresh = open(unit);
  fresh.importMutations(view.exportMutations());
  return shown(fresh);
}

describe.each([['with a symbol', FILE_UNIT], ['that cannot be read', { explicitUnitUnresolved: true as const }]])('a unit of the file %s', (_, unit) => {
  it('stays removed in the journal when the removal is written again without a record', () => {
    const view = open(unit);
    view.setQuantity(1, SET, 'L', 1, Length, null);
    view.setQuantity(1, SET, 'L', 1, Length, null, true);
    expect(view.getMutations().map(row => row.undone)).toEqual([undefined]);
    expect(shown(view)[0].quantities[0]).toEqual({ name: 'L', type: Length, value: 1, unit: undefined });
    expect(replayed(view, unit)).toEqual(shown(view));
  });

  it('stays removed when a later edit is undone, and comes back when the removal is', () => {
    const view = open(unit);
    view.setQuantity(1, SET, 'L', 1, Length, null);
    view.setQuantity(1, SET, 'L', 1, Length, 'cm');
    view.setQuantity(1, SET, 'L', 1, Length, null, true);
    expect(view.getMutations().map(row => row.undone)).toEqual([undefined, true]);
    expect(replayed(view, unit)).toEqual(shown(view));
    view.setQuantityInFileUnit(1, SET, 'L', 1, Length, { symbol: unit === FILE_UNIT ? 'mm' : null }, true);
    expect(view.getMutations().map(row => row.undone)).toEqual([true, true]);
    expect(replayed(view, unit)).toEqual(shown(view));
  });

  it('stays removed beside the deletion of another quantity', () => {
    const view = open(unit);
    view.setQuantity(1, SET, 'L', 1, Length, null);
    const { setOverlay } = view.deleteQuantity(1, SET, 'W')!;
    view.restoreSetOverlay(setOverlay!.before);
    expect(view.getMutations().map(row => row.undone)).toEqual([undefined, true]);
    expect(replayed(view, unit)).toEqual(shown(view));
  });
});

it('takes an edit of a quantity without a unit back, whether or not the undo says so', () => {
  for (const unit of [undefined, null]) {
    const view = open({});
    view.setQuantity(1, SET, 'L', 5, Length);
    view.setQuantity(1, SET, 'L', 1, Length, unit, true);
    expect(view.getMutations().map(row => row.undone)).toEqual([true]);
  }
});
