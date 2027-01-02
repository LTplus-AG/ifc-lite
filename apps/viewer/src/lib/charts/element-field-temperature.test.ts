/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A temperature in its own unit gets that unit's zero point in a chart column, also in °C with an SI prefix. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ElementFieldBinding } from '@ifc-lite/charts';
import type { ListColumnUnitResolver } from '@/lib/units/list-column-units';
import { resolveFieldCell } from './element-field-units';

const field = { valueKind: 'number', dataType: 'IFCTHERMODYNAMICTEMPERATUREMEASURE' } as unknown as ElementFieldBinding;
const resolver = { targetUnit: () => ({ scale: 1, offset: 0 }) } as unknown as ListColumnUnitResolver;
const inKelvin = (value: number, unit: string, unitSiScale: number, unitSiOffset?: number) => {
  const cell = resolveFieldCell(
    { value, status: 'value', unit, unitSiScale, unitSiOffset, dataType: field.dataType },
    { field, index: 0, columnUnit: 'K', modelId: 'm', projectUnits: undefined, resolver },
  );
  assert.equal(cell.status, 'value');
  return Math.round(Number(cell.value) * 1e6) / 1e6;
};

test('a chart reads °C, m°C, °F and K as one temperature', () => {
  assert.equal(inKelvin(293.15, 'K', 1), 293.15);
  assert.equal(inKelvin(20, '°C', 1), 293.15);
  assert.equal(inKelvin(20000, 'm°C', 0.001), 293.15);
  assert.equal(inKelvin(68, '°F', 5 / 9, 459.67 * 5 / 9), 293.15);
});
