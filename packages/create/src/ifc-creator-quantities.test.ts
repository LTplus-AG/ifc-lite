/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Values of an IfcElementQuantity (#14788): a refused one leaves nothing of its
 * set in the file, a small one keeps its digits, and a count is finite.
 */

import { describe, it, expect } from 'vitest';
import { IfcCreator } from './ifc-creator.js';
import type { QuantityDef } from './types.js';

function wallCreator(Schema: 'IFC2X3' | 'IFC4' | 'IFC4X3' = 'IFC4') {
  const creator = new IfcCreator({ Name: 'P', Schema });
  const storey = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
  return { creator, wall };
}

// Script and JSON callers are untyped, so any kind and any value can arrive here.
const quantity = (Kind: string, Value: unknown, Name = 'A'): QuantityDef => ({ Name, Kind, Value }) as QuantityDef;

function quantityLine(Kind: string, Value: unknown, schema: 'IFC2X3' | 'IFC4' | 'IFC4X3' = 'IFC4'): string {
  const { creator, wall } = wallCreator(schema);
  creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities: [quantity(Kind, Value)] });
  return creator.toIfc().content.split('\n').find((line) => line.includes('=IFCQUANTITY')) ?? '';
}

const REAL_KINDS = ['IfcQuantityLength', 'IfcQuantityArea', 'IfcQuantityVolume', 'IfcQuantityWeight', 'IfcQuantityTime'];

describe('element quantity values (#14788)', () => {
  it.each([
    ['a NaN area', quantity('IfcQuantityArea', Number.NaN, 'B')],
    ['an infinite length', quantity('IfcQuantityLength', Number.POSITIVE_INFINITY, 'B')],
    ['a NaN count', quantity('IfcQuantityCount', Number.NaN, 'B')],
    ['a quantity without a kind', { Name: 'B', Value: 1 } as QuantityDef],
  ])('writes nothing of a set with %s', (_label, refused) => {
    for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const { creator, wall } = wallCreator(schema);
      const first = quantity('IfcQuantityArea', 2.5);
      expect(() => creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities: [first, refused] })).toThrow();
      const setId = creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities: [first] });
      const { content } = creator.toIfc();
      // Only the second, accepted call is in the file.
      for (const type of ['IFCQUANTITYAREA', 'IFCELEMENTQUANTITY', 'IFCRELDEFINESBYPROPERTIES']) {
        expect(content.split(`=${type}(`)).toHaveLength(2);
      }
      expect(content).toContain(`#${setId}=IFCELEMENTQUANTITY(`);
      // The refused call used up no record numbers, and no reference points at a missing record.
      const ids = [...content.matchAll(/^#(\d+)=/gm)].map((match) => Number(match[1])).sort((a, b) => a - b);
      expect(ids).toEqual(ids.map((_, index) => index + 1));
      const known = new Set(ids);
      expect([...content.matchAll(/#(\d+)/g)].filter((match) => !known.has(Number(match[1])))).toEqual([]);
    }
  });

  it.each(REAL_KINDS)('keeps the digits of a small %s', (kind) => {
    expect(quantityLine(kind, 1e-11)).toContain(`=${kind.toUpperCase()}('A',$,$,1.E-11,$)`);
    expect(quantityLine(kind, 2.5e-12)).toContain("('A',$,$,2.5E-12,$)");
    expect(quantityLine(kind, 1.23456789012e-7)).toContain("('A',$,$,1.23456789012E-7,$)");
  });

  it.each(REAL_KINDS)('writes an ordinary %s as before', (kind) => {
    expect(quantityLine(kind, 2.5)).toContain("('A',$,$,2.5,$)");
    expect(quantityLine(kind, 3)).toContain("('A',$,$,3.,$)");
    expect(quantityLine(kind, 0)).toContain("('A',$,$,0.,$)");
    expect(quantityLine(kind, 0.000001)).toContain("('A',$,$,0.000001,$)");
    expect(quantityLine(kind, 1e21)).toContain("('A',$,$,1.E+21,$)");
  });

  it.each([...REAL_KINDS, 'IfcQuantityCount'])('refuses a %s that is no finite number and names it', (kind) => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, '5']) {
      expect(() => quantityLine(kind, value)).toThrow(new RegExp(`Quantity 'A': .* is not a finite number.*${kind}`));
    }
  });

  it.each([[3, '3'], [0, '0'], [1e20, '100000000000000000000']])(
    'writes the whole count %d as %s in every schema', (value, written) => {
      expect(quantityLine('IfcQuantityCount', value, 'IFC2X3')).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written})`);
      expect(quantityLine('IfcQuantityCount', value, 'IFC4')).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written},$)`);
      expect(quantityLine('IfcQuantityCount', value, 'IFC4X3')).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written},$)`);
    });

  it.each([[2.5, '2.5'], [2.4, '2.4'], [0.4, '0.4'], [1e-11, '1.E-11']])(
    'keeps the count %d in IFC2X3 and IFC4, which allow a fraction (#14879)', (value, written) => {
      expect(quantityLine('IfcQuantityCount', value, 'IFC2X3')).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written})`);
      expect(quantityLine('IfcQuantityCount', value, 'IFC4')).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written},$)`);
    });

  it.each(['IFCQUANTITYCOUNT', 'ifcquantitycount', 'IFCQUANTITYCOUNT ', '\tIfcQuantityCount\n'])('treats the kind %j as a count (#14879)', (kind) => {
    expect(() => quantityLine(kind, 2.5, 'IFC4X3')).toThrow(/2\.5 is not a whole number.*IfcQuantityCount in IFC4X3/);
    expect(quantityLine(kind, 3, 'IFC4X3')).toContain("=IFCQUANTITYCOUNT('A',$,$,3,$)");
    expect(quantityLine(kind, 2.5)).toContain("=IFCQUANTITYCOUNT('A',$,$,2.5,$)");
  });

  it.each(['IfcWall', 'Count', '', 'IFCQUANTITYCOUNT/**/', "IFCQUANTITYCOUNT('B',$,$,2.5,$);", 'IfcPhysicalComplexQuantity', 'toString', undefined, null, 5])(
    'refuses the kind %j, which is no quantity class (#14879)', (kind) => {
      const { creator, wall } = wallCreator();
      const Quantities = [quantity('IfcQuantityArea', 2.5), quantity(kind as string, 1, 'B')];
      expect(() => creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities })).toThrow(/Quantity 'B': .*is not a quantity class of IFC4/);
      expect(creator.toIfc().content).not.toContain('IFCQUANTITY');
    });

  it('writes an IfcQuantityNumber in IFC4X3, the only version that has it', () => {
    expect(quantityLine('IfcQuantityNumber', 2.5, 'IFC4X3')).toContain("=IFCQUANTITYNUMBER('A',$,$,2.5,$)");
    for (const schema of ['IFC2X3', 'IFC4'] as const) {
      expect(() => quantityLine('IfcQuantityNumber', 2.5, schema)).toThrow(`is not a quantity class of ${schema}`);
    }
  });

  it.each([2.5, 2.4, 0.4, 1e-11])('refuses the count %d in IFC4X3, which allows whole numbers only (#14879)', (value) => {
    const { creator, wall } = wallCreator('IFC4X3');
    const Quantities = [quantity('IfcQuantityArea', 2.5), quantity('IfcQuantityCount', value, 'B')];
    expect(() => creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities }))
      .toThrow(new RegExp(`Quantity 'B': ${value} is not a whole number.*IFC4X3`));
    // The area before it is not left behind.
    expect(creator.toIfc().content).not.toContain('IFCQUANTITY');
  });

  it('refuses a count from 1e21, which cannot be written as a whole number here', () => {
    expect(() => quantityLine('IfcQuantityCount', 1e21)).toThrow(/STEP INTEGER/);
  });
});

describe('negative element quantities (#14820)', () => {
  const KINDS = [...REAL_KINDS, 'IfcQuantityCount'];
  const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

  it.each(KINDS)('refuses a negative %s, names it and writes nothing of its set', kind => {
    for (const schema of SCHEMAS) {
      const { creator, wall } = wallCreator(schema);
      const Quantities = [quantity('IfcQuantityArea', 2.5), quantity(kind, -2, 'B')];
      expect(() => creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities }))
        .toThrow(new RegExp(`Quantity 'B': -2 is negative.*${kind}`));
      expect(creator.toIfc().content).not.toMatch(/=IFCQUANTITY|=IFCELEMENTQUANTITY/);
    }
  });

  it.each(KINDS)('still writes a %s of zero', kind => {
    for (const schema of SCHEMAS) {
      const { creator, wall } = wallCreator(schema);
      creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities: [quantity(kind, 0, 'B')] });
      expect(creator.toIfc().content).toMatch(new RegExp(`=${kind.toUpperCase()}\\('B',\\$,\\$,0\\.?[,)]`));
    }
  });

  it.each(KINDS)('can retry the same %s set with zero after a refused member (#14820)', kind => {
    for (const schema of SCHEMAS) {
      const { creator, wall } = wallCreator(schema);
      const add = (value: number) => creator.addIfcElementQuantity(wall, {
        Name: 'Qto_Retry',
        Quantities: [quantity('IfcQuantityArea', 2.5, 'First'), quantity(kind, value, 'Last')],
      });
      expect(() => add(-0.25)).toThrow(`Quantity 'Last': -0.25 is negative, and ${kind} must be at least 0`);
      const setId = add(0);
      const { content } = creator.toIfc();
      const records = content.split('\n');
      expect(records.filter(row => row.includes('=IFCQUANTITY'))).toHaveLength(2);
      expect(records.filter(row => row.includes('=IFCELEMENTQUANTITY('))).toHaveLength(1);
      expect(records.filter(row => row.includes('=IFCRELDEFINESBYPROPERTIES('))).toHaveLength(1);
      expect(content).toContain(`(#${wall}),#${setId});`);
      expect(content).toContain("IFCQUANTITYAREA('First',$,$,2.5");
      expect(content).toMatch(new RegExp(`=${kind.toUpperCase()}\\('Last',\\$,\\$,0\\.?[,)]`));
    }
  });

  it('writes a negative IfcQuantityNumber, which has no such rule', () => {
    const { creator, wall } = wallCreator('IFC4X3');
    creator.addIfcElementQuantity(wall, { Name: 'Qto_T', Quantities: [quantity('IfcQuantityNumber', -2, 'B')] });
    expect(creator.toIfc().content).toContain("=IFCQUANTITYNUMBER('B',$,$,-2.,$)");
  });
});
