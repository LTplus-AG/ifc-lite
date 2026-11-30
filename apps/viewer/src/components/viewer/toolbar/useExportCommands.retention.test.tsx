/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The command palette keeps `useExportCommands` mounted, and a render of it can outlive a reopen (lane L16
 * heap snapshot after a GLB export and a reopen: settled store listener -> palette selector -> the hook's
 * render scope -> `models` -> the previous model's geometry). The hook's closures share that scope, so it
 * must hold flags only, never the store's models or data store.
 */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { act, useState } from 'react';
import { fixtureDataStore, fixtureModel, fixtureModels } from '@/test/store-fixture';
import { cleanup, render } from '@/test/render';
import { useViewerStore } from '@/store';
import { useExportCommands } from './useExportCommands';

afterEach(() => {
  cleanup();
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: null });
});

it('a render kept from before a reopen holds neither the previous models nor their data store', async () => {
  let kept: ReturnType<typeof useExportCommands> | undefined;
  let rerender = () => {};
  function Harness() {
    const [, setTick] = useState(0);
    rerender = () => setTick((tick) => tick + 1);
    const commands = useExportCommands('palette');
    kept ??= commands; // the first render's callbacks, as a subscribed render that outlived the reopen keeps them
    return null;
  }
  const refs = ((): { models: WeakRef<object>; store: WeakRef<object> } => {
    const store = fixtureDataStore();
    const first = fixtureModels({ ...fixtureModel('first'), ifcDataStore: store });
    useViewerStore.setState({ ...first, ifcDataStore: store });
    render(<Harness />);
    return { models: new WeakRef(first.models), store: new WeakRef(store) };
  })();
  act(() => useViewerStore.setState({ ...fixtureModels(fixtureModel('second')), ifcDataStore: null })); // the reopen
  act(() => rerender()); act(() => rerender()); // so React's previous fiber of the first render is gone too
  assert.ok(kept, 'rendered');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 10 && (refs.models.deref() || refs.store.deref()); i++) { await new Promise((resolve) => setTimeout(resolve, 0)); gc(); }
  assert.equal(refs.models.deref() === undefined, true, 'the first render\'s closures hold no models map');
  assert.equal(refs.store.deref() === undefined, true, 'nor the data store');
  assert.equal(typeof kept.handleExportJSON, 'function');
});
