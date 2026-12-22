/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14504: the classifications of a model, their references and the elements each applies to. */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { describe, expect, it } from 'vitest';
import { IfcParser, buildClassificationUsageTree, extractClassificationsOnDemand, type ClassificationUsageNode } from './index.js';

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
