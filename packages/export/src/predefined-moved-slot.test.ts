// SPDX-License-Identifier: MPL-2.0
/** #15380: an edit of the PredefinedType slot follows the attribute when a class change gives it another slot. */
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { IfcxWriter } from '@ifc-lite/ifcx';
import { MutablePropertyView, changeSetToOps, recordsInEffect } from '@ifc-lite/mutations';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { StepExporter } from './step-exporter.js';

const guid = '0GUID00000000000000020', madeGuid = '0000000000000000000030';
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('edits.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`).buffer);
type Store = Awaited<ReturnType<typeof parse>>;

function open(store: Store): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  return view;
}

/** The slots from the eighth on, and the PredefinedType in both IFCX files. */
function written(store: Store, view: MutablePropertyView, id: number, path: string) {
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  const line = new TextDecoder().decode(content).match(new RegExp(`#${id}=[^;]*;`))?.[0] ?? '';
  const value = (file: string): unknown => {
    const { data }: { data: Array<{ path: string; attributes?: Record<string, unknown> }> } = JSON.parse(file);
    return data.find(node => node.path === path)?.attributes?.['bsi::ifc::prop::PredefinedType'];
  };
  return {
    step: `${line.slice(line.indexOf('=') + 1, line.indexOf('('))} ${line.slice(line.indexOf('(') + 1, -2).split(',').slice(8).join(',')}`,
    ifc5: value(new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false }).content),
    ifcx: value(new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export().content),
  };
}

/** A second session that applies the exported journal. */
function replayed(store: Store, view: MutablePropertyView): MutablePropertyView {
  const other = open(store);
  for (const entity of view.getNewEntities()) other.restoreNewEntity(entity);
  other.applyMutations(recordsInEffect(view.getMutations()));
  return other;
}

type Edit = (view: MutablePropertyView, id: number) => void;
const slot = (index: number, value: string | number | null): Edit => (view, id) => { view.setPositionalAttribute(id, index, value); };
const retype = (type: string): Edit => (view, id) => { view.setEntityType(id, type); };

describe('a slot edit follows PredefinedType to the slot of the next class (#15380)', () => {
  for (const [name, edits, step, value] of [
    ['a value', [slot(8, '.SKYLIGHT.'), retype('IfcWindow')], 'IFCWINDOW $,$,.SKYLIGHT.,$,$', 'SKYLIGHT'],
    ['a clear', [slot(8, null), retype('IfcWindow')], 'IFCWINDOW $,$,$,$,$', undefined],
    ['a height set after it', [slot(8, '.SKYLIGHT.'), retype('IfcWindow'), slot(8, 2.5)], 'IFCWINDOW 2.5,$,.SKYLIGHT.,$,$', 'SKYLIGHT'],
    ['through a class without the attribute', [slot(8, '.ROOF.'), retype('IfcFurnishingElement'), retype('IfcSlab')], 'IFCSLAB .ROOF.', 'ROOF'],
    ['there and back', [slot(8, '.PARAPET.'), retype('IfcWindow'), slot(8, 2.5), retype('IfcWindow')], 'IFCWINDOW 2.5,$,$,$,$', undefined],
  ] as const) {
    for (const made of [false, true]) {
      it(`${name}, ${made ? 'created' : 'from the file'}`, async () => {
        const store = await parse(), view = open(store);
        const id = made ? view.createEntity('IFCWALL', [madeGuid, null, 'Made', null, null, null, null, null, null]).expressId : 20;
        for (const edit of edits) edit(view, id);
        const path = made ? madeGuid : guid;
        expect.soft(written(store, view, id, path)).toEqual({ step, ifc5: value, ifcx: value });
        expect.soft(written(store, replayed(store, view), id, path), 'journal').toEqual({ step, ifc5: value, ifcx: value });
      });
    }
  }

  it('the published layer has the same value', async () => {
    const view = open(await parse());
    slot(8, '.SKYLIGHT.')(view, 20);
    retype('IfcWindow')(view, 20);
    const { ops, skipped } = changeSetToOps(
      { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations: recordsInEffect(view.getMutations()) },
      { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall', predefinedTypeOf: () => 'STANDARD' } as Parameters<typeof changeSetToOps>[1],
    );
    expect(ops.find(op => op.op === 'set-component' && op.componentKey === 'attr:core')).toMatchObject({ values: { PredefinedType: 'SKYLIGHT' } });
    expect(skipped).toEqual([]);
  });

  it('removing the class change puts the edit back in its slot, and removing the height leaves the choice', async () => {
    const store = await parse(), view = open(store);
    slot(8, '.PARAPET.')(view, 20);
    retype('IfcWindow')(view, 20);
    slot(8, 2.5)(view, 20);
    view.removePositionalMutation(20, 8);
    expect(view.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'PARAPET' }]);
    expect(recordsInEffect(view.getMutations()).map(row => row.newValue)).toEqual(['.PARAPET.', 'IfcWindow']);
    view.removeTypeMutation(20);
    expect(view.getAttributeMutationsForEntity(20)).toEqual([]);
    expect([...view.getPositionalMutationsForEntity(20) ?? []]).toEqual([[8, '.PARAPET.']]);
    expect(written(store, view, 20, guid)).toEqual({ step: 'IFCWALL .PARAPET.', ifc5: 'PARAPET', ifcx: 'PARAPET' });
  });

  it('writes an accepted slot value as an enum however it was spelled', async () => {
    const store = await parse();
    for (const value of ['ROOF', '.roof.', ' .ROOF. ']) {
      for (const made of [false, true]) {
        const view = open(store);
        const id = made ? view.createEntity('IFCSLAB', [madeGuid, null, 'Made', null, null, null, null, null, null]).expressId : 20;
        retype('IfcSlab')(view, id);
        slot(8, value)(view, id);
        expect.soft(written(store, view, id, made ? madeGuid : guid), value).toEqual({ step: 'IFCSLAB .ROOF.', ifc5: 'ROOF', ifcx: 'ROOF' });
      }
    }
  });
});

describe('a removal finds only the edit it names (#15380)', () => {
  const removeNamed: Edit = (view, id) => { view.removeAttributeMutation(id, 'PredefinedType'); };
  const choose = (type: string, value: string): Edit => (view, id) => { view.setEntityType(id, type, value); };
  const named = (value: string): Edit => (view, id) => { view.setAttribute(id, 'PredefinedType', value); };
  for (const [name, edits, step] of [
    ['a carried class choice has no edit to remove', [choose('IfcSlab', 'ROOF'), retype('IfcColumn'), removeNamed, retype('IfcSlab')], 'IFCSLAB .ROOF.'],
    ['no slot edit beside a named one', [named('ROOF'), retype('IfcSlab'), (view, id) => { view.removePositionalMutation(id, 8); }], 'IFCSLAB .ROOF.'],
    ['no named edit beside a slot edit', [slot(8, '.ROOF.'), retype('IfcSlab'), removeNamed], 'IFCSLAB .ROOF.'],
    ['a named edit is removed', [retype('IfcSlab'), named('ROOF'), removeNamed], 'IFCSLAB $'],
  ] as ReadonlyArray<readonly [string, readonly Edit[], string]>) {
    it(name, async () => {
      const store = await parse(), view = open(store);
      for (const edit of edits) edit(view, 20);
      expect.soft(written(store, view, 20, guid).step).toBe(step);
      expect.soft(written(store, replayed(store, view), 20, guid).step, 'journal').toBe(step);
    });
  }

  it('a value that no edit in the history wrote is really removed', async () => {
    const store = await parse(), view = open(store);
    choose('IfcSlab', 'BASESLAB')(view, 20);
    view.setAttribute(20, 'PredefinedType', 'ROOF', undefined, true);
    retype('IfcSlab')(view, 20);
    removeNamed(view, 20);
    expect(view.getAttributeMutationsForEntity(20)).toEqual([]);
    expect(written(store, view, 20, guid).step).toBe('IFCSLAB $');
  });
});
