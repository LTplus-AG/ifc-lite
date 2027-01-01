/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import type { Tier1IndexRecord } from '@/store/slices/searchSlice';
import type { FederatedModel } from '@/store/types';
import { collectSearchResults } from './collect-results.js';
import { filterCandidates } from './filter-candidates.js';
import { buildTier1Index } from './tier1-index.js';

const guid = (id: number) => String(id).padStart(22, '0');
const FILE = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#10=IFCWALL('${guid(10)}',$,'North wall',$,$,$,$,$,$);
#11=IFCWALL('${guid(11)}',$,'South wall',$,$,$,$,$,$);
#12=IFCSLAB('${guid(12)}',$,'Floor',$,$,$,$,$,$);
ENDSEC;\nEND-ISO-10303-21;\n`;

async function session() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const models = new Map([['m', { id: 'm', ifcDataStore: store } as unknown as FederatedModel]]);
  const ready = new Map([['m', { status: 'ready', index: await buildTier1Index('m', store) } as unknown as Tier1IndexRecord]]);
  const ids = (query: string) => {
    const answers = [new Map<string, Tier1IndexRecord>(), ready].map((indexes) =>
      collectSearchResults(models, indexes, new Map([['m', view]]), query).map((r) => `${r.expressId} ${r.typeName} ${r.name}`));
    assert.deepEqual(answers[0], answers[1], 'the same before and after the index is ready');
    const filtered = filterCandidates([{ id: 'm', store, mutationView: view }], ready, query)?.get('m') ?? [];
    assert.deepEqual([...filtered].sort(), answers[0].map((row) => Number.parseInt(row, 10)).sort(), 'the filter tab agrees');
    return answers[0];
  };
  return { view, ids };
}

test('a renamed part is found by its new name and not by the old one', async () => {
  const { view, ids } = await session();
  assert.deepEqual(ids('north'), ['10 IfcWall North wall']);
  view.setAttribute(10, 'Name', 'Gable end', 'North wall');
  assert.deepEqual(ids('gable'), ['10 IfcWall Gable end']);
  assert.deepEqual(ids('north'), []);
  assert.deepEqual(ids('wall').sort(), ['10 IfcWall Gable end', '11 IfcWall South wall'], 'still a wall');
  view.removeAttributeMutation(10, 'Name');
  assert.deepEqual(ids('north'), ['10 IfcWall North wall'], 'undone');
});

test('a part changed in class, created or deleted in this session is found as what it is now', async () => {
  const { view, ids } = await session();
  view.setEntityType(12, 'IfcRoof');
  assert.deepEqual(ids('roof'), ['12 IfcRoof Floor']);
  assert.deepEqual(ids('slab'), []);
  view.setExpressIdWatermark?.(100);
  const made = view.createEntity('IFCDOOR', [guid(50), null, 'Cellar entry', null, null, null, null, null, null, null, null, null, null]);
  assert.deepEqual(ids('cellar'), [`${made.expressId} IfcDoor Cellar entry`]);
  view.deleteEntity(11);
  assert.deepEqual(ids('south'), []);
});

test('edited parts do not use up the list, in any tier and next to another model', async () => {
  const rows = Array.from({ length: 51 }, (_, i) => `#${i + 10}=IFCWALL('${guid(i + 10)}',$,'Panel ${i}',$,$,$,$,$,$);`).join('\n');
  const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(FILE.replace(/#10=.*\n#11=.*\n#12=.*/, rows)).buffer as ArrayBuffer, { disableWorkerScan: true });
  const [a, b] = [await parse(), await parse()];
  const view = new MutablePropertyView(null, 'a');
  for (let id = 10; id < 35; id++) view.setAttribute(id, 'Name', 'Other');
  for (let id = 35; id < 60; id++) view.deleteEntity(id);
  const models = new Map([['a', { id: 'a', ifcDataStore: a }], ['b', { id: 'b', ifcDataStore: b }]] as unknown as [string, FederatedModel][]);
  const indexA = { status: 'ready', index: await buildTier1Index('a', a) } as unknown as Tier1IndexRecord;
  const indexB = { status: 'ready', index: await buildTier1Index('b', b) } as unknown as Tier1IndexRecord;
  const indexSets: [string, Tier1IndexRecord][][] = [[], [['a', indexA]], [['a', indexA], ['b', indexB]]];
  for (const indexes of indexSets) {
    const found = (only: string[], limit: number) => collectSearchResults(new Map([...models].filter(([id]) => only.includes(id))), new Map(indexes), new Map([['a', view]]), 'panel', limit)
      .map((r) => `${r.modelId}${r.expressId}`);
    assert.deepEqual(found(['a'], 50), ['a60'], 'the one panel left');
    assert.deepEqual(found(['a', 'b'], 3), ['a60', 'b10', 'b11']);
  }
});

test('the edits are read once, not for every letter typed', async () => {
  const { view, ids } = await session();
  view.setAttribute(10, 'Name', 'Gable end', 'North wall');
  ids('gable');
  const read = test.mock.method(view, 'getAttributeMutationsForEntity');
  ids('gab');
  assert.equal(read.mock.callCount(), 0);
  view.setAttribute(11, 'Name', 'Gable two', 'South wall');
  assert.deepEqual(ids('gable'), ['10 IfcWall Gable end', '11 IfcWall Gable two'], 'read again after an edit');
});
