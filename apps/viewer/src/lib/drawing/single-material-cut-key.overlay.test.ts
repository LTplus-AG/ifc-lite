/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DrawingPolygon } from '@ifc-lite/drawing-2d';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { effectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
import { toGlobalIdFromModels } from '@/store/globalId';
import { fixtureModel } from '@/test/store-fixture.js';
import { singleMaterialCutKey } from './single-material-cut-key.js';

function cut(entityId: number, modelIndex = 0): DrawingPolygon {
  return {
    entityId, modelIndex, ifcType: 'IfcWall', isCut: true,
    polygon: { outer: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], holes: [] },
  };
}

async function fixture(ids: number[], modelId = '__legacy__') {
  const walls = ids.map(id => `#${id}=IFCWALL('${String(id).padStart(22, '0')}',$,'Wall',$,$,$,$,$,$);`);
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCMATERIAL('Brick',$,$);
#3=IFCMATERIAL('Glass',$,$);
#4=IFCWALLTYPE('0WallType0000000000001',$,'Type',$,$,$,$,$,$,.NOTDEFINED.);
#10=IFCWALL('0Wall00000000000000010',$,'Source',$,$,$,$,$,$);
#11=IFCRELASSOCIATESMATERIAL('0Rel000000000000000011',$,$,$,(#10),#2);
${walls.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, modelId);
  view.setExpressIdWatermark(1000);
  let serial = 0;
  function link(related: number[], target: number, type = 'IFCRELASSOCIATESMATERIAL') {
    view.createEntity(type, [
      String(1000 + ++serial).padStart(22, '0'), null, null, null, related.map(id => '#' + id), '#' + target,
    ]);
  }
  const key = () => singleMaterialCutKey({
    models: new Map(), resolveGlobalIdFromModels: () => null, mutationViews: new Map([[modelId, view]]),
  }, store);
  return { store, view, link, key };
}

test('#15259 edited cut materials respect occurrence precedence, ambiguity and superseded links', async () => {
  const { view, link, key } = await fixture([20, 21, 22, 23]);
  view.setPositionalAttribute(11, 5, '#3');
  link([20, 21, 22], 4, 'IFCRELDEFINESBYTYPE');
  link([4], 2);
  link([21, 21, 22], 3);
  link([22], 2);
  const resolve = key();
  assert.equal(resolve(cut(10)), 'wall|0|3', 'replace the source relationship');
  assert.equal(resolve(cut(20)), 'wall|0|2', 'inherit from the type');
  assert.equal(resolve(cut(21)), 'wall|0|3', 'the occurrence wins');
  assert.equal(resolve(cut(22)), null, 'distinct occurrence materials cannot join');
  assert.equal(resolve(cut(23)), null, 'an unrelated wall has no join key');
  view.deleteEntity(3);
  const updated = key();
  assert.equal(updated(cut(21)), 'wall|0|2', 'a new cut skips the deleted target');
});

test('#15259 identical local IDs in different models retain separate edited materials', async () => {
  const left = await fixture([20], 'left');
  const right = await fixture([20], 'right');
  left.link([20], 2);
  right.link([20], 3);
  const model = { ...fixtureModel('left'), ifcDataStore: left.store };
  const single = singleMaterialCutKey({
    models: new Map([['left', model]]), mutationViews: new Map([['left', left.view]]),
    resolveGlobalIdFromModels: () => null,
  }, null);
  assert.equal(single(cut(20)), 'wall|0|2');
  const models = new Map([
    ['left', model],
    ['right', { ...fixtureModel('right', { idOffset: 1_000_000 }), ifcDataStore: right.store }],
  ]);
  const globalFor = (id: string, local: number) => toGlobalIdFromModels(models, id, local);
  const resolve = singleMaterialCutKey({
    models, mutationViews: new Map([['left', left.view], ['right', right.view]]),
    resolveGlobalIdFromModels: id => id === globalFor('left', 20) ? { modelId: 'left', expressId: 20 }
      : id === globalFor('right', 20) ? { modelId: 'right', expressId: 20 } : null,
  }, null);
  assert.equal(resolve(cut(globalFor('left', 20))), 'wall|0|2');
  assert.equal(resolve(cut(globalFor('right', 20), 1)), `wall|1|${globalFor('right', 3)}`);
});

test('#15259 one edited relationship per wall does not require a full scan for every cut', async () => {
  const ids = Array.from({ length: 128 }, (_, i) => 100 + i);
  const { store, view, link, key } = await fixture(ids);
  for (const id of ids) link([id], id % 2 ? 2 : 3);
  const { relationships } = effectiveMutationRelationships(store, view);
  assert.equal(relationships.length, ids.length);
  const subjects = new Set<unknown>(ids);

  // Count only singleton membership probes between the fixture's wall IDs.
  // Both the calibration and the cut pass are synchronous.
  function measure<T>(work: () => T) {
    let probes = 0;
    const includes = Array.prototype.includes;
    try {
      Array.prototype.includes = function (this: unknown[], value: unknown, from?: number) {
        if (this.length === 1 && subjects.has(this[0]) && subjects.has(value)) probes++;
        return includes.call(this, value, from);
      };
      const result = work();
      return { result, probes };
    } finally {
      Array.prototype.includes = includes;
    }
  }
  const control = measure(() => ids.map(id => relationships.filter(rel => rel.related.includes(id)).length));
  assert.deepEqual(control.result, ids.map(() => 1));
  assert.equal(control.probes, ids.length ** 2);
  const actual = measure(() => {
    const resolve = key();
    return ids.map(id => resolve(cut(id)));
  });
  assert.deepEqual(actual.result, ids.map(id => id % 2 ? 'wall|0|2' : 'wall|0|3'));
  assert.ok(actual.probes <= ids.length, `${actual.probes} membership probes for ${ids.length} walls`);
});
