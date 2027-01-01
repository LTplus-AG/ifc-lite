/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PickOptions, PickResult, Renderer } from '@ifc-lite/renderer';
import { fixtureModel } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { pickSolidFirst } from './solidFirstPick.js';

const DOOR = 10, TEXT = 20, LINE = 21, SITE = 30, BODY = 40;
const TYPES: Record<number, string> = { [DOOR]: 'IfcDoor', [TEXT]: 'IfcAnnotation', [LINE]: 'IfcAnnotation', [SITE]: 'IfcSite', [BODY]: 'IfcAnnotation' };

/** What lies under the pointer, front to back; BODY is an annotation with a mesh of its own. */
function rendererOver(...stack: number[]) {
  const calls: PickOptions[] = [];
  const renderer = {
    pick: async (_x: number, _y: number, options: PickOptions): Promise<PickResult | null> => {
      calls.push(options);
      const hit = stack.find((id) => !options.hiddenIds?.has(id));
      return hit === undefined ? null : { expressId: hit };
    },
    getScene: () => ({ hasMeshData: (id: number) => id === BODY || id === DOOR || id === SITE, isInstancedEntity: () => false }),
  } as unknown as Renderer;
  return { renderer, calls };
}
function seed() {
  const model = fixtureModel('m');
  const store = { entities: { getTypeName: (id: number) => TYPES[id] ?? '' }, entityIndex: { byType: new Map([['IFCANNOTATION', [TEXT, LINE, BODY]]]), byId: new Map() } };
  useViewerStore.setState({ models: new Map([['m', { ...model, maxExpressId: 50, ifcDataStore: store as unknown as NonNullable<typeof model.ifcDataStore> }]]), activeModelId: 'm' });
}
afterEach(() => useViewerStore.setState({ models: new Map(), activeModelId: null }));
const never = () => false;

test('a part is picked before every annotation drawn over it, and what is hidden stays hidden', async () => {
  seed();
  const hiddenIds = new Set([99]);
  const { renderer, calls } = rendererOver(TEXT, LINE, DOOR);
  assert.equal((await pickSolidFirst(renderer, 1, 1, { hiddenIds }, never))?.expressId, DOOR);
  assert.ok(calls[1].hiddenIds?.has(99));
  assert.deepEqual([...hiddenIds], [99], 'the caller\'s own set is not changed');
});

test('an annotation over nothing, over open ground or asked for again is picked', async () => {
  seed();
  assert.equal((await pickSolidFirst(rendererOver(TEXT).renderer, 1, 1, {}, never))?.expressId, TEXT);
  assert.equal((await pickSolidFirst(rendererOver(TEXT, SITE).renderer, 1, 1, {}, never))?.expressId, TEXT);
  const asked: number[][] = [];
  const again = await pickSolidFirst(rendererOver(TEXT, DOOR).renderer, 1, 1, {}, (solid, text) => { asked.push([solid, text]); return true; });
  assert.equal(again?.expressId, TEXT);
  assert.deepEqual(asked, [[DOOR, TEXT]]);
});

test('a part in front, and an annotation with a body, cost one pick and are kept', async () => {
  seed();
  for (const front of [DOOR, BODY]) {
    const { renderer, calls } = rendererOver(front, TEXT, DOOR);
    assert.equal((await pickSolidFirst(renderer, 1, 1, {}, never))?.expressId, front);
    assert.equal(calls.length, 1);
  }
});
