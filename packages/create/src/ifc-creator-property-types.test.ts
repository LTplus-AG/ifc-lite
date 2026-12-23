/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A numeric property is written as the measure type it declares.
 *
 * Every number used to come out as IFCINTEGER or IFCREAL whatever `Type` said,
 * so Pset_WallCommon.ThermalTransmittance declared an
 * IfcThermalTransmittanceMeasure was written `IFCREAL(0.25)` and an IDS
 * data-type check against the standard property set failed on a file the
 * caller had typed correctly.
 */

import { describe, it, expect } from 'vitest';
import { IfcCreator } from './ifc-creator.js';

function propertyLines(properties: Parameters<IfcCreator['addIfcPropertySet']>[1]['Properties']): string {
  const creator = new IfcCreator();
  const storey = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
  creator.addIfcPropertySet(wall, { Name: 'Pset_WallCommon', Properties: properties });
  return creator.toIfc().content
    .split('\n')
    .filter((line) => line.includes('IFCPROPERTYSINGLEVALUE'))
    .join('\n');
}

describe('numeric property values keep their declared measure type', () => {
  it('writes a declared measure type rather than IFCREAL', () => {
    const lines = propertyLines([
      { Name: 'ThermalTransmittance', NominalValue: 0.25, Type: 'IfcThermalTransmittanceMeasure' },
      { Name: 'Span', NominalValue: 5, Type: 'IfcPositiveLengthMeasure' },
      { Name: 'Slope', NominalValue: 0.5, Type: 'IfcPlaneAngleMeasure' },
    ]);
    expect(lines).toContain("'ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.25),$)");
    // A whole length is still a REAL, so it keeps its decimal point.
    expect(lines).toContain("'Span',$,IFCPOSITIVELENGTHMEASURE(5.),$)");
    expect(lines).toContain("'Slope',$,IFCPLANEANGLEMEASURE(0.5),$)");
    expect(lines).not.toContain('IFCREAL');
  });

  it('writes a whole count as an integer literal', () => {
    const lines = propertyLines([{ Name: 'NumberOfRiser', NominalValue: 12, Type: 'IfcCountMeasure' }]);
    expect(lines).toContain("'NumberOfRiser',$,IFCCOUNTMEASURE(12),$)");
  });

  it('keeps the untyped defaults', () => {
    const lines = propertyLines([
      { Name: 'Whole', NominalValue: 3 },
      { Name: 'Fraction', NominalValue: 0.25 },
      { Name: 'ExplicitReal', NominalValue: 2, Type: 'IfcReal' },
    ]);
    expect(lines).toContain("'Whole',$,IFCINTEGER(3),$)");
    expect(lines).toContain("'Fraction',$,IFCREAL(0.25),$)");
    expect(lines).toContain("'ExplicitReal',$,IFCREAL(2.),$)");
  });

  it('refuses a type name that would corrupt the STEP line', () => {
    // Untyped callers (the sandbox, JSON) can pass any string here.
    expect(() => propertyLines([
      { Name: 'Bad', NominalValue: 1, Type: "IfcLengthMeasure(1));#9=IFCWALL('x" as 'IfcLengthMeasure' },
    ])).toThrow(/Invalid property value type/);
    // The string branch splices the declared type the same way.
    expect(() => propertyLines([
      { Name: 'Bad', NominalValue: 'x', Type: "IfcLabel('x');#9=IFCWALL('evil" as 'IfcLabel' },
    ])).toThrow(/Invalid property value type/);
  });

  it('treats an empty declared type as undeclared', () => {
    // JSON callers may default an unset field to '' rather than omitting it.
    const lines = propertyLines([
      { Name: 'Whole', NominalValue: 3, Type: '' as 'IfcReal' },
      { Name: 'Fraction', NominalValue: 0.25, Type: '' as 'IfcReal' },
      { Name: 'Text', NominalValue: 'abc', Type: '' as 'IfcLabel' },
    ]);
    expect(lines).toContain("'Whole',$,IFCINTEGER(3),$)");
    expect(lines).toContain("'Fraction',$,IFCREAL(0.25),$)");
    expect(lines).toContain("'Text',$,IFCLABEL('abc'),$)");
  });
});

describe('text under a declared numeric type (#14651)', () => {
  const line = (NominalValue: string | number, Type: string): string =>
    propertyLines([{ Name: 'P', NominalValue, Type: Type as 'IfcReal' }]);

  it.each([
    ['12.5', 'IfcReal', 'IFCREAL(12.5)'],
    [' -2.5e1 ', 'IfcLengthMeasure', 'IFCLENGTHMEASURE(-25.)'],
    ['0', 'IfcReal', 'IFCREAL(0.)'],
    ['5', 'IfcPositiveLengthMeasure', 'IFCPOSITIVELENGTHMEASURE(5.)'],
    ['12', 'IfcInteger', 'IFCINTEGER(12)'],
    ['12', 'IfcCountMeasure', 'IFCCOUNTMEASURE(12)'],
    ['12.5', 'IfcCountMeasure', 'IFCCOUNTMEASURE(12.5)'],
    ['3', 'IfcPositiveInteger', 'IFCPOSITIVEINTEGER(3)'],
  ])('writes %j under %s as %s', (value, type, expected) => {
    expect(line(value, type)).toContain(`'P',$,${expected},$)`);
  });

  it('writes the same line as the number itself', () => {
    for (const type of ['IfcReal', 'IfcInteger', 'IfcCountMeasure', 'IfcMassMeasure']) {
      const value = (text: string | number) => line(text, type).split('=')[1];
      expect(value('12.5')).toBe(value(12.5));
    }
  });

  it.each(['1234567890123456789', '-1234567890123456789'])('keeps every digit of %s', (digits) => {
    expect(line(digits, 'IfcInteger')).toContain(`IFCINTEGER(${digits})`);
    expect(line(digits, 'IfcCountMeasure')).toContain(`IFCCOUNTMEASURE(${digits})`);
  });

  it.each(['', '   '])('writes blank text %j as no value', (blank) => {
    for (const type of ['IfcReal', 'IfcInteger', 'IfcLengthMeasure', 'IfcCountMeasure']) {
      expect(line(blank, type)).toContain("'P',$,$,$)");
    }
  });

  it.each(['abc', '12,5', '12 m', '0x10', 'NaN', 'Infinity', '1e999', '.'])('refuses %j and names the property and its type', (text) => {
    expect(() => line(text, 'IfcReal')).toThrow(`Property 'P': ${JSON.stringify(text)} is not a number, so it cannot be written as IfcReal`);
    expect(() => line(text, 'IfcInteger')).toThrow(/IfcInteger/);
  });

  it('refuses a number that has no INTEGER literal', () => {
    expect(() => line('1e21', 'IfcInteger')).toThrow(/STEP INTEGER/);
    expect(() => line(Number.NaN, 'IfcInteger')).toThrow(/STEP INTEGER/);
  });

  it('leaves text under a text type alone, numeric or not', () => {
    // IfcDescriptiveMeasure is a measure by name and a STRING by definition.
    for (const type of ['IfcLabel', 'IfcText', 'IfcIdentifier', 'IfcDescriptiveMeasure']) {
      expect(line('12.5', type)).toContain(`${type.toUpperCase()}('12.5')`);
      expect(line('', type)).toContain(`${type.toUpperCase()}('')`);
    }
  });
});
