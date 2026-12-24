/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A set that cannot be named or identified leaves nothing in the file (#14815). */

import { describe, expect, it } from 'vitest';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { IfcCreator } from './ifc-creator.js';
import type { PropertySetDef, QuantitySetDef } from './types.js';

const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
type Schema = (typeof SCHEMAS)[number];

/** A wall in a file whose GlobalId source breaks after `valid` more ids, once `arm` is called. */
function wallCreator(Schema: Schema = 'IFC4') {
  let valid = Number.POSITIVE_INFINITY;
  const creator = new IfcCreator({ Name: 'P', Schema, GuidSource: () => (valid-- > 0 ? generateIfcGuid() : 'no-guid') });
  const storey = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  const wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
  return { creator, wall, arm: (count: number) => { valid = count; } };
}

const SETS = {
  property: {
    record: 'IFCPROPERTYSET', member: 'IFCPROPERTYSINGLEVALUE', method: 'addIfcPropertySet',
    // Script and JSON callers are untyped, so any name can arrive.
    add: (creator: IfcCreator, wall: number, Name: unknown) =>
      creator.addIfcPropertySet(wall, { Name, Properties: [{ Name: 'A', NominalValue: 1 }] } as PropertySetDef),
  },
  quantity: {
    record: 'IFCELEMENTQUANTITY', member: 'IFCQUANTITYAREA', method: 'addIfcElementQuantity',
    add: (creator: IfcCreator, wall: number, Name: unknown) =>
      creator.addIfcElementQuantity(wall, { Name, Quantities: [{ Name: 'A', Kind: 'IfcQuantityArea', Value: 2.5 }] } as QuantitySetDef),
  },
};

describe.each(Object.keys(SETS) as (keyof typeof SETS)[])('a %s set that is refused (#14815)', kind => {
  const { add, record, member, method } = SETS[kind];

  /** Only the one accepted set is in the file, right after the records before it. */
  function expectOnlyAcceptedSet(creator: IfcCreator, wall: number): void {
    add(creator, wall, 'Set_T');
    const { content } = creator.toIfc();
    for (const type of [record, member, 'IFCRELDEFINESBYPROPERTIES']) expect(content.split(`=${type}(`)).toHaveLength(2);
    const ids = [...content.matchAll(/^#(\d+)=/gm)].map(match => Number(match[1])).sort((a, b) => a - b);
    expect(ids).toEqual(ids.map((_, index) => index + 1));
  }

  it.each([undefined, null, 5])('leaves nothing behind and says that the name %j is missing', name => {
    for (const schema of SCHEMAS) {
      const { creator, wall } = wallCreator(schema);
      expect(() => add(creator, wall, name)).toThrow(new RegExp(`${method}: Name is required`));
      expectOnlyAcceptedSet(creator, wall);
    }
  });

  it.each([['the set', 0], ['the relationship', 1]] as const)('leaves nothing behind when no GlobalId can be made for %s', (_part, valid) => {
    const { creator, wall, arm } = wallCreator();
    arm(valid);
    expect(() => add(creator, wall, 'Set_T')).toThrow(/invalid IFC GlobalId/);
    arm(Number.POSITIVE_INFINITY);
    expectOnlyAcceptedSet(creator, wall);
  });
});
