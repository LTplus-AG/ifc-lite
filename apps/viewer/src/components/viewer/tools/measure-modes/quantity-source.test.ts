/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { ProjectUnits } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { pickElementQuantities } from './quantities.js';
import { densitySiConverterFor, siConverterFor } from './quantity-source.js';

const millimetre = { symbol: 'mm', siScale: 0.001 };
const quantities = [{
  name: 'Qto_WallBaseQuantities',
  quantities: [
    { name: 'Length', value: 2700, type: QuantityType.Length },
    { name: 'NetVolume', value: 3, type: QuantityType.Volume },
    { name: 'NetWeight', value: 40, type: QuantityType.Weight },
  ],
}];

describe('project units of the selection totals (#15057)', () => {
  it('adds up no quantity in a project unit that cannot be read, and counts it', () => {
    const units = new ProjectUnits(new Map([['LENGTHUNIT', null]]), null);
    const { picked, unreadable } = pickElementQuantities(quantities, siConverterFor(units));
    // The volume has no unit of its own, so it is in cubes of the unreadable length unit.
    assert.deepStrictEqual(picked.map((q) => [q.quantityType, q.value]), [[QuantityType.Weight, 40]]);
    assert.strictEqual(unreadable, 2);
  });

  it('still adds up what declares a unit that can be read', () => {
    const units = new ProjectUnits(new Map([['LENGTHUNIT', null], ['VOLUMEUNIT', { symbol: 'm³', siScale: 1 }]]), null);
    const { picked, unreadable } = pickElementQuantities(quantities, siConverterFor(units));
    assert.deepStrictEqual(picked.map((q) => q.quantityType), [QuantityType.Volume, QuantityType.Weight]);
    assert.strictEqual(unreadable, 1);
    const own = { name: 'Length', value: 2700, type: QuantityType.Length, explicitUnitSiScale: 0.001 };
    assert.strictEqual(siConverterFor(units)(own), 2.7);
    const readable = siConverterFor(new ProjectUnits(new Map([['LENGTHUNIT', millimetre]]), null));
    assert.strictEqual(readable(quantities[0].quantities[0]), 2.7);
  });

  it('takes no density in a unit that cannot be read', () => {
    const units = new ProjectUnits(new Map([['MASSDENSITYUNIT', null]]), null);
    assert.ok(Number.isNaN(densitySiConverterFor(units)(2400)));
    assert.strictEqual(densitySiConverterFor(ProjectUnits.empty())(2400), 2400);
  });
});
