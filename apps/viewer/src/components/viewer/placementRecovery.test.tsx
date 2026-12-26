/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import '@/test/placement-locks.js';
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
  const original = record(1, entry('closed'), null);
  localStorage.setItem(key(), original);
  const ui = render(<Harness />);
  const fail = t.mock.method(localStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  discard(ui);
  assert.equal(localStorage.getItem(key()), original);
  assert.ok(fail.mock.callCount() > 0);
  fail.mock.restore();
  discard(ui);
  assert.deepEqual(JSON.parse(localStorage.getItem(key())!).models, [entry('closed')]);
});

it('#15032 keeps moves made here before a newer viewer replaced the record', () => {
  const ui = render(<Harness />);
  move();
  localStorage.setItem(key(), record(2, entry('closed')));
  move('second');
  discard(ui);
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 3);
  assert.equal(displayedTranslation(state().modelPlacement, 'second')[0], 3);
});

it('#15032 can discard a tiny broken record even at full quota', t => {
  localStorage.setItem(key(), '{broken');
  const ui = render(<Harness />);
  const full = t.mock.method(localStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  discard(ui);
  assert.equal(localStorage.getItem(key()), null);
  assert.equal(full.mock.callCount(), 0);
});

it('#15032 an empty unknown format cannot tell us how many models are affected', () => {
  localStorage.setItem(key(), record(2));
  const ui = render(<Harness />);
  assert.match(ui.textContent ?? '', /newer/i);
  assert.doesNotMatch(ui.textContent ?? '', /0 models affected/i);
});

for (const [name, target, bad] of [
  ['duplicate hashes of closed models', 'second', [entry('closed'), { ...entry('closed'), instanceId: 'other' }]],
  ['two positions for an open source', 'second', [entry('first'), { ...entry('first'), instanceId: 'other' }]],
  ['a missing source hash', 'second', [{ ...entry('closed'), sourceContentHash: null }]],
  ['an unrenderable rotation offset', 'first', [{ ...entry('first'), rotation: { angle: 1, pivot: [0, 0, 0] }, pivotOffset: [1e40, 0, 0] }]],
] as const) {
  it(`#15032 requires consent before replacing ${name}`, () => {
    const raw = record(1, ...bad, entry('good'));
    localStorage.setItem(key(), raw);
    const ui = render(<Harness />);
    assert.equal(x(), 0);
    move(target);
    assert.ok(localStorage.getItem(key()) === raw, 'a move must leave the original untouched');
    assert.match(ui.textContent ?? '', new RegExp(String(bad.length)));
    discard(ui);
    const rows = JSON.parse(localStorage.getItem(key())!).models;
    assert.deepEqual(rows.map((row: { translation: number[] }) => row.translation[0]), [3, 25]);
  });
}

it('#15032 the same instance ID with distinct sources remains readable', () => {
  localStorage.setItem(key(), record(1, entry('first'), { ...entry('second'), instanceId: 'first' }));
  const ui = render(<Harness />);
  assert.equal(x(), 25);
  assert.equal(displayedTranslation(state().modelPlacement, 'second')[0], 25);
  assert.doesNotMatch(ui.textContent ?? '', /Discard/);
});

it('#15032 partial recovery near the size limit never writes an unreadable record', () => {
  const rows = Array.from({ length: 480 }, (_, i) => entry(String(i).padStart(2036, 'a')));
  const raw = record(1, ...rows, entry('first'), null);
  assert.ok(raw.length > 1_985_000 && raw.length <= 2_000_000, String(raw.length));
  localStorage.setItem(key(), raw);
  const ui = render(<Harness />);
  discard(ui);
  const saved = localStorage.getItem(key())!;
  assert.ok(saved.length <= 2_000_000, String(saved.length));
  assert.equal(JSON.parse(saved).models.length, rows.length + 1);
  move();
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 28);
});

for (const operation of ['save', 'discard']) {
  it(`#15032 ${operation} waits for another tab’s overlapping write and reads its result`, async () => {
    const before = record(1, entry('closed'), ...(operation === 'discard' ? [null] : []));
    localStorage.setItem(key(), before);
    const ui = render(<Harness />);
    const other = record(1, entry('other'));
    await act(async () => {
      await navigator.locks.request('ifc-lite:placements', async () => {
        if (operation === 'discard') discard(ui);
        else move();
        assert.equal(localStorage.getItem(key()), before, 'the first tab still holds the write lock');
        await Promise.resolve();
        localStorage.setItem(key(), other);
      });
    });
    if (operation === 'discard') assert.equal(localStorage.getItem(key()), other);
    else assert.deepEqual(JSON.parse(localStorage.getItem(key())!).models.map((m: { instanceId: string }) => m.instanceId), ['first', 'other']);
  });
}

function withoutWebLocks() {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
}

it('#15032 without Web Locks a normal move saves quietly and survives reload', () => {
  withoutWebLocks();
  const ui = render(<Harness />);
  move();
  assert.equal(ui.textContent, '');
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 3);
});

it('#15032 without Web Locks damage blocks saving until Discard, then moves persist', () => {
  withoutWebLocks();
  const raw = record(1, { ...entry('first'), locked: 'bad' }, entry('closed'));
  localStorage.setItem(key(), raw);
  const ui = render(<Harness />);
  move();
  assert.equal(localStorage.getItem(key()), raw);
  discard(ui);
  move();
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 6);
  assert.equal(JSON.parse(localStorage.getItem(key())!).models.length, 2);
});

it('#15032 without Web Locks a stale Discard leaves the replacement intact', () => {
  withoutWebLocks();
  localStorage.setItem(key(), '{broken');
  const ui = render(<Harness />);
  const other = record(1, entry('closed'));
  localStorage.setItem(key(), other);
  discard(ui);
  assert.equal(localStorage.getItem(key()), other);
  assert.match(ui.textContent ?? '', /nothing was discarded/i);
});

it('#15032 without Web Locks a change during a merge stops the save', t => {
  withoutWebLocks();
  const storageKey = key();
  localStorage.setItem(storageKey, record(1, entry('closed')));
  const ui = render(<Harness />);
  const other = record(1, entry('elsewhere'));
  const read = localStorage.getItem.bind(localStorage);
  let replaced = false;
  t.mock.method(localStorage, 'getItem', (name: string) => {
    const text = read(name);
    if (name === storageKey && !replaced) {
      replaced = true;
      localStorage.setItem(name, other);
    }
    return text;
  });
  move();
  assert.ok(replaced);
  assert.equal(read(storageKey), other);
  assert.match(ui.textContent ?? '', /could not be saved/i);
});

it('#15032 retries an earlier move when only its own saved row became damaged', () => {
  const ui = render(<Harness />);
  move();
  localStorage.setItem(key(), record(1, { ...entry('first'), locked: 42 }, entry('closed')));
  move('second');
  discard(ui);
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 3);
  assert.equal(displayedTranslation(state().modelPlacement, 'second')[0], 3);
});

it('#15032 refuses to overwrite the previous record if a merge would exceed the read limit', () => {
  const rows = Array.from({ length: 480 }, (_, i) => entry(String(i).padStart(2043, 'a')));
  const raw = record(1, ...rows, { ...entry('closed'), instanceId: 'c'.repeat(590) });
  assert.ok(raw.length <= 2_000_000, String(raw.length));
  localStorage.setItem(key(), raw);
  const ui = render(<Harness />);
  move();
  assert.ok(localStorage.getItem(key()) === raw, 'keep the last readable record');
  assert.match(ui.textContent ?? '', /could not be saved/i);
});

for (const close of ['one', 'all'] as const) {
  it(`#15032 a committed move survives closing ${close} while another tab holds the lock`, async () => {
    render(<Harness />);
    const originalKey = key();
    await act(async () => {
      await navigator.locks.request('ifc-lite:placements', async () => {
        move();
        if (close === 'one') state().removeModel('first');
        else state().clearAllModels();
        assert.equal(state().models.size, close === 'one' ? 1 : 0);
        assert.equal(localStorage.getItem(originalKey), null);
        await Promise.resolve();
      });
    });
    cleanup();
    open();
    render(<Harness />);
    assert.equal(x(), 3);
  });
}

it('#15032 a queued move belongs to the original project location and source even if the ID is reused', async () => {
  render(<Harness />);
  const originalKey = key();
  await act(async () => {
    await navigator.locks.request('ifc-lite:placements', async () => {
      move();
      state().clearAllModels();
      useViewerStore.setState({
        ...fixtureModels({ ...model('first'), sourceContentHash: 'different' }),
        modelPlacement: { ...emptyPlacementState(), realignedFrameKey: 'other-location' },
      });
      await Promise.resolve();
    });
  });
  assert.notEqual(key(), originalKey);
  assert.equal(localStorage.getItem(key()), null);
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 3);
});

it('#15032 restoring and discarding near 2 MB preserves compact numbers and nested fields', () => {
  const template = record(1, { ...entry('first'), extra: { models: ['],', 'a"b', 'padding'] } }, null, entry('closed'))
    .replace('[25,0,0]', '[1e20,0,0]');
  const raw = template.replace('padding', 'p'.repeat(2_000_000 - template.length + 'padding'.length));
  assert.equal(raw.length, 2_000_000);
  assert.ok(JSON.stringify(JSON.parse(raw)).length > 2_000_005);
  localStorage.setItem(key(), raw);
  const ui = render(<Harness />);
  assert.equal(x(), 1e20);
  assert.match(ui.textContent ?? '', /1 model affected/);
  assert.ok(localStorage.getItem(key()) === raw);
  discard(ui);
  const saved = localStorage.getItem(key())!;
  assert.ok(saved === raw.replace(',null,', ','), 'only the damaged row is removed');
  cleanup();
  open();
  render(<Harness />);
  assert.equal(x(), 1e20);
});

it('#15032 adding a position at the 1000-model limit reports a failed save, while an update still fits', () => {
  const rows = Array.from({ length: 999 }, (_, index) => entry(String(index)));
  const raw = record(1, entry('first'), ...rows);
  localStorage.setItem(key(), raw);
  const ui = render(<Harness />);
  move();
  const full = localStorage.getItem(key())!;
  assert.equal(JSON.parse(full).models.length, 1000);
  assert.equal(JSON.parse(full).models[0].translation[0], 28);
  move('second');
  assert.match(ui.textContent ?? '', /could not be saved/i);
  assert.ok(localStorage.getItem(key()) === full);
});
