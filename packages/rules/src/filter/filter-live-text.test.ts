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

  it(`trims and uppercases padded ${origin} IfcSIUnit Name enums to match STEP (#14993)`, async () => {
    const { store, view, editor } = await fixture();
    const id = origin === 'created'
      ? editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, ' .metre. ']).expressId : 10;
    const options = { mutationView: view, candidateExpressIds: [id] };
    if (origin === 'created') {
      expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value))
        .toEqual(['.METRE.']);
      expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values)
        .toEqual(['.METRE.']);
    }
    const slots = getAttributeNamesForSchema('IfcSIUnit', store.schemaVersion);
    editor.setPositionalAttribute(id, slots.indexOf('UnitType'), '.TIMEUNIT.');
    editor.setPositionalAttribute(id, slots.indexOf('Name'), ' .second. ');
    expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value))
      .toEqual(['.SECOND.']);
    expect(readSubject({ kind: 'attribute', name: 'Name' }, { store, expressId: id, mutationView: view }).values)
      .toEqual(['.SECOND.']);
    expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values)
      .toEqual(['.SECOND.']);
    expect(evaluateFilterRules('model', store, [Rule.attribute('Name', 'eq', '.SECOND.')], 'AND', options).map(row => row.expressId))
      .toEqual([id]);
    expect(evaluateFilterRules('model', store, [Rule.name('eq', '.SECOND.')], 'AND', options).map(row => row.expressId))
      .toEqual([id]);
    expect(evaluateFilterRules('model', store, [Rule.attribute('Name', 'eq', ' .second. ')], 'AND', options))
      .toHaveLength(0);
    expect(mutatedAttributeValue(view, id, 'Name')).toBe('.SECOND.');

    // Literal marker preserves padded string verbatim on positional enum slots.
    editor.setPositionalAttribute(id, slots.indexOf('Name'), stepString(' .second. '));
    expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value))
      .toEqual([' .second. ']);
    expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values)
      .toEqual([' .second. ']);
    expect(mutatedAttributeValue(view, id, 'Name')).toBe(' .second. ');
  });

  it(`normalizes padded named ${origin} IfcSIUnit Name edits to match STEP (#14993)`, async () => {
    const { store, view, editor } = await fixture();
    const id = origin === 'created'
      ? editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId : 10;
    const options = { mutationView: view, candidateExpressIds: [id] };
    editor.setAttribute(id, 'Name', ' .second. ');
    expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value))
      .toEqual(['.SECOND.']);
    expect(readSubject({ kind: 'attribute', name: 'Name' }, { store, expressId: id, mutationView: view }).values)
      .toEqual(['.SECOND.']);
    expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values)
      .toEqual(['.SECOND.']);
    expect(evaluateFilterRules('model', store, [Rule.name('eq', '.SECOND.')], 'AND', options).map(row => row.expressId))
      .toEqual([id]);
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

it('drops absent edited and base fields when a file entity is retyped (#14993)', async () => {
  const { store, view, editor } = await fixture();
  const editedGid = '0EDITED000000000000002';
  editor.setAttribute(20, 'GlobalId', editedGid);
  editor.setAttribute(20, 'Name', 'RetypedOrg');
  editor.setAttribute(20, 'Description', 'RetypedDesc');
  editor.setAttribute(20, 'ObjectType', 'WallType');
  editor.setAttribute(20, 'Tag', 'W-20');
  expect(editor.setEntityType(20, 'IfcOrganization')).toBe(true);

  const orgOpts = { mutationView: view, candidateExpressIds: [20] };
  expect(evaluateFilterRules('model', store, [Rule.globalId([editedGid])], 'AND', orgOpts)).toHaveLength(0);
  expect(evaluateFilterRules('model', store, [Rule.globalId(['0GUID00000000000000020'])], 'AND', orgOpts)).toHaveLength(0);
  const orgRows = evaluateFilterRules('model', store, [Rule.ifcType(['IfcOrganization'])], 'AND', orgOpts);
  expect(orgRows).toHaveLength(1);
  expect(orgRows[0].globalId).toBe('');
  expect(orgRows[0].name).toBe('RetypedOrg');
  expect(readSubject({ kind: 'globalId' }, { store, expressId: 20, mutationView: view }).values).toEqual(['']);
  expect(attributesFor(store, 20, view).filter(attr =>
    attr.name === 'GlobalId' || attr.name === 'ObjectType' || attr.name === 'Tag',
  )).toEqual([]);
  expect(mutatedAttributeValue(view, 20, 'GlobalId')).toBe('');
  expect(mutatedAttributeValue(view, 20, 'Tag')).toBe('');
  expect(evaluateFilterRules('model', store, [Rule.name('eq', 'RetypedOrg')], 'AND', orgOpts).map(row => row.expressId)).toEqual([20]);
  expect(readSubject({ kind: 'name' }, { store, expressId: 20, mutationView: view }).values).toEqual(['RetypedOrg']);
  expect(evaluateFilterRules('model', store, [Rule.attribute('Description', 'eq', 'RetypedDesc')], 'AND', orgOpts).map(row => row.expressId)).toEqual([20]);
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('RetypedOrg');

  expect(editor.setEntityType(20, 'IfcPerson')).toBe(true);
  const personOpts = { mutationView: view, candidateExpressIds: [20] };
  expect(evaluateFilterRules('model', store, [Rule.name('eq', 'RetypedOrg')], 'AND', personOpts)).toHaveLength(0);
  expect(evaluateFilterRules('model', store, [Rule.name('eq', 'Old')], 'AND', personOpts)).toHaveLength(0);
  const personRows = evaluateFilterRules('model', store, [Rule.ifcType(['IfcPerson'])], 'AND', personOpts);
  expect(personRows).toHaveLength(1);
  expect(personRows[0].name).toBe('');
  expect(personRows[0].globalId).toBe('');
  expect(readSubject({ kind: 'name' }, { store, expressId: 20, mutationView: view }).values).toEqual([]);
  expect(attributesFor(store, 20, view).filter(attr =>
    attr.name === 'Name' || attr.name === 'GlobalId' || attr.name === 'Description',
  )).toEqual([]);
  expect(mutatedAttributeValue(view, 20, 'Name')).toBe('');

  // Retyping an unedited file entity also drops stale base fields absent from the target class.
  const fresh = await fixture();
  expect(fresh.editor.setEntityType(20, 'IfcOrganization')).toBe(true);
  const freshOpts = { mutationView: fresh.view, candidateExpressIds: [20] };
  expect(evaluateFilterRules('model', fresh.store, [Rule.globalId(['0GUID00000000000000020'])], 'AND', freshOpts)).toHaveLength(0);
  expect(readSubject({ kind: 'globalId' }, { store: fresh.store, expressId: 20, mutationView: fresh.view }).values).toEqual(['']);
  expect(attributesFor(fresh.store, 20, fresh.view).filter(attr => attr.name === 'GlobalId')).toEqual([]);
  expect(mutatedAttributeValue(fresh.view, 20, 'GlobalId')).toBe('');
});

it('suppresses PredefinedType on retyped file walls, handles resource retypes and unknown targets (#14993)', async () => {
  const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('retype-extra.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#15=IFCMATERIAL('Concrete',$,$);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,.SOLIDWALL.);
ENDSEC;
END-ISO-10303-21;`;
  const load = async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);
    return { store, view, editor };
  };

  // Unedited and edited PredefinedType on file wall retyped to IfcOrganization and IfcVertex.
  for (const target of ['IfcOrganization', 'IfcVertex'] as const) {
    for (const edited of [false, true]) {
      const { store, view, editor } = await load();
      if (edited) editor.setAttribute(20, 'PredefinedType', 'MOVABLE');
      expect(editor.setEntityType(20, target)).toBe(true);
      const opts = { mutationView: view, candidateExpressIds: [20] };
      expect(mutatedAttributeValue(view, 20, 'PredefinedType')).toBe('');
      expect(evaluateFilterRules('model', store, [Rule.predefinedType(['SOLIDWALL', 'MOVABLE'])], 'AND', opts)).toHaveLength(0);
      expect(readSubject({ kind: 'predefinedType' }, { store, expressId: 20, mutationView: view }).values).toEqual([]);
    }
  }

  // Explicit clear ('$' / '*') on PredefinedType treats it as absent without falling back to source.
  for (const clear of ['$', ' $ ', ' * ']) {
    const { store, view, editor } = await load();
    editor.setAttribute(20, 'PredefinedType', clear);
    const opts = { mutationView: view, candidateExpressIds: [20] };
    expect(mutatedAttributeValue(view, 20, 'PredefinedType')).toBe('');
    expect(evaluateFilterRules('model', store, [Rule.predefinedType(['SOLIDWALL', '$', '*'])], 'AND', opts)).toHaveLength(0);
    const subject = readSubject({ kind: 'predefinedType' }, { store, expressId: 20, mutationView: view });
    expect(subject.present).toBe(false);
    expect(subject.values).toEqual([]);
  }

  // Non-schema derived fields like 'Type' must still return undefined after retype so callers keep source fallback.
  const derived = await load();
  expect(derived.editor.setEntityType(20, 'IfcColumn')).toBe(true);
  expect(mutatedAttributeValue(derived.view, 20, 'Type')).toBeUndefined();
  expect(derived.editor.setEntityType(20, 'IfcOrganization')).toBe(true);
  expect(mutatedAttributeValue(derived.view, 20, 'Type')).toBeUndefined();
  expect(mutatedAttributeValue(derived.view, 20, 'Tag')).toBe('');

  // Direct view.setEntityType without oldType (as in mutationSlice/bulk callers) still suppresses dropped fields.
  const noOldType = await load();
  noOldType.view.setEntityType(20, 'IfcOrganization', null);
  expect(mutatedAttributeValue(noOldType.view, 20, 'PredefinedType')).toBe('');
  expect(mutatedAttributeValue(noOldType.view, 20, 'Tag')).toBe('');
  expect(mutatedAttributeValue(noOldType.view, 20, 'Type')).toBeUndefined();
  expect(evaluateFilterRules('model', noOldType.store, [Rule.predefinedType(['SOLIDWALL'])], 'AND', {
    mutationView: noOldType.view, candidateExpressIds: [20],
  })).toHaveLength(0);
  expect(readSubject({ kind: 'predefinedType' }, {
    store: noOldType.store, expressId: 20, mutationView: noOldType.view,
  }).values).toEqual([]);

  // Non-root string slots clear only on exact '$'; padded ' $ ' stays literal text to match STEP.
  const tagEdit = await load();
  tagEdit.editor.setAttribute(20, 'Tag', ' $ ');
  expect(mutatedAttributeValue(tagEdit.view, 20, 'Tag')).toBe(' $ ');
  tagEdit.editor.setAttribute(20, 'Tag', '$');
  expect(mutatedAttributeValue(tagEdit.view, 20, 'Tag')).toBe('');

  // Resource records outside EntityTable (IfcSIUnit -> IfcMonetaryUnit, IfcMaterial -> IfcPerson).
  const res = await load();
  res.editor.setAttribute(10, 'Name', ' .second. ');
  expect(res.editor.setEntityType(10, 'IfcMonetaryUnit')).toBe(true);
  expect(attributesFor(res.store, 10, res.view).filter(attr => attr.name === 'Name')).toEqual([]);
  expect(readSubject({ kind: 'name' }, { store: res.store, expressId: 10, mutationView: res.view }).values).toEqual([]);
  expect(mutatedAttributeValue(res.view, 10, 'Name')).toBe('');

  res.editor.setAttribute(15, 'Name', 'Steel');
  expect(res.editor.setEntityType(15, 'IfcPerson')).toBe(true);
  expect(attributesFor(res.store, 15, res.view).filter(attr => attr.name === 'Name')).toEqual([]);
  expect(readSubject({ kind: 'name' }, { store: res.store, expressId: 15, mutationView: res.view }).values).toEqual([]);
  expect(mutatedAttributeValue(res.view, 15, 'Name')).toBe('');

  const resUnedited = await load();
  expect(resUnedited.editor.setEntityType(15, 'IfcPerson')).toBe(true);
  expect(attributesFor(resUnedited.store, 15, resUnedited.view).filter(attr => attr.name === 'Name')).toEqual([]);
  expect(mutatedAttributeValue(resUnedited.view, 15, 'Name')).toBe('');

  // Unknown target class preserves source values and suppresses unresolvable named edits.
  const unk = await load();
  const editedGid = '0EDITED000000000000003';
  unk.editor.setAttribute(20, 'GlobalId', editedGid);
  unk.editor.setAttribute(20, 'Name', 'Edited');
  unk.editor.setAttribute(20, 'PredefinedType', 'MOVABLE');
  unk.view.setEntityType(20, 'IfcUnknownVendorClass', null, 'IfcWall');
  const unkOpts = { mutationView: unk.view, candidateExpressIds: [20] };
  expect(evaluateFilterRules('model', unk.store, [Rule.name('eq', 'Edited')], 'AND', unkOpts)).toHaveLength(0);
  expect(evaluateFilterRules('model', unk.store, [Rule.name('eq', 'Old')], 'AND', unkOpts).map(row => row.expressId)).toEqual([20]);
  expect(evaluateFilterRules('model', unk.store, [Rule.globalId([editedGid])], 'AND', unkOpts)).toHaveLength(0);
  expect(evaluateFilterRules('model', unk.store, [Rule.globalId(['0GUID00000000000000020'])], 'AND', unkOpts).map(row => row.expressId)).toEqual([20]);
  expect(readSubject({ kind: 'name' }, { store: unk.store, expressId: 20, mutationView: unk.view }).values).toEqual(['Old']);
  expect(readSubject({ kind: 'globalId' }, { store: unk.store, expressId: 20, mutationView: unk.view }).values).toEqual(['0GUID00000000000000020']);
  expect(readSubject({ kind: 'predefinedType' }, { store: unk.store, expressId: 20, mutationView: unk.view }).values).toEqual(['SOLIDWALL']);
  expect(attributesFor(unk.store, 20, unk.view).find(attr => attr.name === 'Name')?.value).toBe('Old');
  expect(attributesFor(unk.store, 20, unk.view).find(attr => attr.name === 'PredefinedType')?.value).toBe('SOLIDWALL');
  // GlobalId is in SKIP_DISPLAY_ATTRS for file records, so suppressing the edited override leaves no GlobalId display row.
  expect(attributesFor(unk.store, 20, unk.view).find(attr => attr.name === 'GlobalId')).toBeUndefined();
  expect(mutatedAttributeValue(unk.view, 20, 'Name')).toBeUndefined();
  expect(mutatedAttributeValue(unk.view, 20, 'GlobalId')).toBeUndefined();
});

it('filters by the PredefinedType the class change leaves in the saved file (#15380)', async () => {
  for (const [label, edit, expected] of [
    ['free text', (view: MutablePropertyView) => { view.setEntityType(20, 'IfcRoof', 'Mansard', 'IfcWall'); }, 'USERDEFINED'],
    ['a carried value the class lacks', (view: MutablePropertyView) => { view.setAttribute(20, 'PredefinedType', 'ROOF'); view.setEntityType(20, 'IfcColumn', null, 'IfcWall'); }, undefined],
    ['a carried slot value the class lacks', (view: MutablePropertyView) => { view.setPositionalAttribute(20, 8, '.ROOF.'); view.setEntityType(20, 'IfcColumn', null, 'IfcWall'); }, undefined],
    ['a carried value the class has', (view: MutablePropertyView) => { view.setAttribute(20, 'PredefinedType', 'roof'); view.setEntityType(20, 'IfcSlab', null, 'IfcWall'); }, 'ROOF'],
  ] as const) {
    const { store, view } = await fixture();
    edit(view);
    const values = expected === undefined ? [] : [expected];
    expect.soft(attributesFor(store, 20, view).filter(row => row.name === 'PredefinedType').map(row => row.value), label).toEqual(values);
    expect.soft(readSubject({ kind: 'predefinedType' }, { store, expressId: 20, mutationView: view }).values, label).toEqual(values);
    for (const symbol of ['USERDEFINED', 'MANSARD', 'Mansard', 'ROOF']) {
      const found = evaluateFilterRules('model', store, [Rule.predefinedType([symbol])], 'AND', { mutationView: view, candidateExpressIds: [20] });
      expect.soft(found.map(row => row.expressId), `${label}: ${symbol}`).toEqual(symbol === expected ? [20] : []);
    }
    if (label === 'free text') expect.soft(attributesFor(store, 20, view).find(row => row.name === 'ObjectType')?.value).toBe('Mansard');
  }
});
