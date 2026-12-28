/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14752: a connected tool hears of a loaded model exactly once, also when the model has no IFC data, and never of one that failed. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { ScanDecoder } from '@/test/scan-decoder';
import { scanTestRenderer } from '@/test/scan-federation';
import { LocalBackend } from './local-backend.js';

let loader: ReturnType<typeof useIfcLoader> | undefined, root: Root;
function Probe(): null { loader = useIfcLoader(); return null; }
const state = () => useViewerStore.getState();
const reset = () => { setGlobalRendererRef(null); state().resetViewerState(); state().clearAllModels(); };

beforeEach(async () => {
  reset();
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => { await act(async () => root.unmount()); reset(); mock.restoreAll(); });

function triangleGlb(): File {
  const points = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] });
  const text = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));
  const header = (...words: number[]) => new Uint8Array(Uint32Array.from(words).buffer);
  return new File([header(0x46546c67, 2, 28 + text.length + 36, text.length, 0x4e4f534a), text, header(36, 0x004e4942), points], 'box.glb');
}
const terrain = () => new File([`<?xml version="1.0"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units><Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="milliBars" elevationUnit="meter"/></Units>
  <Surfaces><Surface name="Ground"><Definition surfType="TIN">
    <Pnts><P id="1">0 0 0</P><P id="2">0 10 0</P><P id="3">10 0 2</P></Pnts><Faces><F>1 2 3</F></Faces>
  </Definition></Surface></Surfaces>
</LandXML>`], 'ground.xml');
const scan = () => new File(['0 0 0\n1 1 1\n'], 'site.xyz');

/** Loads `file` and returns the ids `model:loaded` named, with the state of the model at that moment. */
async function heard(t: TestContext, file: File, target: Parameters<NonNullable<typeof loader>['loadFile']>[1]): Promise<unknown[]> {
  if (file.name.endsWith('.xyz')) { // only a scan needs a renderer and the decode worker
    const { renderer } = scanTestRenderer();
    renderer.isReady = () => true;
    renderer.whenReady = async () => {};
    setGlobalRendererRef({ current: renderer });
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: ScanDecoder });
    t.after(() => { if (saved) Object.defineProperty(globalThis, 'Worker', saved); else Reflect.deleteProperty(globalThis, 'Worker'); });
  }
  const events: unknown[] = [];
  t.after(new LocalBackend(useViewerStore).subscribe('model:loaded', (data) => {
    const { model: { id } } = data as { model: { id: string } };
    events.push([id, Boolean(state().models.get(id)?.geometryResult)]);
  }));
  await act(async () => { await loader?.loadFile(file, target); });
  return events;
}

for (const [name, file] of Object.entries({ GLB: triangleGlb, terrain, 'point cloud': scan })) for (const kind of ['primary', 'federated'] as const) {
  it(`a ${name} opened as the ${kind === 'primary' ? 'first' : 'next'} model is announced once, with its geometry`, { timeout: 30_000 }, async (t) => {
    assert.deepEqual(await heard(t, file(), { kind, modelId: 'one' }), [['one', true]], String(state().error));
    if (name === 'GLB' && kind === 'primary') assert.equal(state().models.get('one')?.ifcDataStore, null, 'it never gets IFC data');
  });
}

it('a file that cannot be read is not announced', { timeout: 30_000 }, async (t) => {
  assert.deepEqual(await heard(t, new File([await triangleGlb().slice(0, 40).arrayBuffer()], 'cut.glb'), { kind: 'primary', modelId: 'one' }), []);
  assert.match(state().error ?? '', /GLB parsing failed/);
});
