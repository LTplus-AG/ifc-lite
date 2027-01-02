// SPDX-License-Identifier: MPL-2.0
// #15337. A visible wall reaches a person through its owner history. Roles
// have no other owners, so an incorrect closure drops the referenced record.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcAttributeValue } from '@ifc-lite/parser';
import { getEffectiveEntityIndex } from './effective-index.js';
import { currentRelations } from './ifc5-current-relations.js';
import { parquetRelationshipOverlay } from './parquet-relationship-rows.js';
import { buildIfc5TreeScope } from './ifc5-tree-scope.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const file = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('0Storey000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCWALL('0Wall00000000000000003',#30,'Visible',$,$,$,$,$,$);
#4=IFCWALL('0Wall00000000000000004',$,'Hidden',$,$,$,$,$,$);
#8=IFCBUILDINGSTOREY('0Storey000000000000008',$,'Other',$,$,$,$,$,.ELEMENT.,0.);
#11=IFCACTORROLE(.ARCHITECT.,$,$);
#12=IFCACTORROLE(.OWNER.,$,$);
#13=IFCACTORROLE(.CLIENT.,$,$);
#18=IFCACTORROLE(.ENGINEER.,$,$);
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Containment0000000021',$,$,$,(#3,#4),#2);
#24=IFCRELAGGREGATES('0Relation0000000000024',$,$,$,#1,(#2));
#30=IFCOWNERHISTORY(#31,#32,$,.ADDED.,$,$,$,0);
#31=IFCPERSONANDORGANIZATION(#50,#51,$);
#32=IFCAPPLICATION(#51,'1','a','b');
#50=IFCPERSON('p','F','G',('A','B'),$,$,(#11),$);
#51=IFCORGANIZATION($,'O',$,$,$);
ENDSEC;
END-ISO-10303-21;`;
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer, { disableWorkerScan: true });
const visible = { visibleOnly: true, hiddenEntityIds: new Set([4]) };
const text = (content: Uint8Array) => new TextDecoder().decode(content);
interface Sequence {
  name: string; index: number; token: string;
  edits: Record<string, [string[] | string | null, string | null]>;
  prefixes: string[]; endings: string[];
}
const cases: Sequence[] = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/list_edit_sequences.json', import.meta.url), 'utf8'));

for (const created of [false, true]) {
  it.each(cases)(`full and visible-only agree on $name for a ${created ? 'created' : 'source'} person (#15337)`, async test => {
    const store = await parse();
    const orders = new Set([...Object.keys(test.edits), ...test.prefixes, ...test.prefixes.flatMap(p => test.endings.map(e => p + e))]);
    if (test.name === 'Roles') for (const order of ['L', 'LE', 'LEE']) orders.add(order);
    for (const order of orders) {
      const view = new MutablePropertyView(null, 'm');
      const editor = new StoreEditor(store, view);
      const args: IfcAttributeValue[] = ['p', 'F', 'G', ['A', 'B'], null, null, ['#11'], null];
      const id = created ? editor.addEntity('IfcPerson', args).expressId : 50;
      if (created) view.setPositionalAttribute(31, 0, `#${id}`);
      const role = created ? editor.addEntity('IfcActorRole', ['.OWNER.', null, null]).expressId : 12;
      let wanted = test.token, refused = false;
      for (const op of order) {
        const [input, token] = op === 'L' ? [`(#${role})`, `(#${role})`] : test.edits[op];
        if (typeof input === 'string' && op !== 'S') view.setAttribute(id, test.name, input);
        else view.setPositionalAttribute(id, test.index, input);
        wanted = token ?? wanted;
        refused = token === null;
      }
      for (const filter of [{}, visible]) {
        const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', ...filter });
        const output = text(content);
        const middle = test.index === 3 ? wanted : "('A','B')";
        const roles = test.index === 6 ? wanted : '(#11)';
        expect(output, order).toContain(`#${id}=IFCPERSON('p','F','G',${middle},$,$,${roles},$);`);
        for (const [ref] of roles.matchAll(/#\d+/g)) expect(output, order).toContain(`${ref}=IFCACTORROLE(`);
        expect(stats.warnings.filter(w => w.includes(`#${id}: attribute ${test.name} not written`)), order).toHaveLength(Number(refused));
      }
    }
  }, 30_000);
}

it('uses the last writable relationship in the visible subset and IFCX tree (#15337)', async () => {
  const store = await parse();
  const view = new MutablePropertyView(null, 'm');
  new StoreEditor(store, view);
  view.setAttribute(21, 'RelatedElements', '(#3,#4)');
  view.setAttribute(21, 'RelatedElements', 'x');
  view.setAttribute(24, 'RelatedObjects', '(#2,#8)');
  view.setAttribute(24, 'RelatedObjects', 'x');
  const index = getEffectiveEntityIndex(store, view, true);
  expect(index.effectiveAttributeListRefs?.(24, 'RelatedObjects', [2])).toEqual([2, 8]);
  expect(buildIfc5TreeScope(store, index, view).parentOf.get(8)).toBe(1);
  expect(currentRelations(store, view, new Set(['IFCRELAGGREGATES']), new Set())).toEqual([[1, 2], [1, 8]]);
  const rows = parquetRelationshipOverlay(store, view, index).relationships;
  expect(rows.find(row => row.relationshipId === 24)?.related).toEqual([2, 8]);
  const output = text(new StepExporter(store, view).export({ schema: 'IFC4', ...visible }).content);
  expect(output).toContain("#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Containment0000000021',$,$,$,(#3),#2);");
  expect(output).not.toContain('#4=IFCWALL(');
});

it('retains a named property-set member after a refusal in a visibility filter (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const member = editor.addEntity('IfcPropertySingleValue', ['B', null, null, null]).expressId;
  const former = editor.addEntity('IfcPropertySingleValue', ['A', null, null, null]).expressId;
  const set = editor.addEntity('IfcPropertySet', ['0Property0000000000001', null, 'Pset_Example', null, [`#${former}`]]).expressId;
  editor.addEntity('IfcRelDefinesByProperties', ['0Relation0000000000025', null, null, null, ['#3'], `#${set}`]);
  view.setAttribute(set, 'HasProperties', `(#${member})`);
  view.setAttribute(set, 'HasProperties', 'x');
  const index = getEffectiveEntityIndex(store, view, true);
  expect(index.effectiveAttributeListRefs?.(set, 'HasProperties')).toEqual([member]);
  const output = text(new StepExporter(store, view).export({ schema: 'IFC4', ...visible }).content);
  expect(output).toContain(`#${set}=IFCPROPERTYSET('0Property0000000000001',$,'Pset_Example',$,(#${member}));`);
  expect(output).toContain(`#${member}=IFCPROPERTYSINGLEVALUE('B',$,$,$);`);
});

it('bakes the kept list into merged STEP and reports its refusal once (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  new StoreEditor(store, view);
  view.setAttribute(50, 'Roles', '(#12)');
  view.setAttribute(50, 'Roles', 'x');
  const result = await new MergedExporter([{ id: 'm', name: 'm', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
  const out = text(result.content);
  const owner = /(#\d+)=IFCACTORROLE\(\.OWNER\./.exec(out)?.[1];
  expect(owner).toBeDefined();
  expect(out).toContain(`IFCPERSON('p','F','G',('A','B'),$,$,(${owner}),$);`);
  expect(result.stats.warnings.filter(w => w.includes('attribute Roles not written'))).toHaveLength(1);
});

it('keeps the list at the final RelatedObjects slot only (#15337)', async () => {
  const test: { source: string; edits: unknown[]; cases: { after: unknown[]; expected: string }[] } =
    JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/list_edit_retype.json', import.meta.url), 'utf8'));
  const store = await parse();
  expect(file).toContain(test.source);
  for (const { after, expected } of test.cases) {
    const view = new MutablePropertyView(null, 'm');
    new StoreEditor(store, view);
    view.importMutations(JSON.stringify({ mutations: [...test.edits, ...after] }));
    const result = new StepExporter(store, view).export({ schema: 'IFC4' });
    expect(text(result.content)).toContain(expected);
    expect(result.stats.warnings.filter(w => w.includes('RelatedObjects not written'))).toHaveLength(1);
  }
});
