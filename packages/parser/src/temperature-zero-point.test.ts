/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 20 °C, 293.15 K and 68 °F are one temperature, however a file states the unit. `IfcSIUnit` with `DEGREE_CELSIUS`
 * has the scale of kelvin but not its zero point, so it must not count as "20 K". Only a temperature has a zero
 * point: a value per kelvin or per degree Celsius is about a difference and gets no offset.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from './index.js';
import { extractProjectUnits } from './project-units.js';
import { extractPropertiesOnDemand } from './columnar-parser.js';
import { scaledPropertyValue } from './measure-unit-scale.js';

const UNITS = `#41= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#42= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#59= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,.MILLI.,.DEGREE_CELSIUS.);
#43= IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#44= IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(1.),#41);
#45= IFCCONVERSIONBASEDUNITWITHOFFSET(#43,.THERMODYNAMICTEMPERATUREUNIT.,'Celsius',#44,-273.15);
#46= IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#41);
#47= IFCCONVERSIONBASEDUNITWITHOFFSET(#43,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#46,-459.67);
#48= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#49= IFCSIUNIT(*,.POWERUNIT.,$,.WATT.);
#50= IFCDERIVEDUNITELEMENT(#49,1);
#51= IFCDERIVEDUNITELEMENT(#48,-1);
#52= IFCDERIVEDUNITELEMENT(#42,-1);
#53= IFCDERIVEDUNIT((#50,#51,#52),.THERMALTRANSMITTANCEUNIT.,$);
#54= IFCDERIVEDUNITELEMENT(#42,1);
#55= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#56= IFCDERIVEDUNITELEMENT(#55,-1);
#57= IFCDERIVEDUNIT((#54,#56),.TEMPERATUREGRADIENTUNIT.,$);
#58= IFCDERIVEDUNIT((#54),.USERDEFINED.,'temperature difference');`;

async function inSi(schema: string, value: string, projectUnit: string, ownUnit = '$'): Promise<unknown> {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('${schema}'));ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,#30);
#30= IFCUNITASSIGNMENT((${projectUnit}));
${UNITS}
#101= IFCWALL('0WallA0000000000000001A',$,'Wall A',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});
#110= IFCPROPERTYSINGLEVALUE('T',$,${value},${ownUnit});
#112= IFCPROPERTYSET('0Pset00000000000000112A',$,'Temps',$,(#110));
#113= IFCRELDEFINESBYPROPERTIES('0Rel00000000000000113A',$,$,$,(#101),#112);
ENDSEC;
END-ISO-10303-21;
`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  const [property] = extractPropertiesOnDemand(store, 101)[0].properties;
  return scaledPropertyValue(property.value, property.dataType, extractProjectUnits(store.source!, store.entityIndex), property, store);
}

const temperature = (value: string) => `IFCTHERMODYNAMICTEMPERATUREMEASURE(${value})`;
const SAME = { UnitType: 'THERMODYNAMICTEMPERATUREUNIT', value: 293.15 };

describe.each(['IFC2X3', 'IFC4', 'IFC4X3_ADD2'])('a temperature in %s compares in kelvin', (schema) => {
  it.each([
    ['kelvin', '293.15', '#41'],
    ['IfcSIUnit DEGREE_CELSIUS', '20.', '#42'],
    ['IfcSIUnit DEGREE_CELSIUS with a prefix', '20000.', '#59'],
    ...(schema === 'IFC2X3' ? [] : [ // IfcConversionBasedUnitWithOffset came with IFC4
      ['IfcConversionBasedUnitWithOffset Celsius', '20.', '#45'],
      ['IfcConversionBasedUnitWithOffset Fahrenheit', '68.', '#47'],
    ]),
  ])('from %s, as the unit of the project and of the property', async (_name, value, unit) => {
    expect(await inSi(schema, temperature(value), unit)).toEqual(SAME);
    expect(await inSi(schema, temperature(value), '#41', unit)).toEqual(SAME);
    expect(await inSi(schema, temperature(value), '#42', unit)).toEqual(SAME);
    // The property's own unit says that a plain number is a temperature.
    expect(await inSi(schema, `IFCREAL(${value})`, '#48', unit)).toEqual(SAME);
  });

  it('but a value per degree, or a difference, gets no offset', async () => {
    const transmittance = { UnitType: 'THERMALTRANSMITTANCEUNIT', value: 0.24 };
    expect(await inSi(schema, 'IFCTHERMALTRANSMITTANCEMEASURE(0.24)', '#53')).toEqual(transmittance);
    expect(await inSi(schema, 'IFCTHERMALTRANSMITTANCEMEASURE(0.24)', '#42')).toEqual(transmittance);
    expect(await inSi(schema, 'IFCTHERMALTRANSMITTANCEMEASURE(0.24)', '#42', '#53')).toEqual(transmittance);
    expect(await inSi(schema, 'IFCREAL(5.)', '#42', '#57')).toEqual({ UnitType: 'TEMPERATUREGRADIENTUNIT', value: 5 });
    expect(await inSi(schema, 'IFCREAL(5.)', '#42', '#58')).toMatchObject({ value: 5 });
    expect(await inSi(schema, 'IFCREAL(5.)', '#42')).toBe(5);
  });
});
