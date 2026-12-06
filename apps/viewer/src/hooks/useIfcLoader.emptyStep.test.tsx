/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A STEP file whose DATA section holds no readable entity used to load as a
 * `complete`, empty model with no error: the tolerant parser skips what it
 * cannot read and reports nothing for a record like `#1=garbage;`. Such a load
 * now fails with a reason. A file with good records and a few the parser
 * dropped still loads, and the parser's `scan:` report reaches the user, as it
 * does on the CLI's stderr. Found with #12207. Real loader, real WASM engine.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { initSync } from '@ifc-lite/wasm';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useIfcLoader } from './useIfcLoader.js';

const wasmPath = fileURLToPath(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const skip = existsSync(wasmPath) ? false : 'Run pnpm build to supply the real WASM engine (#6232).';
const originalFetch = globalThis.fetch;

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let notices: string[] = [];

function Probe() { loader = useIfcLoader(); return null; }

beforeEach(async () => {
  if (skip) return;
  globalThis.fetch = async (input, options) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('file:') && url.endsWith('ifc-lite_bg.wasm')) {
      return new Response(readFileSync(wasmPath), { headers: { 'Content-Type': 'application/wasm' } });
    }
    return originalFetch(input, options);
  };
  initSync({ module: readFileSync(wasmPath) });
  notices = [];
  for (const level of ['info', 'error'] as const) mock.method(toast, level, (message: string) => { notices.push(message); });
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Probe />); });
});

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  mock.restoreAll();
  useViewerStore.getState().clearAllModels();
});

const step = (data: string) => new File([
  "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n"
  + data + 'ENDSEC;\nEND-ISO-10303-21;\n'], 'model.ifc');
const PROJECT = "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n";
const WALL = (id: number) => `#${id}=IFCWALL('${`0Wall${id}`.padEnd(22, '0')}',$,'W',$,$,$,$,$,$);\n`;

/** Every progress phase the load published, in order (#12226 review: no 'Complete' before a refusal). */
let phases: string[] = [];

async function loadPrimary(file: File) {
  phases = [];
  const unsubscribe = useViewerStore.subscribe((state, prev) => {
    if (state.progress !== prev.progress && state.progress) phases.push(state.progress.phase);
  });
  try {
    await act(async () => loader!.loadFile(file, { kind: 'primary', modelId: 'm' }));
  } finally {
    unsubscribe();
  }
  // Metadata finalizes after the geometry stream; let it settle.
  for (let i = 0; i < 50 && useViewerStore.getState().models.get('m')?.loadState !== 'complete'
    && useViewerStore.getState().models.get('m')?.loadState !== 'error'; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  return useViewerStore.getState().models.get('m');
}

for (const [label, data] of [
  ['a garbage record', '#1=garbage;\n'],
  ['a line that is no record', 'this is not a record\n'],
  ['an empty DATA section', ''],
] as const) it(`a STEP file with only ${label} fails instead of loading empty`, { skip }, async () => {
  const model = await loadPrimary(step(data));
  assert.notEqual(model?.loadState, 'complete', 'no empty model is reported as loaded');
  // The viewer's wording for every content refusal (a non-STEP .ifc gets the same).
  assert.match(model?.loadError ?? '', /invalid or is not in the expected format/, 'the model carries the reason');
  assert.match(useViewerStore.getState().error ?? '', /invalid or is not in the expected format/, 'the error card shows it');
  assert.equal(useViewerStore.getState().loading, false);
  assert.notEqual(useViewerStore.getState().progress?.percent, 100, 'a refused load does not end as Complete');
  assert.ok(!phases.includes('Complete'), `a refused load never shows Complete (${phases.join(' > ')})`);
});

it('good records next to one the parser dropped still load, with a warning', { skip }, async () => {
  // #2 has no terminating ';': the scanner drops it and reports the drop.
  const model = await loadPrimary(step(PROJECT + "#2=IFCWALL('0Wall20000000000000000',$,'W2',$,$,$,$,$,$)\n" + WALL(3)));
  assert.equal(model?.loadState, 'complete', model?.loadError ?? '');
  assert.equal(model?.ifcDataStore?.entityCount, 2);
  assert.equal(phases.at(-1), 'Complete', 'an accepted load still ends at Complete');
  assert.ok(notices.some(n => /model\.ifc/.test(n) && /incomplete|dropped/i.test(n)), `a warning names the file (${notices.join(' | ')})`);
});

it('a file with an unreadable record among good ones loads without an error', { skip }, async () => {
  const model = await loadPrimary(step(PROJECT + '#2=garbage;\n' + WALL(3)));
  assert.equal(model?.loadState, 'complete', model?.loadError ?? '');
  assert.equal(model?.ifcDataStore?.entityCount, 2);
});

// #12218: the refusal comes after the viewer reset, so the scene it replaced is reopened.
it('a STEP file with no readable entity reopens the model it replaced', { skip }, async () => {
  await act(async () => loader!.loadFile(new File([buildTriangleGlb(7)], 'open.glb'), { kind: 'primary', modelId: 'open' }));
  const openedAt = useViewerStore.getState().models.get('open')!.loadedAt;
  await new Promise((resolve) => setTimeout(resolve, 2));
  await loadPrimary(step('#1=garbage;\n'));
  for (let i = 0; i < 100 && useViewerStore.getState().models.get('open')?.loadState !== 'complete'; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); // the restore runs after the failed load settles
  }
  assert.equal(useViewerStore.getState().models.get('m'), undefined, 'the refused file leaves no row: the reopened scene replaced it');
  const state = useViewerStore.getState();
  assert.deepEqual([...state.models.keys()], ['open']);
  assert.equal(state.models.get('open')!.loadState, 'complete');
  assert.equal(state.models.get('open')!.loadedAt, openedAt, 'reopened, keeping its loadedAt');
  assert.match(state.error ?? '', /invalid or is not in the expected format/, 'the error card still says why');
});
