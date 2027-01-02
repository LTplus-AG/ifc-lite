// SPDX-License-Identifier: MPL-2.0
/** #15380: each writer checks the last choice against the class the element has at the end. */
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { IfcxWriter } from '@ifc-lite/ifcx';
import { MutablePropertyView, changeSetToOps, recordsInEffect } from '@ifc-lite/mutations';
import { effectiveCreatedRecord } from './effective-source-record.js';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { StepExporter } from './step-exporter.js';

const guid = '0GUID00000000000000020';
const parse = (objectType = '$') => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('edits.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,${objectType},$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`).buffer);
type Store = Awaited<ReturnType<typeof parse>>;

function open(store: Store): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  return view;
}

const named = (value: string) => (view: MutablePropertyView) => { view.setAttribute(20, 'PredefinedType', value); };
const slot = (value: string) => (view: MutablePropertyView) => { view.setPositionalAttribute(20, 8, value); };
const label = (value: string) => (view: MutablePropertyView) => { view.setAttribute(20, 'ObjectType', value); };
const retype = (type: string, choice?: string) => (view: MutablePropertyView) => { view.setEntityType(20, type, choice, 'IfcWall'); };

interface Written { predefinedType?: unknown; objectType?: unknown; reported: boolean }

function ifcxValues(content: string, warnings: unknown): Written {
  const { data }: { data: Array<{ path: string; attributes?: Record<string, unknown> }> } = JSON.parse(content);
  const attributes = data.find(node => node.path === guid)?.attributes;
  return {
    predefinedType: attributes?.['bsi::ifc::prop::PredefinedType'], objectType: attributes?.['bsi::ifc::prop::ObjectType'],
    reported: Array.isArray(warnings) && warnings.some(line => /#20.*PredefinedType/.test(line)),
  };
}

function written(store: Store, view: MutablePropertyView, source: { predefinedType: string; objectType?: string }) {
  const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  const line = new TextDecoder().decode(step.content).match(/#20=[^;]*;/)?.[0] ?? '';
  const slots = line.slice(line.indexOf('(') + 1, -2).split(',');
  const text = (token: string | undefined) => !token || token === '$' ? undefined : token.slice(1, -1);
  const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
  const ifcx = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export();
  const { ops, skipped } = changeSetToOps(
    { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations: recordsInEffect(view.getMutations()) },
    { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall', predefinedTypeOf: () => source.predefinedType } as Parameters<typeof changeSetToOps>[1],
  );
  const core = ops.find(op => op.op === 'set-component' && op.componentKey === 'attr:core');
  const composed = { PredefinedType: source.predefinedType, ObjectType: source.objectType, ...(core?.op === 'set-component' ? core.values : {}) };
  return {
    step: { predefinedType: text(slots[8]), objectType: text(slots[4]), reported: step.stats.warnings.some(warning => /#20.*PredefinedType/.test(warning)) },
    ifc5: ifcxValues(ifc5.content, Reflect.get(ifc5.stats, 'warnings')),
    ifcx: ifcxValues(ifcx.content, Reflect.get(ifcx.stats, 'warnings')),
    layer: { predefinedType: composed.PredefinedType ?? undefined, objectType: composed.ObjectType ?? undefined, reported: skipped.length > 0 },
  };
}

describe('every writer checks the last choice against the final class (#15380)', () => {
  for (const [name, edits, expected] of [
    ['ROOF, then a slab', [named('ROOF'), retype('IfcSlab')], 'ROOF'],
    ['slot 8 ROOF, then a slab', [slot('.ROOF.'), retype('IfcSlab')], 'ROOF'],
    ['slab ROOF, column, slab', [retype('IfcSlab', 'ROOF'), retype('IfcColumn'), retype('IfcSlab')], 'ROOF'],
    ['slab, slot 8 COLUMN, column', [retype('IfcSlab', 'BASESLAB'), slot('.COLUMN.'), retype('IfcColumn')], 'COLUMN'],
    ['ROOF, then a column', [named('ROOF'), retype('IfcColumn')], undefined],
    ['slot 8 ROOF, then a column', [slot('.ROOF.'), retype('IfcColumn')], undefined],
    ['slab, slot 8 ROOF, column', [retype('IfcSlab'), slot('.ROOF.'), retype('IfcColumn')], undefined],
  ] as const) {
    it(name, async () => {
      const store = await parse(), view = open(store);
      for (const edit of edits) edit(view);
      for (const [writer, result] of Object.entries(written(store, view, { predefinedType: 'STANDARD' }))) {
        expect.soft(result, writer).toEqual({ predefinedType: expected, objectType: undefined, reported: expected === undefined });
      }
    });
  }

  it('a slot 8 edit of a created slab does not reach the column it becomes', async () => {
    const store = await parse();
    for (const [token, expected] of [['.ROOF.', '$'], ['.COLUMN.', '.COLUMN.']] as const) {
      const view = open(store);
      const { expressId } = view.createEntity('IFCSLAB', ['0000000000000000000030', null, 'Slab', null, null, null, null, null, '.FLOOR.']);
      view.setPositionalAttribute(expressId, 8, token);
      view.setEntityType(expressId, 'IfcColumn');
      const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const record = `IFCCOLUMN('0000000000000000000030',$,'Slab',$,$,$,$,$,${expected});`;
      expect.soft(new TextDecoder().decode(content)).toContain(record);
      expect.soft(stats.warnings.some(warning => /PredefinedType.*ROOF/.test(warning))).toBe(expected === '$');
      const read = effectiveCreatedRecord(view, expressId, 'IFC4');
      expect.soft(read?.text).toContain(record);
      expect.soft(read?.notWritten).toHaveLength(expected === '$' ? 1 : 0);
    }
  });
});

describe('the free text of a class choice is ObjectType in every writer (#15380)', () => {
  for (const [name, edits, predefinedType, objectType] of [
    ['free text replaces the text of the file', [retype('IfcSlab', 'MyRoof')], 'USERDEFINED', 'MyRoof'],
    ['a later value drops the free text', [retype('IfcSlab', 'MyRoof'), named('FLOOR')], 'FLOOR', 'file'],
    ['a later class choice drops the free text', [retype('IfcSlab', 'MyRoof'), retype('IfcSlab', 'BASESLAB')], 'BASESLAB', 'file'],
    ['a later free text replaces the first', [retype('IfcSlab', 'MyRoof'), retype('IfcSlab', 'Other')], 'USERDEFINED', 'Other'],
    ['an ObjectType edit before it stays', [label('Mine'), retype('IfcSlab', 'MyRoof')], 'USERDEFINED', 'Mine'],
    ['an ObjectType edit after it stays', [retype('IfcSlab', 'MyRoof'), label('Mine')], 'USERDEFINED', 'Mine'],
  ] as const) {
    for (const source of [undefined, 'Old']) {
      it(`${name}, file ${source ?? 'without a text'}`, async () => {
        const store = await parse(source && `'${source}'`), view = open(store);
        for (const edit of edits) edit(view);
        const { ifcx, ...others } = written(store, view, { predefinedType: 'STANDARD', objectType: source });
        const expected = objectType === 'file' ? source : objectType;
        for (const [writer, result] of Object.entries(others)) {
          expect.soft(result, writer).toEqual({ predefinedType, objectType: expected, reported: false });
        }
        // IfcxWriter writes no ObjectType of the file, only the label of a class choice.
        expect.soft(ifcx, 'ifcx').toEqual({ predefinedType, objectType: objectType === 'file' ? undefined : objectType, reported: false });
      });
    }
  }
});

describe('removing both edits returns to the file in either order (#15380)', () => {
  const removeType = (view: MutablePropertyView) => view.removeTypeMutation(20);
  const removeNamed = (view: MutablePropertyView) => view.removeAttributeMutation(20, 'PredefinedType');
  const removeSlot = (view: MutablePropertyView) => view.removePositionalMutation(20, 8);
  for (const [name, edits, removals] of [
    ['class, then value', [retype('IfcSlab', 'BASESLAB'), named('ROOF')], [removeType, removeNamed]],
    ['value, then class', [named('PARAPET'), retype('IfcSlab', 'ROOF')], [removeNamed, removeType]],
    ['slot 8, then class', [slot('.PARAPET.'), retype('IfcSlab', 'ROOF')], [removeSlot, removeType]],
  ] as const) {
    for (const order of [removals, [...removals].reverse()]) {
      it(`${name}, ${order === removals ? 'as listed' : 'the other way'}`, async () => {
        const store = await parse(), view = open(store);
        for (const edit of edits) edit(view);
        for (const remove of order) remove(view);
        expect.soft(recordsInEffect(view.getMutations())).toEqual([]);
        expect.soft(view.getEntityTypeMutation(20)).toBeNull();
        expect.soft(view.getAttributeMutationsForEntity(20)).toEqual([]);
        expect.soft(view.getPositionalMutationsForEntity(20)?.has(8) ?? false).toBe(false);
        const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
        expect.soft(new TextDecoder().decode(content)).toContain(`#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.STANDARD.);`);
      });
    }
  }

  it('keeps a value that no edit in the history wrote', async () => {
    const store = await parse();
    const before = open(store);
    before.setEntityType(20, 'IfcSlab', 'FLOOR', 'IfcWall', true);
    before.setAttribute(20, 'PredefinedType', 'ROOF');
    before.removeAttributeMutation(20, 'PredefinedType');
    expect(before.getEntityTypeMutation(20)).toMatchObject({ newType: 'IfcSlab', predefinedType: 'FLOOR' });
    const between = open(store);
    between.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
    between.setAttribute(20, 'PredefinedType', 'PARAPET', undefined, true);
    between.setEntityType(20, 'IfcSlab');
    between.removeTypeMutation(20);
    expect(between.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'PARAPET' }]);
  });
});

it('an IFC5 export copies the class changes no more often for more elements (#15380)', async () => {
  const store = await parse();
  const copies = (count: number): number => {
    const view = open(store);
    for (let i = 0; i < count; i++) {
      const { expressId } = view.createEntity('IFCWALL', [String(i).padStart(22, '0'), null, 'Wall', null, null, null, null, null, null]);
      view.setEntityType(expressId, 'IfcSlab', 'ROOF');
    }
    const original = view.getTypeMutations.bind(view);
    let calls = 0;
    view.getTypeMutations = () => { calls++; return original(); };
    new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
    return calls;
  };
  expect(copies(30)).toBe(copies(3));
});
