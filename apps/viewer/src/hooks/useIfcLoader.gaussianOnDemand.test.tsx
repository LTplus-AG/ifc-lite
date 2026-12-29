/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The code for Gaussian captures is loaded only for a file that can be one. If it cannot be loaded, the open model stays
 * and the user is told; a load that is cancelled meanwhile writes nothing. All of it runs through the real `loadFile`.
 */
import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { after, afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useViewerStore } from '@/store';
import { ended } from '@/test/hung-renderer';
import { deferred, type Deferred } from '@/test/race.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useIfcLoader } from './useIfcLoader.js';

const MISSING = 'Failed to fetch dynamically imported module: /assets/gaussian.js';
/** What the next import of the capture code does; null lets it through. */
let importing: { entered: Deferred<void>; release: Deferred<void> } | null = null;
let imports = 0;
export const onImport = async (): Promise<void> => { imports++; importing?.entered.resolve(); await importing?.release.promise; };
const alias = registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (!/^\.\/gaussian(Admission|Load)\.js$/.test(specifier) || !context.parentURL?.includes('localSourceLoad')) return resolved;
    const source = `import { onImport } from ${JSON.stringify(import.meta.url)}; await onImport(); export * from ${JSON.stringify(resolved.url)};`;
    return { shortCircuit: true, format: 'module', url: `data:text/javascript,${encodeURIComponent(source)}#${Math.random()}` };
  },
});
after(() => alias.deregister());

const state = () => useViewerStore.getState();
let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root;
function Probe(): null { loader = useIfcLoader(); return null; }
const start = (file: File, modelId: string) => ended(loader!.loadFile(file, { kind: 'primary', modelId }));
const glb = () => new File([buildTriangleGlb(7)], 'triangle.glb');
const hold = () => (importing = { entered: deferred(), release: deferred() });

beforeEach(async () => {
  importing = null; imports = 0;
  for (const kind of ['error', 'warn'] as const) mock.method(console, kind, () => undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Probe />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  state().resetViewerState(); state().clearAllModels(); mock.restoreAll();
});

it('keeps the open model and says so when the capture code cannot be loaded', async () => {
  await act(async () => { await start(glb(), 'open'); });
  assert.deepEqual([...state().models.keys()], ['open'], 'fixture');
  const { geometryResult } = state();
  const held = hold();
  await act(async () => {
    const load = start(new File([new Uint8Array(32)], 'capture.splat'), 'next');
    await held.entered.promise;
    held.release.reject(new TypeError(MISSING));
    await load;
  });
  assert.deepEqual([...state().models.keys()], ['open']);
  assert.equal(state().geometryResult, geometryResult);
  assert.ok(state().error, 'the user is told');
  assert.equal(state().loading, false);
  assert.equal(state().activeLoadCanceller, null);

  importing = null; // the next file loads it again
  await act(async () => { await start(glb(), 'again'); });
  assert.deepEqual([...state().models.keys()], ['again']);
  assert.equal(state().error, null);
});

it('opens a file that cannot be a capture without asking for the capture code', async () => {
  const file = new File([readFileSync(new URL('../../public/samples/hello-wall.ifcx', import.meta.url))], 'hello-wall.ifcx');
  await act(async () => { await start(file, 'ifcx'); });
  assert.deepEqual([...state().models.keys()], ['ifcx']);
  assert.equal(imports, 0);
});

for (const fails of [false, true]) it(`writes nothing when the load is cancelled while the capture code loads${fails ? ', which then fails' : ''}`, async () => {
  const held = hold();
  let writes = 0;
  await act(async () => {
    const load = start(new File([new Uint8Array(33)], 'capture.splat'), 'cancelled'); // refused by the admission, if it were asked
    await held.entered.promise;
    state().activeLoadCanceller!();
    const stop = useViewerStore.subscribe(() => { writes++; });
    if (fails) held.release.reject(new TypeError(MISSING)); else held.release.resolve();
    await load; stop();
  });
  assert.equal(writes, 0);
  assert.equal(state().error, null);
  assert.equal(state().models.size, 0);
});
