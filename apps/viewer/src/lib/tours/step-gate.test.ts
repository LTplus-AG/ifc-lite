/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getViewerStoreApi } from '@/store';
import { attachStepGate } from './step-gate';
import { resetTourState, useTourStore } from './tour-store';
import type { TourStep, TourStepContext } from './types';

let origWindow: PropertyDescriptor | undefined;
let patched = false;

function fakeEnv() {
  if (!patched) {
    origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    patched = true;
  }
  const bus = new EventTarget();
  let nextId = 1;
  const timers = new Map<number, () => void>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
      setTimeout: (cb: () => void) => { const id = nextId++; timers.set(id, cb); return id; },
      clearTimeout: (id: number) => { timers.delete(id); },
    },
  });
  type Listener = Parameters<ReturnType<typeof getViewerStoreApi>['subscribe']>[0];
  const listeners = new Set<Listener>();
  return {
    timers,
    store: { subscribe: (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); } },
    listenerCount: () => listeners.size,
    emit: () => { const s = getViewerStoreApi().getState(); for (const fn of listeners) fn(s, s); },
    dispatch: (name: string, detail?: unknown) => bus.dispatchEvent(new CustomEvent(name, { detail })),
    flush: () => { for (const [id, cb] of timers) { timers.delete(id); cb(); } },
  };
}

const step: TourStep = { id: 's1', kind: 'action', anchor: 'viewcube', title: 'Open', body: 'Do.' };
const ctx = (): TourStepContext => ({ baseline: {}, artifacts: new Map() });

afterEach(() => {
  resetTourState();
  if (patched) {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else delete (globalThis as Record<string, unknown>).window;
    patched = false;
  }
});

describe('attachStepGate', () => {
  it('completes on a rising-edge predicate after settle delay and clears listeners', () => {
    const env = fakeEnv();
    let ok = false;
    let done = 0;
    const stop = attachStepGate({ store: env.store, tourId: 'welcome', step, gate: { predicate: () => ok }, index: 0, ctx: ctx(), isCurrent: () => true, onComplete: () => { done += 1; } });
    env.emit();
    assert.equal(done, 0);
    ok = true;
    env.emit();
    assert.equal(env.listenerCount(), 0);
    assert.equal(done, 0);
    env.flush();
    assert.equal(done, 1);
    stop();
  });

  it('catches throwing predicates and marks gateBroken without completing', () => {
    const env = fakeEnv();
    let done = 0;
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const stop = attachStepGate({ store: env.store, tourId: 'welcome', step, gate: { predicate: () => { throw new Error('boom'); } }, index: 0, ctx: ctx(), isCurrent: () => true, onComplete: () => { done += 1; } });
      env.emit();
      assert.equal(useTourStore.getState().gateBroken, true);
      assert.equal(done, 0);
      assert.equal(env.listenerCount(), 0);
      stop();
    } finally { console.warn = origWarn; }
  });

  it('filters window CustomEvents by eventKind', () => {
    const env = fakeEnv();
    let done = 0;
    const stop = attachStepGate({ store: env.store, tourId: 'welcome', step, gate: { event: 'ifc:cam', eventKind: 'orbit' }, index: 0, ctx: ctx(), isCurrent: () => true, onComplete: () => { done += 1; } });
    env.dispatch('ifc:cam', { kind: 'preset' });
    env.flush();
    assert.equal(done, 0);
    env.dispatch('ifc:cam', { kind: 'orbit' });
    assert.equal(done, 0);
    env.flush();
    assert.equal(done, 1);
    stop();
  });

  it('cancels pending hint timer and removes event listeners on teardown', () => {
    const env = fakeEnv();
    let done = 0;
    const stop = attachStepGate({ store: env.store, tourId: 'welcome', step, gate: { event: 'ifc:cam', eventKind: 'orbit' }, index: 0, ctx: ctx(), isCurrent: () => true, onComplete: () => { done += 1; } });
    assert.equal(env.timers.size, 1);
    stop();
    assert.equal(env.timers.size, 0);
    env.dispatch('ifc:cam', { kind: 'orbit' });
    env.flush();
    assert.equal(done, 0);
  });
});
