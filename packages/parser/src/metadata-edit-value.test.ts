/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { namedMetadataValue } from './metadata-edit-value.js';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';

const VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

describe('a number set by name is read back as a number (#14996)', () => {
  it.each([
    ['IfcLShapeProfileDef', 'Width', VERSIONS],
    ['IfcCShapeProfileDef', 'Width', VERSIONS],
    ['IfcRectangularPyramid', 'Height', VERSIONS],
    ['IfcRightCircularCone', 'Height', VERSIONS],
    ['IfcRightCircularCylinder', 'Height', VERSIONS],
    ['IfcChamferEdgeFeature', 'Width', ['IFC2X3']],
    ['IfcChamferEdgeFeature', 'Height', ['IFC2X3']],
    ['IfcRigidOperation', 'Height', ['IFC4X3']],
  ] as const)('in %s.%s', (type, name, versions) => {
    for (const version of versions) {
      expect(namedMetadataValue('90', type, name, version), version).toBe(90);
      expect(namedMetadataValue('90.5', type.toUpperCase(), name, version), version).toBe(90.5);
      expect(namedMetadataValue('$', type, name, version), version).toBeNull();
      expect(namedMetadataValue('', type, name, version), version).toBeNull();
    }
  });

  it.each(VERSIONS)('in every attribute that %s declares with a REAL type', version => {
    const { entities, types } = getSchemaRegistryForVersion(version);
    const isReal = (type: string): boolean => type === 'REAL' || (Object.hasOwn(types, type) && isReal(types[type]));
    const asText: string[] = [];
    let found = 0;
    for (const [type, { allAttributes = [] }] of Object.entries(entities)) {
      for (const { name, type: declared, isList, isSet, isArray } of allAttributes) {
        if (isList || isSet || isArray || !isReal(declared)) continue;
        found++;
        if (namedMetadataValue('90', type, name, version) !== 90) asText.push(`${type}.${name}`);
      }
    }
    expect(asText).toEqual([]);
    expect(found).toBeGreaterThan(300);
  });

  it.each(VERSIONS)('and leaves the other values as they are in %s', version => {
    // The table lists both number types here as well, but the pixels are counted.
    expect(namedMetadataValue('90', 'IfcPixelTexture', 'Width', version)).toBe('90');
    expect(namedMetadataValue('90', 'IfcLShapeProfileDef', 'ProfileName', version)).toBe('90');
    expect(namedMetadataValue('wide', 'IfcLShapeProfileDef', 'Width', version)).toBe('wide');
  });
});
