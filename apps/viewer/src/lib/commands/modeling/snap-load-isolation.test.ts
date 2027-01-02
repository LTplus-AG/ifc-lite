/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it } from 'node:test';
import type { WallEndpointGesture } from './commands/wall-move-endpoint.js';

it('#15338 a missing snap chunk permits georeference edits but blocks drawing until retry', async (t) => {
  // Exercise the browser entries. Fail only the optional chunk, leaving
  // the real mutation slice, model fixture and command registry intact.
  let offline = true;
  let failures = 0;
  let release!: () => void;
  const delay = new Promise<void>((resolve) => { release = resolve; });
  Object.assign(globalThis, { __snapDelay: delay });
  t.after(() => { release(); Reflect.deleteProperty(globalThis, '__snapDelay'); });
  function resolve(specifier: string, context: Parameters<ResolveHookSync>[1], nextResolve: Parameters<ResolveHookSync>[2]) {
    const resolved = nextResolve(specifier, context);
    if (resolved.url.endsWith('/store/slices/mutationSlice.entry.ts')) {
      return nextResolve(new URL('./mutationSlice.lazy.js', resolved.url).href, context);
    }
    if (resolved.url.endsWith('/lib/commands/modeling/snap-runtime.entry.ts')
      || resolved.url.endsWith('/lib/commands/modeling/snap-solve.entry.ts')) {
      return nextResolve(new URL('./snap-solve.lazy.js', resolved.url).href, context);
    }
    if (resolved.url.endsWith('/snap-solve.ts') && context.parentURL?.endsWith('/snap-solve.lazy.ts')) {
      if (offline) {
        failures++;
        throw new TypeError('Snap chunk unavailable');
      }
      const code = `export * from ${JSON.stringify(resolved.url)}; await globalThis.__snapDelay;`;
      return { shortCircuit: true, format: 'module', url: 'data:text/javascript,' + encodeURIComponent(code) };
    }
    return resolved;
  }
  const hooks = registerHooks({ resolve });
  t.after(() => hooks.deregister());

  const { useViewerStore } = await import('@/store');
  const { MODEL_ID, STOREY, seedModelingSession } = await import('@/test/modeling-session-fixture');
  const { ensureMutationAuthoringRuntime } = await import('@/store/slices/mutationSlice.entry');
  const initial = useViewerStore.getState();
  t.after(() => {
    useViewerStore.getState().exitModelWorkspace();
    useViewerStore.setState(initial, true);
  });

  await seedModelingSession();
  await ensureMutationAuthoringRuntime();
  const state = useViewerStore.getState;
  assert.equal(state().setGeorefField(MODEL_ID, 'projectedCRS', 'name', 'EPSG:2056'), null);
  assert.equal(state().getGeorefMutations(MODEL_ID)?.projectedCRS?.name, 'EPSG:2056');
  state().undo(MODEL_ID);
  assert.equal(state().getGeorefMutations(MODEL_ID)?.projectedCRS?.name, undefined);

  // Registration may finish even though the parallel snap request failed.
  await import('./builtin.js');
  assert.equal(state().enterModelWorkspace(), true);
  await state().startCommand('wall.place');
  assert.ok(failures > 0);
  assert.equal(state().session?.activeCommandId, null);
  assert.equal(state().activeTool, 'select');

  offline = false;
  state().exitModelWorkspace();
  assert.ok(state().enterModelWorkspace());
  const { loadBuiltinCommands } = await import('./lazy-edit-commands.js');
  const { beginWallEndpointDrag } = await import('./commands/wall-move-endpoint.js');
  const { getCommandRuntime, commandPointerMove } = await import('./runtime.js');
  const { setRequestRemesh } = await import('./transaction.js');
  const { toGlobalIdFromModels } = await import('@/store/globalId');
  t.after(setRequestRemesh(() => {}));
  const wall = state().addWall(MODEL_ID, STOREY, {
    Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3,
  });
  assert.ok('expressId' in wall);
  state().setSelectedEntityId(toGlobalIdFromModels(state().models, MODEL_ID, wall.expressId));

  // SelectEditScene and PlanView expose handles when loadBuiltinCommands resolves.
  let exposed = false;
  const handles = loadBuiltinCommands().then(() => { exposed = true; });
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(exposed, false, 'a press must never reach a half-loaded handle');
  release();
  await handles;
  beginWallEndpointDrag('end');
  const gesture = getCommandRuntime().gesture as WallEndpointGesture;
  assert.equal(gesture.which, 'end');
  assert.ok(gesture.plane);
  commandPointerMove({ local: [6, 1], render: gesture.plane.localToRender([6, 1, 0]), winner: null, guides: [], locked: false });
  window.dispatchEvent(new window.PointerEvent('pointerup'));
  assert.deepEqual(state().readWallEndpoints(MODEL_ID, wall.expressId)?.end, [6, 1, 0]);
  assert.equal(getCommandRuntime().command, null);
  assert.equal(state().activeTool, 'select');
  state().undo(MODEL_ID);
  assert.deepEqual(state().readWallEndpoints(MODEL_ID, wall.expressId)?.end, [4, 0, 0]);
});
