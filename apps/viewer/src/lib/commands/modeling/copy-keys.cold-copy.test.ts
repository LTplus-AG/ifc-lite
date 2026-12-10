/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it } from 'node:test';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { waitFor } from '@/test/render.js';

it('#13041 keeps both paste-in-place requests while the cold clipboard runner loads', async () => {
  // Give the production shortcut its browser entry while using the real viewer store and IFC editor.
  function resolve(specifier: string, context: Parameters<ResolveHookSync>[1], nextResolve: Parameters<ResolveHookSync>[2]) {
    const resolved = nextResolve(specifier, context);
    if (context.parentURL?.endsWith('/copy-keys.ts') && resolved.url.endsWith('/copy-clipboard-runner.entry.ts')) {
      return nextResolve('./copy-clipboard-runner.lazy.js', context);
    }
    return resolved;
  }
  const alias = registerHooks({ resolve });
  const [{ copyShortcut, pasteShortcut }, { launchModelCommand }] = await Promise.all([
    import('./copy-keys.js'), import('./keys-workspace.js'),
  ]).finally(() => alias.deregister());
  const storePath = './copy-clipboard-store.js';
  const clipboard = await import(storePath).then(
    (mod) => mod as typeof import('./copy-clipboard-store.js'),
    () => null,
  );
  const initial = useViewerStore.getState();
  try {
    const view = await seedModelingSession();
    const viewer = useViewerStore.getState();
    assert.ok(viewer.enterModelWorkspace());
    const column = viewer.addColumn(MODEL_ID, STOREY, { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
    assert.ok('expressId' in column);
    viewer.setSelectedEntityId(column.expressId);
    const columns = () => view.getNewEntities().filter((entity) => entity.type === 'IfcColumn').length;

    assert.equal(copyShortcut(), true);
    assert.equal(clipboard?.readCopyClipboard(), null, 'copy has not published yet');
    assert.equal(pasteShortcut(launchModelCommand, true), true);
    globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(pasteShortcut(launchModelCommand, true), true);
    assert.equal(pasteShortcut(launchModelCommand, true), true);
    assert.equal(columns(), 1);
    await waitFor(() => columns() === 3, 'both presses after Escape commit');
    viewer.undo(MODEL_ID);
    assert.equal(columns(), 2);
    viewer.undo(MODEL_ID);
    assert.equal(columns(), 1);
  } finally {
    clipboard?.clearCopyClipboard();
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState(initial, true);
  }
});
