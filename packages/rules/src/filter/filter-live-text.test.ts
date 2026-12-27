/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { IfcParser, getAttributeNamesForSchema } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { evaluateFilterRules } from './filter-evaluate.js';
import { attributesFor, mutatedAttributeValue } from './filter-evaluate-mutations.js';
import { readSubject } from './read-subject.js';
import { Rule } from './filter-rules.js';

async function fixture() {
  const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text',$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  return { store, view, editor };
}

it('distinguishes a literal dollar, an empty string and a cleared live Name (#14993)', async () => {
  const { store, view, editor } = await fixture();
  const slot = getAttributeNamesForSchema('IfcWall', store.schemaVersion).indexOf('Name');
  const names = () => attributesFor(store, 20, view).filter(a => a.name === 'Name').map(a => a.value);
  const nullNames = () => evaluateFilterRules('model', store, [Rule.attribute('Name', 'isNull', '')],
    'AND', { mutationView: view, candidateExpressIds: [20] });
  editor.setPositionalAttribute(20, slot, stepString('.METRE.'));
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('.METRE.');
  expect(names()).toEqual(['.METRE.']);
  editor.setPositionalAttribute(20, slot, '.METRE.');
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('');
  expect(names()).toEqual([]);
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

for (const origin of ['created', 'file']) {
  it(`keeps the ${origin} IfcSIUnit Name enum through a positional edit (#14993)`, async () => {
    const { store, view, editor } = await fixture();
    const id = origin === 'created'
      ? editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId : 10;
    const options = { mutationView: view, candidateExpressIds: [id] };
    const check = (token: string) => {
      const rows = attributesFor(store, id, view).filter(attr => attr.name === 'Name');
      expect(rows.map(attr => attr.value)).toEqual([token]);
      expect(readSubject({ kind: 'attribute', name: 'Name' }, { store, expressId: id, mutationView: view }).values)
        .toEqual([token]);
      expect(evaluateFilterRules('model', store, [Rule.attribute('Name', 'isNull', '')], 'AND', options)).toHaveLength(0);
      for (const rule of [Rule.attribute('Name', 'eq', token), Rule.name('eq', token)]) {
        expect(evaluateFilterRules('model', store, [rule], 'AND', options).map(row => row.expressId)).toEqual([id]);
      }
    };
    if (origin === 'created') check('.METRE.');
    const slots = getAttributeNamesForSchema('IfcSIUnit', store.schemaVersion);
    editor.setPositionalAttribute(id, slots.indexOf('UnitType'), '.TIMEUNIT.');
    editor.setPositionalAttribute(id, slots.indexOf('Name'), '.SECOND.');
    check('.SECOND.');
    expect(mutatedAttributeValue(view, id, 'Name')).toBe('.SECOND.');
  });
}

it('discards obsolete named overrides when a created entity is retyped (#14993)', async () => {
  const { store, view, editor } = await fixture();
  const orgId = editor.addEntity('IfcOrganization', [null, 'InitialOrg', 'InitialDesc', null, null]).expressId;
  editor.setAttribute(orgId, 'Name', 'Edited');
  expect(editor.setEntityType(orgId, 'IfcPerson')).toBe(true);
  const personOpts = { mutationView: view, candidateExpressIds: [orgId] };
  expect(evaluateFilterRules('model', store, [Rule.name('eq', 'Edited')], 'AND', personOpts)).toHaveLength(0);
  const personRows = evaluateFilterRules('model', store, [Rule.ifcType(['IfcPerson'])], 'AND', personOpts);
  expect(personRows).toHaveLength(1);
  expect(personRows[0].name).toBe('');
  expect(personRows[0].globalId).toBe('');
  expect(readSubject({ kind: 'name' }, { store, expressId: orgId, mutationView: view }).values).toEqual([]);
  expect(attributesFor(store, orgId, view).filter(attr => attr.name === 'Name')).toEqual([]);
  expect(mutatedAttributeValue(view, orgId, 'Name')).toBeUndefined();

  const wallId = editor.addEntity('IfcWall', [
    '0GUID00000000000000021', null, 'InitialWall', 'InitialDesc', 'InitialType', null, null, null, null,
  ]).expressId;
  const editedGid = '0EDITED000000000000001';
  editor.setAttribute(wallId, 'GlobalId', editedGid);
  editor.setAttribute(wallId, 'Name', 'RetypedOrg');
  editor.setAttribute(wallId, 'Description', 'RetypedDesc');
  expect(editor.setEntityType(wallId, 'IfcOrganization')).toBe(true);
  const orgOpts = { mutationView: view, candidateExpressIds: [wallId] };
  expect(evaluateFilterRules('model', store, [Rule.globalId([editedGid])], 'AND', orgOpts)).toHaveLength(0);
  expect(readSubject({ kind: 'globalId' }, { store, expressId: wallId, mutationView: view }).values).toEqual(['']);
  expect(mutatedAttributeValue(view, wallId, 'GlobalId')).toBeUndefined();
  expect(evaluateFilterRules('model', store, [Rule.name('eq', 'RetypedOrg')], 'AND', orgOpts).map(row => row.expressId)).toEqual([wallId]);
  expect(readSubject({ kind: 'name' }, { store, expressId: wallId, mutationView: view }).values).toEqual(['RetypedOrg']);
  expect(evaluateFilterRules('model', store, [Rule.attribute('Description', 'eq', 'RetypedDesc')], 'AND', orgOpts).map(row => row.expressId)).toEqual([wallId]);
  expect(mutatedAttributeValue(view, wallId, 'Name')).toBe('RetypedOrg');
});
