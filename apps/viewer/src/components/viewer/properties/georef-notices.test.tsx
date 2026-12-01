/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencing, type IfcEntity } from '@ifc-lite/parser';
import { isReadOnlyCoordinateOperation } from './georef-notices';

/** Index STEP lines the way the parser hands them to the georef extractor. */
function index(lines: Array<[number, string, IfcEntity['attributes']]>) {
  const entities = new Map<number, IfcEntity>();
  const byType = new Map<string, number[]>();
  for (const [expressId, type, attributes] of lines) {
    entities.set(expressId, { expressId, type, attributes });
    byType.set(type, [...(byType.get(type) ?? []), expressId]);
  }
  return extractGeoreferencing(entities, byType);
}

test('an ePset_RigidOperation georeference is read-only, like an IfcRigidOperation', () => {
  // The exporter would write an ePSet_MapConversion beside it: a second operation.
  const georef = index([
    [10, 'IfcPropertySingleValue', ['FirstCoordinate', null, ['IFCLENGTHMEASURE', 2600000], null]],
    [11, 'IfcPropertySingleValue', ['SecondCoordinate', null, ['IFCLENGTHMEASURE', 1200000], null]],
    [16, 'IfcPropertySet', ['g', null, 'ePset_RigidOperation', null, [10, 11]]],
    [20, 'IfcPropertySingleValue', ['Name', null, ['IFCLABEL', 'EPSG:2056'], null]],
    [21, 'IfcPropertySet', ['h', null, 'ePset_ProjectedCRS', null, [20]]],
  ]);
  assert.equal(georef.source, 'ePSetMapConversion');
  assert.equal(isReadOnlyCoordinateOperation(georef), true);
});

test('an ePSet_MapConversion georeference stays editable', () => {
  const georef = index([
    [10, 'IfcPropertySingleValue', ['Eastings', null, ['IFCLENGTHMEASURE', 2600000], null]],
    [16, 'IfcPropertySet', ['g', null, 'ePSet_MapConversion', null, [10]]],
  ]);
  assert.equal(georef.source, 'ePSetMapConversion');
  assert.equal(isReadOnlyCoordinateOperation(georef), false);
});
