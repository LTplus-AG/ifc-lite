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

function quantityLine(Kind: string, Value: unknown): string {
  const { creator, wall } = wallCreator();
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

  it.each([[3, '3'], [2.4, '2'], [2.5, '3'], [0.4, '0'], [1e20, '100000000000000000000']])(
    'rounds the finite count %d to %s', (value, written) => {
      expect(quantityLine('IfcQuantityCount', value)).toContain(`=IFCQUANTITYCOUNT('A',$,$,${written},$)`);
    });

  it('refuses a count from 1e21, which cannot be written as a whole number here', () => {
    expect(() => quantityLine('IfcQuantityCount', 1e21)).toThrow(/STEP INTEGER/);
  });
});
