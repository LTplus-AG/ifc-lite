/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { Toaster } from '@/components/ui/toast';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { displayedTranslation, emptyPlacementState } from '@/lib/model-placement/state';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { useModelPlacementPersistence } from './useModelPlacementPersistence';

const state = useViewerStore.getState;
const model = (id: string) => ({ ...fixtureModel(id), sourceContentHash: id });
const entry = (id: string) => ({ instanceId: id, sourceContentHash: id, translation: [25, 0, 0], locked: false });
const record = (version: number, ...models: unknown[]) => JSON.stringify({
  version, units: 'm', axes: 'engineering-z-up', frameKey: placementFrameKey(state()), models,
});
const key = () => 'ifc-lite:placements:v1:' + placementFrameKey(state());
const x = () => displayedTranslation(state().modelPlacement, 'first')[0];
function Harness() {
  useModelPlacementPersistence();
  return <Toaster />;
}
function open() {
  useViewerStore.setState({ ...fixtureModels(model('first'), model('second')), modelPlacement: emptyPlacementState() });
}
function move(id = 'first') {
  act(() => {
    state().openReposition([id]);
    state().previewModelTranslation([3, 0, 0]);
    state().applyModelTranslation();
  });
}
function discard(ui: HTMLElement) {
  const button = [...ui.querySelectorAll('button')].find(b => /Discard/.test(b.textContent ?? ''));
  assert.ok(button, 'offer to discard unreadable positions');
  click(button);
}
beforeEach(() => { localStorage.clear(); open(); });
afterEach(() => { cleanup(); localStorage.clear(); for (const item of getToasts()) dismiss(item.id); });

it('#15032 offers recovery for a newer record, including closed models, then saves across reload', () => {
  const newer = record(2, entry('first'), entry('closed'));
  localStorage.setItem(key(), newer);
  const ui = render(<Harness />);
  assert.equal(x(), 0);
  move();
  move();
  assert.equal(x(), 6);
  assert.equal(localStorage.getItem(key()), newer);
  assert.match(ui.textContent ?? '', /newer/i);
  assert.match(ui.textContent ?? '', /2/);
  discard(ui);
  move();
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 9);
});

it('#15032 reads good positions and discards only the damaged entry on request', () => {
  const damaged = record(1, entry('first'), { ...entry('second'), locked: 'bad' }, entry('closed'));
  localStorage.setItem(key(), damaged);
  const ui = render(<Harness />);
  assert.equal(x(), 25);
  assert.match(ui.textContent ?? '', /damaged/i);
  assert.match(ui.textContent ?? '', /1/);
  move('second');
  assert.equal(localStorage.getItem(key()), damaged);
  discard(ui);
  const positions = JSON.parse(localStorage.getItem(key())!).models;
  assert.deepEqual(positions.map((p: { translation: number[] }) => p.translation[0]).sort(), [25, 25, 3]);
});

it('#15032 never deletes another tab’s replacement through a stale notice', () => {
  localStorage.setItem(key(), record(2, entry('first')));
  const ui = render(<Harness />);
  const other = record(1, entry('closed'));
  localStorage.setItem(key(), other);
  discard(ui);
  assert.equal(localStorage.getItem(key()), other);
});

it('#15032 a move in a second tab cannot reinsert the discarded saved position', () => {
  localStorage.setItem(key(), record(1, entry('first')));
  render(<Harness />);
  assert.equal(x(), 25);
  localStorage.setItem(key(), record(1));
  move('second');
  assert.deepEqual(JSON.parse(localStorage.getItem(key())!).models.map((m: { instanceId: string }) => m.instanceId), ['second']);
});

it('#15032 dismissing the warning leaves malformed JSON intact, including after another move', () => {
  localStorage.setItem(key(), '{broken');
  const ui = render(<Harness />);
  click(ui.querySelector('button[aria-label]')!);
  move();
  assert.equal(localStorage.getItem(key()), '{broken');
  discard(ui);
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 3);
});

it('#15032 a failed discard preserves the original and the option to retry', (t) => {
  const original = record(2, entry('closed'));
  localStorage.setItem(key(), original);
  const ui = render(<Harness />);
  const fail = t.mock.method(localStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  discard(ui);
  assert.equal(localStorage.getItem(key()), original);
  assert.ok(fail.mock.callCount() > 0);
  fail.mock.restore();
  discard(ui);
  assert.deepEqual(JSON.parse(localStorage.getItem(key())!).models, []);
});
