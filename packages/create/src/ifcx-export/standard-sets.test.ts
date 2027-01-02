/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { catalogSets } from './properties.js';
import { targetSchema } from './schema.js';
import { StandardSets } from './standard-sets.js';
import { enumeration } from './step-records.js';

it.each(['IFC4', 'IFC4X3'] as const)('distinguishes occurrence and predefined type restrictions in %s', async name => {
  const sets = await StandardSets.load(targetSchema(name));
  const value = { source: 'flag', kind: 'boolean' as const, value: true, names: ['flag'], standard: [] };
  const ladder = { source: 'flag', set: 'Pset_TankOccurrence', name: 'HasLadder' };
  const tank = { className: 'IfcTank', predefinedType: undefined };
  expect(sets.fit(value, ladder, { ...tank, member: 'occurrence' })).toMatchObject({ name: 'HasLadder' });
  expect(sets.fit(value, ladder, { ...tank, member: 'type' })).toMatch(/not for a type/);

  const hose = { source: 'flag', set: 'Pset_ValveTypeGasTap', name: 'HasHoseUnion' };
  const valve = { className: 'IfcValve', member: 'type' as const };
  expect(sets.fit(value, hose, { ...valve, predefinedType: enumeration('GASTAP') })).toMatchObject({ name: 'HasHoseUnion' });
  expect(sets.fit(value, hose, { ...valve, predefinedType: enumeration('CHECK') })).toMatch(/not for IfcValve/);
});

it('matches user-defined ObjectType suffixes under USERDEFINED while keeping enum predefined types', async () => {
  const sets = await StandardSets.load(targetSchema('IFC4'));
  const length = { source: 'len', kind: 'length' as const, value: 0.1, names: ['len'], standard: [] };
  const accessory = { className: 'IfcDiscreteAccessory', member: 'occurrence' as const };
  const plate = { source: 'len', set: 'Pset_DiscreteAccessoryCornerFixingPlate', name: 'CornerFixingPlateFlangeWidthInPlaneZ' };
  expect(sets.fit(length, plate, { ...accessory, predefinedType: enumeration('USERDEFINED'), objectType: 'Corner fixing plate' }))
    .toMatchObject({ name: 'CornerFixingPlateFlangeWidthInPlaneZ' });
  expect(sets.fit(length, plate, { ...accessory, predefinedType: enumeration('USERDEFINED'), objectType: 'Edge fixing plate' }))
    .toMatch(/not for IfcDiscreteAccessory/);
  expect(sets.fit(length, plate, { ...accessory, predefinedType: enumeration('SHOE'), objectType: 'Corner fixing plate' }))
    .toMatch(/not for IfcDiscreteAccessory/);

  const shoe = { source: 'len', set: 'Pset_DiscreteAccessoryColumnShoe', name: 'ColumnShoeBasePlateWidth' };
  expect(sets.fit(length, shoe, { ...accessory, predefinedType: enumeration('SHOE') })).toMatchObject({ name: 'ColumnShoeBasePlateWidth' });
  expect(sets.fit(length, shoe, { ...accessory, predefinedType: enumeration('USERDEFINED'), objectType: 'SHOE' }))
    .toMatch(/not for IfcDiscreteAccessory/);
});

it('keeps oversized catalogue text outside the standard label and identifier fields', () => {
  const reports: string[] = [];
  const manufacturer = 'M'.repeat(256);
  const gtin = 'G'.repeat(256);
  const row = 'R'.repeat(256);
  const articleNumber = 'A'.repeat(255);
  const sets = catalogSets({ manufacturer, gtin, articleNumber }, row, 'IFC4', message => reports.push(message));
  const entries = (set: string) => sets.find(s => s.name === set)?.properties.map(p => [p.name, p.attributes.NominalValue]);
  expect(entries('Pset_ManufacturerTypeInformation')).toEqual([
    ['ArticleNumber', `IFCIDENTIFIER('${articleNumber}')`],
  ]);
  expect(entries('IfcxParam_Catalog')).toEqual([
    ['Manufacturer', `IFCTEXT('${manufacturer}')`],
    ['ArticleNumber', `IFCIDENTIFIER('${articleNumber}')`],
    ['GTIN', `IFCTEXT('${gtin}')`],
    ['ModelLabel', `IFCTEXT('${row}')`],
  ]);
  expect(reports).toHaveLength(3);
});
