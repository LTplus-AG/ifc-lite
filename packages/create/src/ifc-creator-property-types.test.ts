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
    for (const type of ['IfcReal', 'IfcCountMeasure', 'IfcMassMeasure']) {
      const value = (text: string | number) => line(text, type).split('=')[1];
      expect(value('12.5')).toBe(value(12.5));
    }
  });

  it.each(['1234567890123456789', '-1234567890123456789'])('keeps every digit of %s', (digits) => {
    expect(line(digits, 'IfcInteger')).toContain(`IFCINTEGER(${digits})`);
    expect(line(digits, 'IfcCountMeasure')).toContain(`IFCCOUNTMEASURE(${digits})`);
    expect(line(`${digits}.0`, 'IfcInteger')).toContain(`IFCINTEGER(${digits})`);
  });

  it.each([
    ['2.0', 'IFCINTEGER(2)'],
    ['2.50e1', 'IFCINTEGER(25)'],
    ['-25E+1', 'IFCINTEGER(-250)'],
    ['0e5', 'IFCINTEGER(0)'],
    ['-0', 'IFCINTEGER(0)'],
    ['9007199254740993', 'IFCINTEGER(9007199254740993)'],
    ['9007199254740993e0', 'IFCINTEGER(9007199254740993)'],
    ['-90071992547409.930e2', 'IFCINTEGER(-9007199254740993)'],
  ])('writes the whole number %j under IfcInteger as %s', (text, written) => {
    expect(line(text, 'IfcInteger')).toContain(`'P',$,${written},$)`);
  });

  it.each(['2.5', '-2.5', '25e-1', '1e-400', '1e-999999999', '9007199254740993.5'])('refuses the fraction %j under an integer type', (text) => {
    for (const type of ['IfcInteger', 'IfcPositiveInteger']) {
      expect(() => line(text, type)).toThrow(`Property 'P': ${JSON.stringify(text)} is not a whole number, so it cannot be written as ${type}`);
    }
  });

  it.each([
    ['IfcCountMeasure', 'IFCCOUNTMEASURE(9007199254740993)'],
    ['IfcNumericMeasure', 'IFCNUMERICMEASURE(9007199254740993)'],
  ])('keeps every digit of a whole number with an exponent under %s', (type, written) => {
    expect(line('9007199254740993e0', type)).toContain(`'P',$,${written},$)`);
  });

  it('keeps a fraction under a type that holds one', () => {
    expect(line('25e-1', 'IfcReal')).toContain("'P',$,IFCREAL(2.5),$)");
    expect(line('2.5', 'IfcCountMeasure')).toContain("'P',$,IFCCOUNTMEASURE(2.5),$)");
  });

  it('refuses an exponent that only a long row of zeros could spell out', () => {
    for (const text of ['1e1000000', '1e999999999']) expect(() => line(text, 'IfcInteger')).toThrow(/is not a number/);
    expect(() => line('1e300', 'IfcInteger')).toThrow(/STEP INTEGER/);
  });

  it.each([
    ['1e-11', 'IFCREAL(1.E-11)'],
    ['-2.5e-12', 'IFCREAL(-2.5E-12)'],
    ['1.23456789012e-7', 'IFCREAL(1.23456789012E-7)'],
  ])('keeps the small number %s, as text and as a number', (text, written) => {
    expect(line(text, 'IfcReal')).toContain(`'P',$,${written},$)`);
    expect(line(Number(text), 'IfcReal')).toContain(`'P',$,${written},$)`);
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

  it('writes nothing of a set in which one value is refused', () => {
    const creator = new IfcCreator();
    const storey = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
    const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
    const add = (second: string) => creator.addIfcPropertySet(wall, {
      Name: 'Pset_T',
      Properties: [{ Name: 'A', NominalValue: '2.5', Type: 'IfcReal' }, { Name: 'B', NominalValue: second, Type: 'IfcReal' }],
    });
    expect(() => add('abc')).toThrow(/Property 'B'/);
    add('3');
    const { content } = creator.toIfc();
    // Only the second, accepted call is in the file.
    for (const type of ['IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES']) expect(content.split(`=${type}(`)).toHaveLength(2);
    expect(content.split('=IFCPROPERTYSINGLEVALUE(')).toHaveLength(3);
    // The refused call used up no record numbers either.
    const ids = [...content.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1])).sort((a, b) => a - b);
    expect(ids).toEqual(ids.map((_, index) => index + 1));
  });

  it('refuses a number that has no INTEGER literal', () => {
    expect(() => line('1e21', 'IfcInteger')).toThrow(/STEP INTEGER/);
    expect(() => line(Number.NaN, 'IfcInteger')).toThrow(/STEP INTEGER/);
    expect(() => line(Number.NaN, 'IfcReal')).toThrow(/STEP REAL/);
  });

  it('leaves text under a text type alone, numeric or not', () => {
    // IfcDescriptiveMeasure is a measure by name and a STRING by definition.
    for (const type of ['IfcLabel', 'IfcText', 'IfcIdentifier', 'IfcDescriptiveMeasure']) {
      expect(line('12.5', type)).toContain(`${type.toUpperCase()}('12.5')`);
      expect(line('', type)).toContain(`${type.toUpperCase()}('')`);
    }
  });
});

describe('a number with a fraction under a declared integer type (#14788)', () => {
  const INTEGER_TYPES = ['IfcInteger', 'IfcPositiveInteger', 'IfcDimensionCount', 'IfcIntegerCountRateMeasure'];
  const line = (NominalValue: number, Type?: string): string =>
    propertyLines([{ Name: 'P', NominalValue, Type: Type as 'IfcInteger' }]);

  it.each([2.5, 2.4, -2.5, 0.5, 1e-11])('refuses %d and names the property and its type', (value) => {
    for (const type of INTEGER_TYPES) {
      expect(() => line(value, type)).toThrow(`Property 'P': ${value} is not a whole number, so it cannot be written as ${type}`);
    }
  });

  it('writes a whole number', () => {
    for (const type of INTEGER_TYPES) {
      for (const [value, written] of [[2.0, '2'], [-3, '-3'], [0, '0'], [-0, '0'], [2 ** 53, '9007199254740992']] as const) {
        expect(line(value, type)).toContain(`'P',$,${type.toUpperCase()}(${written}),$)`);
      }
    }
  });

  it('keeps the fraction under a type that holds one, and without a type', () => {
    expect(line(2.5, 'IfcCountMeasure')).toContain("'P',$,IFCCOUNTMEASURE(2.5),$)");
    expect(line(2.5, 'IfcNumericMeasure')).toContain("'P',$,IFCNUMERICMEASURE(2.5),$)");
    expect(line(2.5)).toContain("'P',$,IFCREAL(2.5),$)");
  });

  it('leaves nothing of its set in the file', () => {
    const creator = new IfcCreator();
    const storey = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
    const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
    expect(() => creator.addIfcPropertySet(wall, {
      Name: 'Pset_T',
      Properties: [{ Name: 'A', NominalValue: 1, Type: 'IfcInteger' }, { Name: 'B', NominalValue: 2.5, Type: 'IfcInteger' }],
    })).toThrow(/Property 'B'/);
    const { content } = creator.toIfc();
    for (const type of ['IFCPROPERTYSINGLEVALUE', 'IFCPROPERTYSET', 'IFCRELDEFINESBYPROPERTIES']) expect(content).not.toContain(`=${type}(`);
    const ids = [...content.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1])).sort((a, b) => a - b);
    expect(ids).toEqual(ids.map((_, index) => index + 1));
  });
});
