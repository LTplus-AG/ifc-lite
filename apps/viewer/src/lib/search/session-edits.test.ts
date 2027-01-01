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
