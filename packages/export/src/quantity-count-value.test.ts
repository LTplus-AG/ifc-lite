/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcCountMeasure` is an INTEGER in IFC4X3 and a NUMBER before it. An export
 * writes a count for the schema of the finished file (#14817). The Rust half is
 * `rust/export/tests/issue_14817_whole_counts.rs`.
 */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { serializeAttributeSlot } from './attribute-real-slots.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const OLDER = ['IFC2X3', 'IFC4'] as const;
const WALL = '0OSuGGYUFyIf0LtE29OSuH';
const TYPE = '0OSuGGYUFyIf0LtE29OSuI';

const file = (schema: Schema): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});
#20=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);
#21=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuJ',$,'Pset_A',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuK',$,$,$,(#8),#21);
#30=IFCQUANTITYCOUNT('Holes',$,$,7${schema === 'IFC4X3' ? '' : '.'}${schema === 'IFC2X3' ? '' : ',$'});
#31=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_Type',$,$,(#30));
#33=IFCWALLTYPE('${TYPE}',$,'Type',$,$,(#31),$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;

async function model(schema: Schema) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file(schema)).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id) => [...extractQuantitiesOnDemand(store, id), ...extractTypeEntityOwnQuantities(store, id)]);
  return { store, view };
}

async function exported(from: Schema, edit: (view: MutablePropertyView) => void, schema: Schema = from) {
  const { store, view } = await model(from);
  edit(view);
  const { content, stats } = new StepExporter(store, view).export({ schema });
  return { text: new TextDecoder().decode(content), warnings: stats.warnings ?? [], changed: stats.changedValues ?? [] };
}

const counts = (id: number, set: string, ...values: number[]) => (view: MutablePropertyView): void => {
  view.createQuantitySet(id, set, values.map((value, i) => ({ name: `N${i}`, value, quantityType: QuantityType.Count })));
};
const countLines = (text: string): string[] => text.match(/IFCQUANTITYCOUNT\('N\d.*\)/g) ?? [];

describe('a count set in the session (#14817)', () => {
  for (const [id, what, guid] of [[8, 'an element', WALL], [33, 'a type', TYPE]] as const) {
    it(`IFC4X3 on ${what}: rounds 2.5 and refuses -2.5 before rounding (#14820)`, async () => {
      const { text, warnings, changed } = await exported('IFC4X3', counts(id, 'Qto_New', 3, 2.5, -2.5));

      expect(countLines(text)).toEqual(["IFCQUANTITYCOUNT('N0',$,$,3,$)", "IFCQUANTITYCOUNT('N1',$,$,3,$)"]);
      const message = `Quantity 'N1' in 'Qto_New' of #${id} (${guid}): 2.5 was written as 3, because this quantity holds whole numbers only.`;
      expect(warnings).toContain(message);
      expect(warnings).toContain(`Element #${id}, set 'Qto_New': Quantity 'N2': -2.5 is negative, and IfcQuantityCount must be at least 0`);
      expect(changed).toHaveLength(1);
      expect(changed[0]).toMatchObject({ entityId: id, attribute: 'CountValue', written: '3', message });
      expect(text).toContain(`#${changed[0].recordId}=IFCQUANTITYCOUNT('N1',`);
    });

    it.each(OLDER)(`%s: keeps its fraction on ${what}`, async (schema) => {
      const { text, changed } = await exported(schema, counts(id, 'Qto_New', 3, 2.5));

      const tail = schema === 'IFC2X3' ? ')' : ',$)';
      expect(countLines(text)).toEqual([`IFCQUANTITYCOUNT('N0',$,$,3.${tail}`, `IFCQUANTITYCOUNT('N1',$,$,2.5${tail}`]);
      expect(changed).toEqual([]);
    });
  }

  it('is whole when a quantity of a type\'s own set is edited', async () => {
    const edit = (view: MutablePropertyView) => { view.setQuantity(33, 'Qto_Type', 'Holes', 8.5, QuantityType.Count); };
    const newer = await exported('IFC4X3', edit);
    expect(newer.text).toContain("IFCQUANTITYCOUNT('Holes',$,$,9,$)");
    expect(newer.changed.map(({ message }) => message)).toEqual([
      `Quantity 'Holes' in 'Qto_Type' of #33 (${TYPE}): 8.5 was written as 9, because this quantity holds whole numbers only.`,
    ]);
    expect((await exported('IFC4', edit)).text).toContain("IFCQUANTITYCOUNT('Holes',$,$,8.5,$)");
  });

  it('follows the schema of the finished file, not of the source', async () => {
    const up = await exported('IFC4', counts(8, 'Qto_New', 2.5), 'IFC4X3');
    expect(countLines(up.text)).toEqual(["IFCQUANTITYCOUNT('N0',$,$,3,$)"]);
    expect(up.changed).toHaveLength(1);

    const down = await exported('IFC4X3', counts(8, 'Qto_New', 2.5), 'IFC4');
    expect(countLines(down.text)).toEqual(["IFCQUANTITYCOUNT('N0',$,$,2.5,$)"]);
    expect(down.changed).toEqual([]);
  });

  it('refuses a count IFC4X3 has no number for, and names it', async () => {
    await expect(exported('IFC4X3', counts(8, 'Qto_New', 1e21))).rejects.toThrow(/quantity 'N0'.*below 1e21/);
    expect(countLines((await exported('IFC4', counts(8, 'Qto_New', 1e21))).text)).toEqual(["IFCQUANTITYCOUNT('N0',$,$,1.E+21,$)"]);
  });

  describe.each([{ id: 8, kind: 'an element' }, { id: 33, kind: 'a type' }] as const)('in a merge, on $id ($kind)', ({ id }) => {
    const merged = async (from: Schema, to: Schema) => {
      const { store, view } = await model(from);
      counts(id, 'Qto_New', 2.5)(view);
      view.setProperty(id, 'Pset_New', 'P', 2.5, PropertyValueType.Real, undefined, false, 'IfcCountMeasure');
      const { content, stats } = await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: to });
      const text = new TextDecoder().decode(content);
      return { count: countLines(text), property: /IFCCOUNTMEASURE\([^)]*\)/.exec(text)?.[0], rounded: (stats.warnings ?? []).filter((warning) => /whole numbers? only/.test(warning)) };
    };

    it.each(['IFC4', 'IFC4X3'] as const)('is whole in an IFC4X3 file made from %s, and named with its model', async (from) => {
      const { count, property, rounded } = await merged(from, 'IFC4X3');
      expect(count).toEqual(["IFCQUANTITYCOUNT('N0',$,$,3,$)"]);
      expect(property).toBe('IFCCOUNTMEASURE(3)');
      expect(rounded).toHaveLength(2);
      expect(rounded).toContainEqual(expect.stringMatching(new RegExp(`First.*Quantity 'N0' in 'Qto_New' of #${id} .*2\\.5 was written as 3`)));
    });

    it.each(['IFC4', 'IFC4X3'] as const)('keeps its fraction in an IFC4 file made from %s', async (from) => {
      expect(await merged(from, 'IFC4')).toEqual({ count: ["IFCQUANTITYCOUNT('N0',$,$,2.5,$)"], property: 'IFCCOUNTMEASURE(2.5)', rounded: [] });
    });
  });
});

describe('an IfcCountMeasure in IFC4X3 (#14817)', () => {
  const typed = (value: number) => ({ typed: { type: 'IfcCountMeasure', value } });

  it('is whole when set directly on a record, and keeps its fraction in older files', async () => {
    for (const [value, written, listed] of [[3, '3', 0], [2.5, '3', 1]] as const) {
      const { text, warnings, changed } = await exported('IFC4X3', (view) => { view.setPositionalAttribute(20, 2, typed(value)); });
      expect(text).toContain(`#20=IFCPROPERTYSINGLEVALUE('Layers',$,IFCCOUNTMEASURE(${written}),$);`);
      expect(changed).toHaveLength(listed);
      if (listed) expect(warnings).toContain('Attribute NominalValue of #20 (IfcPropertySingleValue): 2.5 was written as 3, because this attribute holds whole numbers only.');
    }
    for (const schema of OLDER) {
      const { text, changed } = await exported(schema, (view) => { view.setPositionalAttribute(20, 2, typed(2.5)); });
      expect(text).toContain('IFCCOUNTMEASURE(2.5)');
      expect(changed).toEqual([]);
    }
  });

  it('a count quantity set in its slot follows one rule for the value and the message', async () => {
    const count = '#30=IFCQUANTITYCOUNT(\'Holes\',$,$,';
    const named = (given: string) => `Attribute CountValue of #30 (IfcQuantityCount): ${given} was written as 3, because this attribute holds whole numbers only.`;
    for (const [edit, given] of [
      [(view: MutablePropertyView) => { view.setPositionalAttribute(30, 3, 2.5); }, '2.5'],
      [(view: MutablePropertyView) => { view.setPositionalAttribute(30, 3, '2.5'); }, '"2.5"'],
      [(view: MutablePropertyView) => { view.setAttribute(30, 'CountValue', '2.5'); }, '"2.5"'],
    ] as const) {
      const { text, warnings, changed } = await exported('IFC4X3', edit);
      expect(text).toContain(`${count}3,$);`);
      expect(changed).toHaveLength(1);
      expect(warnings).toContain(named(given));
    }
    const whole = await exported('IFC4X3', (view) => { view.setPositionalAttribute(30, 3, '4'); });
    expect(whole.text).toContain(`${count}4,$);`);
    expect(whole.changed).toEqual([]);
  });

  it.each([
    ['a number', (view: MutablePropertyView) => { view.setPositionalAttribute(30, 3, 1e21); }],
    ['text', (view: MutablePropertyView) => { view.setPositionalAttribute(30, 3, '1.E21'); }],
    ['a named attribute', (view: MutablePropertyView) => { view.setAttribute(30, 'CountValue', '1.E21'); }],
  ] as const)('refuses a count from 1e21 set in its slot as %s', async (_, edit) => {
    await expect(exported('IFC4X3', edit)).rejects.toThrow(/STEP INTEGER.*below 1e21/);
  });

  describe.each(['alone', 'in a merge'] as const)('set directly on a record and written %s in another IFC version (#15053)', (how) => {
    const written = async (from: Schema, to: Schema, value: number) => {
      const { store, view } = await model(from);
      view.setExpressIdWatermark(33);
      view.setPositionalAttribute(20, 2, typed(value));
      view.setPositionalAttribute(30, 3, value);
      view.createEntity('IfcQuantityCount', ['N1', null, null, value, null]);
      const edited = view.createEntity('IfcQuantityCount', ['N2', null, null, 1, null]).expressId;
      view.setAttribute(edited, 'CountValue', String(value));
      const { content, stats } = how === 'alone'
        ? new StepExporter(store, view).export({ schema: to })
        : await new MergedExporter([{ id: 'a', name: 'First', dataStore: store, mutationView: view }]).exportAsync({ schema: to });
      const text = new TextDecoder().decode(content);
      return {
        counts: [...text.matchAll(/IFCQUANTITYCOUNT\('\w+',\$,\$,([^,)]*)/g)].map((match) => match[1]),
        property: /IFCCOUNTMEASURE\([^)]*\)/.exec(text)?.[0],
        rounded: (stats.warnings ?? []).filter((warning) => /whole numbers? only/.test(warning)),
      };
    };

    it.each(OLDER)('keeps its fraction from IFC4X3 to %s', async (to) => {
      expect(await written('IFC4X3', to, 2.5)).toEqual({ counts: ['2.5', '2.5', '2.5'], property: 'IFCCOUNTMEASURE(2.5)', rounded: [] });
      expect(await written('IFC4X3', to, 1e21)).toEqual({ counts: ['1.E+21', '1.E+21', '1.E+21'], property: 'IFCCOUNTMEASURE(1.E+21)', rounded: [] });
    });

    it.each(OLDER)('is whole and named from %s to IFC4X3', async (from) => {
      const { counts: values, property, rounded } = await written(from, 'IFC4X3', 2.5);
      expect(values).toEqual(['3', '3', '3']);
      expect(property).toBe('IFCCOUNTMEASURE(3)');
      expect(rounded).toHaveLength(4);
      await expect(written(from, 'IFC4X3', 1e21)).rejects.toThrow(/below 1e21/);
    });
  });

  it('refuses a count from 1e21 in a created record', () => {
    expect(() => serializeAttributeSlot('IfcQuantityCount', 3, 1e21, 'IFC4X3')).toThrow(/below 1e21/);
    expect(serializeAttributeSlot('IfcQuantityCount', 3, 1e21, 'IFC4')).toBe('1.E+21');
  });

  it('is whole as the type of a regenerated property', async () => {
    const edit = (value: number) => (view: MutablePropertyView) => { view.setProperty(8, 'Pset_New', 'N', value, PropertyValueType.Real, undefined, false, 'IfcCountMeasure'); };
    expect((await exported('IFC4X3', edit(3))).text).toContain("IFCPROPERTYSINGLEVALUE('N',$,IFCCOUNTMEASURE(3),$)");
    const rounded = await exported('IFC4X3', edit(2.5));
    expect(rounded.text).toContain("IFCPROPERTYSINGLEVALUE('N',$,IFCCOUNTMEASURE(3),$)");
    expect(rounded.warnings).toContain(`Property 'N' in 'Pset_New' of #8 (${WALL}): 2.5 was written as 3, because this property holds whole numbers only.`);
    const older = await exported('IFC4', edit(2.5));
    expect(older.text).toContain('IFCCOUNTMEASURE(2.5)');
    expect(older.changed).toEqual([]);
  });
});

it.each(['named', 'slot', 'text slot'])('#14820 rejects a negative %s CountValue before rounding', async (path) => {
  const { text, warnings, changed } = await exported('IFC4X3', view => {
    if (path === 'named') view.setAttribute(30, 'CountValue', '-2.5');
    else view.setPositionalAttribute(30, 3, path === 'slot' ? -2.5 : '-2.5');
  });
  expect(text).toContain("#30=IFCQUANTITYCOUNT('Holes',$,$,7,$);");
  expect(changed).toEqual([]);
  expect(warnings).toContainEqual(expect.stringMatching(/#30.*CountValue.*-2\.5 is negative.*IfcQuantityCount/));
});
