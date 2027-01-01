/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Small values in SI are compared with 4 significant digits, not with 4 decimals: an expansion coefficient of
 * 1.2e-5 is not 0. What only comes out of computing, such as 1e-7 m, is still 0.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from './index.js';
import { extractProjectUnits, ProjectUnits } from './project-units.js';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand } from './columnar-parser.js';
import { scaledPropertyValue, scaledQuantityValue } from './measure-unit-scale.js';

/** One wall with one property and one quantity, both compared in SI, in a file in m or in mm. */
async function inSi(property: string, quantity: string, prefix = '$'): Promise<{ property: unknown; quantity: unknown }> {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((#31,#32,#33,#34));
#31= IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#32= IFCSIUNIT(*,.AREAUNIT.,${prefix},.SQUARE_METRE.);
#33= IFCSIUNIT(*,.VOLUMEUNIT.,${prefix},.CUBIC_METRE.);
#34= IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#101= IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$,$);
#110= IFCPROPERTYSINGLEVALUE('P',$,${property},$);
#112= IFCPROPERTYSET('0Pset00000000000000112A',$,'Pset',$,(#110));
#113= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000113A',$,$,$,(#101),#112);
#120= ${quantity};
#122= IFCELEMENTQUANTITY('0Qset00000000000000122A',$,'Qto',$,$,(#120));
#123= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000123A',$,$,$,(#101),#122);
ENDSEC;
END-ISO-10303-21;
`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const units = extractProjectUnits(store.source!, store.entityIndex);
  const [read] = extractPropertiesOnDemand(store, 101)[0].properties;
  const scaled = scaledPropertyValue(read.value, read.dataType, units, read, store);
  return {
    property: typeof scaled === 'object' && scaled !== null && 'value' in scaled ? scaled.value : scaled,
    quantity: scaledQuantityValue(extractQuantitiesOnDemand(store, 101)[0].quantities[0], units),
  };
}

const COUNT = "IFCQUANTITYCOUNT('Q',$,$,1.,$)";
const property = async (value: string) => (await inSi(value, COUNT)).property;
const length = (value: string, prefix?: string) =>
  inSi(`IFCLENGTHMEASURE(${value})`, `IFCQUANTITYLENGTH('Q',$,$,${value},$)`, prefix);
const area = (value: string, prefix?: string) =>
  inSi(`IFCAREAMEASURE(${value})`, `IFCQUANTITYAREA('Q',$,$,${value},$)`, prefix);
const volume = (value: string, prefix?: string) =>
  inSi(`IFCVOLUMEMEASURE(${value})`, `IFCQUANTITYVOLUME('Q',$,$,${value},$)`, prefix);
const NO_UNITS = ProjectUnits.empty();
const both = (value: number) => ({ property: value, quantity: value });

describe('small values in the comparison', () => {
  it('keeps two small coefficients apart, also negative ones', async () => {
    expect(await property('IFCTHERMALEXPANSIONCOEFFICIENTMEASURE(1.2E-5)')).toBe(1.2e-5);
    expect(await property('IFCTHERMALEXPANSIONCOEFFICIENTMEASURE(2.4E-5)')).toBe(2.4e-5);
    expect(await property('IFCREAL(-1.2E-5)')).toBe(-1.2e-5);
  });

  it('keeps a very small area and volume, as a property and as a quantity', async () => {
    expect(await area('0.00002')).toEqual(both(2e-5));
    expect(await volume('0.000001234')).toEqual(both(1.234e-6));
  });

  it('reads one small value the same in a file in m and in one in mm', async () => {
    expect(await length('0.01234')).toEqual(both(0.01234));
    expect(await length('12.34', '.MILLI.')).toEqual(both(0.01234));
    expect(await area('0.00002')).toEqual(await area('20.', '.MILLI.'));
    expect(await length('1.00005')).toEqual(await length('1000.05', '.MILLI.'));
  });

  it('takes a length below 1e-6 m as 0, in m and in mm', async () => {
    for (const value of ['9.9E-7', '-9.9E-7', '1.E-10']) expect(await length(value)).toEqual(both(0));
    expect(await length('0.00099', '.MILLI.')).toEqual(both(0));
    expect(await length('1.E-6')).toEqual(both(1e-6));
    expect(await length('0.001', '.MILLI.')).toEqual(both(1e-6));
  });

  it('takes an area, volume, angle or temperature below 1e-9 as 0, but not a small material value', async () => {
    expect(await area('9.E-10')).toEqual(both(0));
    expect(await area('1.1E-9')).toEqual(both(1.1e-9));
    expect(await volume('9.E-10')).toEqual(both(0));
    expect(await property('IFCPLANEANGLEMEASURE(9.E-10)')).toBe(0);
    expect(await property('IFCTHERMODYNAMICTEMPERATUREMEASURE(5.7E-14)')).toBe(0);
    expect(await property('IFCVAPORPERMEABILITYMEASURE(2.E-10)')).toBe(2e-10);
  });

  it('takes a number without a unit below 1e-15 as 0', async () => {
    for (const type of ['IFCREAL', 'IFCRATIOMEASURE', 'IFCCOUNTMEASURE']) {
      for (const noise of ['2.E-16', '-1.E-17', '9.9E-16']) expect(Object.is(await property(`${type}(${noise})`), 0)).toBe(true);
      expect(await property(`${type}(1.E-15)`)).toBe(1e-15);
      expect(await property(`${type}(-2.E-15)`)).toBe(-2e-15);
    }
  });

  it('takes a value with a unit that has no limit as 0 only when it is 0', async () => {
    expect(await property('IFCVAPORPERMEABILITYMEASURE(2.E-16)')).toBe(2e-16);
    expect(scaledPropertyValue(2e-16, 'IFCREAL', NO_UNITS, { unit: 'perm', unitSiScale: 1 })).toEqual({ unit: 'perm', value: 2e-16 });
    expect(scaledPropertyValue(2e-16, 'IFCREAL', NO_UNITS, { unit: 'perm' })).toBe('2e-16 ?');
    for (const zero of ['0.', '-0.']) expect(Object.is(await property(`IFCREAL(${zero})`), 0)).toBe(true);
  });

  it('keeps large numbers apart as before', async () => {
    expect(await property('IFCINTEGER(10012345678901)')).toBe(10012345678901);
    expect(await property('IFCREAL(10012345678902.)')).toBe(10012345678902);
    expect(await property('IFCREAL(999999999.1234)')).toBe(999999999.1234);
    expect(await property('IFCREAL(999999999.1235)')).toBe(999999999.1235);
    expect(await property('IFCREAL(1000000000.1234)')).toBe(1000000000.1234);
    expect(await property('IFCREAL(1000000000.1235)')).toBe(1000000000.1235);
    expect(await property('IFCREAL(-1000000000.1235)')).toBe(-1000000000.1235);
  });

  it('ignores noise beyond the 4th digit, and compares from 0.1 upwards with 4 decimals as before', async () => {
    expect(await length('0.0123400001')).toEqual(both(0.01234));
    expect(await length('0.10004')).toEqual(both(0.1));
    expect(await length('12.34564')).toEqual(both(12.3456));
  });
});
