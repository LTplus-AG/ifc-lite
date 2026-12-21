/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `useDrawing2DPersistence` (#4159, localStorage) and
 * `useDrawingMarkupRestoreOnLoad` (#4170, IFC-embedded) both mount
 * unconditionally in `DrawingRuntimeHost.tsx` and both restore the SAME four
 * flat markup arrays. This file is the "both sources present at once" case
 * neither hook's own test file exercises — the gap that let #4170 ship with
 * an asymmetric guard (see both hooks' module docs for the full analysis).
 *
 * The scenario below is deliberately the one where "whichever source
 * populates first wins" and "localStorage is always authoritative" would
 * give the SAME wrong answer if the guard were merely "are the arrays
 * empty": a user who deleted all their local markup and had that (empty)
 * state saved to `localStorage`, reopening a file whose IFC bytes still
 * carry OLDER, already-superseded embedded markup. `useDrawing2DPersistence`
 * resolves first (its hash is cheap here) and writes `[]` — indistinguishable,
 * to a plain emptiness check, from "no source has run yet". The IFC restore
 * must not then resurrect the stale embedded markup on top of it.
 *
 * The SECOND test below covers the other ordering — the one an earlier
 * version of this file did NOT: the WASM parse landing while `#4159`'s hash
 * is STILL resolving. A fixture that lets the hash resolve on the very first
 * decision wait (before the fake WASM worker is ever released) can never put the
 * restore through its `'pending'`-branch WAIT at all — mutating that branch
 * away passed anyway. `fileWithHeldHash` exists to make that ordering
 * deterministic rather than incidental.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store';
import { useDrawing2DPersistence, hasPersistedMarkupEntryFor } from './useDrawing2DPersistence.js';
import { useDrawingMarkupRestoreOnLoad, __resetDrawingMarkupRestoreForTests } from './useDrawingMarkupRestoreOnLoad.js';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse/index.js';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { __resetSymbolicAnnotationsCacheForTests, getParseFor } from './symbolic-parse-cache.js';
import { settle, waitFor } from '@/test/render.js';
import { loadDrawing2DEntry, saveDrawing2DEntry, clearAllDrawing2DEntries } from '@/store/slices/drawing2DSlice.persistence.js';
import { getDefaultDrawing2DState } from '@/store/slices/drawing2DSlice.js';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';

const DEFAULTS = getDefaultDrawing2DState().drawing2DDisplayOptions;
const TAGGED_ANNOTATION_ID = 50;

/** An IFC fixture with ONE embedded markup measurement — same shape `useDrawingMarkupRestoreOnLoad.test.ts` uses. */
function fixture(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('markup-precedence','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000d',#4,'P',$,$,$,$,(#5),#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#6=IFCUNITASSIGNMENT((#2));
#${TAGGED_ANNOTATION_ID}=IFCANNOTATION('0Annot000000000000050d',#4,'Measurement',$,'IfcLite:Markup:Measure',$,$);
#1100=IFCELEMENTQUANTITY('0Qto0000000000001100d',#4,'Qto_IfcLiteMarkup',$,$,(#1101));
#1101=IFCQUANTITYLENGTH('Distance',$,$,5.0);
#1120=IFCRELDEFINESBYPROPERTIES('0Rel0000000000001120d',#4,$,$,(#${TAGGED_ANNOTATION_ID}),#1100);
ENDSEC;
END-ISO-10303-21;
`;
}

async function parseFixture(source = fixture()): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

function fileWithBytes(seed: number, name: string): File {
  const bytes = new Uint8Array(256).map((_, i) => (i + seed) % 256);
  return new File([bytes], name, { type: 'application/octet-stream' });
}

/**
 * A `File` whose slice reads — the step the placement identity (#7035)
 * awaits before it can hash anything — do not resolve until `release()` is
 * called. This is what lets a test hold #4159's hash computation at
 * `'pending'` on purpose, independent of how many ticks anything else takes,
 * so a scenario ("the IFC parse finishes before the hash resolves") that
 * would otherwise depend on incidental timing between a real SHA-256 digest
 * and a fake worker reply becomes deterministic instead. Deliberately does
 * NOT touch either hook under test — it only ever calls the SAME `File` API
 * (`slice().arrayBuffer()`) the identity pass already calls.
 */
function fileWithHeldHash(seed: number, name: string): { file: File; release: () => void } {
  const bytes = new Uint8Array(256).map((_, i) => (i + seed) % 256);
  const file = new File([bytes], name, { type: 'application/octet-stream' });
  let resolveGate!: () => void;
  const gate = new Promise<void>((resolve) => { resolveGate = resolve; });
  const realSlice = file.slice.bind(file);
  Object.defineProperty(file, 'slice', {
    value: (start?: number, end?: number) => ({ arrayBuffer: () => gate.then(() => realSlice(start, end).arrayBuffer()) }),
  });
  return { file, release: () => resolveGate() };
}

/** One polyline owned by the tagged annotation, in the shape the WASM worker would reply with. */
function oneMeasureFlat(): ReturnType<typeof createEmptyFlatSymbolic> {
  const f = createEmptyFlatSymbolic();
  f.typeNames = ['IfcAnnotation'];
  f.polyPoints = Float32Array.from([0, 0, 3, 4]);
  f.polyStart = Uint32Array.from([0, 2]);
  f.polyOwner = Uint32Array.from([TAGGED_ANNOTATION_ID]);
  f.polyWorldY = Float32Array.from([NaN]);
  f.polyFlags = Uint8Array.from([0]);
  f.polyType = Uint16Array.from([0]);
  return f;
}

interface HeldWorker {
  postMessage(request: { id: number }): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/** Installs a fake worker answering the NEXT request with `flat`. Returns a function that releases the reply. */
function fakeWasmReplyWith(flat: ReturnType<typeof createEmptyFlatSymbolic>, onPost?: () => void): () => void {
  let worker: HeldWorker | null = null;
  let request: { id: number } | null = null;
  __setOverlayWorkerFactoryForTest(() => {
    worker = { postMessage: (r) => { request = r; onPost?.(); }, terminate() {}, onmessage: null };
    return worker as unknown as Worker;
  });
  return () => {
    const posted = request as { id: number } | null;
    const live = worker as HeldWorker | null;
    assert.ok(posted && live, 'the fake worker never received a request');
    live.onmessage?.({ data: { id: posted.id, ok: true, flat } });
  };
}

function Probe(): null {
  useDrawing2DPersistence();
  useDrawingMarkupRestoreOnLoad();
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
}

/**
 * Wait until the fake worker's parse reply has landed in the parse cache.
 * The cache notifies its listeners (the IFC restore's `tryRestoreDrawingMarkup`)
 * synchronously as it stores the result, so once this holds the restore has
 * made its decision. That is the positive signal the NEGATIVE assertions
 * below need: a fixed two-tick flush could end before the reply was even
 * processed on a loaded runner, and "nothing was restored" would then pass
 * without the precedence ever being exercised.
 */
async function parseLanded(store: IfcDataStore): Promise<void> {
  await waitFor(() => getParseFor(store) !== undefined, 'the annotation parse lands in the cache');
}

beforeEach(async () => {
  clearAllDrawing2DEntries();
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  await settle();
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  if (container) { container.remove(); container = null; }
  clearAllDrawing2DEntries();
});

describe('localStorage (#4159) vs IFC-embedded (#4170) markup restore precedence', () => {
  it('does not resurrect stale IFC-embedded markup once localStorage has already resolved (even to an empty saved entry)', async () => {
    const file = fileWithBytes(7, 'both-sources.ifc');
    const hash = (await placementSourceIdentity(file))!;
    const store = await parseFixture();
    const model: FederatedModel = {
      id: 'model-precedence',
      name: 'both-sources.ifc',
      ifcDataStore: store,
      geometryResult: null,
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 0,
      fileSize: file.size,
      sourceFile: file,
      idOffset: 0,
      maxExpressId: 0,
    } as FederatedModel;

    // The user previously deleted all local markup for this exact file and
    // that state was saved — a REAL, deliberate entry, just an empty one. It
    // records the embedded annotation as absorbed: that is what makes an
    // empty entry a deletion rather than a display-option write made before
    // any markup existed (`drawingMarkupAbsorbed.test.tsx` covers that one).
    saveDrawing2DEntry(hash, {
      measure2DResults: [],
      polygonArea2DResults: [],
      textAnnotations2D: [],
      cloudAnnotations2D: [],
      drawing2DDisplayOptions: DEFAULTS,
      sectionConfig: null,
      absorbedEmbeddedMarkup: ['0Annot000000000000050d'],
    });
    assert.ok(loadDrawing2DEntry(hash, DEFAULTS), 'setup sanity: the empty entry must actually be saved');

    useViewerStore.setState({ models: new Map([['model-precedence', model]]) });
    const release = fakeWasmReplyWith(oneMeasureFlat());

    await mount();
    await act(async () => { useViewerStore.getState().setActiveModel('model-precedence'); });

    // Let localStorage's restore resolve FIRST. The key is derived from a
    // slice read and two digests (#7035), which no fixed number of ticks
    // bounds, so wait for the decision itself: while it is still pending the
    // assertions below would pass without the precedence ever being decided.
    await waitFor(() => hasPersistedMarkupEntryFor(model.id) !== 'pending', "localStorage's restore decision");
    const decidedBeforeParse = hasPersistedMarkupEntryFor(model.id);
    assert.deepEqual(
      useViewerStore.getState().measure2DResults,
      [],
      'setup sanity: localStorage\'s (empty) restore should have already resolved',
    );

    // NOW let the IFC-embedded restore's WASM parse land.
    await act(async () => { release(); });
    await parseLanded(store);

    // Checked after the held parse is released, so a failure here cannot
    // leave the fake worker's reply pending.
    assert.equal(decidedBeforeParse, true, 'localStorage\'s decision was settled before the parse landed, and it found the saved entry');
    assert.deepEqual(
      useViewerStore.getState().measure2DResults,
      [],
      'a localStorage entry that already resolved (even an empty one) must win — the IFC\'s stale embedded markup must not resurface on top of it',
    );

    // #4836: replacement bytes reuse the model ID. Its parse may publish
    // before hashing completes, but neither the old saved decision nor its
    // run-once marker may suppress this file's embedded markup.
    const replacement = fileWithHeldHash(29, 'replacement.ifc');
    const replacementStore = await parseFixture();
    await act(async () => {
      useViewerStore.setState({ models: new Map([[model.id, { ...model, sourceFile: replacement.file, ifcDataStore: replacementStore }]]) });
      assert.equal(hasPersistedMarkupEntryFor(model.id), 'pending', 'invalidates before effects run');
    });
    // The same parsed annotation geometry is already in the overlay cache.
    await parseLanded(replacementStore);
    assert.deepEqual(useViewerStore.getState().measure2DResults, []);
    await act(async () => { replacement.release(); });
    await waitFor(() => useViewerStore.getState().measure2DResults.length === 1, "the replacement file's embedded markup restores");
    assert.equal(useViewerStore.getState().measure2DResults[0]?.distance, 5);
  });

  it('waits for localStorage\'s decision when the IFC parse finishes FIRST, then restores once localStorage resolves to no saved entry', async () => {
    // The other ordering from the test above — and the one #4170 actually
    // shipped without covering (see this file's header doc): the WASM parse
    // lands while #4159's hash is STILL resolving. `held.release()` below is
    // what makes that ordering deterministic rather than incidental.
    const held = fileWithHeldHash(11, 'parse-before-hash.ifc');
    const store = await parseFixture();
    const model: FederatedModel = {
      id: 'model-precedence-2',
      name: 'parse-before-hash.ifc',
      ifcDataStore: store,
      geometryResult: null,
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 0,
      fileSize: held.file.size,
      sourceFile: held.file,
      idOffset: 0,
      maxExpressId: 0,
    } as FederatedModel;

    useViewerStore.setState({ models: new Map([['model-precedence-2', model]]) });
    const release = fakeWasmReplyWith(oneMeasureFlat());

    await mount();
    await act(async () => { useViewerStore.getState().setActiveModel('model-precedence-2'); });

    // #9621: this probe mounts no viewport overlay producer. The restore hook
    // must still request a tagged model's parse while its hash is pending;
    // only publishing restored markup waits for the localStorage decision.
    assert.equal(hasPersistedMarkupEntryFor(model.id), 'pending');
    assert.equal(useViewerStore.getState().getMutationView(model.id), null,
      '#9621: hashing must not register a restore view before a decision, matching main');

    // Let the IFC-embedded restore's WASM parse land FIRST — the hash's
    // `arrayBuffer()` is still gated by `held`, so `hasPersistedMarkupEntryFor`
    // must still be reporting `'pending'` at this point.
    await act(async () => { release(); });
    await parseLanded(store);
    assert.deepEqual(
      useViewerStore.getState().measure2DResults,
      [],
      'the WASM parse finishing must not restore the IFC-embedded markup while localStorage\'s decision is still pending — it must wait',
    );

    // NOW let localStorage's hash resolve. No entry was ever saved for this
    // file, so the decision is "no saved entry" — the deferred IFC restore
    // may finally proceed.
    await act(async () => { held.release(); });
    await waitFor(() => useViewerStore.getState().measure2DResults.length === 1, 'the deferred IFC-embedded restore runs');
    const state = useViewerStore.getState();
    assert.equal(
      state.measure2DResults.length,
      1,
      'once localStorage resolves to "no saved entry", the deferred IFC-embedded restore must finally run',
    );
    assert.equal(state.measure2DResults[0].distance, 5);
  });

  it('#9621: a blank source does not request a worker or mutation view while its hash is pending', async () => {
    const held = fileWithHeldHash(31, 'blank-pending.ifc');
    const store = await parseFixture(fixture().replace('IfcLite:Markup:Measure', 'ordinary annotation'));
    const model: FederatedModel = {
      id: 'blank-pending', name: held.file.name, ifcDataStore: store, geometryResult: null,
      visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: held.file.size,
      sourceFile: held.file, idOffset: 0, maxExpressId: 0,
    };
    let posts = 0;
    __setOverlayWorkerFactoryForTest(() => ({
      postMessage() { posts++; }, terminate() {}, onmessage: null,
    }) as unknown as Worker);
    useViewerStore.setState({ models: new Map([[model.id, model]]) });
    await mount();
    await act(async () => { useViewerStore.getState().setActiveModel(model.id); });
    assert.equal(hasPersistedMarkupEntryFor(model.id), 'pending');
    assert.equal(posts, 0);
    assert.equal(useViewerStore.getState().getMutationView(model.id), null);
    await act(async () => { held.release(); });
    await waitFor(() => hasPersistedMarkupEntryFor(model.id) !== 'pending', 'blank hash settles');
    assert.equal(posts, 0, 'blank-source preflight still skips the worker after the decision');
    assert.equal(useViewerStore.getState().getMutationView(model.id), null);
    assert.deepEqual(useViewerStore.getState().measure2DResults, []);
  });
});

// #4153 / #9621. A cached source may inflate every block on the UI thread.
for (const cancel of [false, true]) {
  it(cancel ? 'unmount cancels the rest of a large source scan' : 'a split markup tag is found after yielding to input', async () => {
    const text = fixture();
    const padding = ' '.repeat(5 * 256 * 1024 - 4 - text.indexOf('IfcLite:Markup:'));
    const store = await parseFixture(text.replace('DATA;', 'DATA;' + padding));
    const held = fileWithHeldHash(41, 'large-markup.ifc');
    const model: FederatedModel = {
      id: 'large-markup', name: held.file.name, ifcDataStore: store, geometryResult: null,
      visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: held.file.size,
      sourceFile: held.file, idOffset: 0, maxExpressId: 0,
    };
    let posts = 0;
    let pending = false;
    const release = fakeWasmReplyWith(oneMeasureFlat(), () => { posts++; pending = true; });
    useViewerStore.setState({ models: new Map([[model.id, model]]) });
    await mount();
    const reads = mock.method(store.source, 'slice');
    try {
      act(() => { useViewerStore.getState().setActiveModel(model.id); });
      assert.equal(reads.mock.callCount(), 1, 'only the first chunk may run in the activation task');
      if (cancel) {
        const current = root!;
        act(() => current.unmount());
        root = null;
        await settle();
        assert.equal(reads.mock.callCount(), 1);
        assert.equal(posts, 0);
      } else {
        await waitFor(() => posts > 0, 'the tag crossing the block boundary requests a parse');
        assert.ok(reads.mock.callCount() >= 5);
        await act(async () => { release(); pending = false; });
        await parseLanded(store);
      }
    } finally {
      // A regression may start the worker before the first assertion.
      // Release it even on failure so the test never waits for its timeout.
      if (pending) await act(async () => { release(); });
      reads.mock.restore();
      await act(async () => { held.release(); });
    }
  });
}
