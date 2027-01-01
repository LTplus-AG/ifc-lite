/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** An aggregate does not mix temperatures whose units have one name but different zero points. */

import assert from 'node:assert/strict';
import { it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { Rule, runRuleSet } from '../index.js';

/** °F with its offset, the same without one (as IFC2X3 writes it), and one with another offset. */
const WITH = '#45', WITHOUT = '#46', OTHER = '#47', CELSIUS = '#42';

type Fn = 'sum' | 'avg' | 'min' | 'max';

/** Two walls with 60 and 80 degrees, each in its unit. `factor` is how the file writes 5/9. */
function load(first: string, second: string, factor = '0.5555555555555556') {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((#41));
#40= IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#41= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#42= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#44= IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(${factor}),#41);
#45= IFCCONVERSIONBASEDUNITWITHOFFSET(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#44,-459.67);
#46= IFCCONVERSIONBASEDUNIT(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#44);
#47= IFCCONVERSIONBASEDUNITWITHOFFSET(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#44,-400.);
#101= IFCWALL('0WallA0000000000000001A',$,'A',$,$,$,$,$,$);
#102= IFCWALL('0WallB0000000000000001B',$,'B',$,$,$,$,$,$);
#110= IFCPROPERTYSINGLEVALUE('T',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(60.),${first});
#111= IFCPROPERTYSET('0Pset00000000000000111A',$,'Temps',$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000112A',$,$,$,(#101),#111);
#120= IFCPROPERTYSINGLEVALUE('T',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(80.),${second});
#121= IFCPROPERTYSET('0Pset00000000000000121A',$,'Temps',$,(#120));
#122= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000122A',$,$,$,(#102),#121);
ENDSEC;
END-ISO-10303-21;
`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
}

async function run(fn: Fn, ...files: ReturnType<typeof load>[]) {
  const models = (await Promise.all(files)).map((store, i) => ({ id: `m${i}`, store }));
  const result = await runRuleSet({ models, ruleSet: { version: 1, name: 't', rules: [{
    id: 'r', name: 'r',
    applicability: { groups: [{ rules: [Rule.ifcType(['IfcWall'])], combinator: 'AND' }], authoredAs: 'chips' },
    requirement: { kind: 'aggregate', fn, subject: { kind: 'property', setName: 'Temps', propertyName: 'T' }, op: 'gte', value: 1 },
  }] } });
  const { passed, actual } = result.specificationResults[0].setResults![0];
  return { passed, actual };
}

const aggregate = (fn: Fn, first: string, second: string) => run(fn, load(first, second));

it.each(['sum', 'avg', 'min', 'max'] as const)('%s refuses one unit name with and without a zero point', async (fn) => {
  const refused = { passed: false, actual: 'mixed units: Fahrenheit' };
  assert.deepEqual(await aggregate(fn, WITH, WITHOUT), refused);
  assert.deepEqual(await aggregate(fn, WITHOUT, WITH), refused);
  assert.deepEqual(await aggregate(fn, WITH, OTHER), refused);
});

it('takes temperatures in one unit', async () => {
  assert.deepEqual(await aggregate('avg', WITH, WITH), { passed: true, actual: '70 Fahrenheit' });
  assert.deepEqual(await aggregate('avg', WITHOUT, WITHOUT), { passed: true, actual: '70 Fahrenheit' });
  assert.deepEqual(await aggregate('avg', CELSIUS, CELSIUS), { passed: true, actual: '70 °C' });
});

it('takes one unit that two models write with different digits', async () => {
  const short = '0.555555555555556';
  assert.deepEqual(await run('avg', load(WITH, WITH), load(WITH, WITH, short)), { passed: true, actual: '70 Fahrenheit' });
  assert.deepEqual(await run('avg', load(WITHOUT, WITHOUT), load(WITHOUT, WITHOUT, short)), { passed: true, actual: '70 Fahrenheit' });
  const refused = { passed: false, actual: 'mixed units: Fahrenheit' };
  assert.deepEqual(await run('avg', load(WITH, WITH), load(OTHER, OTHER, short)), refused);
  assert.deepEqual(await run('avg', load(WITH, WITH), load(WITH, WITH, '0.5556')), refused);
});
