/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { IfcParser, getAttributeNamesForSchema } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { evaluateFilterRules } from './filter-evaluate.js';
import { attributesFor, mutatedAttributeValue } from './filter-evaluate-mutations.js';
import { Rule } from './filter-rules.js';

it('distinguishes a literal dollar, an empty string and a cleared live Name (#14993)', async () => {
  const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text',$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  const slot = getAttributeNamesForSchema('IfcWall', store.schemaVersion).indexOf('Name');
  const names = () => attributesFor(store, 20, view).filter(a => a.name === 'Name').map(a => a.value);
  const nullNames = () => evaluateFilterRules('model', store, [Rule.attribute('Name', 'isNull', '')],
    'AND', { mutationView: view, candidateExpressIds: [20] });
  editor.setPositionalAttribute(20, slot, stepString('$'));
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('$');
  expect(names()).toEqual(['$']);
  editor.setAttribute(20, 'Name', '');
  expect(names()).toEqual(['']);
  expect(nullNames()).toHaveLength(0);
  editor.setPositionalAttribute(20, slot, null);
  expect(names()).toEqual([]);
  expect(nullNames()).toHaveLength(1);
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('');
  expect(store.entities.getName(20)).toBe('Old');
});
