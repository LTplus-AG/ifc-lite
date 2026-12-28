/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { saveWorkspacePlacements, restoreWorkspacePlacements, placementFrameKey } from './persistence';
import { parsePlacementManifest, resolvePlacementManifest } from './manifest';
import { emptyPlacementState, importPlacements, beginPlacement, previewPlacement, resetPlacements } from './state';

const BOX = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
function state(id: string, fingerprint = 'source-a') {
  return { ...useViewerStore.getState(), ...fixtureModels({ ...fixtureModel(id), sourceContentHash: fingerprint }), modelPlacement: emptyPlacementState() };
}

describe('workspace placement persistence (#4226)', () => {
  it('restores by source contents after runtime ids change, preserving fine corrections', () => {
    const disk = storage(), original = state('old');
    original.modelPlacement = importPlacements(original.modelPlacement, new Map([['old', { translation: [10_000_000.001, 2, 3], locked: false }]]));
    saveWorkspacePlacements(disk, original);
    assert.deepEqual(restoreWorkspacePlacements(disk, state('new')).get('new')?.translation, [10_000_000.001, 2, 3]);
    assert.equal(restoreWorkspacePlacements(disk, state('new', 'different-contents')).size, 0);
  });

  it('saves committed positions during a preview and persists reset instead of resurrecting a prior move', () => {
    const disk = storage(), original = state('a');
    original.modelPlacement = importPlacements(original.modelPlacement, new Map([['a', { translation: [2, 0, 0], locked: false }]]));
    original.modelPlacement = previewPlacement(beginPlacement(original.modelPlacement, ['a'], new Set(['a'])), [100, 0, 0]);
    saveWorkspacePlacements(disk, original);
    assert.deepEqual(restoreWorkspacePlacements(disk, state('b')).get('b')?.translation, [2, 0, 0]);
    original.modelPlacement = resetPlacements(original.modelPlacement, ['a']);
    saveWorkspacePlacements(disk, original);
    assert.deepEqual(restoreWorkspacePlacements(disk, state('b')).get('b')?.translation, [0, 0, 0]);
  });

  it('refuses a new source without evicting a saved position at 1000 sources (#15032)', () => {
    const disk = storage(), old = state('old');
    old.models = new Map(Array.from({ length: 1000 }, (_, index) => {
      const id = `old-${index}`;
      return [id, { ...fixtureModel(id), sourceContentHash: id }];
    }));
    old.modelPlacement = importPlacements(old.modelPlacement, new Map([...old.models.keys()].map((id) => [id, { translation: [1, 0, 0], locked: false }])));
    saveWorkspacePlacements(disk, old);
    const current = state('current', 'new-source');
    current.modelPlacement = importPlacements(current.modelPlacement, new Map([['current', { translation: [42.001, 0, 0], locked: false }]]));
    const key = 'ifc-lite:placements:v1:' + placementFrameKey(old);
    const original = disk.getItem(key);
    assert.throws(() => saveWorkspacePlacements(disk, current), /1000/);
    assert.ok(disk.getItem(key) === original);
    assert.equal(restoreWorkspacePlacements(disk, state('reloaded', 'new-source')).size, 0);
    assert.equal(restoreWorkspacePlacements(disk, state('last', 'old-999')).size, 1);
    assert.equal(restoreWorkspacePlacements(disk, state('old-again', 'old-0')).size, 1);
  });

  it('does not auto-bind duplicate sources or overwrite an explicit move made during loading', () => {
    const disk = storage(), original = state('a');
    original.modelPlacement = importPlacements(original.modelPlacement, new Map([['a', { translation: [3, 0, 0], locked: false }]]));
    saveWorkspacePlacements(disk, original);
    const duplicate = state('b');
    duplicate.models.set('c', { ...fixtureModel('c'), sourceContentHash: 'source-a' });
    assert.equal(restoreWorkspacePlacements(disk, duplicate).size, 0);
    const edited = state('b');
    edited.modelPlacement = importPlacements(edited.modelPlacement, new Map([['b', { translation: [4, 0, 0], locked: false }]]));
    assert.equal(restoreWorkspacePlacements(disk, edited).size, 0);
  });

  it('keeps a loaded model that has no place in this session when the frame has 1000 sources (#14889)', () => {
    const disk = storage(), old = state('old');
    old.models = new Map(Array.from({ length: 1000 }, (_, index) => [`old-${index}`, { ...fixtureModel(`old-${index}`), sourceContentHash: `old-${index}` }]));
    old.modelPlacement = importPlacements(old.modelPlacement, new Map([...old.models.keys()].map((id) => [id, { translation: [1, 0, 0], locked: false }])));
    saveWorkspacePlacements(disk, old);
    const current = state('current', 'new-source');
    current.models.set('last', { ...fixtureModel('last'), sourceContentHash: 'old-999' });
    current.modelPlacement = importPlacements(current.modelPlacement, new Map([['current', { translation: [42, 0, 0], locked: false }]]));
    assert.throws(() => saveWorkspacePlacements(disk, current), /1000/);
    assert.deepEqual(restoreWorkspacePlacements(disk, state('again', 'old-999')).get('again')?.translation, [1, 0, 0]);
  });

  it('leaves out a saved place that cannot be drawn and restores the others; a file with one is refused (#14889)', () => {
    const disk = storage(), two = state('a');
    const at = (id: string, x: number) => ({ ...fixtureModel(id), sourceContentHash: `source-${id}`,
      geometryResult: { ...(fixtureModel(id).geometryResult ?? { meshes: [], totalTriangles: 0, totalVertices: 0 }), coordinateInfo: { originShift: { x, y: 0, z: 0 }, originalBounds: BOX, shiftedBounds: BOX, hasLargeCoordinates: false } } });
    two.models = new Map([['a', at('a', 0)], ['b', at('b', 0)]]);
    const place = (x: number) => ({ translation: [x, 0, 0] as const, rotation: { angle: 1, pivot: [x, 0, 0] as const }, locked: false });
    two.modelPlacement = importPlacements(two.modelPlacement, new Map([['a', place(1)], ['b', place(2)]]));
    saveWorkspacePlacements(disk, two);
    const key = 'ifc-lite:placements:v1:' + placementFrameKey(two), manifest = parsePlacementManifest(disk.getItem(key) ?? '');
    manifest.models[0].pivotOffset = [1e200, 0, 0];
    disk.setItem(key, JSON.stringify(manifest));
    const opened = { ...two, modelPlacement: emptyPlacementState() };
    assert.deepEqual([...restoreWorkspacePlacements(disk, opened)], [['b', place(2)]]);
    assert.throws(() => resolvePlacementManifest(manifest, opened.models, manifest.frameKey), /renderable/);
  });

  it('keeps what is saved for a model that has no place in this session, also when it is one of two copies that cannot be told apart (#14889)', () => {
    const disk = storage(), original = state('a');
    original.modelPlacement = importPlacements(original.modelPlacement, new Map([['a', { translation: [3, 0, 0], locked: false }]]));
    saveWorkspacePlacements(disk, original);
    const read = () => restoreWorkspacePlacements(disk, state('b')).get('b')?.translation;
    saveWorkspacePlacements(disk, state('b'));
    assert.deepEqual(read(), [3, 0, 0], 'it may not have been read yet');
    const copies = state('b');
    copies.models.set('c', { ...fixtureModel('c'), sourceContentHash: 'source-a' });
    saveWorkspacePlacements(disk, copies);
    assert.deepEqual(read(), [3, 0, 0]);
    copies.modelPlacement = importPlacements(copies.modelPlacement, new Map([['c', { translation: [4, 0, 0], locked: false }]]));
    saveWorkspacePlacements(disk, copies);
    assert.deepEqual(read(), [3, 0, 0], 'nor does the move of a copy replace it');
  });

  it('keeps the places of both when a model is refreshed from a changed file under the same id, however often it saves (#14889)', () => {
    const disk = storage(), at = (x: number) => ({ translation: [x, 0, 0] as const, locked: false });
    const save = (fingerprint: string, x: number) => {
      const session = state('house', fingerprint);
      session.modelPlacement = importPlacements(session.modelPlacement, new Map([['house', at(x)]]));
      saveWorkspacePlacements(disk, session);
      return session;
    };
    save('source-a', 3);
    save('source-b', 4);
    const session = save('source-b', 5);
    const read = (fingerprint: string) => restoreWorkspacePlacements(disk, state('again', fingerprint)).get('again')?.translation;
    assert.deepEqual([read('source-a'), read('source-b')], [[3, 0, 0], [5, 0, 0]]);
    // Earlier viewers refuse a record in which two models have the same id.
    const { models } = parsePlacementManifest(disk.getItem('ifc-lite:placements:v1:' + placementFrameKey(session)) ?? '');
    assert.equal(models.find((one) => one.sourceContentHash === 'source-b')?.instanceId, 'house');
  });

  it('reads a record in which an earlier viewer saved two models under the same id, and can save beside it (#14889)', () => {
    const disk = storage(), session = state('far', 'source-far'), frameKey = placementFrameKey(session);
    const entry = (sourceContentHash: string, x: number) => ({ instanceId: 'house', sourceContentHash, translation: [x, 0, 0], locked: false });
    const text = JSON.stringify({ version: 1, units: 'm', axes: 'engineering-z-up', frameKey, models: [entry('source-a', 3), entry('source-b', 4)] });
    disk.setItem('ifc-lite:placements:v1:' + frameKey, text);
    const read = (fingerprint: string) => restoreWorkspacePlacements(disk, state('again', fingerprint)).get('again')?.translation;
    assert.deepEqual([read('source-a'), read('source-b')], [[3, 0, 0], [4, 0, 0]]);
    session.modelPlacement = importPlacements(session.modelPlacement, new Map([['far', { translation: [5, 0, 0], locked: false }]]));
    saveWorkspacePlacements(disk, session);
    assert.deepEqual([read('source-a'), read('source-b'), read('source-far')], [[3, 0, 0], [4, 0, 0], [5, 0, 0]]);
    assert.throws(() => parsePlacementManifest(text), /duplicate/, 'a file is still refused: its ids say which model is meant');
  });
});

it('keeps malformed JSON until the user explicitly discards it (#4226, #15032)', () => {
  const disk = storage(), original = state('a');
  disk.setItem('ifc-lite:placements:v1:' + placementFrameKey(original), '{broken');
  original.modelPlacement = importPlacements(original.modelPlacement, new Map([['a', { translation: [12, 3, 4], locked: false }]]));
  assert.throws(() => saveWorkspacePlacements(disk, original), /unreadable/i);
  assert.equal(disk.getItem('ifc-lite:placements:v1:' + placementFrameKey(original)), '{broken');
});

it('#15032 refuses a batch of 1001 moves without reporting any of them saved', () => {
  const disk = storage(), batch = state('batch');
  batch.models = new Map(Array.from({ length: 1001 }, (_, i) => {
    const id = String(i);
    return [id, { ...fixtureModel(id), sourceContentHash: id }];
  }));
  batch.modelPlacement = importPlacements(batch.modelPlacement, new Map(
    [...batch.models.keys()].map(id => [id, { translation: [1, 0, 0], locked: false }]),
  ));
  assert.throws(() => saveWorkspacePlacements(disk, batch), /1000/);
  assert.equal(disk.getItem('ifc-lite:placements:v1:' + placementFrameKey(batch)), null);
});
