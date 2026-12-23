/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { findFileUnit, standardUnit, unitNameStatesScale, type FileUnit } from './named-units.js';

describe('standardUnit (#14672)', () => {
  it.each([
    ['mm', undefined, 'LENGTHUNIT', 1e-3], ['Mm', undefined, 'LENGTHUNIT', 1e6], ['MILLIMETRES', undefined, 'LENGTHUNIT', 1e-3],
    ['µm', undefined, 'LENGTHUNIT', 1e-6], ['μm', undefined, 'LENGTHUNIT', 1e-6], ['kilometer', undefined, 'LENGTHUNIT', 1000],
    ['foot (US survey)', undefined, 'LENGTHUNIT', 1200 / 3937], ['US survey feet', undefined, 'LENGTHUNIT', 1200 / 3937],
    ['ftUS', undefined, 'LENGTHUNIT', 1200 / 3937], ['ft-us', undefined, 'LENGTHUNIT', 1200 / 3937], ['U.S. SURVEY FOOT', undefined, 'LENGTHUNIT', 1200 / 3937],
    ['milli-metre', undefined, 'LENGTHUNIT', 1e-3], ['SQUARE MILLIMETRES', undefined, 'AREAUNIT', 1e-6], ['SQUAREMETRE', undefined, 'AREAUNIT', 1],
    ['ft²', undefined, 'AREAUNIT', 0.09290304], ['pound-force', undefined, 'FORCEUNIT', 4.4482216152605], ['bars', undefined, 'PRESSUREUNIT', 1e5],
    ['Feet', undefined, 'LENGTHUNIT', 0.3048],
    ['m^2', undefined, 'AREAUNIT', 1], ['mm2', undefined, 'AREAUNIT', 1e-6], ['MILLISQUARE_METRE', undefined, 'AREAUNIT', 1e-6],
    ['cubic centimetre', undefined, 'VOLUMEUNIT', 1e-6], ['liter', undefined, 'VOLUMEUNIT', 1e-3],
    ['kg', undefined, 'MASSUNIT', 1], ['T', undefined, 'MAGNETICFLUXDENSITYUNIT', 1], ['t', undefined, 'MASSUNIT', 1000],
    ['min', 'TIMEUNIT', 'TIMEUNIT', 60], ['°C', undefined, 'THERMODYNAMICTEMPERATUREUNIT', 1],
  ])('reads %s', (name, unitType, expected, scale) => {
    const unit = standardUnit(name, unitType);
    expect(unit?.unitType).toBe(expected);
    expect(unit!.siScale / scale).toBeCloseTo(1, 12);
  });

  it.each([
    ['', undefined], ['   ', undefined], ['furlong', undefined], ['FOOTCANDLE', undefined], ['SURVEY FOOT', undefined],
    ['METRE', 'AREAUNIT'], ['m²', 'LENGTHUNIT'], ['mm', 'MASSUNIT'], ['constructor', undefined], ['MM', undefined],
  ])('knows no unit %j for %s', (name, unitType) => {
    expect(standardUnit(name, unitType)).toBeNull();
  });
});

describe('a unit made of several is none of them (#14672)', () => {
  it.each(['l/s', 'L/s', 'bar/s', 'psi/s', 'inch/s', 'mile/s', 'day/s', 'gon/s', 'pound/s', 'kip/s', 'BTU/s', 'm/in', 'metre/s', 'foot/s', 'US survey foot/s'])('%s', name => {
    expect(standardUnit(name)).toBeNull();
    for (const type of ['LENGTHUNIT', 'AREAUNIT', 'VOLUMEUNIT', 'TIMEUNIT', 'PRESSUREUNIT']) expect(standardUnit(name, type), type).toBeNull();
  });

  const NAMES = ['m', 'mm', 'l', 'L', 'in', 'ft', 'h', 'd', 'bar', 'psi', 'kip', 'gon', 'deg', 'lb', 'Btu', 'min', 'inch', 'foot', 'mile', 'day', 'pound', 'metre', 'litre', 'second', 'square metre'];
  it('whatever stands between the parts', () => {
    const read = NAMES.flatMap(name => ['/', '·', '*', '.', '-', ' ', '^', '_', ' / ', '⋅', '²/', '/ '].flatMap(sign => ['s', 'S', 'in', 'm²', 's²', '1'].map(part => `${name}${sign}${part}`)))
      .filter(name => standardUnit(name) !== null);
    expect(read).toEqual([]);
  });

  it('is not the length unit of an area or a volume either', () => {
    for (const name of ['in', 'ft', 'yd', 'ft/s', 'in/s']) for (const type of ['AREAUNIT', 'VOLUMEUNIT']) expect(standardUnit(name, type), `${name} ${type}`).toBeNull();
  });

  it('finds no record of one part', () => {
    const litre: FileUnit = { id: 7, unitType: 'VOLUMEUNIT', symbol: 'L', siScale: 1e-3 };
    expect(findFileUnit([litre], { name: 'l/s' })).toBeNull();
    expect(findFileUnit([litre], { name: 'l/s', unitType: 'VOLUMEUNIT' })).toBeNull();
    const rate: FileUnit = { id: 8, unitType: 'VOLUMETRICFLOWRATEUNIT', symbol: 'L/s', siScale: 1e-3 };
    expect(findFileUnit([litre, rate], { name: 'L/s' })).toBe(rate);
  });
});

describe('findFileUnit', () => {
  const metre: FileUnit = { id: 1, unitType: 'LENGTHUNIT', symbol: 'm', siScale: 1 };
  const yen: FileUnit = { id: 2, unitType: null, symbol: '¥', siScale: 1 };

  it('finds a unit by its symbol or by its standard name', () => {
    expect(findFileUnit([metre], { name: 'm', unitType: 'LENGTHUNIT' })).toBe(metre);
    expect(findFileUnit([metre], { name: 'METERS' })).toBe(metre);
    expect(findFileUnit([metre], { name: 'm', unitType: 'AREAUNIT' })).toBeNull();
    expect(findFileUnit([metre], { name: 'mm' })).toBeNull();
    expect(findFileUnit([metre], { name: '' })).toBeNull();
  });

  it('takes the first of two equal units, and neither of two that differ', () => {
    expect(findFileUnit([metre, { ...metre, id: 9 }], { name: 'm' })).toBe(metre);
    const span: FileUnit = { id: 5, unitType: 'LENGTHUNIT', symbol: 'SPAN', siScale: 0.2286 };
    expect(findFileUnit([span, { ...span, id: 6, siScale: 0.23 }], { name: 'SPAN' })).toBe('ambiguous');
  });

  it('means the standard unit by its name, whatever a file calls so', () => {
    const foot = { id: 3, unitType: 'LENGTHUNIT', symbol: 'ft', siScale: 0.3048 };
    const survey = { id: 4, unitType: 'LENGTHUNIT', symbol: 'ft', siScale: 1200 / 3937 };
    for (const name of ['ft', 'FOOT', 'feet']) {
      expect(findFileUnit([survey, foot], { name })).toBe(foot);
      expect(findFileUnit([survey], { name })).toBeNull();
      expect(findFileUnit([survey], { name, unitType: 'LENGTHUNIT' })).toBeNull();
      expect(unitNameStatesScale(name, 1200 / 3937)).toBe(false);
      expect(unitNameStatesScale(name, 0.3048 * (1 + 5e-8))).toBe(true);
    }
    expect(unitNameStatesScale('SPAN', 0.2286)).toBe(true);
    expect(findFileUnit([foot, survey], { name: 'ft', siScale: 1200 / 3937 })).toBe(survey);
  });

  it('takes money only as money, and not one of two currencies with one symbol', () => {
    expect(findFileUnit([yen], { name: '¥', unitType: null })).toBe(yen);
    expect(findFileUnit([yen], { name: '¥', unitType: 'LENGTHUNIT' })).toBeNull();
    expect(findFileUnit([yen, { ...yen, id: 5 }], { name: '¥', unitType: null })).toBe('ambiguous');
  });
});
