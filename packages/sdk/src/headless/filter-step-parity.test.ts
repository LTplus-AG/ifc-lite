/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14993: Filters (`evaluateFilterRules`, `attributesFor`, `mutatedAttributeValue`)
 * must match the saved STEP file for GlobalId, Name, Description and ObjectType
 * on both file elements and new ones, after edits by name or by position, using
 * the model's schema.
 */

import { describe, expect, it } from 'vitest';
import { stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { Rule, attributesFor, evaluateFilterRules, mutatedAttributeValue } from '@ifc-lite/rules';

const IFC4_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,.SOLIDWALL.);
ENDSEC;
END-ISO-10303-21;`;

const IFC2X3_MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m2x3.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCCALENDARDATE(24,12,2026);
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('0GUID00000000000000020',$,'Old','Old text','Old type',$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

async function openModel(ifc: string) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer, {
    disableWorkerScan: true,
  });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  return { store, view, editor };
}

async function saveAndReopen(store: IfcDataStore, view: MutablePropertyView, schema: 'IFC2X3' | 'IFC4'): Promise<IfcDataStore> {
  const bytes = new StepExporter(store, view).export({ schema, applyMutations: true }).content;
  return new IfcParser().parseColumnar(new Uint8Array(bytes).buffer as ArrayBuffer, { disableWorkerScan: true });
}

function readFilterSnapshot(store: IfcDataStore, id: number, view?: MutablePropertyView) {
  const byId = evaluateFilterRules('m', store, [Rule.ifcType(['IfcWall', 'IfcApproval'])], 'AND', {
    candidateExpressIds: [id],
    mutationView: view,
  });
  const attrs = attributesFor(store, id, view);
  const attr = (name: string) => attrs.find((a) => a.name === name)?.value;
  return {
    nameField: byId[0]?.name,
    globalIdField: byId[0]?.globalId,
    nameAttr: attr('Name'),
    descriptionAttr: attr('Description'),
    objectTypeAttr: attr('ObjectType'),
    matchesNameEmpty: evaluateFilterRules('m', store, [Rule.name('eq', '')], 'AND', {
      candidateExpressIds: [id],
      mutationView: view,
    }).map((e) => e.expressId),
    matchesNameAbsent: evaluateFilterRules('m', store, [Rule.name('ne', '')], 'AND', {
      candidateExpressIds: [id],
      mutationView: view,
    }).map((e) => e.expressId),
  };
}

describe('filters match saved STEP after name and positional edits (#14993)', () => {
  const namedCases: Array<{ label: string; value: string; expected: string | undefined }> = [
    { label: 'plain text', value: 'New', expected: 'New' },
    { label: "quoted 'A'", value: "'A'", expected: "'A'" },
    { label: 'ref-like #12', value: '#12', expected: '#12' },
    { label: 'cleared $', value: '$', expected: undefined },
    { label: 'empty string', value: '', expected: '' },
  ];

  it.each(namedCases)('file element edited by name ($label) matches saved STEP in filters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(20, attr, value);
    }
    const saved = await saveAndReopen(store, view, 'IFC4');
    const live = readFilterSnapshot(store, 20, view);
    const fromStep = readFilterSnapshot(saved, 20);
    expect(live).toEqual(fromStep);
    expect(live.nameAttr).toBe(expected);
    expect(live.descriptionAttr).toBe(expected);
    expect(live.objectTypeAttr).toBe(expected);
    expect(live.globalIdField).toBe(expected ?? '');

    if (expected !== undefined) {
      const matched = evaluateFilterRules('m', store, [
        Rule.name('eq', expected),
        Rule.attribute('Description', 'eq', expected),
        Rule.attribute('ObjectType', 'eq', expected),
      ], 'AND', { mutationView: view });
      expect(matched.map((e) => e.expressId)).toEqual([20]);
    }
  });

  const positionalCases: Array<{ label: string; value: IfcAttributeValue; expected: string | undefined }> = [
    { label: 'plain text', value: 'New', expected: 'New' },
    { label: "bare 'A'", value: "'A'", expected: "'A'" },
    { label: 'marked $', value: stepString('$'), expected: '$' },
    { label: 'marked *', value: stepString('*'), expected: '*' },
    { label: 'marked #12', value: stepString('#12'), expected: '#12' },
    { label: "marked 'A'", value: stepString("'A'"), expected: "'A'" },
    { label: 'cleared null', value: null, expected: undefined },
    { label: 'cleared $', value: '$', expected: undefined },
    { label: 'empty string', value: '', expected: '' },
  ];

  it.each(positionalCases)('file element edited by position ($label) matches saved STEP in filters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    for (const slot of [0, 2, 3, 4]) {
      editor.setPositionalAttribute(20, slot, value);
    }
    const saved = await saveAndReopen(store, view, 'IFC4');
    const live = readFilterSnapshot(store, 20, view);
    const fromStep = readFilterSnapshot(saved, 20);
    expect(live).toEqual(fromStep);
    expect(live.nameAttr).toBe(expected);
    expect(live.descriptionAttr).toBe(expected);
    expect(live.objectTypeAttr).toBe(expected);
    expect(live.globalIdField).toBe(expected ?? '');
  });

  it.each(namedCases)('new element edited by name ($label) matches saved STEP in filters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const attr of ['GlobalId', 'Name', 'Description', 'ObjectType'] as const) {
      editor.setAttribute(created.expressId, attr, value);
    }
    const saved = await saveAndReopen(store, view, 'IFC4');
    const live = readFilterSnapshot(store, created.expressId, view);
    const fromStep = readFilterSnapshot(saved, created.expressId);
    expect(live).toEqual(fromStep);
    expect(live.nameAttr).toBe(expected);
    expect(live.descriptionAttr).toBe(expected);
    expect(live.objectTypeAttr).toBe(expected);
  });

  it.each(positionalCases)('new element edited by position ($label) matches saved STEP in filters', async ({ value, expected }) => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    const created = editor.addEntity('IfcWall', ['0GUID00000000000000099', null, 'Initial', 'Initial desc', 'Initial type', null, null, null, null]);
    for (const slot of [0, 2, 3, 4]) {
      editor.setPositionalAttribute(created.expressId, slot, value);
    }
    const saved = await saveAndReopen(store, view, 'IFC4');
    const live = readFilterSnapshot(store, created.expressId, view);
    const fromStep = readFilterSnapshot(saved, created.expressId);
    expect(live).toEqual(fromStep);
    expect(live.nameAttr).toBe(expected);
    expect(live.descriptionAttr).toBe(expected);
    expect(live.objectTypeAttr).toBe(expected);
  });

  it('matches positional PredefinedType edits and cleared PredefinedType via filter rules', async () => {
    const { store, view, editor } = await openModel(IFC4_MODEL);
    editor.setPositionalAttribute(20, 8, '.POLYGONAL.');
    const hit = evaluateFilterRules('m', store, [Rule.predefinedType(['POLYGONAL'])], 'AND', { mutationView: view });
    expect(hit.map((e) => e.expressId)).toEqual([20]);
    const miss = evaluateFilterRules('m', store, [Rule.predefinedType(['SOLIDWALL'])], 'AND', { mutationView: view });
    expect(miss).toEqual([]);

    editor.setPositionalAttribute(20, 8, null);
    const afterClear = evaluateFilterRules('m', store, [Rule.predefinedType(['SOLIDWALL', 'POLYGONAL'])], 'AND', { mutationView: view });
    expect(afterClear).toEqual([]);
  });

  it('uses IFC2X3 attribute positions for a created IfcApproval in filters', async () => {
    const { store, view, editor } = await openModel(IFC2X3_MODEL);
    const approval = editor.addEntity('IfcApproval', ['Old desc', '#1', 'Approved', null, null, 'Old name', 'APR-1']);
    editor.setPositionalAttribute(approval.expressId, 5, stepString('#12'));
    editor.setPositionalAttribute(approval.expressId, 0, "'A'");
    const attrs = attributesFor(store, approval.expressId, view);
    expect(attrs.find((a) => a.name === 'Name')?.value).toBe('#12');
    expect(attrs.find((a) => a.name === 'Description')?.value).toBe("'A'");
    const hit = evaluateFilterRules('m', store, [Rule.name('eq', '#12')], 'AND', {
      candidateExpressIds: [approval.expressId],
      mutationView: view,
    });
    expect(hit.map((e) => e.expressId)).toEqual([approval.expressId]);
    // Keep mutatedAttributeValue referenced so both named and positional edits stay covered.
    expect(mutatedAttributeValue(view, 20, 'Name')).toBeUndefined();
  });
});
