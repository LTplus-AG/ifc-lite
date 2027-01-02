/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14504: classification rows of the Groups tab, over files read by the real parser. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { buildClassificationTree, isClassificationRow } from './classificationTreeBuilder.js';

const ALL = { has: () => true };
const LABELS = {
  unclassified: 'Unclassified', noSystem: 'No source', unavailable: 'Unavailable', editionNotSpecified: 'not specified',
  noCode: (source: string) => `${source} (no code)`,
  editions: (name: string, count: number) => `${name} (${count} editions)`,
};
const FIXTURE = `
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaa1',$,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL('0aaaaaaaaaaaaaaaaaaaa2',$,'Wall 2',$,$,$,$,$,$);
#3=IFCWALL('0aaaaaaaaaaaaaaaaaaaa3',$,'Wall 3',$,$,$,$,$,$);
#4=IFCDOOR('0aaaaaaaaaaaaaaaaaaaa4',$,'Door 4',$,$,$,$,$,$,$,$,$,$);
#5=IFCDOORTYPE('0aaaaaaaaaaaaaaaaaaaa5',$,'Door type',$,$,$,$,$,$,.DOOR.,.NOTDEFINED.,$,$);
#6=IFCRELDEFINESBYTYPE('0ccccccccccccccccccc01',$,$,$,(#4),#5);
#10=IFCCLASSIFICATION('CRB','2012',$,'eBKP-H',$,$,$);
#11=IFCCLASSIFICATIONREFERENCE($,'C','Construction',#10,$,$);
#12=IFCCLASSIFICATIONREFERENCE($,'C2.10','Inner walls',#11,$,$);
#13=IFCCLASSIFICATIONREFERENCE($,'C2.9','Outer walls',#11,$,$);
#14=IFCCLASSIFICATIONREFERENCE($,'E','Doors',#10,$,$);
#20=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc02',$,$,$,(#1,#2),#12);
#21=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc03',$,$,$,(#2,#3),#13);
#22=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc04',$,$,$,(#4),#14);
`;
async function parse(data = FIXTURE) {
  const source = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
}
const legacy = (store: Awaited<ReturnType<typeof parse>>, expanded: { has(id: string): boolean } = ALL, view?: MutablePropertyView, geometry = [1, 2, 3, 4]) =>
  buildClassificationTree(new Map(), store, expanded, new Set(geometry), new Set(['legacy']), LABELS, view && (() => view));

beforeEach(() => federationRegistry.clear());
afterEach(() => {
  federationRegistry.clear();
  useViewerStore.setState({ models: new Map() });
});

describe('classification rows in the Groups tab (#14504)', () => {
  it('lists classification, nested references in natural order, and elements', async () => {
    const tree = legacy(await parse());
    assert.deepEqual(tree.map(n => [n.depth, n.name, n.secondaryName, n.elementCount]), [
      [0, 'eBKP-H', 'CRB · 2012', 4],
      [1, 'C', 'Construction', 3],
      [2, 'C2.9', 'Outer walls', 2], [3, 'Wall 2', undefined, undefined], [3, 'Wall 3', undefined, undefined],
      [2, 'C2.10', 'Inner walls', 2], [3, 'Wall 1', undefined, undefined], [3, 'Wall 2', undefined, undefined],
      [1, 'E', 'Doors', 1], [2, 'Door 4', undefined, undefined],
    ]);
    assert.equal(new Set(tree.map(n => n.id)).size, tree.length, 'row ids are unique');
    assert.ok(tree.filter(n => n.type === 'group').every(isClassificationRow));
  });

  it('isolates exactly the counted elements, a shared one once, also when collapsed', async () => {
    const store = await parse();
    const tree = legacy(store);
    for (const row of tree.filter(isClassificationRow)) {
      assert.equal(row.globalIds.length, row.elementCount, row.name);
      assert.equal(new Set(row.globalIds).size, row.globalIds.length, row.name);
    }
    assert.deepEqual([...tree.find(n => n.name === 'C')!.globalIds].sort(), [1, 2, 3]);
    assert.deepEqual(tree.find(n => n.name === 'E')!.globalIds, [4], 'direct assignment to the door');
    const collapsed = legacy(store, new Set<string>());
    assert.deepEqual(collapsed.map(n => [n.name, n.globalIds]), [['eBKP-H', tree[0].globalIds]]);
  });

  it('counts an element without geometry but does not isolate it', async () => {
    const row = legacy(await parse(), ALL, undefined, [1]).find(n => n.name === 'C2.10')!;
    assert.deepEqual([row.elementCount, row.globalIds, row.memberGlobalIds], [2, [1], [1, 2]]);
  });

  it('says in the row that one name stands for several editions', async () => {
    const [row, ...rest] = legacy(await parse(`${FIXTURE}
#15=IFCCLASSIFICATION('CRB','2020',$,'eBKP-H',$,$,$);
#16=IFCCLASSIFICATION($,$,$,'eBKP-H',$,$,$);
#23=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc05',$,$,$,(#1),#15);
#24=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc06',$,$,$,(#1),#16);`), new Set<string>());
    assert.equal(rest.length, 0);
    assert.equal(row.name, 'eBKP-H (3 editions)');
    assert.deepEqual(row.secondaryName?.split('; ').sort(), ['CRB · 2012', 'CRB · 2020', 'not specified']);
  });

  it('labels references without code, name or classification', async () => {
    const tree = legacy(await parse(`${FIXTURE}
#15=IFCCLASSIFICATIONREFERENCE($,$,$,#10,$,$);
#16=IFCCLASSIFICATIONREFERENCE($,'X',$,$,$,$);
#17=IFCCLASSIFICATIONREFERENCE($,'Y',$,#999,$,$);
#23=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc05',$,$,$,(#1),#15);
#24=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc06',$,$,$,(#1),#16);
#25=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc07',$,$,$,(#1),#17);`));
    assert.deepEqual(tree.filter(n => n.depth === 0).map(n => n.name), ['eBKP-H', 'No source', 'Unavailable']);
    assert.ok(tree.some(n => n.depth === 1 && n.name === 'eBKP-H (no code)'));
  });

  it('follows this session\'s deletions and renames', async () => {
    const store = await parse();
    const view = new MutablePropertyView(null, 'legacy');
    view.deleteEntity(1);
    view.setAttribute(14, 'Name', 'All doors');
    const tree = legacy(store, ALL, view);
    assert.deepEqual(tree.find(n => n.name === 'C2.10')?.globalIds, [2]);
    assert.equal(tree.find(n => n.name === 'E')?.secondaryName, 'All doors');
  });

  for (const count of [1, 2]) {
    it(`keeps global ids correct with ${count} registered model(s)`, async () => {
      const models = new Map<string, FederatedModel>();
      const geometry = new Set<number>();
      for (let i = 1; i <= count; i++) {
        const idOffset = useViewerStore.getState().registerModelOffset(`classified-${i}`, 100);
        const model = { ...fixtureModel(`classified-${i}`, { idOffset }), maxExpressId: 100, ifcDataStore: await parse() };
        models.set(model.id, model);
        for (const id of [1, 2, 3, 4]) geometry.add(toGlobalIdFromModels(models, model.id, id));
      }
      useViewerStore.setState({ ...fixtureModels(...models.values()) });
      const tree = buildClassificationTree(models, null, ALL, geometry, new Set(models.keys()), LABELS);
      const doors = tree.filter(n => n.name === 'E');
      assert.equal(doors.length, 1);
      assert.deepEqual(doors[0].globalIds, [...models.keys()].map(id => toGlobalIdFromModels(models, id, 4)));
      assert.equal(tree[0].elementCount, 4 * count);
      assert.equal(tree[0].secondaryName, 'CRB · 2012');
      assert.equal(new Set(tree.map(n => n.id)).size, tree.length);
    });
  }
});

it('#15849 excludes inherited codes, non-elements and broken chains from confirmed assignments', async () => {
  const data = FIXTURE.replace('(#4),#14', '(#5),#14');
  const store = await parse(`${data}
#15=IFCCLASSIFICATIONREFERENCE($,'X',$,#999,$,$);
#16=IFCWALL('0aaaaaaaaaaaaaaaaaaa16',$,'Unknown',$,$,$,$,$,$);
#17=IFCGROUP('0aaaaaaaaaaaaaaaaaaa17',$,'Group',$,$);
#23=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc05',$,$,$,(#16),#15);
#24=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc06',$,$,$,(#17),#12);`);
  const view = new MutablePropertyView(null, 'legacy');
  const tree = legacy(store, ALL, view);
  assert.ok(!tree.some(row => row.name === 'E'));
  assert.deepEqual(tree.find(row => row.name === 'Unclassified')?.memberGlobalIds, [4]);
  assert.deepEqual(tree.find(row => row.name === 'Unavailable')?.memberGlobalIds, [16]);
  assert.deepEqual(new Set(tree[0].memberGlobalIds), new Set([1, 2, 3, 4]));
  view.deleteEntity(4);
  assert.ok(!legacy(store, ALL, view).some(row => row.name === 'Unclassified'));
});

it('#15849 a system assignment or an uncoded reference supplies no code', async () => {
  const store = await parse(`${FIXTURE.replace('(#4),#14', '(#4),#10')}
#15=IFCCLASSIFICATIONREFERENCE($,$,'Label only',#10,$,$);
#16=IFCWALL('0aaaaaaaaaaaaaaaaaaa16',$,'Other',$,$,$,$,$,$);
#23=IFCRELASSOCIATESCLASSIFICATION('0ccccccccccccccccccc05',$,$,$,(#16),#15);`);
  const tree = legacy(store);
  const missing = tree.find(row => row.name === 'Unclassified')!;
  assert.deepEqual(new Set(missing.memberGlobalIds), new Set([4, 16]));
  assert.deepEqual(missing.globalIds, [4], 'an undrawn member has no geometry to isolate');
  assert.equal(tree[0].elementCount, 5);
});

it('#15849 a declared system without associations still accounts for all occurrences', async () => {
  const store = await parse(`${FIXTURE}
#15=IFCCLASSIFICATION('CSI','1998',$,'Uniformat',$,$,$);`);
  const tree = legacy(store);
  const index = tree.findIndex(row => row.name === 'Uniformat');
  assert.ok(index >= 0);
  assert.equal(tree[index].secondaryName, 'CSI · 1998');
  assert.equal(tree[index + 1].name, 'Unclassified');
  assert.deepEqual(new Set(tree[index + 1].memberGlobalIds), new Set([1, 2, 3, 4]));
});
