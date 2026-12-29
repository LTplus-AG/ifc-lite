/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: in a model rebuilt from a shared room, a new element is written in the schema of the shared file. The tenth
 * attribute of a space is `InteriorOrExteriorSpace` in IFC2X3 and `PredefinedType` in every later schema.
 */

import assert from 'node:assert/strict';
import { it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { evaluateFilterRules } from './filter-evaluate.js';
import { Rule } from './filter-rules.js';

const FILE = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC2X3'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

it('reads a new space in the schema of the shared file', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer);
  Object.assign(store, { schemaVersion: 'IFC5', sharedFile: { schemaVersion: 'IFC2X3', records: new Map() } });
  const view = new MutablePropertyView(store.properties, 'm');
  const { expressId } = new StoreEditor(store, view).addEntity('IfcSpace',
    ['0Space00000000000000001', null, 'New', null, null, null, null, null, '.ELEMENT.', '.INTERNAL.', null]);
  const found = (attribute: string) => evaluateFilterRules('m', store, [Rule.attribute(attribute, 'contains', 'INTERNAL')], 'AND', { mutationView: view })
    .map((element) => element.expressId);
  assert.deepEqual([found('InteriorOrExteriorSpace'), found('PredefinedType')], [[expressId], []]);
});
