/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A rule that compares in SI, as every numeric rule from an IDS file does, reads 20 °C as 293.15 K, not as 20 K.
 * The same for comparing two temperatures, and for writing a bound in °C or °F to IDS. A value per kelvin is about a
 * difference and keeps its number.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { Rule, ruleSetToIds, runRuleSet, type InformationRule, type RuleSetFile } from '../index.js';
import { matchRuleThroughSubject } from './subject-match.js';
import type { PropertyRule } from './filter-rules.js';

const KELVIN = '#41', CELSIUS = '#42', FAHRENHEIT = '#45';

async function parse(projectUnit: string): Promise<IfcDataStore> {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((${projectUnit},#53));
#40= IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#41= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#42= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#44= IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#41);
#45= IFCCONVERSIONBASEDUNITWITHOFFSET(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#44,-459.67);
#48= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#49= IFCSIUNIT(*,.POWERUNIT.,$,.WATT.);
#50= IFCDERIVEDUNITELEMENT(#49,1);
#51= IFCDERIVEDUNITELEMENT(#48,-1);
#52= IFCDERIVEDUNITELEMENT(#42,-1);
#53= IFCDERIVEDUNIT((#50,#51,#52),.THERMALTRANSMITTANCEUNIT.,$);
#101= IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#110= IFCPROPERTYSINGLEVALUE('Project20',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),$);
#111= IFCPROPERTYSINGLEVALUE('C20',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(20.),#42);
#112= IFCPROPERTYSINGLEVALUE('K293',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(293.15),#41);
#113= IFCPROPERTYSINGLEVALUE('F68',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#45);
#115= IFCPROPERTYSINGLEVALUE('Real20',$,IFCREAL(20.),#42);
#116= IFCPROPERTYSINGLEVALUE('Difference',$,IFCREAL(20.),#55);
#54= IFCDERIVEDUNITELEMENT(#42,1);
#55= IFCDERIVEDUNIT((#54),.USERDEFINED.,'temperature difference');
#114= IFCPROPERTYSINGLEVALUE('U',$,IFCTHERMALTRANSMITTANCEMEASURE(0.24),$);
#120= IFCPROPERTYSET('0Pset00000000000000120A',$,'Temps',$,(#110,#111,#112,#113,#114,#115,#116));
#121= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000121A',$,$,$,(#101),#120);
ENDSEC;
END-ISO-10303-21;
`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
}

const inSi = (name: string, op: 'gte' | 'lte', value: string): PropertyRule => ({ ...Rule.property('Temps', name, op, value), valueUnit: 'si' }) as PropertyRule;
const walls = { groups: [{ rules: [{ ...Rule.ifcType(['IfcWall']), exactClass: true }], combinator: 'AND' as const }], authoredAs: 'chips' as const };
const file = (rule: InformationRule): RuleSetFile => ({ version: 1, name: 'test', rules: [rule] });

describe('a temperature in °C or °F has its own zero point', () => {
  it('is compared in kelvin by a rule in SI, for the unit of the project and of the property', async () => {
    const store = await parse(CELSIUS);
    for (const name of ['Project20', 'C20', 'K293', 'F68', 'Real20']) {
      assert.equal(matchRuleThroughSubject(inSi(name, 'gte', '293'), store, 101), true, `${name} is at least 293 K`);
      // Read as 20 K it would pass a limit that it breaks.
      assert.equal(matchRuleThroughSubject(inSi(name, 'lte', '290'), store, 101), false, `${name} is more than 290 K`);
    }
    assert.equal(matchRuleThroughSubject(inSi('Project20', 'gte', '293'), await parse(KELVIN), 101), false, '20 K');
  });

  it('gives no offset to a value per degree or to a difference', async () => {
    const store = await parse(CELSIUS);
    assert.equal(matchRuleThroughSubject(inSi('Difference', 'lte', '20'), store, 101), true);
    assert.equal(matchRuleThroughSubject(inSi('U', 'lte', '0.24'), store, 101), true);
    assert.equal(matchRuleThroughSubject(inSi('U', 'gte', '0.24'), store, 101), true);
  });

  it('equals the same temperature in another unit', async () => {
    const store = await parse(KELVIN);
    const compare = async (left: string, right: string, op: 'lte' | 'gte' | 'gt') => {
      const side = (propertyName: string) => ({ kind: 'property' as const, setName: 'Temps', propertyName });
      const result = await runRuleSet({ models: [{ id: 'm', store }], ruleSet: file({
        id: 'r', name: 'r', applicability: walls, requirement: { kind: 'compare', left: side(left), right: side(right), op },
      }) });
      return result.specificationResults[0].entityResults[0].passed;
    };
    assert.equal(await compare('C20', 'K293', 'gte'), true);
    assert.equal(await compare('C20', 'K293', 'lte'), true);
    assert.equal(await compare('C20', 'Project20', 'gt'), true, '20 °C is more than 20 K');
    assert.equal(await compare('F68', 'C20', 'gt'), false);
    assert.equal(await compare('C20', 'C20', 'gte'), true);
  });

  it.each([[CELSIUS, '293.15'], [FAHRENHEIT, '266.483333333333'], [KELVIN, '20']])('goes to IDS in kelvin, from project unit %s', async (unit, kelvin) => {
    const store = await parse(unit);
    const exported = ruleSetToIds(file({ id: 'r', name: 'r', applicability: walls, requirement: {
      kind: 'element', block: { groups: [{ rules: [Rule.property('Temps', 'Project20', 'gte', '20')], combinator: 'AND' }], authoredAs: 'chips' },
    } } as InformationRule), { models: [{ id: 'm', store }] });
    assert.deepEqual(exported.refused, []);
    assert.equal(/minInclusive value="([^"]+)"/.exec(exported.xml ?? '')?.[1], kelvin);
  });
});
