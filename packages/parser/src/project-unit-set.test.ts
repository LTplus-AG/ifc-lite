/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { declareProjectUnits, declaredProjectUnits, ProjectUnits } from './project-unit-set.js';
import { extractProjectUnits } from './project-units.js';

describe('units declared for a model without unit records (#14923)', () => {
  const entityIndex = { byId: new Map(), byType: new Map<string, number[]>() };
  declareProjectUnits(entityIndex, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }], ['NOSUCHUNIT', { symbol: 'q', siScale: 2 }]]));
  const units = extractProjectUnits(new Uint8Array(), entityIndex);

  it('are the ones its reader gets', () => {
    expect(units).toBe(declaredProjectUnits(entityIndex));
    expect(units.unitForMeasure('IfcLengthMeasure')).toEqual({ symbol: 'mm', siScale: 0.001 });
    expect(units.resolvedForUnitType('NOSUCHUNIT')).toBeUndefined();
  });

  it('leave a kind that was not declared unknown, not SI', () => {
    expect(units.unitForMeasure('IfcMassMeasure')).toBeNull();
    expect(units.unitForType('MASSUNIT', 'kg')).toBeNull();
    expect(ProjectUnits.empty().unitForMeasure('IfcMassMeasure')?.symbol).toBe('kg');
  });

  it('say nothing about another model', () => {
    expect(declaredProjectUnits({})).toBeUndefined();
  });
});
