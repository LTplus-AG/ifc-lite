/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { validateStepText } from '../src/index.js';

const VALID = '3aZ09_$aaaaaaaaaaaaaaa';

const proxy = (id: number, globalId: string) => `#${id}=IFCBUILDINGELEMENTPROXY('${globalId}',$,$,$,$,$,$,$,$);`;

const schemaFindings = async (records: string) => {
  const text = `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;${records}ENDSEC;END-ISO-10303-21;`;
  return (await validateStepText(text, { categories: ['schema'] })).findings;
};

const messageOf = async (rule: string, records: string) => {
  const messages = (await schemaFindings(records)).filter(f => f.rule === rule).map(f => f.message);
  expect(messages).toHaveLength(1);
  return messages[0];
};

it('says how many characters a GlobalId of the wrong length has', async () => {
  expect(await messageOf('guid-format', proxy(1, VALID.slice(1)))).toMatch(/\b21 characters\b.*\b22\b/);
  expect(await messageOf('guid-format', proxy(1, `${VALID}a`))).toMatch(/\b23 characters\b.*\b22\b/);
});

it('shows the first character of a GlobalId that starts outside 0 to 3', async () => {
  // `$` and `_` belong to the alphabet but sort on either side of the digits.
  for (const first of ['4', 'A', '_', '$']) {
    const message = await messageOf('guid-format', proxy(1, first + VALID.slice(1)));
    expect(message).toContain(`starts with "${first}"`);
    expect(message).toContain('0, 1, 2 or 3');
  }
});

it('shows the first character of a GlobalId that is outside the alphabet', async () => {
  expect(await messageOf('guid-format', proxy(1, `${VALID.slice(0, 19)}-+a`))).toContain('contains "-"');
});

it('names the ABSTRACT entity type a record uses', async () => {
  expect(await messageOf('abstract', `#1=IFCROOT('${VALID}',$,$,$);`)).toMatch(/IfcRoot.*ABSTRACT/);
});

it('names the derived attribute and shows the value held in place of *', async () => {
  const unit = (dimensions: string) => `#1=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);#2=IFCSIUNIT(${dimensions},.LENGTHUNIT.,$,.METRE.);`;
  for (const held of ['#1', '$', '7', '-7', '1000000000000000000000', '2.', '0.25', '1.E-7', '-1.5E-7', '1.E+21', '.METRE.', "'it''s'", 'IFCLABEL(\'x\')']) {
    const message = await messageOf('derived-in-subtype', unit(held));
    expect(message).toContain('Dimensions is derived in IfcSIUnit');
    expect(message.endsWith(`must hold *, but it holds ${held}`), message).toBe(true);
  }
});

it('names the mandatory attribute that has no value', async () => {
  expect(await messageOf('not-optional', '#1=IFCCARTESIANPOINT($);')).toMatch(/Coordinates is mandatory in IfcCartesianPoint.*\$/);
});

it('reports one finding per problem under the existing rule ids', async () => {
  const findings = await schemaFindings([
    proxy(1, VALID),
    proxy(2, 'short'),
    proxy(3, `4${VALID.slice(1)}`),
    proxy(4, `${VALID.slice(0, 21)}-`),
    proxy(5, `-${VALID.slice(1)}`),
    `#6=IFCROOT('${VALID}',$,$,$);`,
    '#7=IFCSIUNIT($,.LENGTHUNIT.,$,.METRE.);',
    '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#9=IFCCARTESIANPOINT($);',
  ].join(''));
  expect(findings.map(f => [f.instance, f.rule, f.attribute]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
    // IfcGloballyUniqueId is STRING(22) FIXED, so a wrong length also breaks the declared type.
    [2, 'invalid-type', 'IfcBuildingElementProxy.GlobalId'],
    [2, 'guid-format', 'IfcBuildingElementProxy.GlobalId'],
    [3, 'guid-format', 'IfcBuildingElementProxy.GlobalId'],
    [4, 'guid-format', 'IfcBuildingElementProxy.GlobalId'],
    [5, 'guid-format', 'IfcBuildingElementProxy.GlobalId'],
    [6, 'abstract', undefined],
    [7, 'derived-in-subtype', 'IfcSIUnit.Dimensions'],
    [9, 'not-optional', 'IfcCartesianPoint.Coordinates'],
  ]);
});
