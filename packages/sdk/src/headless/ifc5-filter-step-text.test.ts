/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseStepValue, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { Ifc5Exporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, getAttributeNamesForSchema } from '@ifc-lite/parser';
import { Rule, attributesFor, evaluateFilterRules, readSubject, type FilterRule } from '@ifc-lite/rules';

const fields = ['GlobalId', 'Name', 'Description', 'ObjectType'] as const;
const original = '0GUID00000000000000020';
type Node = { path: string; attributes?: Record<string, unknown> };

async function fixture(schema: 'IFC4' | 'IFC2X3', created: boolean) {
  const type = schema === 'IFC4' ? 'IfcWall' : 'IfcApproval';
  const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
${schema === 'IFC2X3' ? '#1=IFCCALENDARDATE(24,12,2026);' : ''}
${created ? '' : "#20=IFCWALL('" + original + "',$,'Old','Old text','Old type',$,$,$,$);"}
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const id = created ? editor.addEntity(type, schema === 'IFC2X3'
    ? ['Old text', '#1', 'Approved', null, null, 'Old', 'APR-1']
    : [original, null, 'Old', 'Old text', 'Old type', null, null, null, null]).expressId : 20;
  const names = getAttributeNamesForSchema(type, schema);
  const applicable = fields.filter(field => names.includes(field));
  expect(applicable).toEqual(type === 'IfcWall' ? fields : ['Name', 'Description']);

  function compare(expected?: Partial<Record<(typeof fields)[number], string | undefined>>) {
    const step = new StepExporter(store, view).export({ schema, applyMutations: true });
    const line = new TextDecoder().decode(step.content).split('\n').find(row => row.startsWith(`#${id}=`));
    const prefix = `#${id}=${type.toUpperCase()}(`;
    if (!line?.startsWith(prefix)) throw new Error(`Missing saved STEP record ${prefix}`);
    // These two flat records have no nested arguments or commas in their strings.
    const tokens = line.slice(prefix.length, line.lastIndexOf(')')).split(',');
    const saved = (field: string): string | undefined => {
      const token = tokens[names.indexOf(field)]?.trim();
      if (!token?.startsWith("'")) return undefined;
      const parsed = parseStepValue(token);
      expect(typeof parsed).toBe('string');
      return String(parsed);
    };
    const out = new Ifc5Exporter(store, null, view).export({
      onlyTreeEntities: false, includeGeometry: false, includeProperties: false, applyMutations: true,
    });
    const nodes = (JSON.parse(out.content) as { data: Node[] }).data.filter(node =>
      (node.attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code === type);
    expect(nodes).toHaveLength(1);
    const node = nodes[0];
    const context = { store, expressId: id, mutationView: view };
    const match = (rule: FilterRule) =>
      evaluateFilterRules('m', store, [rule], 'AND', { mutationView: view, candidateExpressIds: [id] });
    const results = match(Rule.ifcType([type]));
    expect(results).toHaveLength(1);
    const attrs = attributesFor(store, id, view);
    for (const field of applicable) {
      const value = saved(field);
      if (expected && field in expected) expect(value).toBe(expected[field]);
      if (field === 'GlobalId') {
        if (value) expect(node.path).toBe(value);
        else expect(node.path).not.toBe(original);
        expect(results[0].globalId).toBe(value ?? '');
        expect(readSubject({ kind: 'globalId' }, context).values).toEqual([value ?? '']);
        if (value) expect(match(Rule.globalId([value]))).toHaveLength(1);
        continue;
      }
      // IFC5 can represent a cleared Name as explicit empty text.
      expect(node.attributes?.[`bsi::ifc::prop::${field}`] ?? '').toBe(value ?? '');
      expect(attrs.find(attr => attr.name === field)?.value).toBe(value);
      expect(readSubject({ kind: 'attribute', name: field }, context).values).toEqual(value === undefined ? [] : [value]);
      expect(match(Rule.attribute(field, value === undefined ? 'isNull' : 'eq', value ?? ''))).toHaveLength(1);
      if (field === 'Name') {
        expect(results[0].name).toBe(value ?? '');
        expect(readSubject({ kind: 'name' }, context).values).toEqual(value === undefined ? [] : [value]);
        if (value) expect(match(Rule.name('eq', value))).toHaveLength(1);
        else expect(match(Rule.name('eq', 'Old'))).toHaveLength(0);
      }
    }
  }
  return { store, view, id, names, applicable, editor, compare };
}

describe('Ifc5Exporter and live filters match saved STEP (#14993)', () => {
  const slots: IfcAttributeValue[] = ['New', "'A'", ...['$', '*', '#12', "'A'"].map(stepString), null, '$', '*', '#12'];
  for (const created of [false, true]) {
    const label = created ? 'created' : 'file';
    it(`${label} wall treats a dotted Name as text only with a literal marker`, async () => {
      const { id, names, editor, compare } = await fixture('IFC4', created);
      editor.setPositionalAttribute(id, names.indexOf('Name'), ' .second. ');
      compare({ Name: undefined });
      editor.setPositionalAttribute(id, names.indexOf('Name'), stepString(' .second. '));
      compare({ Name: ' .second. ' });
    });

    for (const predefinedType of ['CustomForm', 'COLUMN']) {
      it(`${label} wall retyped to a column with ${predefinedType} matches saved STEP`, async () => {
        const { store, view, id, editor } = await fixture('IFC4', created);
        expect(editor.setEntityType(id, 'IfcColumn', { predefinedType })).toBe(true);
        const ctx = { store, expressId: id, mutationView: view };
        const opts = { mutationView: view, candidateExpressIds: [id] };
        const symbol = predefinedType === 'COLUMN' ? 'COLUMN' : 'USERDEFINED';
        function check(labelText: string, expectedSymbol = symbol) {
          const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
          expect(new TextDecoder().decode(step.content)).toContain(
            `#${id}=IFCCOLUMN('${original}',$,'Old','Old text','${labelText}',$,$,$,.${expectedSymbol}.);`,
          );
          const attrs = attributesFor(store, id, view);
          expect(attrs.find(attr => attr.name === 'ObjectType')?.value).toBe(labelText);
          expect(readSubject({ kind: 'attribute', name: 'ObjectType' }, ctx).values).toEqual([labelText]);
          expect(readSubject({ kind: 'predefinedType' }, ctx).values).toEqual([expectedSymbol]);
          const rules = [Rule.attribute('ObjectType', 'eq', labelText), Rule.predefinedType([expectedSymbol])];
          expect(evaluateFilterRules('m', store, rules, 'AND', opts).map(row => row.expressId)).toEqual([id]);
        }
        check(predefinedType === 'COLUMN' ? 'Old type' : predefinedType);
        editor.setAttribute(id, 'ObjectType', 'Named');
        check('Named');
        const names = getAttributeNamesForSchema('IfcColumn', 'IFC4');
        editor.setPositionalAttribute(id, names.indexOf('ObjectType'), 'By slot');
        check('By slot');
        editor.setPositionalAttribute(id, names.indexOf('PredefinedType'), '.COLUMN.');
        check('By slot', 'COLUMN');
      });
    }

    it(`${label} wall retains an unedited Description through a Name edit`, async () => {
      const { id, editor, compare } = await fixture('IFC4', created);
      compare();
      editor.setAttribute(id, 'Name', 'Revised');
      compare();
    });
    for (const value of ['New', "'A'", '#12', '*', '$']) {
      it(`${label} wall by name: ${value}`, async () => {
        const { id, editor, applicable, compare } = await fixture('IFC4', created);
        for (const field of applicable) editor.setAttribute(id, field, value);
        compare();
      });
    }
    for (const value of slots) {
      it(`${label} wall by slot: ${JSON.stringify(value)}`, async () => {
        const { id, editor, applicable, names, compare } = await fixture('IFC4', created);
        for (const field of applicable) editor.setPositionalAttribute(id, names.indexOf(field), value);
        compare();
      });
    }
    it(`${label} wall routes distinct edited Name, Description and ObjectType values`, async () => {
      const { id, names, editor, compare } = await fixture('IFC4', created);
      const named = { Name: "Wall 'Name'", Description: 'Desc #12', ObjectType: 'Type *' };
      for (const [field, value] of Object.entries(named)) editor.setAttribute(id, field, value);
      compare(named);

      const positional: Record<'Name' | 'Description' | 'ObjectType', [IfcAttributeValue, string]> = {
        Name: [stepString('#12'), '#12'],
        Description: ["'Desc'", "'Desc'"],
        ObjectType: [stepString('$'), '$'],
      };
      for (const [field, [input]] of Object.entries(positional)) {
        editor.setPositionalAttribute(id, names.indexOf(field), input);
      }
      compare({
        Name: positional.Name[1],
        Description: positional.Description[1],
        ObjectType: positional.ObjectType[1],
      });
    });
  }

  it('uses the IFC2X3 IfcApproval layout through mixed edits and a clear', async () => {
    const { id, names, editor, compare } = await fixture('IFC2X3', true);
    compare();
    editor.setAttribute(id, 'Name', "'A'");
    editor.setAttribute(id, 'Description', '#12');
    compare();
    editor.setPositionalAttribute(id, names.indexOf('Name'), stepString('$'));
    editor.setPositionalAttribute(id, names.indexOf('Description'), null);
    compare();
    editor.setAttribute(id, 'Name', 'Last');
    compare();
  });

  it('drops absent GlobalId in STEP, IFC5 and live filters when a file wall is retyped to IfcOrganization', async () => {
    const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('retype.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${original}',$,'Old','Old text','Old type',$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    const editedGid = '0EDITED000000000000009';
    editor.setAttribute(20, 'GlobalId', editedGid);
    editor.setAttribute(20, 'Name', 'RetypedOrg');
    expect(editor.setEntityType(20, 'IfcOrganization')).toBe(true);

    const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const line = new TextDecoder().decode(step.content).split('\n').find(row => row.startsWith('#20='));
    expect(line).toBe("#20=IFCORGANIZATION($,'RetypedOrg','Old text',$,$);");

    const out = new Ifc5Exporter(store, null, view).export({
      onlyTreeEntities: false, includeGeometry: false, includeProperties: false, applyMutations: true,
    });
    const nodes = (JSON.parse(out.content) as { data: Node[] }).data.filter(node =>
      (node.attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code === 'IfcOrganization');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].path).not.toBe(editedGid);
    expect(nodes[0].path).not.toBe(original);
    expect(nodes[0].attributes?.['bsi::ifc::prop::Name']).toBe('RetypedOrg');
    expect(nodes[0].attributes?.['bsi::ifc::prop::Description']).toBe('Old text');
    expect(nodes[0].attributes?.['bsi::ifc::prop::ObjectType']).toBeUndefined();

    const opts = { mutationView: view, candidateExpressIds: [20] };
    expect(evaluateFilterRules('m', store, [Rule.globalId([editedGid])], 'AND', opts)).toHaveLength(0);
    expect(evaluateFilterRules('m', store, [Rule.globalId([original])], 'AND', opts)).toHaveLength(0);
    expect(readSubject({ kind: 'globalId' }, { store, expressId: 20, mutationView: view }).values).toEqual(['']);
    expect(attributesFor(store, 20, view).filter(attr => attr.name === 'GlobalId' || attr.name === 'ObjectType')).toEqual([]);
  });

  for (const created of [false, true]) {
    it(`aligns padded ${created ? 'created' : 'file'} IfcSIUnit Name enum between STEP and live filters`, async () => {
      const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('unit.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, 'm');
      const editor = new StoreEditor(store, view);
      const id = created ? editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, ' .metre. ']).expressId : 10;
      const slots = getAttributeNamesForSchema('IfcSIUnit', 'IFC4');
      editor.setPositionalAttribute(id, slots.indexOf('UnitType'), '.TIMEUNIT.');
      editor.setPositionalAttribute(id, slots.indexOf('Name'), ' .second. ');

      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const line = new TextDecoder().decode(step.content).split('\n').find(row => row.startsWith(`#${id}=`));
      expect(line).toBe(`#${id}=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);`);

      const opts = { mutationView: view, candidateExpressIds: [id] };
      expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value)).toEqual(['.SECOND.']);
      expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values).toEqual(['.SECOND.']);
      expect(evaluateFilterRules('m', store, [Rule.name('eq', '.SECOND.')], 'AND', opts).map(row => row.expressId)).toEqual([id]);
    });

    it(`aligns named padded ${created ? 'created' : 'file'} IfcSIUnit Name edit between STEP and live filters`, async () => {
      const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('unit-named.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, 'm');
      const editor = new StoreEditor(store, view);
      const id = created ? editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId : 10;
      editor.setAttribute(id, 'Name', ' .second. ');

      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const line = new TextDecoder().decode(step.content).split('\n').find(row => row.startsWith(`#${id}=`));
      expect(line).toBe(`#${id}=IFCSIUNIT(*,.LENGTHUNIT.,$,.SECOND.);`);

      const opts = { mutationView: view, candidateExpressIds: [id] };
      expect(attributesFor(store, id, view).filter(attr => attr.name === 'Name').map(attr => attr.value)).toEqual(['.SECOND.']);
      expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values).toEqual(['.SECOND.']);
      expect(evaluateFilterRules('m', store, [Rule.name('eq', '.SECOND.')], 'AND', opts).map(row => row.expressId)).toEqual([id]);
    });
  }

  for (const byName of [false, true]) {
    it(`exports the created IfcSIUnit Name enum edited by ${byName ? 'name' : 'slot'} to IFC5`, async () => {
      const { store, view, editor } = await fixture('IFC4', false);
      const id = editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId;
      const names = getAttributeNamesForSchema('IfcSIUnit', 'IFC4');
      editor.setPositionalAttribute(id, names.indexOf('UnitType'), '.TIMEUNIT.');
      if (byName) editor.setAttribute(id, 'Name', ' .second. ');
      else editor.setPositionalAttribute(id, names.indexOf('Name'), ' .second. ');

      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      expect(new TextDecoder().decode(step.content)).toContain(`#${id}=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);`);
      expect(readSubject({ kind: 'name' }, { store, expressId: id, mutationView: view }).values).toEqual(['.SECOND.']);
      const out = new Ifc5Exporter(store, null, view).export({
        onlyTreeEntities: false, includeGeometry: false, includeProperties: false, applyMutations: true,
      });
      const file: { data: Node[] } = JSON.parse(out.content);
      const units = file.data.filter(node => {
        const cls = node.attributes?.['bsi::ifc::class'];
        return cls && typeof cls === 'object' && 'code' in cls && cls.code === 'IfcSIUnit';
      });
      expect(units).toHaveLength(1);
      expect(units[0].attributes?.['bsi::ifc::prop::Name']).toBe('.SECOND.');
    });
  }

  it('preserves source values and drops unresolvable named edits when a file wall is retyped to an unknown class', async () => {
    const input = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('unknown-retype.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${original}',$,'Old','Old text','Old type',$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    const editedGid = '0EDITED000000000000010';
    editor.setAttribute(20, 'GlobalId', editedGid);
    editor.setAttribute(20, 'Name', 'Edited');
    editor.setAttribute(20, 'Description', 'EditedDesc');
    view.setEntityType(20, 'IfcUnknownVendorClass', null, 'IfcWall');

    const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const line = new TextDecoder().decode(step.content).split('\n').find(row => row.startsWith('#20='));
    expect(line).toBe(`#20=IFCUNKNOWNVENDORCLASS('${original}',$,'Old','Old text','Old type',$,$,$,$);`);

    const out = new Ifc5Exporter(store, null, view).export({
      onlyTreeEntities: false, includeGeometry: false, includeProperties: false, applyMutations: true,
    });
    const nodes = (JSON.parse(out.content) as { data: Node[] }).data.filter(node =>
      (node.attributes?.['bsi::ifc::class'] as { code?: string } | undefined)?.code?.toLowerCase() === 'ifcunknownvendorclass');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].path).toBe(original);
    expect(nodes[0].attributes?.['bsi::ifc::prop::Name']).toBe('Old');
    expect(nodes[0].attributes?.['bsi::ifc::prop::Description']).toBe('Old text');

    const opts = { mutationView: view, candidateExpressIds: [20] };
    expect(evaluateFilterRules('m', store, [Rule.name('eq', 'Edited')], 'AND', opts)).toHaveLength(0);
    expect(evaluateFilterRules('m', store, [Rule.name('eq', 'Old')], 'AND', opts).map(row => row.expressId)).toEqual([20]);
    expect(evaluateFilterRules('m', store, [Rule.globalId([editedGid])], 'AND', opts)).toHaveLength(0);
    expect(evaluateFilterRules('m', store, [Rule.globalId([original])], 'AND', opts).map(row => row.expressId)).toEqual([20]);
  });
});
