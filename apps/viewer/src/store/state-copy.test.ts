/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A store write must not enumerate the whole state again, and must still
 * commit exactly what zustand's own `Object.assign({}, state, patch)` commits.
 */

import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { useViewerStore, type ViewerState } from '@/store/index.js';

const initial = useViewerStore.getState();
type Patch = Partial<ViewerState>;

/** Same own keys in the same order, each with the identical value. */
function assertSameState(actual: ViewerState, expected: ViewerState, message: string): void {
  assert.equal(Object.getPrototypeOf(actual), Object.prototype, message);
  const keys = Object.keys(expected);
  assert.deepEqual(Object.keys(actual), keys, message);
  for (const key of keys as (keyof ViewerState)[]) assert.ok(Object.is(actual[key], expected[key]), `${message}: ${key}`);
}

/** Write `patch` and compare the committed state with what zustand itself would build. */
function writeAndCompare(patch: Patch, message: string): void {
  const before = useViewerStore.getState();
  const kept = Object.assign({}, before);
  useViewerStore.setState(patch);
  const after = useViewerStore.getState();
  assert.notEqual(after, before, message);
  assertSameState(after, Object.assign({}, kept, patch), message);
  assertSameState(before, kept, `${message}: the previous state stays as it was`);
}

afterEach(() => {
  mock.restoreAll();
  useViewerStore.setState(initial, true);
});

describe('viewer store state copy', () => {
  it('does not enumerate the whole state for a one-field write', () => {
    useViewerStore.setState({ mutationVersion: 1 });
    const all = Object.keys(useViewerStore.getState()).length;
    let largest = 0;
    const count = (source: unknown) => {
      if (source !== null && typeof source === 'object') largest = Math.max(largest, Reflect.ownKeys(source).length);
    };
    const { assign, keys } = Object;
    mock.method(Object, 'assign', (target: object, ...sources: unknown[]) => { sources.forEach(count); return assign(target, ...sources); });
    mock.method(Object, 'keys', (source: object) => { count(source); return keys(source); });
    for (let i = 2; i < 6; i++) useViewerStore.setState({ mutationVersion: i });
    mock.restoreAll();
    assert.equal(useViewerStore.getState().mutationVersion, 5);
    assert.ok(all > 1000, 'the state is large enough for this to matter');
    assert.ok(largest <= 10, `a one-field write enumerated an object with ${largest} keys (the state has ${all})`);
  });

  it('commits what zustand would: values, key order, added keys, undefined, replaced actions', () => {
    writeAndCompare({ mutationVersion: 7 }, 'one field');
    writeAndCompare({}, 'an empty patch is still a new state');
    writeAndCompare({ activeModelId: undefined }, 'an explicit undefined');
    const added = { zzAdded: 1 } as Patch;
    writeAndCompare(added, 'a key the state did not have');
    writeAndCompare({ mutationVersion: 8 }, 'a write after a key was added');
    writeAndCompare({ setActiveModel: () => {} }, 'an action replaced by a stub');
    // Without the two visibility channels: a write that names them also bumps `visibilityRevision`.
    const { isolatedEntities: _isolated, ghostExceptEntities: _ghost, ...whole } = useViewerStore.getState();
    writeAndCompare({ ...whole, mutationVersion: 9 }, 'a patch that spreads the whole state');
    writeAndCompare({ get mutationVersion() { return 10; } }, 'a getter in the patch is read once and stored as a value');
  });

  it('commits what zustand would for symbol keys and for getters with side effects', () => {
    const symbol = Symbol('added');
    writeAndCompare({ [symbol]: 'visible' } as Patch, 'a symbol key');
    writeAndCompare({ mutationVersion: 13 }, 'the write after it');
    assert.equal(Reflect.get(useViewerStore.getState(), symbol), 'visible');

    const vanishing = (): Patch => { const patch = { get zzOnce() { Reflect.deleteProperty(patch, 'zzOnce'); return 99; } }; return patch as Patch; };
    useViewerStore.setState(vanishing());
    useViewerStore.setState({ mutationVersion: 14 });
    assert.equal(Reflect.get(useViewerStore.getState(), 'zzOnce'), 99);

    const before = Object.assign({}, useViewerStore.getState());
    const seen: number[][] = [];
    const stop = useViewerStore.subscribe((state, previous) => seen.push([previous.mutationVersion, state.mutationVersion]));
    useViewerStore.setState({ get mutationVersion() { useViewerStore.setState({ zzNested: 1, mutationVersion: 1 } as Patch); return 15; } });
    stop();
    assert.deepEqual(seen, [[14, 1], [14, 15]], 'subscribers get the previous state from before the getter ran');
    assertSameState(useViewerStore.getState(), Object.assign(before, { mutationVersion: 15 }), 'a getter that writes to the store');
    writeAndCompare({ mutationVersion: 16 }, 'the write after it');
  });

  it('does not keep a replaced state in memory', async () => {
    const payload = new WeakRef((() => {
      const big = { bytes: new Uint8Array(1024) };
      useViewerStore.setState({ zzBig: big } as Patch);
      return big;
    })());
    useViewerStore.setState(initial, true);
    setFlagsFromString('--expose_gc');
    const collect: () => void = runInNewContext('gc');
    for (let i = 0; i < 4 && payload.deref(); i++) { await new Promise((done) => setImmediate(done)); collect(); }
    assert.equal(payload.deref(), undefined);
  });

  it('enumerates afresh after the state was replaced', () => {
    useViewerStore.setState({ zzAdded: 1 } as Patch);
    useViewerStore.setState(initial, true);
    writeAndCompare({ mutationVersion: 11 }, 'the first write after a replace');
    assert.equal('zzAdded' in useViewerStore.getState(), false);

    const { theme: _theme, ...withoutTheme } = initial;
    useViewerStore.setState(withoutTheme as ViewerState, true);
    writeAndCompare({ mutationVersion: 12 }, 'a write after a replace that dropped a key');
    assert.equal('theme' in useViewerStore.getState(), false);
  });

  it('keeps no-op writes silent and gives subscribers both states', () => {
    const seen: [ViewerState, ViewerState][] = [];
    const stop = useViewerStore.subscribe((state, previous) => seen.push([state, previous]));
    const first = useViewerStore.getState();
    useViewerStore.setState((state) => state);
    useViewerStore.setState(first, true);
    assert.equal(seen.length, 0);
    assert.equal(useViewerStore.getState(), first);
    useViewerStore.setState((state) => ({ mutationVersion: state.mutationVersion + 1 }));
    stop();
    assert.deepEqual(seen.map(([state, previous]) => [state === useViewerStore.getState(), previous === first]), [[true, true]]);
  });

  it('merges into the state an updater itself wrote', () => {
    useViewerStore.setState(() => {
      useViewerStore.setState({ hoverTooltipsEnabled: !initial.hoverTooltipsEnabled, mutationVersion: 20 });
      return { mutationVersion: 21 };
    });
    assert.equal(useViewerStore.getState().hoverTooltipsEnabled, !initial.hoverTooltipsEnabled);
    assert.equal(useViewerStore.getState().mutationVersion, 21);
  });
});
