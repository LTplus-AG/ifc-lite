// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { IfcxWriter } from '@ifc-lite/ifcx';
import { MutablePropertyView, changeSetToOps, recordsInEffect, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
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
function check(view: MutablePropertyView, expected: string) {
  const mutations = recordsInEffect(view.getMutations());
  const { ops } = changeSetToOps({ id: 'c', name: 'changes', applied: false, createdAt: 0, mutations }, { globalIdOf: () => guid });
  expect.soft(ops, 'published layer').toContainEqual({
    op: 'set-component', entity: guid, componentKey: 'attr:core', values: { PredefinedType: expected },
  });
  expect.soft(view.getAttributeMutationsForEntity(20), 'session').toEqual([{ name: 'PredefinedType', value: expected }]);
}

function ifcxValue(content: string) {
  const file: { data: Array<{ path: string; attributes?: Record<string, unknown> }> } = JSON.parse(content);
  return file.data.find(node => node.path === guid)?.attributes?.['bsi::ifc::prop::PredefinedType'];
}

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

it('reports a choice the next class cannot hold (#15380)', async () => {
  for (const fromClass of [false, true]) {
    const view = open();
    if (fromClass) view.setEntityType(20, 'IfcSlab', 'ROOF');
    else view.setAttribute(20, 'PredefinedType', 'ROOF');
    view.setEntityType(20, 'IfcColumn');
    const { content, stats } = new StepExporter(await parse(), view).export({ schema: 'IFC4', applyMutations: true });
    expect.soft(stats.warnings).toContainEqual(expect.stringMatching(/#20.*PredefinedType.*ROOF/));
    expect.soft(new TextDecoder().decode(content)).not.toContain('.ROOF.');
  }
});
