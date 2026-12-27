/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { getAttributeXsdTypes } from '@ifc-lite/data';
import { getAttributeNamesForSchema, getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { getRealTypedSlots, serializeAttributeSlot } from './attribute-real-slots.js';
import { resolveExpressBase } from './step-serialization.js';

const VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

describe('attributes that hold a REAL (#14996)', () => {
  it.each(VERSIONS)('finds every attribute %s declares with a REAL type', (version) => {
    const registry = getSchemaRegistryForVersion(version);
    const missing: string[] = [];
    let found = 0;
    for (const [type, { allAttributes = [] }] of Object.entries(registry.entities)) {
      const real = getRealTypedSlots(type, version);
      allAttributes.forEach((attribute, index) => {
        if (resolveExpressBase(attribute.type, registry) !== 'REAL') return;
        found++;
        if (!real.has(index)) missing.push(`${type}.${attribute.name}`);
      });
    }

    expect(missing).toEqual([]);
    expect(found).toBeGreaterThan(300);
  });

  it.each([
    ['IfcLShapeProfileDef', 'Width', VERSIONS],
    ['IfcCShapeProfileDef', 'Width', VERSIONS],
    ['IfcRectangularPyramid', 'Height', VERSIONS],
    ['IfcRightCircularCone', 'Height', VERSIONS],
    ['IfcRightCircularCylinder', 'Height', VERSIONS],
    ['IfcChamferEdgeFeature', 'Width', ['IFC2X3']],
    ['IfcChamferEdgeFeature', 'Height', ['IFC2X3']],
    ['IfcRigidOperation', 'Height', ['IFC4X3']],
  ] as const)('writes a whole number in %s.%s with a decimal point', (type, name, versions) => {
    for (const version of versions) {
      const index = getAttributeNamesForSchema(type, version).indexOf(name);
      expect(serializeAttributeSlot(type, index, 100, version), version).toBe('100.');
    }
  });

  it.each(VERSIONS)('leaves an attribute that can hold a whole number as it is in %s', (version) => {
    // The XSD table lists both number types here as well, but the pixels are counted.
    const names = getAttributeNamesForSchema('IfcPixelTexture', version);
    for (const name of ['Width', 'Height']) {
      expect(getAttributeXsdTypes(version, 'IfcPixelTexture', name)).toEqual(expect.arrayContaining(['xs:double', 'xs:integer']));
      expect(serializeAttributeSlot('IfcPixelTexture', names.indexOf(name), 100, version)).toBe('100');
    }
    // A SELECT of integer, real and other types.
    expect(getRealTypedSlots('IfcPropertySingleValue', version).has(2)).toBe(false);
  });

  it.each(VERSIONS)('never marks an entity, SELECT, or STRING attribute as REAL in %s (#15069)', (version) => {
    const registry = getSchemaRegistryForVersion(version);
    const bad: string[] = [];
    for (const [type, { allAttributes = [] }] of Object.entries(registry.entities)) {
      for (const index of getRealTypedSlots(type, version)) {
        const attr = allAttributes[index];
        const member = attr?.type.replace(/(\[\])+$/, '') ?? '';
        const inner = / OF (\w+)$/.exec(registry.types[member] ?? '')?.[1] ?? member;
        const base = resolveExpressBase(inner, registry) ?? inner.toUpperCase();
        if (base !== 'REAL' && base !== 'NUMBER') bad.push(`${type}.${attr?.name ?? index}:${attr?.type}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
