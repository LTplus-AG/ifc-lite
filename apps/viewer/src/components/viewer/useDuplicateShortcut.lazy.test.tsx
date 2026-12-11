/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { useViewerStore } from '@/store';
import { dispatchKeyboardDown } from '@/lib/commands/dispatcher';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, render } from '@/test/render.js';

it('#13037 replays each cold Duplicate press and cancels requests from a previous selection', async () => {
  const lazyPath = '../../store/slices/mutationSlice.lazy.js';
  const lazy = await import(lazyPath).then(
    (mod) => mod as typeof import('@/store/slices/mutationSlice.lazy.js'),
    () => null,
  );
  assert.ok(lazy, 'the browser mutation runtime has a deferred entry');
  // Reproduce the Vite alias for the shortcut only; the fixture uses the real eager store.
  const alias = registerHooks({ resolve(specifier, context, nextResolve) {
    const isShortcut = context.parentURL?.endsWith('/useDuplicateShortcut.ts');
    return nextResolve(isShortcut && specifier === '@/store/slices/mutationSlice.entry' ? lazyPath : specifier, context);
  } });
  const { useDuplicateShortcut } = await import('./useDuplicateShortcut.js').finally(() => alias.deregister());
  function Shortcut() { useDuplicateShortcut(); return null; }
  const previous = useViewerStore.getState();
  try {
    const view = await seedModelingSession();
    const viewer = useViewerStore.getState();
    assert.ok(viewer.enterModelWorkspace());
    const column = viewer.addColumn(MODEL_ID, STOREY, { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
    assert.ok('expressId' in column);
    viewer.setSelectedEntityId(column.expressId);
    render(<Shortcut />);
    const press = (shiftKey = false) => dispatchKeyboardDown(new KeyboardEvent('keydown', {
      key: 'd', ctrlKey: true, shiftKey, cancelable: true,
    }));
    const count = () => view.getNewEntities().filter((entity) => entity.type === 'IfcColumn').length;
    assert.equal(lazy.isMutationAuthoringRuntimeLoaded(), false);
    assert.equal(press(), 'edit.duplicate');
    viewer.setSelectedEntityId(null);
    viewer.setSelectedEntityId(column.expressId);
    assert.equal(press(), 'edit.duplicate');
    assert.equal(press(true), 'edit.duplicate');
    assert.equal(count(), 1, 'all presses happen before the load settles');
    await lazy.ensureMutationAuthoringRuntime();
    assert.equal(count(), 3, 'both current presses create copies; the earlier selection’s press is discarded');
    viewer.undo(MODEL_ID);
    assert.equal(count(), 2);
    viewer.undo(MODEL_ID);
    assert.equal(count(), 1);
  } finally {
    cleanup();
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState(previous, true);
  }
});
