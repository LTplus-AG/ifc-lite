/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import { compose, initialBrief } from './brief.js';
import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';
import {
  afterRemoval, branchIds, PAGE_SIZE, readRender, removeRenders, renderPage, saveRender,
  sessionPage, setFavorite, type RenderRecord,
} from './library.js';

function render(id: string, parentId?: string, createdAt = 1): RenderRecord {
  return {
    id, parentId, createdAt, model: 'flash', resolution: '1K', favorite: false, prompt: 'Keep the roofline.',
    image: new Blob([id]),
    shot: {
      id: 'source', image: new Blob(['source']), width: 100, height: 100,
      materials: [], light: 'daylight', trace: false,
      camera: {
        key: 'view', p: { x: 1, y: 1, z: 1 }, t: { x: 0, y: 0, z: 0 }, u: { x: 0, y: 1, z: 0 },
        fovDeg: 55, orthographic: false, orthoSize: 1, aspect: 1, shiftX: 0, shiftY: 0,
      },
      models: ['a'], revision: '1',
    },
  };
}

beforeEach(async () => { await removeRenders([], '', 'all'); });

it('keeps the immutable source across refinements and releases it after the last version', async () => {
  const first = render('A');
  const child = render('B', 'A');
  child.shot.image = new Blob(['changed']);
  await saveRender(first);
  await saveRender(child);
  await removeRenders([], 'A', 'version');
  const saved = await readRender('B');
  assert.equal(await saved?.shot.image.text(), 'source');
  assert.equal(await saved?.image.text(), 'B');
  assert.equal(saved?.parentId, undefined);
  await removeRenders([], 'B', 'version');
  await saveRender(child);
  assert.equal(await (await readRender('B'))?.shot.image.text(), 'changed');
});

it('removes a branch across unsaved and saved versions, preserving its siblings', async () => {
  const session = [render('C', 'B')];
  for (const row of [render('A'), render('B', 'A'), render('D', 'C'), render('E', 'A')]) await saveRender(row);
  assert.deepEqual(new Set((await removeRenders(session, 'B', 'branch')).ids), new Set(['B', 'C', 'D']));
  assert.deepEqual((await renderPage([], 0, false)).items.map(row => row.id), ['A', 'E']);
  assert.equal(await readRender('D'), undefined);
  assert.equal(await (await readRender('E'))?.shot.image.text(), 'source');
});

it('reparents a session-only child when its saved parent was opened from history (#13352)', async () => {
  for (const row of [render('A'), render('B', 'A'), render('D', 'C')]) await saveRender(row);
  const session = [render('C', 'B'), render('unrelated')];
  const next = afterRemoval(session, await removeRenders(session, 'B', 'version'));
  assert.equal(next[0].parentId, 'A');
  assert.equal(session[0].parentId, 'B', 'React state is immutable');
  const branch = await removeRenders(next, 'A', 'branch');
  assert.deepEqual(afterRemoval(next, branch).map(row => row.id), ['unrelated']);
  assert.equal(await readRender('D'), undefined);
});

it('clearing saved images preserves the nearest unsaved ancestor in each branch (#13352)', async () => {
  const saved = [render('B', 'A'), render('D', 'B'), render('F', 'C'), render('Y', 'X')];
  for (const row of saved) await saveRender(row);
  // B is also in the tab, while D, F and Y exist only in IndexedDB.
  const session = [render('A'), saved[0], render('C', 'B'), render('E', 'D'), render('G', 'F'), render('X'), render('Z', 'Y')];
  const remaining = afterRemoval(session, await removeRenders(session, '', 'all'));
  assert.deepEqual(remaining.map(row => [row.id, row.parentId]), [
    ['A', undefined], ['C', 'A'], ['E', 'A'], ['G', 'C'], ['X', undefined], ['Z', 'X'],
  ]);
  assert.equal((await renderPage([], 0, false)).items.length, 0);
  const branch = await removeRenders(remaining, 'A', 'branch');
  assert.deepEqual(afterRemoval(remaining, branch).map(row => row.id), ['X', 'Z']);
});

it('clearing a saved cycle or a missing ancestor never invents a session parent (#13352)', async () => {
  for (const row of [render('A', 'B'), render('B', 'A'), render('D', 'absent')]) await saveRender(row);
  const session = [render('C', 'B'), render('E', 'D')];
  const remaining = afterRemoval(session, await removeRenders(session, '', 'all'));
  assert.deepEqual(remaining.map(row => row.parentId), [undefined, undefined]);
});

it('deleting a cyclic version leaves the same valid parents in the tab and in storage (#13352)', async () => {
  for (const parentId of ['A', 'B']) {
    const session = [render('A', parentId), render('B', 'A')];
    for (const row of session) await saveRender(row);
    const remaining = afterRemoval(session, await removeRenders(session, 'A', 'version'));
    assert.deepEqual(remaining.map(row => [row.id, row.parentId]), [['B', undefined]]);
    const saved = await readRender('B');
    assert.ok(saved);
    assert.equal(saved.parentId, remaining[0].parentId);
  }
});

it('retains branch reachability across a deleted intermediate version and bounds cycles', async () => {
  for (const row of [render('A'), render('B', 'A'), render('C', 'B')]) await saveRender(row);
  await removeRenders([], 'B', 'version');
  assert.deepEqual((await removeRenders([], 'A', 'branch')).ids, ['A', 'C']);
  assert.deepEqual(branchIds([render('A', 'B'), render('B', 'A')], 'A'), new Set(['A', 'B']));
});

it('pages newest first without reading saved full images or duplicating session results', async t => {
  const session = [render('local', '0', 100), render('0')];
  for (let i = 0; i < PAGE_SIZE; i++) await saveRender(render(String(i), undefined, i));
  const get = IDBObjectStore.prototype.get;
  t.mock.method(IDBObjectStore.prototype, 'get', function(this: IDBObjectStore, key: IDBValidKey) {
    assert.equal(this.name, 'thumbnails');
    return get.call(this, key);
  });
  const first = await renderPage(session, 0, false);
  assert.equal(first.pages, 2);
  assert.equal(first.items[0].id, 'local');
  assert.equal(first.items.length, PAGE_SIZE);
  assert.equal(first.items[0].parentPage, 1);
  assert.deepEqual((await renderPage(session, 1, false)).items.map(row => row.id), ['0']);
});

it('reflects favorites after reopening and clears saved copies without losing unsaved results', async () => {
  const session = [render('A'), render('unsaved')];
  await saveRender(session[0]);
  await setFavorite('A', true);
  assert.equal((await readRender('A'))?.favorite, true);
  assert.deepEqual((await renderPage(session, 0, true)).items.map(row => row.id), ['A']);
  assert.deepEqual((await removeRenders(session, '', 'all')).ids, ['A']);
  assert.equal(await readRender('A'), undefined);
});

it('rolls back a failed write and keeps the original session download usable', async t => {
  const result = render('unsaved');
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    if (this.name === 'outputs') throw new DOMException('Quota exhausted', 'QuotaExceededError');
    return put.call(this, value, key);
  });
  await assert.rejects(saveRender(result), { name: 'QuotaExceededError' });
  assert.equal((await renderPage([], 0, false)).items.length, 0);
  assert.equal(await sessionPage([result], 0, false).items[0].thumbnail?.text(), 'unsaved');
});

it('keeps the reviewed source first and camera, raw identity and unrelated material hints local', () => {
  const { shot } = render('first');
  shot.revision = 'secret-revision';
  shot.materials = ['concrete', 'timber'];
  const part = (blob: Blob) => ({ blob, width: 100, height: 100, aspectRatio: '1:1' });
  const frame = part(shot.image);
  const guide = part(new Blob(['selection']));
  const reference = part(new Blob(['reference']));
  const parent = part(new Blob(['parent']));
  const result = compose({ shot, frame, guide }, {
    ...initialBrief(), reference, light: 'sunset', site: 'promenade', useMaterials: false,
  }, parent);
  assert.deepEqual(result.images, [frame, guide, reference, parent]);
  assert.match(result.prompt, /Image 2 marks/);
  assert.match(result.prompt, /Image 3 suggests colour/);
  assert.match(result.prompt, /Image 4 is the previous/);
  assert.match(result.prompt, /dry waterfront/);
  assert.doesNotMatch(JSON.stringify(result), /secret-revision|concrete|timber|daylight/);
  const current = compose({ shot, frame }, initialBrief());
  assert.match(current.prompt, /concrete, timber/);
  assert.match(current.prompt, /daylight/);
});
