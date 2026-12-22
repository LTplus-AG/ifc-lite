/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model added while the first one still loads. The first model's meshes are on screen with raw
 * express ids, which is only right at offset 0, so it has to take its id range first even when the
 * added model finishes first. All of it runs through the real `loadFile`: the primary is a real GLB
 * held open by hand at its whole-file read, after it has reset the scene.
 *
 * Global ids are compared as values, never DOM nodes: a failing assert.equal on those hangs.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolveEntityRef, useViewerStore } from '@/store';
import { deferred, type Deferred } from '@/test/race.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { gaussianPly, gaussianTestRenderer, installInThreadGaussianWorker } from '@/test/gaussian-loader-harness';
import { scanTestRenderer } from '@/test/scan-federation';
import { hasRegisteredPointCloudAlignment, pointCloudExportFrame, registerPointCloudAlignment } from './ingest/pointCloudAlignmentRegistry.js';
import { getPointCloudScanSample } from './ingest/pointCloudScanCache.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

const PRIMARY_ID = 42, ADDED_ID = 42; // the same local id, so an overlap picks the wrong model

const state = () => useViewerStore.getState();
const glb = (name: string, expressId: number) => new File([buildTriangleGlb(expressId)], name, { type: 'model/gltf-binary' });

/** A file whose whole read waits, as a large file's does, after its load has reset the scene. */
function hold(file: File): { file: File; reading: Deferred<void>; release: Deferred<void> } {
  const reading = deferred(), release = deferred();
  const arrayBuffer = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { reading.resolve(); await release.promise; return arrayBuffer(); };
  return { file, reading, release };
}

type Loader = ReturnType<typeof useIfcLoader>;
let toolbar: Loader, panel: Loader;
let federation: ReturnType<typeof useIfcFederation>;
let root: Root;
/** Every component that calls `useIfc()` owns a loader: one opens the primary, another adds. */
function Toolbar(): null { toolbar = useIfcLoader(); federation = useIfcFederation(toolbar.loadFile); return null; }
function Panel(): null { panel = useIfcLoader(); return null; }

const reset = () => { state().resetViewerState(); state().clearAllModels(); };

beforeEach(async () => {
  reset();
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<><Toolbar /><Panel /></>); });
});

afterEach(async () => {
  state().activeLoadCanceller?.();
  await act(async () => { root.unmount(); });
  reset();
  mock.restoreAll();
});

/** Long enough for an add that nothing holds back to register. */
async function giveAddsTime(...ids: string[]): Promise<void> {
  for (let turn = 0; turn < 60 && !ids.every((id) => state().models.has(id)); turn++) await new Promise((done) => setTimeout(done, 5));
}

const meshId = (modelId: string) => state().models.get(modelId)?.geometryResult?.meshes[0]?.expressId;

/** What a click does: the id drawn on the mesh must lead back to the model and element it came from. */
function assertPicks(expected: Record<string, number>): void {
  assert.deepEqual([...state().models.keys()].sort(), Object.keys(expected).sort());
  const picked = Object.fromEntries(Object.keys(expected).map((id) => [id, resolveEntityRef(meshId(id)!)]));
  assert.deepEqual(picked, Object.fromEntries(Object.entries(expected).map(([modelId, expressId]) => [modelId, { modelId, expressId }])));
  const ids = Object.keys(expected).map(meshId);
  assert.equal(new Set(ids).size, ids.length, `every mesh has its own global id: ${ids.join(', ')}`);
}

async function startPrimary(modelId = 'primary', loader = toolbar, file = glb(`${modelId}.glb`, PRIMARY_ID)) {
  const held = hold(file);
  const load = loader.loadFile(held.file, { kind: 'primary', modelId });
  await Promise.race([held.reading.promise, load]);
  assert.ok(held.reading.settled() && state().models.has(modelId), 'the primary has reset the scene and is still reading');
  return { ...held, load };
}

const add = (modelId: string, loader: Loader) => loader.loadFile(glb(`${modelId}.glb`, ADDED_ID), { kind: 'federated', modelId });

/** Fails, rather than hanging the file, when a load never ends. */
async function ends(load: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error('the added model never stopped waiting')), 5000); });
  try { await Promise.race([load, hung]); } finally { clearTimeout(timer); }
}

for (const [where, loader] of [['the same component', () => toolbar], ['another component', () => panel]] as const) {
  it(`a model added from ${where} that finishes first leaves both models pickable`, async () => {
    await act(async () => {
      const primary = await startPrimary();
      const adding = add('added', loader());
      await giveAddsTime('added');
      primary.release.resolve();
      await ends(Promise.all([primary.load, adding]));
    });
    assertPicks({ primary: PRIMARY_ID, added: ADDED_ID });
    assert.equal(meshId('primary'), PRIMARY_ID, 'the meshes drawn while loading keep their ids');
  });
}

it('several models added during one load each get their own ids', async () => {
  await act(async () => {
    const primary = await startPrimary();
    const adding = [federation.addModel(glb('a.glb', ADDED_ID), { modelId: 'a' }), add('b', panel), add('c', toolbar)];
    await giveAddsTime('a', 'b', 'c');
    primary.release.resolve();
    await ends(Promise.all([primary.load, ...adding]));
  });
  assertPicks({ primary: PRIMARY_ID, a: ADDED_ID, b: ADDED_ID, c: ADDED_ID });
});

it('a primary that fails releases the added model', async () => {
  await act(async () => {
    const primary = await startPrimary();
    const adding = add('added', panel);
    await giveAddsTime('added');
    primary.release.reject(new Error('the disk went away'));
    await ends(Promise.all([primary.load, adding]));
  });
  assertPicks({ added: ADDED_ID });
});

it('cancelling the primary ends the added model that waits for it', async () => {
  await act(async () => {
    const primary = await startPrimary();
    const cancelPrimary = state().activeLoadCanceller!;
    const adding = add('added', panel);
    await giveAddsTime('added');
    cancelPrimary();
    await ends(adding); // while the primary's own read still hangs
    assert.equal(primary.release.settled(), false);
    primary.release.resolve();
    await primary.load;
  });
  assert.equal(state().models.size, 0);
  assert.equal(state().loading, false);
  // Nothing of the cancelled primary may hold the next scene.
  await act(async () => { await toolbar.loadFile(glb('next.glb', PRIMARY_ID), { kind: 'primary', modelId: 'next' }); await ends(add('later', panel)); });
  assertPicks({ next: PRIMARY_ID, later: ADDED_ID });
});

it('cancelling a waiting model leaves the primary loading and takes no ids', async () => {
  await act(async () => {
    const primary = await startPrimary();
    const adding = add('added', panel);
    await giveAddsTime('added');
    assert.equal(state().models.has('added'), false, 'the added model is still waiting');
    state().activeLoadCanceller!();
    await ends(adding);
    assert.deepEqual([...state().models.keys()], ['primary']);
    primary.release.resolve();
    await primary.load;
  });
  assertPicks({ primary: PRIMARY_ID });
  assert.equal(state().models.get('primary')?.loadState, 'complete');
});

it('replacing the primary ends the models that waited for it, and new ones wait for the replacement', async () => {
  await act(async () => {
    const first = await startPrimary('first');
    const dropped = add('dropped', panel);
    await giveAddsTime('dropped');
    const second = await startPrimary('second', panel);
    await ends(dropped);
    const joining = add('joining', panel);
    first.release.resolve(); // the replaced load ending late must not let the new add through
    await first.load;
    await giveAddsTime('joining');
    second.release.resolve();
    await ends(Promise.all([second.load, joining]));
  });
  assertPicks({ second: PRIMARY_ID, joining: ADDED_ID });
});

/** One IFCX wall whose lower left corner is the model's origin. */
const ifcx = (name: string) => new File([JSON.stringify({
  header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {},
  data: [{ path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'usd::usdgeom::mesh': { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } }],
})], name);

it('a primary with nothing to draw releases the added model', async () => {
  const empty = new File([JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data: [{ path: 'project', attributes: { 'bsi::ifc::class': { code: 'IfcProject' } } }] })], 'empty.ifcx');
  await act(async () => {
    const primary = await startPrimary('primary', toolbar, empty);
    const adding = add('added', panel);
    primary.release.resolve();
    await ends(Promise.all([primary.load, adding]));
  });
  assert.equal(meshId('primary'), undefined);
  assert.deepEqual(resolveEntityRef(meshId('added')!), { modelId: 'added', expressId: ADDED_ID });
});

it('a georeferenced model that finishes first is still aligned to the primary', async () => {
  const at = (eastings: number) => ({
    projectedCRS: { name: 'EPSG:2056', verticalDatum: 'EPSG:5728', mapUnit: 'METRE', mapUnitScale: 1 },
    mapConversion: { eastings, northings: 1_200_000, orthogonalHeight: 400, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
  });
  await act(async () => {
    const primary = await startPrimary('primary', toolbar, ifcx('primary.ifcx'));
    useViewerStore.setState({ georefMutations: new Map([['primary', at(2_600_000)], ['added', at(2_600_010)]]) });
    const adding = panel.loadFile(ifcx('added.ifcx'), { kind: 'federated', modelId: 'added' });
    await giveAddsTime('added');
    primary.release.resolve();
    await ends(Promise.all([primary.load, adding]));
  });
  assert.equal(state().models.get('primary')?.loadState, 'complete');
  const west = (modelId: string) => {
    const { positions, origin } = state().models.get(modelId)!.geometryResult!.meshes[0]!;
    return Math.min(positions[0]!, positions[3]!, positions[6]!) + (origin?.[0] ?? 0);
  };
  assert.equal(state().models.get('added')?.federationAlignmentStatus, 'same-crs');
  assert.ok(Math.abs(west('added') - west('primary') - 10) < 1e-3, `10 m further east, not ${west('added') - west('primary')} m`);
});

it('an added LandXML, which reserves its ids before it streams, does not start before the primary has its own', async () => {
  const phases: string[] = [];
  const stop = useViewerStore.subscribe((now, before) => { if (now.progress && now.progress !== before.progress) phases.push(now.progress.phase); });
  const parsing = () => phases.includes('Parsing LandXML TIN surfaces');
  const xml = new File(['<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"/>'], 'survey.xml');
  try {
    await act(async () => {
      const primary = await startPrimary();
      const adding = panel.loadFile(xml, { kind: 'federated', modelId: 'survey' });
      for (let turn = 0; turn < 40 && !parsing(); turn++) await new Promise((done) => setTimeout(done, 5));
      assert.equal(parsing(), false);
      primary.release.resolve();
      await ends(Promise.all([primary.load, adding]));
    });
    assert.equal(parsing(), true, 'it starts once the primary has its ids');
  } finally { stop(); }
});

/** The decode worker, answering with one chunk of two classified points. Any other worker reports itself unavailable, which its callers handle. */
class ScanDecoder extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private served = false;
  private readonly decodes: boolean;
  constructor(_url: string | URL, options?: WorkerOptions) { super(); this.decodes = options?.name === 'ifclite-pointcloud-decode'; }
  terminate(): void { /* nothing runs */ }
  postMessage({ kind, requestId }: { kind: string; requestId: number }): void {
    if (!this.decodes) {
      queueMicrotask(() => { const event = Object.assign(new Event('error'), { message: 'unavailable in node' }); this.onerror?.(event); this.dispatchEvent(event); });
      return;
    }
    const bbox = { min: [0, 0, 0], max: [1, 1, 1] };
    let reply: object;
    if (kind === 'open' || kind === 'reopen') {
      this.served = false;
      reply = { kind: 'opened', requestId, sourceId: 1, info: { totalPointCount: 2, bbox, hasColor: false, hasClassification: true, hasIntensity: false } };
    } else if (kind === 'next') {
      const chunk = this.served ? null : { positions: new Float32Array([0, 0, 0, 1, 1, 1]).buffer, classifications: new Uint8Array([2, 6]).buffer, pointCount: 2, normalState: 'absent', bbox };
      this.served = true;
      reply = { kind: 'chunk', requestId, sourceId: 1, chunk };
    } else return;
    queueMicrotask(() => {
      const event = Object.assign(new Event('message'), { data: reply }) as MessageEvent;
      this.onmessage?.(event);
      this.dispatchEvent(event);
    });
  }
}

/** Adds a scan that is fully streamed and drawn, but waits for the primary's ids. */
async function waitingScan() {
  const { renderer } = scanTestRenderer();
  renderer.isReady = () => true;
  renderer.whenReady = async () => {};
  setGlobalRendererRef({ current: renderer });
  const primary = await startPrimary();
  const adding = panel.loadFile(new File(['0 0 0\n1 1 1\n'], 'site.xyz'), { kind: 'federated', modelId: 'scan' });
  const counted = () => Object.keys(state().pointCloudClassCounts);
  // The stream's own canceller goes once it is done: from there on only finalize is left.
  for (let turn = 0; turn < 200 && !(counted().length && !state().activeStreamCanceller); turn++) await new Promise((done) => setTimeout(done, 5));
  await giveAddsTime('scan');
  assert.equal(counted().length, 1, `the scan streamed: ${state().error}`);
  assert.equal(state().models.has('scan'), false, 'and is not registered yet');
  assert.equal(renderer.getPointCloudAssetCount(), 1);
  assert.equal(state().pointCloudAssetCount, 1);
  const handle = { id: Number(counted()[0]) };
  // As an anchor would have given it, so the panel shows its alignment toggle.
  registerPointCloudAlignment(handle, { unalignedMatrix: new Float64Array(16), alignedMatrix: new Float64Array(16) } as Parameters<typeof registerPointCloudAlignment>[1]);
  state().setPointCloudAlignmentAvailable(hasRegisteredPointCloudAlignment());
  assert.equal(state().pointCloudAlignmentAvailable, true);
  return { renderer, primary, adding, handle };
}

function withWorker(scan: () => Promise<void>): () => Promise<void> {
  return async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: ScanDecoder });
    try { await scan(); } finally {
      setGlobalRendererRef(null);
      if (saved) Object.defineProperty(globalThis, 'Worker', saved); else Reflect.deleteProperty(globalThis, 'Worker');
    }
  };
}

function assertScanGone(renderer: ReturnType<typeof scanTestRenderer>['renderer'], handle: { id: number }): void {
  assert.equal(renderer.getPointCloudAssetCount(), 0, 'nothing of it is drawn');
  assert.equal(state().pointCloudAssetCount, 0, 'nor counted');
  assert.deepEqual(state().pointCloudClassCounts, {});
  assert.equal(state().pointCloudAlignmentAvailable, false);
  assert.throws(() => pointCloudExportFrame(handle.id), /placement is unavailable/);
  assert.equal(getPointCloudScanSample(handle.id), null, 'its memory is free');
}

it('cancelling a scan that waits takes it off the screen and leaves the primary alone', withWorker(async () => {
  await act(async () => {
    const { renderer, primary, adding, handle } = await waitingScan();
    state().activeLoadCanceller!();
    await ends(adding);
    assertScanGone(renderer, handle);
    assert.deepEqual([...state().models.keys()], ['primary']);
    primary.release.resolve();
    await primary.load;
  });
  assertPicks({ primary: PRIMARY_ID });
  assert.equal(state().models.get('primary')?.loadState, 'complete');
}));

it('a scan whose registration throws is taken off the screen', withWorker(async () => {
  const { addModel } = state();
  try {
    await act(async () => {
      const { renderer, primary, adding, handle } = await waitingScan();
      useViewerStore.setState({ addModel: () => { throw new Error('registry refused it'); } });
      primary.release.resolve();
      await ends(Promise.all([primary.load, adding]));
      assertScanGone(renderer, handle);
    });
  } finally { useViewerStore.setState({ addModel }); }
  assert.match(state().error ?? '', /registry refused it/);
}));

for (const superseded of [false, true]) {
  it(`a scan that waited is published${superseded ? ', and stays when its load is cancelled right after' : ''}`, withWorker(async () => {
    await act(async () => {
      const { renderer, primary, adding, handle } = await waitingScan();
      const cancelScan = state().activeLoadCanceller!;
      const stop = useViewerStore.subscribe((now) => { if (superseded && now.models.has('scan')) { stop(); cancelScan(); } });
      primary.release.resolve();
      await ends(Promise.all([primary.load, adding]));
      stop();
      assert.equal(state().models.get('scan')?.pointCloudHandleId, handle.id);
      assert.equal(renderer.getPointCloudAssetCount(), 1);
      assert.equal(state().pointCloudAssetCount, 1);
      assert.deepEqual(state().pointCloudClassCounts[handle.id], { 2: 1, 6: 1 });
      assert.ok(getPointCloudScanSample(handle.id));
    });
    const scan = state().models.get('scan')!;
    const drawn = scan.geometryResult!.pointClouds![0]!.expressId;
    assert.deepEqual(resolveEntityRef(drawn), { modelId: 'scan', expressId: drawn - scan.idOffset! });
    assert.deepEqual(resolveEntityRef(meshId('primary')!), { modelId: 'primary', expressId: PRIMARY_ID });
  }));
}

it('cancelling a Gaussian capture that waits takes it off the renderer', async () => {
  const worker = installInThreadGaussianWorker();
  const { renderer } = gaussianTestRenderer();
  setGlobalRendererRef({ current: renderer });
  try {
    await act(async () => {
      const primary = await startPrimary();
      const adding = panel.loadFile(gaussianPly('capture.ply', [[0, 0, 0], [1, 2, 3]]), { kind: 'federated', modelId: 'capture' });
      for (let turn = 0; turn < 200 && renderer.gaussianSplats.getStats().assets === 0; turn++) await new Promise((done) => setTimeout(done, 5));
      await giveAddsTime('capture');
      assert.equal(renderer.gaussianSplats.getStats().assets, 1, `uploaded: ${state().error}`);
      state().activeLoadCanceller!();
      await ends(adding);
      assert.equal(renderer.gaussianSplats.getStats().assets, 0);
      primary.release.resolve();
      await primary.load;
    });
    assertPicks({ primary: PRIMARY_ID });
  } finally { setGlobalRendererRef(null); worker.restore(); }
});
