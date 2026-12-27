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

it('keeps oversized catalogue text outside the standard label and identifier fields', () => {
  const reports: string[] = [];
  const long = 'x'.repeat(256);
  const sets = catalogSets({ manufacturer: long, gtin: long, articleNumber: long.slice(1) }, long, 'IFC4', message => reports.push(message));
  const names = (set: string) => sets.find(s => s.name === set)?.properties.map(p => p.name);
  expect(names('Pset_ManufacturerTypeInformation')).toEqual(['ArticleNumber']);
  expect(names('IfcxParam_Catalog')).toEqual(['Manufacturer', 'ArticleNumber', 'GTIN', 'ModelLabel']);
  expect(reports).toHaveLength(3);
});
