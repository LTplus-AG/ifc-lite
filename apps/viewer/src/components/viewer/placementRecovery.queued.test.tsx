/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import '@/test/placement-locks.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { Toaster } from '@/components/ui/toast';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { displayedTranslation, emptyPlacementState } from '@/lib/model-placement/state';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { useModelPlacementPersistence } from './useModelPlacementPersistence';

const state = useViewerStore.getState;
const lock = 'ifc-lite:placements';
const key = () => 'ifc-lite:placements:v1:' + placementFrameKey(state());
function Harness() {
  useModelPlacementPersistence();
  return <Toaster />;
}
function open() {
  const models = ['first', 'second'].map(id => ({ ...fixtureModel(id), sourceContentHash: id }));
  useViewerStore.setState({ ...fixtureModels(...models), modelPlacement: emptyPlacementState() });
}
function move(id: string) {
  state().openReposition([id]);
  state().previewModelTranslation([3, 0, 0]);
  state().applyModelTranslation();
}
function reload() {
  cleanup();
  open();
  render(<Harness />);
  return ['first', 'second'].map(id => displayedTranslation(state().modelPlacement, id)[0]);
}
beforeEach(() => { localStorage.clear(); open(); });
afterEach(() => { cleanup(); localStorage.clear(); for (const item of getToasts()) dismiss(item.id); });

it('#15032 closing a source cannot bypass Discard for its unrenderable rebased pivot', async () => {
  const original = JSON.stringify({
    version: 1, units: 'm', axes: 'engineering-z-up', frameKey: placementFrameKey(state()),
    models: [{ instanceId: 'first', sourceContentHash: 'first', translation: [0, 0, 0], locked: false,
      rotation: { angle: 1, pivot: [2e38, 0, 0] }, pivotOffset: [2e38, 0, 0] }],
  });
  const storageKey = key();
  localStorage.setItem(storageKey, original);
  const ui = render(<Harness />);
  assert.match(ui.textContent ?? '', /Discard/);
  await act(async () => {
    await navigator.locks.request(lock, async () => {
      move('first');
      state().removeModel('first');
      await Promise.resolve();
    });
  });
  assert.equal(localStorage.getItem(storageKey), original);
  assert.match(ui.textContent ?? '', /Discard/);
});

it('#15032 a later queued move cannot overwrite another tab’s newer position for a closed source', async () => {
  render(<Harness />);
  const storageKey = key();
  let other: Promise<void> | undefined;
  await act(async () => {
    await navigator.locks.request(lock, async () => {
      move('first');
      other = navigator.locks.request(lock, () => {
        const record = JSON.parse(localStorage.getItem(storageKey)!);
        assert.deepEqual(record.models[0].translation, [3, 0, 0]);
        record.models[0].translation = [9, 0, 0];
        localStorage.setItem(storageKey, JSON.stringify(record));
      });
      move('second');
      state().removeModel('first');
      assert.equal(localStorage.getItem(storageKey), null);
      await Promise.resolve();
    });
    await other;
  });
  assert.deepEqual(reload(), [9, 3]);
});

it('#15032 a failed write leaves the queued move eligible for the next save', async t => {
  const write = localStorage.setItem.bind(localStorage);
  let attempts = 0;
  t.mock.method(localStorage, 'setItem', (name: string, text: string) => {
    if (++attempts === 1) throw new DOMException('full', 'QuotaExceededError');
    write(name, text);
  });
  render(<Harness />);
  await act(async () => {
    await navigator.locks.request(lock, async () => {
      move('first');
      move('second');
      state().removeModel('first');
      await Promise.resolve();
    });
  });
  assert.equal(attempts, 2);
  assert.deepEqual(reload(), [3, 3]);
});
