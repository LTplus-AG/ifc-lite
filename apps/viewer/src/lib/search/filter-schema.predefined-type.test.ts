/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import test from 'node:test';
import { StepExporter } from '@ifc-lite/export';
import { StoreEditor } from '@ifc-lite/mutations';
import { getAttributeNamesForSchema, IfcParser } from '@ifc-lite/parser';
import { attributesFor, evaluateFilterRules, readSubject, Rule } from '@ifc-lite/rules';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { discoverFilterValues } from './filter-schema.js';

const id = 20;
const guid = '0GUID00000000000000020';

async function wall() {
  const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.SHEAR.);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const view = createModelMutationView(store, 'm');
  const editor = new StoreEditor(store, view);
  const picker = () => discoverFilterValues(store, view).predefinedTypes;
  const matches = (symbol: string) => evaluateFilterRules('m', store, [Rule.predefinedType([symbol])], 'AND', {
    mutationView: view, candidateExpressIds: [id],
  }).map(row => row.expressId);
  assert.deepEqual(picker(), ['SHEAR']);
  assert.deepEqual(matches('SHEAR'), [id]);

  function check(type: string, symbol?: string) {
    const saved = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const line = new TextDecoder().decode(saved.content).split('\n').find(row => row.startsWith('#20='));
    assert.equal(line, `#20=${type.toUpperCase()}('${guid}',$,'Wall',$,$,$,$,$,${symbol ? '.' + symbol + '.' : '$'});`);
    const values = symbol ? [symbol] : [];
    const attrs = attributesFor(store, id, view).filter(attr => attr.name === 'PredefinedType');
    assert.deepEqual(attrs.map(attr => attr.value), values);
    assert.deepEqual(readSubject({ kind: 'predefinedType' }, { store, expressId: id, mutationView: view }).values, values);
    assert.deepEqual(matches('SHEAR'), symbol === 'SHEAR' ? [id] : []);
    assert.deepEqual(matches('COLUMN'), symbol === 'COLUMN' ? [id] : []);
    assert.deepEqual(picker(), values);
  }
  return { editor, check, store, view, picker, matches };
}

test('picker and filter replace SHEAR with COLUMN after a retype (#14993)', async () => {
  const { editor, check } = await wall();
  assert.ok(editor.setEntityType(id, 'IfcColumn', { predefinedType: 'COLUMN' }));
  check('IfcColumn', 'COLUMN');
});

test('clearing the retyped column slot does not restore SHEAR (#14993)', async () => {
  const { editor, check } = await wall();
  assert.ok(editor.setEntityType(id, 'IfcColumn', { predefinedType: 'COLUMN' }));
  editor.setPositionalAttribute(id, getAttributeNamesForSchema('IfcColumn', 'IFC4').indexOf('PredefinedType'), null);
  check('IfcColumn');
});

test('a blank column retype drops the incompatible SHEAR value (#14993)', async () => {
  const { editor, check } = await wall();
  assert.ok(editor.setEntityType(id, 'IfcColumn'));
  check('IfcColumn');
});

test('a blank retype preserves SHEAR when the target allows it (#14993)', async () => {
  const { editor, check } = await wall();
  assert.ok(editor.setEntityType(id, 'IfcWallStandardCase'));
  check('IfcWallStandardCase', 'SHEAR');
});

test('picker, filter and saved STEP agree on free text and on a carried value the class lacks (#15380)', async () => {
  const saved = (store: Awaited<ReturnType<typeof wall>>['store'], view: Awaited<ReturnType<typeof wall>>['view']) =>
    new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content)
      .split('\n').find(row => row.startsWith('#20='));

  const free = await wall();
  assert.ok(free.editor.setEntityType(id, 'IfcRoof', { predefinedType: 'Mansard' }));
  assert.equal(saved(free.store, free.view), `#20=IFCROOF('${guid}',$,'Wall',$,'Mansard',$,$,$,.USERDEFINED.);`);
  const rows = attributesFor(free.store, id, free.view);
  assert.equal(rows.find(row => row.name === 'PredefinedType')?.value, 'USERDEFINED');
  assert.equal(rows.find(row => row.name === 'ObjectType')?.value, 'Mansard');
  assert.deepEqual(free.matches('USERDEFINED'), [id]);
  for (const symbol of ['MANSARD', 'Mansard']) assert.deepEqual(free.matches(symbol), []);
  // The picker never offers USERDEFINED, and must not offer the raw text.
  assert.deepEqual(free.picker(), []);

  const carried = await wall();
  carried.view.setAttribute(id, 'PredefinedType', 'PARAPET');
  assert.ok(carried.editor.setEntityType(id, 'IfcColumn'));
  carried.check('IfcColumn');
  assert.deepEqual(carried.matches('PARAPET'), []);
});
