// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { IfcxWriter } from '@ifc-lite/ifcx';
import { MutablePropertyView, changeSetToOps, recordsInEffect, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { validateIfcxFile } from './__fixtures__/ifc5-official-schemas.js';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { StepExporter } from './step-exporter.js';

const guid = '0GUID00000000000000020';
const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('edits.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;`;
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
const open = () => new MutablePropertyView(null, 'm');
const options = { sourceContentHash: 'a'.repeat(64) };
/** The choice in effect: that of the class change, or else the named edit. */
const sessionChoice = (view: MutablePropertyView): string | undefined => view.getEntityTypeMutation(20)?.predefinedType
  ?? view.getAttributeMutationsForEntity(20).find(row => row.name === 'PredefinedType')?.value;
function check(view: MutablePropertyView, expected: string) {
  const mutations = recordsInEffect(view.getMutations());
  // A publisher knows the class in the base, and may not check an early choice against it.
  for (const base of [{}, { ifcTypeOf: () => 'IfcWall' }]) {
    const { ops, skipped } = changeSetToOps({ id: 'c', name: 'changes', applied: false, createdAt: 0, mutations }, { globalIdOf: () => guid, ...base });
    expect.soft(ops, 'published layer').toContainEqual({
      op: 'set-component', entity: guid, componentKey: 'attr:core', values: { PredefinedType: expected },
    });
    expect.soft(skipped, 'published layer').toEqual([]);
  }
  expect.soft(sessionChoice(view), 'session').toBe(expected);
}

function ifcxAttributes(content: string, path = guid) {
  const file: { data: Array<{ path: string; attributes?: Record<string, unknown> }> } = JSON.parse(content);
  return file.data.find(node => node.path === path)?.attributes;
}

function ifcxValue(content: string) {
  return ifcxAttributes(content)?.['bsi::ifc::prop::PredefinedType'];
}

/** PARAPET is in effect. A choice made with the class belongs to the class change and is no named edit. */
async function expectParapet(view: MutablePropertyView, chosenBy: 'class' | 'named edit') {
  const store = await parse();
  const replay = open();
  replay.importMutations(view.exportMutations());
  for (const [label, model] of [['live', view], ['journal', replay]] as const) {
    expect.soft(model.getEntityTypeMutation(20)?.newType ?? 'IfcWall', label).toBe('IfcWall');
    expect.soft(sessionChoice(model), label).toBe('PARAPET');
    expect.soft(model.getAttributeMutationsForEntity(20), label)
      .toEqual(chosenBy === 'class' ? [] : [{ name: 'PredefinedType', value: 'PARAPET' }]);
    const { content } = new StepExporter(store, model).export({ schema: 'IFC4', applyMutations: true });
    const wall = new TextDecoder().decode(content).match(/#20=[^;]*;/)?.[0];
    expect.soft(wall, `${label} STEP`).toMatch(/^#20=IFCWALL\(.*,\.PARAPET\.\);$/);
  }
}

it('skipHistory redoes an explicit choice on returning to the file class (#15380)', async () => {
  const view = open();
  const slab = view.setEntityType(20, 'IfcSlab', 'FLOOR', 'IfcWall');
  const wall = view.setEntityType(20, 'IfcWall', 'PARAPET');
  // The host writes only the previous class on undo and includes the choice on redo.
  view.setEntityType(20, 'IfcSlab', undefined, undefined, true);
  view.setEntityType(20, 'IfcWall', undefined, undefined, true);
  expect(recordsInEffect(view.getMutations())).toHaveLength(0);
  view.setEntityType(20, 'IfcSlab', 'FLOOR', undefined, true);
  view.setEntityType(20, 'IfcWall', 'PARAPET', undefined, true);
  expect.soft(recordsInEffect(view.getMutations()).map(row => row.id)).toEqual([slab.id, wall.id]);
  await expectParapet(view, 'class');
});

it('skipHistory restores a displaced named choice when the previous class was unknown (#15380)', async () => {
  const view = open();
  const named = view.setAttribute(20, 'PredefinedType', 'PARAPET');
  const slab = view.setEntityType(20, 'IfcSlab', 'FLOOR');
  expect(slab.oldValue).toBeNull();
  view.removeTypeMutation(20);
  expect.soft(recordsInEffect(view.getMutations()).map(row => row.id)).toEqual([named.id]);
  await expectParapet(view, 'named edit');
});

// A writes an attribute, T chooses a class and type, C chooses only the class.
// #15380: even with equal timestamps, only the order of explicit choices counts.
for (const [order, expected] of [
  ['AT', 'BASESLAB'], ['TA', 'ROOF'], ['AC', 'ROOF'], ['CA', 'ROOF'],
  ['TC', 'BASESLAB'], ['CT', 'BASESLAB'], ['ATC', 'BASESLAB'], ['ACT', 'BASESLAB'],
  ['TAC', 'ROOF'], ['TCA', 'ROOF'], ['CAT', 'BASESLAB'], ['CTA', 'ROOF'],
] as const) {
  it(`keeps the last PredefinedType in ${order} (#15380)`, async () => {
    const store = await parse();
    const view = open();
    for (const edit of order) {
      if (edit === 'A') view.setAttribute(20, 'PredefinedType', 'ROOF');
      else view.setEntityType(20, 'IfcSlab', edit === 'T' ? 'BASESLAB' : null, 'IfcWall');
    }
    check(view, expected);
    const replay = open();
    replay.applyMutations(view.getMutations().map(row => ({ ...row, timestamp: 1 })));
    check(replay, expected);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    expect.soft(new TextDecoder().decode(result.content), 'saved STEP').toContain(`#20=IFCSLAB('${guid}',$,'Wall',$,$,$,$,$,.${expected}.);`);
    const writer = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view });
    expect.soft(ifcxValue(writer.export().content), 'IFCX').toBe(expected);
    expect.soft(ifcxValue(writer.export({ applyMutations: false }).content)).toBeUndefined();
    const exporter = new Ifc5Exporter(store, null, view);
    expect.soft(ifcxValue(exporter.export({ onlyTreeEntities: false }).content), 'IFC5').toBe(expected);
  });
}

for (const [token, expected] of [['.ROOF.', 'ROOF'], [null, undefined]] as const) {
  it(`IFCX follows STEP when slot 8 of the retyped slab is ${token ?? 'cleared'} (#15380)`, async () => {
    const store = await parse();
    const view = open();
    view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
    view.setPositionalAttribute(20, 8, token);

    const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    expect(new TextDecoder().decode(step.content)).toContain(`#20=IFCSLAB('${guid}',$,'Wall',$,$,$,$,$,${token ?? '$'});`);
    const writer = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view });
    const attributes = ifcxAttributes(writer.export().content);
    expect(attributes?.['bsi::ifc::class']).toMatchObject({ code: 'IfcSlab' });
    expect(attributes?.['bsi::ifc::prop::PredefinedType']).toBe(expected);
    const { content } = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
    expect(ifcxAttributes(content)?.['bsi::ifc::class']).toMatchObject({ code: 'IfcSlab' });
    expect(ifcxValue(content)).toBe(expected);
    expect(validateIfcxFile(JSON.parse(content))).toEqual([]);
    expect(ifcxValue(writer.export({ applyMutations: false }).content)).toBeUndefined();
  });
}

it('IFC5 preserves created root attributes alongside the latest class choice (#15380)', async () => {
  const store = await parse();
  const view = open();
  const path = '0000000000000000000030';
  const slab = view.createEntity('IFCSLAB', [path, null, 'Slab', 'Created', null, null, null, 'S-30', '.FLOOR.']);
  view.setAttribute(slab.expressId, 'PredefinedType', 'ROOF');
  const { content } = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
  expect(ifcxAttributes(content, path)).toMatchObject({
    'bsi::ifc::prop::Description': 'Created',
    'bsi::ifc::prop::Tag': 'S-30',
    'bsi::ifc::prop::PredefinedType': 'ROOF',
  });
  expect(validateIfcxFile(JSON.parse(content))).toEqual([]);
});

it('IFCX uses the target class slot when a wall becomes a window (#15380)', async () => {
  const store = await parse();
  const view = open();
  view.setEntityType(20, 'IfcWindow', 'WINDOW', 'IfcWall');
  const writer = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view });
  view.setPositionalAttribute(20, 8, 2100); // OverallHeight on IfcWindow
  expect(ifcxValue(writer.export().content)).toBe('WINDOW');
  view.setPositionalAttribute(20, 10, '.SKYLIGHT.');
  expect(ifcxValue(writer.export().content)).toBe('SKYLIGHT');
  view.removePositionalMutation(20, 10);
  expect(ifcxValue(writer.export().content)).toBe('WINDOW');
});

it('opens an older session with an attribute shadowed by a class change (#15380)', () => {
  const view = open();
  view.setAttribute(20, 'PredefinedType', 'ROOF');
  view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
  const saved = JSON.parse(snapshotOverlay(view, options));
  saved.state.attributes = [[20, 'PredefinedType', { attribute: 'PredefinedType', value: 'ROOF' }]];
  saved.journal = [
    { id: 'a', type: 'UPDATE_ATTRIBUTE', attributeName: 'PredefinedType', entityId: 20, modelId: 'm', newValue: 'ROOF', timestamp: 1 },
    { id: 'b', type: 'UPDATE_ENTITY_TYPE', entityType: 'IfcSlab', entityId: 20, modelId: 'm', predefinedType: 'BASESLAB', oldValue: 'IfcWall', newValue: 'IfcSlab', timestamp: 1 },
  ];
  const restored = open();
  restoreOverlay(restored, JSON.stringify(saved), options);
  check(restored, 'BASESLAB');
});

it('reports a choice the next class cannot hold across STEP, IFCX, IFC5 and published layer (#15380)', async () => {
  for (const targetClass of ['IfcColumn', 'IfcFurnishingElement'] as const) {
    for (const fromClass of [false, true]) {
      const store = await parse();
      const view = open();
      if (fromClass) view.setEntityType(20, 'IfcSlab', 'ROOF');
      else view.setAttribute(20, 'PredefinedType', 'ROOF');
      view.setEntityType(20, targetClass);

      const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      expect.soft(step.stats.warnings, `STEP ${targetClass}`).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*ROOF/));
      expect.soft(new TextDecoder().decode(step.content), `STEP ${targetClass}`).not.toContain('.ROOF.');

      const ifcx = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export();
      expect.soft(ifcxValue(ifcx.content), `IFCX ${targetClass}`).toBeUndefined();
      expect.soft(Reflect.get(ifcx.stats, 'warnings'), `IFCX warnings ${targetClass}`).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*ROOF/));

      const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
      expect.soft(ifcxValue(ifc5.content), `IFC5 ${targetClass}`).toBeUndefined();
      expect.soft(Reflect.get(ifc5.stats, 'warnings'), `IFC5 warnings ${targetClass}`).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*ROOF/));

      const mutations = recordsInEffect(view.getMutations());
      const { ops, skipped } = changeSetToOps(
        { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations },
        { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall' },
      );
      expect.soft(skipped.length, `layer skipped ${targetClass}`).toBeGreaterThan(0);
      const core = ops.find(op => op.op === 'set-component' && op.componentKey === 'attr:core');
      expect.soft(core && core.op === 'set-component' ? core.values.PredefinedType : undefined, `layer ${targetClass}`).toBeUndefined();
    }
  }
});

it('writes the ElementType of source and created type objects after a retype (#15380)', async () => {
  const typeSource = source.replace(/^#20=.*;$/m,
    `#20=IFCWALLTYPE('${guid}',$,'Wall type',$,$,$,$,$,'Original',.STANDARD.);`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(typeSource).buffer);
  const view = open();
  view.setAttributeSource(store);
  const made = '0000000000000000000030';
  const created = view.createEntity('IFCWALLTYPE', [made, null, 'Type', null, null, null, null, null, 'Original', '.STANDARD.']);
  view.setEntityType(20, 'IfcSlabType', 'CustomDeck', 'IfcWallType');
  view.setEntityType(created.expressId, 'IfcSlabType', 'CreatedDeck', 'IfcWallType');
  const element = 'bsi::ifc::prop::ElementType';
  const checkLabels = (sourceLabel: string, createdLabel: string) => {
    const ifcx = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export();
    const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
    for (const { content } of [ifcx, ifc5]) {
      const file: { schemas: Record<string, unknown> } = JSON.parse(content);
      expect(file.schemas[element]).toEqual({ value: { dataType: 'String', optional: true } });
      for (const [path, label] of [[guid, sourceLabel], [made, createdLabel]] as const) {
        const attributes = ifcxAttributes(content, path);
        expect(attributes).toMatchObject({ 'bsi::ifc::prop::PredefinedType': 'USERDEFINED', [element]: label });
        expect(attributes?.['bsi::ifc::prop::ObjectType']).toBeUndefined();
      }
    }
  };
  checkLabels('CustomDeck', 'CreatedDeck');
  view.setAttribute(20, 'ElementType', 'Named');
  view.setPositionalAttribute(created.expressId, 8, 'By slot');
  checkLabels('Named', 'By slot');
});

it('normalizes dotted/lowercase tokens and maps free-text class choices to USERDEFINED + ObjectType across writers (#15380)', async () => {
  const store = await parse();
  const free = open();
  free.setEntityType(20, 'IfcSlab', 'MyRoof', 'IfcWall');
  const stepFree = new StepExporter(store, free).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(stepFree.content)).toContain(`#20=IFCSLAB('${guid}',$,'Wall',$,'MyRoof',$,$,$,.USERDEFINED.);`);
  const ifcxFree = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: free }).export();
  expect(ifcxAttributes(ifcxFree.content)).toMatchObject({
    'bsi::ifc::prop::PredefinedType': 'USERDEFINED',
    'bsi::ifc::prop::ObjectType': 'MyRoof',
  });
  const ifc5Free = new Ifc5Exporter(store, null, free).export({ onlyTreeEntities: false });
  expect(ifcxAttributes(ifc5Free.content)).toMatchObject({
    'bsi::ifc::prop::PredefinedType': 'USERDEFINED',
    'bsi::ifc::prop::ObjectType': 'MyRoof',
  });
  const { ops: freeOps } = changeSetToOps(
    { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations: recordsInEffect(free.getMutations()) },
    { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall' },
  );
  expect(freeOps).toContainEqual({
    op: 'set-component', entity: guid, componentKey: 'attr:core', values: { PredefinedType: 'USERDEFINED', ObjectType: 'MyRoof' },
  });

  const dotted = open();
  dotted.setEntityType(20, 'IfcSlab', '.roof.', 'IfcWall');
  const ifc5Dotted = new Ifc5Exporter(store, null, dotted).export({ onlyTreeEntities: false });
  expect(ifcxValue(ifc5Dotted.content)).toBe('ROOF');
  const { ops: dottedOps } = changeSetToOps(
    { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations: recordsInEffect(dotted.getMutations()) },
    { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall' },
  );
  expect(dottedOps).toContainEqual({
    op: 'set-component', entity: guid, componentKey: 'attr:core', values: { PredefinedType: 'ROOF' },
  });
});

it('warns when an explicit class choice targets a class without PredefinedType in IFC2X3 (#15380)', async () => {
  const ifc2x3Source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('ifc2x3.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#10=IFCPROJECT('0GUID00000000000000010',$,'Project',$,$,$,$,$,$);
#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc2x3Source).buffer);
  const view = open();
  view.setEntityType(20, 'IfcColumn', 'PILASTER', 'IfcWall');
  const step = new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true });
  expect(step.stats.warnings).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*PILASTER/));
  expect(new TextDecoder().decode(step.content)).not.toContain('PILASTER');
  const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
  expect(ifcxValue(ifc5.content)).toBeUndefined();
  expect(Reflect.get(ifc5.stats, 'warnings')).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*PILASTER/));
});

it('bound positional slot 8 before setEntityType is displaced across STEP, IFCX, IFC5 and layer (#15380)', async () => {
  const store = await parse();
  const view = open();
  view.setAttributeSource(store);
  view.setPositionalAttribute(20, 8, '.ROOF.');
  view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
  expect(view.getPositionalMutationsForEntity(20)?.has(8) ?? false).toBe(false);
  const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(step.content)).toContain(`#20=IFCSLAB('${guid}',$,'Wall',$,$,$,$,$,.BASESLAB.);`);
  const ifcx = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export();
  expect(ifcxValue(ifcx.content)).toBe('BASESLAB');
  const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
  expect(ifcxValue(ifc5.content)).toBe('BASESLAB');
  const { ops } = changeSetToOps(
    { id: 'c', name: 'changes', applied: false, createdAt: 0, mutations: recordsInEffect(view.getMutations()) },
    { globalIdOf: () => guid, ifcTypeOf: () => 'IfcWall' },
  );
  expect(ops).toContainEqual({
    op: 'set-component', entity: guid, componentKey: 'attr:core', values: { PredefinedType: 'BASESLAB' },
  });
  expect(sessionChoice(view)).toBe('BASESLAB');
});

it('created entity retyped to an incompatible class refuses carried PredefinedType across STEP, IFCX and IFC5 (#15380)', async () => {
  const store = await parse();
  const view = open();
  const path = '0000000000000000000031';
  const slab = view.createEntity('IFCSLAB', [path, null, 'Slab', null, null, null, null, null, '.FLOOR.']);
  view.setEntityType(slab.expressId, 'IfcSlab', 'ROOF');
  view.setEntityType(slab.expressId, 'IfcColumn');

  const step = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  expect(step.stats.warnings).toContainEqual(expect.stringMatching(/PredefinedType.*ROOF/));
  expect(new TextDecoder().decode(step.content)).not.toContain('.ROOF.');

  const ifcx = new IfcxWriter({ entities: store.entities, strings: store.strings, mutationView: view }).export();
  expect(ifcxAttributes(ifcx.content, path)?.['bsi::ifc::prop::PredefinedType']).toBeUndefined();
  expect(Reflect.get(ifcx.stats, 'warnings')).toContainEqual(expect.stringMatching(/PredefinedType.*ROOF/));

  const ifc5 = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
  expect(ifcxAttributes(ifc5.content, path)?.['bsi::ifc::prop::PredefinedType']).toBeUndefined();
  expect(Reflect.get(ifc5.stats, 'warnings')).toContainEqual(expect.stringMatching(/PredefinedType.*ROOF/));
});

it('removeTypeMutation and removeAttributeMutation keep STEP, view and journal aligned (#15380)', async () => {
  const store = await parse();
  // Slab ROOF -> Column -> removeTypeMutation must return to file Wall STANDARD.
  const v1 = open();
  v1.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall');
  v1.setEntityType(20, 'IfcColumn');
  v1.removeTypeMutation(20);
  const s1 = new StepExporter(store, v1).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(s1.content)).toContain(`#20=IFCWALL('${guid}',$,'Wall',$,$,$,$,$,.STANDARD.);`);

  // PARAPET -> Slab ROOF -> Column -> removeTypeMutation must restore PARAPET.
  const v2 = open();
  v2.setAttribute(20, 'PredefinedType', 'PARAPET');
  v2.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall');
  v2.setEntityType(20, 'IfcColumn');
  v2.removeTypeMutation(20);
  await expectParapet(v2, 'named edit');

  // Class BASESLAB -> named ROOF -> removeAttributeMutation('PredefinedType') must restore BASESLAB.
  const v3 = open();
  v3.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
  v3.setAttribute(20, 'PredefinedType', 'ROOF');
  v3.removeAttributeMutation(20, 'PredefinedType');
  const s3 = new StepExporter(store, v3).export({ schema: 'IFC4', applyMutations: true });
  expect(new TextDecoder().decode(s3.content)).toContain(`#20=IFCSLAB('${guid}',$,'Wall',$,$,$,$,$,.BASESLAB.);`);
  check(v3, 'BASESLAB');
});
