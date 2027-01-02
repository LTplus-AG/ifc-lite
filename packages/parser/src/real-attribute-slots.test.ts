/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getAttributes, getAttributeXsdTypes } from '@ifc-lite/data';
import { describe, expect, it } from 'vitest';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';
import { namedMetadataValue } from './metadata-edit-value.js';

const VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

describe('number slots agree with the XSD attribute table', () => {
  it.each(VERSIONS)('for every attribute of %s', async version => {
    const { entities, types } = getSchemaRegistryForVersion(version);
    const isReal = (type: string | undefined): boolean =>
      type === 'REAL' || (type !== undefined && Object.hasOwn(types, type) && isReal(types[type]));

    // Every slot either source knows, with the type the registry declares for it.
    const slots = new Map<string, { type: string; name: string; declared?: string }>();
    for (const { name, xsdTypesByEntity } of await getAttributes(version)) {
      for (const type of Object.keys(xsdTypesByEntity)) slots.set(`${type}.${name}`, { type, name });
    }
    for (const [entity, { allAttributes = [] }] of Object.entries(entities)) {
      const type = entity.toUpperCase();
      for (const { name, type: declared } of allAttributes) slots.set(`${type}.${name}`, { type, name, declared });
    }

    const different: string[] = [];
    let numbers = 0;
    for (const [slot, { type, name, declared }] of slots) {
      const xsd = getAttributeXsdTypes(version, type, name) ?? [];
      // The table lists `xs:integer` too for some lengths; there the declared type decides.
      const expected = xsd.includes('xs:double') && (!xsd.includes('xs:integer') || isReal(declared));
      if (expected) numbers++;
      if ((namedMetadataValue('90', type, name, version) === 90) !== expected) different.push(slot);
    }
    expect(different).toEqual([]);
    expect(numbers).toBeGreaterThan(300);
  });
});
