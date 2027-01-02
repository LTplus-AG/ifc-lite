// SPDX-License-Identifier: MPL-2.0
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it } from 'node:test';
import { waitFor } from '@/test/render.js';

it('#15338 Paste in Place waits for snapping after registration and cancels on Escape', async (t) => {
  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  Object.assign(globalThis, { __pasteSnapDelay: delay });
  function resolve(specifier: string, context: Parameters<ResolveHookSync>[1], nextResolve: Parameters<ResolveHookSync>[2]) {
    const resolved = nextResolve(specifier, context);
    if (resolved.url.endsWith('/lib/commands/modeling/snap-runtime.entry.ts')
      || resolved.url.endsWith('/lib/commands/modeling/snap-solve.entry.ts')) {
      return nextResolve(new URL('./snap-solve.lazy.js', resolved.url).href, context);
    }
    if (resolved.url.endsWith('/snap-solve.ts') && context.parentURL?.endsWith('/snap-solve.lazy.ts')) {
      const code = `export * from ${JSON.stringify(resolved.url)}; await globalThis.__pasteSnapDelay;`;
      return { shortCircuit: true, format: 'module', url: 'data:text/javascript,' + encodeURIComponent(code) };
    }
    return resolved;
  }
  const hooks = registerHooks({ resolve });
  t.after(() => { release(); hooks.deregister(); Reflect.deleteProperty(globalThis, '__pasteSnapDelay'); });

  const { useViewerStore } = await import('@/store');
  const { MODEL_ID, STOREY, seedModelingSession } = await import('@/test/modeling-session-fixture');
  const { copySelectionToClipboard, clearCopyClipboard } = await import('./copy-clipboard.js');
  const { pasteShortcut } = await import('./copy-keys.js');
  const { launchModelCommand } = await import('./keys-workspace.js');
  const { getCommandRuntime } = await import('./runtime.js');
  await import('./builtin.js');
  const state = useViewerStore.getState;
  const initial = state();
  t.after(() => {
    clearCopyClipboard();
    state().exitModelWorkspace();
    useViewerStore.setState(initial, true);
  });

  const view = await seedModelingSession();
  assert.ok(state().enterModelWorkspace());
  const column = state().addColumn(MODEL_ID, STOREY, { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  assert.ok('expressId' in column);
  state().setSelectedEntityId(column.expressId);
  assert.ok(copySelectionToClipboard(state(), MODEL_ID).ok);
  const columns = () => view.getNewEntities().filter((entity) => entity.type === 'IfcColumn').length;

  assert.ok(pasteShortcut(launchModelCommand, true));
  globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.ok(pasteShortcut(launchModelCommand, true));
  assert.ok(pasteShortcut(launchModelCommand, true));
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(columns(), 1);
  assert.equal(state().activeTool, 'select');
  release();
  await waitFor(() => columns() === 3, 'only the two requests after Escape commit');
  assert.equal(getCommandRuntime().command, null);
  assert.equal(state().activeTool, 'select');
  state().undo(MODEL_ID);
  assert.equal(columns(), 2);
  state().undo(MODEL_ID);
  assert.equal(columns(), 1);
});
