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
  return { id, names, applicable, editor, compare };
}

describe('Ifc5Exporter and live filters match saved STEP (#14993)', () => {
  const slots: IfcAttributeValue[] = ['New', "'A'", ...['$', '*', '#12', "'A'"].map(stepString), null, '$', '*', '#12'];
  for (const created of [false, true]) {
    const label = created ? 'created' : 'file';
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
});
