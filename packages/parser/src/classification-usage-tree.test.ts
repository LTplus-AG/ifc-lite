/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14504: the classifications of a model, their references and the elements each applies to. */

import { RelationshipGraphBuilder, RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { describe, expect, it, vi } from 'vitest';
import type { ClassificationInfo } from './classification-resolver.js';
import { IfcParser, buildClassificationUsageTree, extractClassificationsOnDemand, type ClassificationUsageNode, type IfcDataStore } from './index.js';

async function parse(data: string, schema = 'IFC4') {
  const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer, { disableWorkerScan: true });
}

const wall = (id: number) => `#${id}=IFCWALL('wall${id}',$,'Wall ${id}',$,$,$,$,$,$);`;
const associate = (id: number, elements: string, target: number) =>
  `#${id}=IFCRELASSOCIATESCLASSIFICATION('rel${id}',$,$,$,(${elements}),#${target});`;

type Outline = [label: string, elementIds: number[], children: Outline[]];
const outline = (nodes: ClassificationUsageNode[]): Outline[] => nodes.map(node => [
  node.kind === 'reference' ? [node.Identification, node.Name].filter(Boolean).join(' ') : node.Name ?? node.kind,
  [...node.elementIds].sort((a, b) => a - b), outline(node.children),
]);

const NESTED = `
${wall(1)}${wall(2)}${wall(3)}
#10=IFCCLASSIFICATION('CRB','2012',$,'eBKP-H',$,$,$);
#11=IFCCLASSIFICATIONREFERENCE($,'C','Construction',#10,$,$);
#12=IFCCLASSIFICATIONREFERENCE($,'C2','Walls',#11,$,$);
#13=IFCCLASSIFICATIONREFERENCE($,'C2.1','Outer walls',#12,$,$);
${associate(20, '#1,#2', 13)}
${associate(21, '#3', 12)}`;

describe('buildClassificationUsageTree (#14504)', () => {
  it('nests references as ReferencedSource does and puts each element on its own reference', async () => {
    const tree = buildClassificationUsageTree(await parse(NESTED));
    expect(outline(tree)).toEqual([['eBKP-H', [], [['C Construction', [], [['C2 Walls', [3], [['C2.1 Outer walls', [1, 2], []]]]]]]]]);
    expect(tree[0].editions).toEqual([{ Source: 'CRB', Edition: '2012' }]);
  });

  it('gives a type\'s reference to its occurrences, and keeps a type without any', async () => {
    const tree = buildClassificationUsageTree(await parse(`${NESTED}
#4=IFCWALLTYPE('type4',$,'Used',$,$,$,$,$,$,.SOLIDWALL.);
#5=IFCWALLTYPE('type5',$,'Unused',$,$,$,$,$,$,.SOLIDWALL.);
${wall(6)}${wall(7)}
#30=IFCRELDEFINESBYTYPE('def',$,$,$,(#6,#7),#4);
#14=IFCCLASSIFICATIONREFERENCE($,'D','Services',#10,$,$);
${associate(22, '#4,#5', 14)}`));
    expect(outline(tree)[0][2][1]).toEqual(['D Services', [5, 6, 7], []]);
  });

  it('merges only references with the same classification, code and name', async () => {
    const tree = buildClassificationUsageTree(await parse(`
${wall(1)}${wall(2)}${wall(3)}${wall(4)}
#10=IFCCLASSIFICATION('a',$,$,'One',$,$,$);
#11=IFCCLASSIFICATION('b',$,$,'Two',$,$,$);
#12=IFCCLASSIFICATIONREFERENCE($,'21','Walls',#10,$,$);
#13=IFCCLASSIFICATIONREFERENCE($,'21','Walls',#10,$,$);
#14=IFCCLASSIFICATIONREFERENCE($,'21','Outer walls',#10,$,$);
#15=IFCCLASSIFICATIONREFERENCE($,'21','Walls',#11,$,$);
${associate(20, '#1', 12)}${associate(21, '#2', 13)}${associate(22, '#3', 14)}${associate(23, '#4', 15)}`));
    expect(outline(tree)).toEqual([
      ['One', [], [['21 Walls', [1, 2], []], ['21 Outer walls', [3], []]]],
      ['Two', [], [['21 Walls', [4], []]]],
    ]);
    expect(tree[0].children[0].expressIds).toEqual([12, 13]);
  });

  it('joins classifications of one name but reports every edition', async () => {
    const tree = buildClassificationUsageTree(await parse(`
${wall(1)}${wall(2)}${wall(3)}
#10=IFCCLASSIFICATION('bimloket','2005',$,'NL/SfB',$,$,$);
#11=IFCCLASSIFICATION('bimloket','2019',$,'nl/sfb ',$,$,$);
#12=IFCCLASSIFICATION($,$,$,'NL/SfB',$,$,$);
${associate(20, '#1', 10)}${associate(21, '#2', 11)}${associate(22, '#3', 12)}`));
    expect(outline(tree)).toEqual([['NL/SfB', [1, 2, 3], []]]);
    expect(tree[0].editions).toEqual([{ Source: 'bimloket', Edition: '2005' }, { Source: 'bimloket', Edition: '2019' }, {}]);
  });

  it('separates references without a classification from broken chains', async () => {
    const tree = buildClassificationUsageTree(await parse(`
${wall(1)}${wall(2)}${wall(3)}${wall(4)}
#10=IFCCLASSIFICATIONREFERENCE($,'A',$,$,$,$);
#11=IFCCLASSIFICATIONREFERENCE($,'B',$,#999,$,$);
#12=IFCCLASSIFICATIONREFERENCE($,'C',$,#13,$,$);
#13=IFCCLASSIFICATIONREFERENCE($,'D',$,#12,$,$);
#14=IFCCLASSIFICATIONREFERENCE('https://example.org/x',$,$,$,$,$);
${associate(20, '#1', 10)}${associate(21, '#2', 11)}${associate(22, '#3', 12)}${associate(23, '#4', 14)}`));
    expect(tree.map(node => node.kind).sort()).toEqual(['no-system', 'unresolved']);
    const root = (kind: string) => tree.find(node => node.kind === kind)!;
    expect(outline(root('no-system').children)).toEqual([['A', [1], []], ['', [4], []]]);
    expect(root('no-system').children[1].Location).toBe('https://example.org/x');
    expect(outline(root('unresolved').children)).toEqual([['B', [2], []], ['D', [], [['C', [3], []]]]]);
  });

  it('reads IFC2X3 ItemReference and shows a notation as unresolved', async () => {
    const tree = buildClassificationUsageTree(await parse(`
#1=IFCWALL('wall1',$,'Wall 1',$,$,$,$,$);
#2=IFCWALL('wall2',$,'Wall 2',$,$,$,$,$);
#10=IFCCLASSIFICATION('BB/SfB','4',$,'NL/SfB (4 cijfers)');
#11=IFCCLASSIFICATIONREFERENCE($,'21.21','Outer walls',#10);
#12=IFCCLASSIFICATIONNOTATION((#13));
#13=IFCCLASSIFICATIONNOTATIONFACET('x');
${associate(20, '#1', 11)}${associate(21, '#2', 12)}`, 'IFC2X3'));
    expect(outline(tree)).toEqual([['NL/SfB (4 cijfers)', [], [['21.21 Outer walls', [1], []]]], ['unresolved', [2], []]]);
  });

  it('follows this session\'s edits and deletions, and lists a copy with its original', async () => {
    const store = await parse(NESTED);
    const view = new MutablePropertyView(null, 'm');
    expect(outline(buildClassificationUsageTree(store, view))).toEqual(outline(buildClassificationUsageTree(store)));
    view.setAttribute(12, 'Name', 'All walls');
    view.deleteEntity(1);
    const edited = buildClassificationUsageTree(store, view);
    expect(outline(edited)).toEqual([['eBKP-H', [], [['C Construction', [], [['C2 All walls', [3], [['C2.1 Outer walls', [2], []]]]]]]]]);
    expect(buildClassificationUsageTree(store, view)).toBe(edited);
    view.setExpressIdWatermark(21);
    const copy = view.createEntity('IFCWALL', ['copy', null, 'Copy', null, null, null, null, null, null]).expressId;
    view.setEntityAlias(copy, 3);
    const copied = buildClassificationUsageTree(store, view);
    expect(copied[0].children[0].children[0].elementIds).toEqual([3, copy]);
    expect(extractClassificationsOnDemand(store, copy, view)[0].identification).toBe('C2');
  });

  it('keeps the tree through unrelated edits and rebuilds it for every edit that can change it', async () => {
    const data = `${NESTED}
#4=IFCWALLTYPE('type4',$,'Typed',$,$,$,$,$,$,.SOLIDWALL.);
${wall(6)}
#14=IFCCLASSIFICATIONREFERENCE($,'D','Services',#10,$,$);
#30=IFCRELDEFINESBYTYPE('def',$,$,$,(#6),#4);
${associate(22, '#4', 14)}`;
    const store = await parse(data);
    const view = new MutablePropertyView(null, 'm');
    view.setExpressIdWatermark(30);
    const tree = () => buildClassificationUsageTree(store, view);
    const top = (code: string) => outline(tree()[0].children.filter(node => node.Identification === code))[0];
    const codes = () => top('C')[2];
    const services = () => top('D');

    const first = tree();
    const reads = vi.spyOn(store, 'getEntity');
    view.setProperty(1, 'Pset_WallCommon', 'IsExternal', true);
    view.setAttribute(1, 'Name', 'Renamed wall');
    view.createEntity('IFCWALL', ['new', null, 'New', null, null, null, null, null, null]);
    expect(tree()).toBe(first);
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();

    expect(services()).toEqual(['D Services', [6], []]);
    view.deleteEntity(6);
    expect(services(), 'a type without occurrences stands for itself').toEqual(['D Services', [4], []]);
    view.restoreFromTombstone(6);
    expect(services(), 'the undone deletion').toEqual(['D Services', [6], []]);

    view.setPositionalAttribute(12, 2, 'By position');
    expect(codes()[0][0]).toBe('C2 By position');
    view.setPositionalAttribute(20, 4, ['#1']);
    expect(codes()[0][2]).toEqual([['C2.1 Outer walls', [1], []]]);

    const relation = view.createEntity('IFCRELASSOCIATESCLASSIFICATION', ['relNew', null, null, null, ['#2'], '#14']).expressId;
    expect(services()[1]).toEqual([2, 6]);
    view.setPositionalAttribute(relation, 4, ['#3']);
    expect(services()[1]).toEqual([3, 6]);
    view.deleteEntity(relation);
    expect(services()[1]).toEqual([6]);
  });

  it('agrees with the per-element reader for every element', async () => {
    const store = await parse(NESTED);
    const codes = new Map<number, (string | undefined)[]>();
    const walk = (nodes: ClassificationUsageNode[]) => nodes.forEach(node => {
      for (const id of node.elementIds) codes.set(id, [...(codes.get(id) ?? []), node.Identification]);
      walk(node.children);
    });
    walk(buildClassificationUsageTree(store));
    for (const id of [1, 2, 3]) expect(codes.get(id)).toEqual(extractClassificationsOnDemand(store, id).map(info => info.identification));
  });

  it('walks a chain of thousands of references without recursion', async () => {
    const lines = [wall(1), "#10=IFCCLASSIFICATION($,$,$,'Deep',$,$,$);"];
    for (let i = 11; i < 5011; i++) lines.push(`#${i}=IFCCLASSIFICATIONREFERENCE($,'${i}',$,#${i - 1},$,$);`);
    lines.push(associate(9000, '#1', 5010));
    let node = buildClassificationUsageTree(await parse(lines.join('\n')))[0];
    let depth = 0;
    for (; node.children.length > 0; node = node.children[0]) depth++;
    expect([depth, node.elementIds]).toEqual([5000, [1]]);
  });
});

/** A model opened from the processing server: no source bytes, only the graph and the rows
 *  the server resolved, in the shape `apps/viewer/src/utils/serverDataModel.ts` builds. */
function serverStore(rows: [elementId: number, targetId: number, info?: ClassificationInfo][], types: [typeId: number, occurrenceId: number][] = []): IfcDataStore {
  const graph = new RelationshipGraphBuilder();
  const byId = new Map<number, object>();
  const resolvedClassifications = new Map<number, ClassificationInfo[]>();
  let relationId = 1000;
  for (const [elementId, targetId, info] of rows) {
    graph.addEdge(targetId, elementId, RelationshipType.AssociatesClassification, relationId++);
    byId.set(elementId, {});
    if (info) resolvedClassifications.set(elementId, [...(resolvedClassifications.get(elementId) ?? []), info]);
  }
  for (const [typeId, occurrenceId] of types) {
    graph.addEdge(typeId, occurrenceId, RelationshipType.DefinesByType, relationId++);
    byId.set(occurrenceId, {});
  }
  return {
    source: new Uint8Array(0), entityIndex: { byId, byType: new Map() }, relationships: graph.build(), resolvedClassifications,
  } as unknown as IfcDataStore;
}

describe('buildClassificationUsageTree without source bytes (#14504)', () => {
  const walls = { system: 'eBKP-H', identification: 'C2.1', name: 'Outer walls' };

  it('builds system, reference and elements from the forwarded rows, merging equal ones', () => {
    const tree = buildClassificationUsageTree(serverStore([
      [1, 50, walls], [2, 51, { ...walls }], [3, 52, { ...walls, name: 'Inner walls' }], [4, 53, { ...walls, system: 'Other' }],
    ]));
    expect(outline(tree)).toEqual([
      ['eBKP-H', [], [['C2.1 Outer walls', [1, 2], []], ['C2.1 Inner walls', [3], []]]],
      ['Other', [], [['C2.1 Outer walls', [4], []]]],
    ]);
    // The server names no entity ids and no editions, so the rows must not invent any.
    const nodes = tree.flatMap(root => [root, ...root.children]);
    expect(nodes.every(node => node.expressIds.length === 0 && node.editions.length === 0)).toBe(true);
    expect(new Set(nodes.map(node => node.key)).size).toBe(nodes.length);
  });

  it('puts a row without a system under no-system and an unreadable one under unresolved', () => {
    const tree = buildClassificationUsageTree(serverStore([
      [1, 50, { identification: 'A' }], [2, 51], [3, 52, { identification: 'B', unresolved: true }],
    ]));
    expect(outline(tree)).toEqual([['no-system', [], [['A', [1], []]]], ['unresolved', [2], [['B', [3], []]]]]);
  });

  it('puts an element classified by the IfcClassification itself on the system, as with source bytes', async () => {
    // The server forwards such a target with its Name as both system and name.
    const server = buildClassificationUsageTree(serverStore([[1, 10, { system: 'Uniclass 2015', name: 'Uniclass 2015', location: 'https://uniclass.example' }]]));
    const parsed = buildClassificationUsageTree(await parse(`${wall(1)}
#10=IFCCLASSIFICATION('bSI','2015',$,'Uniclass 2015','d','https://uniclass.example',$);
${associate(20, '#1', 10)}`));
    expect(outline(parsed)).toEqual([['Uniclass 2015', [1], []]]);
    expect(outline(server)).toEqual(outline(parsed));
  });

  it('gives a type\'s row to its occurrences and agrees with the per-element reader', () => {
    const store = serverStore([[1, 50, walls], [9, 51, { system: 'eBKP-H', identification: 'D', name: 'Services' }], [3, 52]], [[9, 1], [9, 2]]);
    const tree = buildClassificationUsageTree(store);
    expect(outline(tree)).toEqual([
      ['eBKP-H', [], [['C2.1 Outer walls', [1], []], ['D Services', [1, 2], []]]], ['unresolved', [3], []],
    ]);
    // #15849: a directly classified occurrence must not acquire its type's second code.
    expect(outline(buildClassificationUsageTree(store, undefined, 'direct'))).toEqual([
      ['eBKP-H', [], [['C2.1 Outer walls', [1], []], ['D Services', [9], []]]], ['unresolved', [3], []],
    ]);
    expect(buildClassificationUsageTree(store)).toBe(tree);
    const fromTree = (id: number) => tree.flatMap(root => [root, ...root.children].filter(node => node.elementIds.includes(id))
      .map(node => [root.Name, node.Identification, root.kind === 'unresolved']));
    for (const id of [1, 2, 3]) {
      expect(fromTree(id)).toEqual(extractClassificationsOnDemand(store, id).map(info => [info.system, info.identification, info.unresolved ?? false]));
    }
  });

  /** Classifies the loaded type #9, whose loaded occurrences are #1 and #2, in this session. */
  function classifyType(): MutablePropertyView {
    const view = new MutablePropertyView(null, 'm');
    view.setExpressIdWatermark(5000);
    const system = view.createEntity('IFCCLASSIFICATION', [null, null, null, 'Session', null, null, null]).expressId;
    const reference = view.createEntity('IFCCLASSIFICATIONREFERENCE', [null, 'S1', 'New', `#${system}`, null, null]).expressId;
    view.createEntity('IFCRELASSOCIATESCLASSIFICATION', ['relNew', null, null, null, ['#9'], `#${reference}`]);
    return view;
  }

  it.each<[string, Parameters<typeof serverStore>[0], Outline[]]>([
    ['without a classification', [], []],
    ['with a classification of its own', [[9, 51, walls]], [['eBKP-H', [], [['C2.1 Outer walls', [1, 2], []]]]]],
  ])('gives a session classification of a loaded type %s to its loaded occurrences', (_, rows, loaded) => {
    const store = serverStore(rows, [[9, 1], [9, 2]]);
    const view = classifyType();
    const tree = buildClassificationUsageTree(store, view);
    expect(outline(tree).sort()).toEqual([['Session', [], [['S1 New', [1, 2], []]]], ...loaded]);
    for (const id of [1, 2]) expect(extractClassificationsOnDemand(store, id, view).at(-1)).toMatchObject({ system: 'Session', identification: 'S1' });
    view.deleteEntity(2);
    expect(outline(buildClassificationUsageTree(store, view)).find(([name]) => name === 'Session')).toEqual(['Session', [], [['S1 New', [1], []]]]);
  });

  it('does not claim the classification of a loaded type for an element whose type relation was edited', () => {
    const store = serverStore([], [[9, 1]]);
    store.entityIndex.byType.set('IFCRELDEFINESBYTYPE', [1000]);
    const view = classifyType();
    view.deleteEntity(1000);
    expect(extractClassificationsOnDemand(store, 1, view)).toEqual([{ unresolved: true }]);
    expect(outline(buildClassificationUsageTree(store, view))).toEqual([['unresolved', [1], []]]);
  });
});
