/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `tryRestoreDrawingMarkup`'s "never overwrite" guard — the rule
 * `useDrawingMarkupRestoreOnLoad.ts`'s module doc adopts for the
 * double-restore question against PR #4159's (separate, in-flight)
 * localStorage restore: whichever source populates the flat markup arrays
 * FIRST wins, and this restore path backs off rather than clobbering it.
 *
 * Calls `tryRestoreDrawingMarkup` bare, never wrapped in `act()` — it is a
 * plain synchronous function called from a raw store subscription in
 * production (`useDrawingMarkupRestoreOnLoad`'s effect and
 * `subscribeToParseCache` callback), not a React event handler, so
 * `act()`'s early effect-flush would test different timing than production
 * actually runs.
 */

import '@/test/setup-dom.js';
import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { settleLoadWindow } from '@/test/load-window';
import { markModelLoadEnded } from './modelLoadEnd.js';
import { createRoot } from 'react-dom/client';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store/index.js';
import { collectChangedModels } from '@/lib/export/model-changes.js';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse/index.js';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { readDrawingAnnotations, restoredDrawingAnnotations } from '@/lib/export/drawing-annotations';
import { __resetSymbolicAnnotationsCacheForTests, ensureParseFor, getParseFor } from './symbolic-parse-cache.js';
import {
  tryRestoreDrawingMarkup,
  useDrawingMarkupRestoreOnLoad,
  __resetDrawingMarkupRestoreForTests,
} from './useDrawingMarkupRestoreOnLoad.js';

const TAGGED_ANNOTATION_ID = 50;

function fixture(): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('markup-hook','',(''),(''),'','','');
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

async function parse(ifc = fixture()): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(ifc);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

async function seedStore(modelId: string, ifc = fixture()): Promise<IfcDataStore> {
  const store = await parse(ifc);
  const state = useViewerStore.getState();
  useViewerStore.setState({
    activeModelId: modelId,
    models: new Map([...state.models, [modelId, {
      id: modelId, name: 'hook.ifc', ifcDataStore: store, visible: true, loadedAt: 1,
    } as never]]),
    measure2DResults: [],
    polygonArea2DResults: [],
    textAnnotations2D: [],
    cloudAnnotations2D: [],
  } as never);
  return store;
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

/** Installs a fake worker that answers the NEXT request with `flat`, real production code (`parseSymbolicFlat`/`buildParseResult`) untouched otherwise — same technique `useSymbolicAnnotations.frameRace.test.ts` uses. Returns the restore function. */
function fakeWasmReplyWith(flat: ReturnType<typeof createEmptyFlatSymbolic>): () => void {
  let worker: HeldWorker | null = null;
  let request: { id: number } | null = null;
  const previous = __setOverlayWorkerFactoryForTest(() => {
    worker = { postMessage: (r) => { request = r; }, terminate() {}, onmessage: null };
    return worker as unknown as Worker;
  });
  return () => {
    const posted = request as { id: number } | null;
    const live = worker as HeldWorker | null;
    assert.ok(posted && live, 'the fake worker never received a request');
    live.onmessage?.({ data: { id: posted.id, ok: true, flat } });
    __setOverlayWorkerFactoryForTest(previous);
  };
}

describe('tryRestoreDrawingMarkup: never overwrites', () => {
  beforeEach(() => {
    __resetDrawingMarkupRestoreForTests();
    __resetSymbolicAnnotationsCacheForTests();
  });

  it('backs off when the markup fields are already populated (e.g. by a localStorage restore)', async () => {
    await seedStore('never-overwrite-1');
    const preExisting = [{ id: 'local-1', start: { x: 9, y: 9 }, end: { x: 1, y: 1 }, distance: 11.3 }];
    useViewerStore.setState({ measure2DResults: preExisting } as never);

    tryRestoreDrawingMarkup('never-overwrite-1');

    // Synchronous: `tryRestoreDrawingMarkup` checks emptiness before doing
    // any parse-cache work, so no await is needed to observe the backoff.
    assert.deepEqual(useViewerStore.getState().measure2DResults, preExisting);
  });

  it('does not retry a model it has already backed off for, even after the fields are cleared', async () => {
    const store = await seedStore('never-overwrite-2');
    useViewerStore.setState({ measure2DResults: [{ id: 'local-2', start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, distance: 1.4 }] } as never);
    tryRestoreDrawingMarkup('never-overwrite-2'); // marks the model as attempted, without writing

    // Something else (e.g. the user deleting their markup) clears the
    // fields afterwards. Even though the model DOES carry embedded markup
    // this session hasn't restored, a model already marked "attempted"
    // must stay backed off — run-once, not "run until non-empty".
    useViewerStore.setState({ measure2DResults: [] } as never);
    tryRestoreDrawingMarkup('never-overwrite-2');
    // Give any (unexpected) in-flight parse a chance to land before asserting.
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(getParseFor(store), undefined, 'a model already marked attempted should not trigger a parse');
    assert.deepEqual(useViewerStore.getState().measure2DResults, []);
  });
});

describe('tryRestoreDrawingMarkup: populates from a model with tagged annotations', () => {
  beforeEach(() => {
    __resetDrawingMarkupRestoreForTests();
    __resetSymbolicAnnotationsCacheForTests();
  });

  it('restores the tagged Measure2DResult once the parse lands, and does not duplicate on a second call', async () => {
    const store = await seedStore('populate-1');

    // A bare restore remains read-only until its parse arrives. Only the
    // mounted hook opts into requesting work after its metadata preflight.
    tryRestoreDrawingMarkup('populate-1');
    assert.deepEqual(useViewerStore.getState().measure2DResults, []);
    const release = fakeWasmReplyWith(oneMeasureFlat());
    ensureParseFor([store]);
    // ensureParseFor's request-dispatch is itself async (a microtask), so
    // let it reach the fake worker before releasing the reply.
    await new Promise((r) => setTimeout(r, 0));
    release();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(getParseFor(store), 'the parse should be cached by now');

    // A parse-cache notification (what `subscribeToParseCache` delivers in
    // production) re-invokes the restore; this time the fields are still
    // empty and the parse is ready, so it should write.
    tryRestoreDrawingMarkup('populate-1');

    const state = useViewerStore.getState();
    assert.equal(state.measure2DResults.length, 1);
    assert.equal(state.measure2DResults[0].distance, 5);

    // Calling it again (e.g. an unrelated federated-model parse notifying
    // every listener) must not duplicate or clobber what was just restored.
    tryRestoreDrawingMarkup('populate-1');
    assert.equal(useViewerStore.getState().measure2DResults.length, 1);
  });

  it('retries the parse when pending RTC metadata becomes explicit', async () => {
    const modelId = 'pending-rtc';
    await seedStore(modelId);
    const pending = useViewerStore.getState().models.get(modelId)!;
    useViewerStore.setState({
      models: new Map([[modelId, { ...pending, loadState: 'streaming-geometry', geometryResult: null }]]),
    } as never);

    let posts = 0;
    const previous = __setOverlayWorkerFactoryForTest(() => {
      const fake = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        onerror: null,
        onmessageerror: null,
        postMessage(request: { id: number }) {
          posts++;
          queueMicrotask(() => fake.onmessage?.({
            data: { id: request.id, ok: true, flat: createEmptyFlatSymbolic() },
          }));
        },
        terminate() {},
      };
      return fake as unknown as Worker;
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    function Probe(): null {
      useDrawingMarkupRestoreOnLoad();
      return null;
    }

    try {
      await act(async () => { root.render(createElement(Probe)); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      assert.equal(posts, 0, 'pending provenance must not parse in a guessed standalone frame');

      await act(async () => {
        const model = useViewerStore.getState().models.get(modelId)!;
        useViewerStore.setState({
          models: new Map([[modelId, {
            ...model,
            loadState: 'complete',
            geometryResult: {
              meshes: [],
              totalVertices: 0,
              totalTriangles: 0,
              coordinateInfo: {
                originShift: { x: 0, y: 0, z: 0 },
                originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
                shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
                hasLargeCoordinates: false,
                wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false },
              },
            },
          }]]),
        } as never);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      assert.equal(posts, 1, 'exact-frame publication must trigger the deferred parse');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      __setOverlayWorkerFactoryForTest(previous);
    }
  });
});

it('NEW-3: blank IFC restore never computes a spatial key or starts a worker', async () => {
  const store = await seedStore('blank-new3', fixture().replaceAll('IfcLite:Markup:Measure', 'OrdinaryAnnotation'));
  const mutationCountBefore = useViewerStore.getState().getModifiedEntityCount();
  let rendering = false;
  const sourceSlice = store.source.slice.bind(store.source);
  const reads = mock.method(store.source, 'slice', (start: number, end: number) => {
    assert.equal(rendering, false, 'source preflight must run outside React render');
    return sourceSlice(start, end);
  });
  const hierarchy = store.spatialHierarchy;
  Object.defineProperty(store, 'spatialHierarchy', { configurable: true, get() { throw new Error('blank restore requested spatial buckets'); } });
  try {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const Restore = () => {
      rendering = true;
      // Called on every render; the try only clears the probe flag if the hook throws.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      try { useDrawingMarkupRestoreOnLoad(); } finally { rendering = false; }
      return null;
    };
    await act(async () => root.render(createElement(Restore)));
    await act(async () => root.unmount());
    host.remove();
    const state = useViewerStore.getState();
    assert.equal(state.getMutationView('blank-new3'), null, 'blank restore does not register an inspection view');
    assert.equal(state.getModifiedEntityCount(), mutationCountBefore, 'the mutation badge count is unchanged');
    assert.equal(collectChangedModels(state).models.some(model => model.id === 'blank-new3'), false, 'blank model has nothing to export');
  } finally {
    reads.mock.restore();
    Object.defineProperty(store, 'spatialHierarchy', { configurable: true, value: hierarchy });
  }
});

const settledGeometry = {
  meshes: [], totalVertices: 0, totalTriangles: 0,
  coordinateInfo: {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    hasLargeCoordinates: false,
    wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false },
  },
};

/** Mount the restore hook with a fake overlay worker; returns the parse count and a teardown. */
async function mountRestore(): Promise<{ posts: () => number; sources: () => string[]; dispose: () => Promise<void> }> {
  let posts = 0;
  const sources: string[] = [];
  const previous = __setOverlayWorkerFactoryForTest(() => {
    const fake = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      onerror: null, onmessageerror: null,
      postMessage(request: { id: number; source?: { kind: string; bytes?: Uint8Array } }) {
        posts++;
        if (request.source?.kind === 'contiguous' && request.source.bytes) sources.push(new TextDecoder().decode(request.source.bytes));
        queueMicrotask(() => fake.onmessage?.({ data: { id: request.id, ok: true, flat: createEmptyFlatSymbolic() } }));
      },
      terminate() {},
    };
    return fake as unknown as Worker;
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  function Probe(): null { useDrawingMarkupRestoreOnLoad(); return null; }
  await act(async () => { root.render(createElement(Probe)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return {
    posts: () => posts,
    sources: () => sources,
    dispose: async () => {
      await act(async () => root.unmount());
      container.remove();
      __setOverlayWorkerFactoryForTest(previous);
      useViewerStore.setState({ geometryStreamingActive: false, loading: false });
      await settleLoadWindow();
    },
  };
}
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

it('load window: restore waits while its model loads, then parses once, for the final store', async () => {
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  await settleLoadWindow();
  const modelId = 'load-window';
  await seedStore(modelId);
  const seeded = useViewerStore.getState().models.get(modelId)!;
  // The model is loading when the window opens; its exact RTC frame is already
  // published, so nothing but the window blocks the parse.
  useViewerStore.setState({
    models: new Map([[modelId, { ...seeded, loadState: 'streaming-geometry', geometryResult: settledGeometry }]]),
    geometryStreamingActive: true,
  } as never);
  const probe = await mountRestore();
  try {
    assert.equal(probe.posts(), 0, 'early read: no parse (and no spatial key) while the model loads');
    // The full store replaces the partial one inside the window; distinct bytes, so the parse can be told apart.
    const full = await parse(fixture().replace("'markup-hook'", "'markup-hook-full'"));
    await act(async () => {
      useViewerStore.setState({
        models: new Map([[modelId, { ...seeded, ifcDataStore: full, loadState: 'hydrating-metadata', geometryResult: settledGeometry }]]),
      } as never);
    });
    await tick();
    assert.equal(probe.posts(), 0, 'the swap inside the window parses nothing');
    await act(async () => {
      useViewerStore.setState({
        models: new Map([[modelId, { ...seeded, ifcDataStore: full, loadState: 'complete', geometryResult: settledGeometry }]]),
        geometryStreamingActive: false,
      } as never);
      markModelLoadEnded(modelId); // settleLoadUi
    });
    await settleLoadWindow();
    await tick();
    assert.equal(probe.posts(), 1, 'settled: one restore parse; none for the superseded one');
    assert.equal(probe.sources().length, 1, 'the parse request carries its source');
    assert.ok(probe.sources()[0].includes("'markup-hook-full'"), 'the parse is of the final store\'s bytes');
  } finally {
    await probe.dispose();
  }
});

it('load window: a settled model\'s restore is not held while another model loads', async () => {
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  await settleLoadWindow();
  const modelId = 'settled-a';
  await seedStore(modelId);
  const seeded = useViewerStore.getState().models.get(modelId)!;
  useViewerStore.setState({
    models: new Map([[modelId, { ...seeded, loadState: 'complete', geometryResult: settledGeometry }]]),
  } as never);
  // Model B starts loading: the window opens with A already complete.
  useViewerStore.setState({ loading: true, geometryStreamingActive: true });
  const probe = await mountRestore();
  try {
    assert.equal(probe.posts(), 1, 'A is active and settled: its markup restores during B\'s load');
  } finally {
    await probe.dispose();
  }
});

it('load window: single-model cache hit restores nothing between the record turning complete and the UI settle', async () => {
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  await settleLoadWindow();
  const modelId = 'cache-hit';
  await seedStore(modelId);
  const seeded = useViewerStore.getState().models.get(modelId)!;
  useViewerStore.setState({ loading: true, models: new Map([[modelId, { ...seeded, loadState: 'pending' }]]) } as never);
  const probe = await mountRestore();
  try {
    // Finalize publication: the record reads complete with its RTC frame; the decode and the UI settle follow.
    await act(async () => {
      useViewerStore.setState({ models: new Map([[modelId, { ...seeded, loadState: 'complete', geometryResult: settledGeometry }]]) } as never);
    });
    await settleLoadWindow(); await tick();
    assert.equal(probe.posts(), 0, 'record complete, UI not settled: no restore parse');
    await act(async () => { useViewerStore.setState({ loading: false }); markModelLoadEnded(modelId); });
    await settleLoadWindow(); await tick();
    assert.equal(probe.posts(), 1, 'after the settled frame: one restore parse');
  } finally {
    await probe.dispose();
  }
});

for (const missing of ['entityIndex', 'byType', 'byId', 'getEntity'] as const) {
  it(`#10502: skips a loading/non-IFC store without ${missing} and retries when ready`, async () => {
    __resetDrawingMarkupRestoreForTests();
    __resetSymbolicAnnotationsCacheForTests();
    const modelId = `incomplete-${missing}`;
    const dimension = { id: 'ready-dimension', a: { x: 0, y: 0 }, b: { x: 4, y: 0 }, offset: 1, orientation: 'aligned' };
    const saved = JSON.stringify({ item: { kind: 'dimension', value: dimension }, plane: { axis: 'down', position: 1, flipped: false } });
    const source = fixture().replace('IfcLite:Markup:Measure', 'ordinary')
      .replace('ENDSEC;\nEND-ISO', `#60=IFCANNOTATION('0Annot000000000000060d',#4,'Dimension','${saved}','IfcLite:DrawingAnnotation:1',$,$);\nENDSEC;\nEND-ISO`);
    const store = await seedStore(modelId, source);
    useViewerStore.setState({ dimensions2D: [], tagAnnotations2D: [] });
    const target = missing === 'byType' || missing === 'byId' ? store.entityIndex : store;
    const descriptor = Object.getOwnPropertyDescriptor(target, missing)!;
    Reflect.deleteProperty(target, missing);
    try {
      assert.deepEqual(readDrawingAnnotations(store), []);
      assert.equal(restoredDrawingAnnotations(store, modelId), null);
      assert.doesNotThrow(() => tryRestoreDrawingMarkup(modelId, true));
      assert.equal(getParseFor(store), undefined, 'incomplete stores must not request a symbolic parse');
      assert.deepEqual(useViewerStore.getState().dimensions2D, []);
    } finally {
      Object.defineProperty(target, missing, descriptor);
    }
    tryRestoreDrawingMarkup(modelId, true);
    assert.deepEqual(useViewerStore.getState().dimensions2D, [dimension], 'skipping must not mark the loading model restored');
  });
}

it('#9296: mixed automatic annotations and saved markup both restore', async () => {
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  const saved = JSON.stringify({ item: { kind: 'dimension', value: { id: 'saved-dimension', a: { x: 0, y: 0 }, b: { x: 4, y: 0 }, offset: 1, orientation: 'aligned' } }, plane: { axis: 'down', position: 1, flipped: false }, paperScale: 50 });
  const mixed = fixture().replace('ENDSEC;\nEND-ISO', `#60=IFCANNOTATION('0Annot000000000000060d',#4,'Tag','${saved}','IfcLite:DrawingAnnotation:1',$,$);\nENDSEC;\nEND-ISO`);
  const store = await seedStore('mixed', mixed);
  useViewerStore.setState({ dimensions2D: [], tagAnnotations2D: [] });
  const release = fakeWasmReplyWith(oneMeasureFlat());
  ensureParseFor([store]);
  await new Promise(resolve => setTimeout(resolve, 0));
  release();
  await new Promise(resolve => setTimeout(resolve, 0));
  tryRestoreDrawingMarkup('mixed');
  assert.equal(useViewerStore.getState().measure2DResults.length, 1);
  assert.equal(useViewerStore.getState().dimensions2D[0]?.id, 'saved-dimension');
  assert.equal(useViewerStore.getState().drawing2DDisplayOptions.scale, 50, 'restore the authored paper scale');
  const { absorbedEmbeddedMarkupFor } = await import('@/lib/drawing2d-markup/drawing-markup-absorbed');
  assert.equal(absorbedEmbeddedMarkupFor('mixed').size, 2, 'both annotation generations keep persistent ownership');
});

it('#9296: restore reconciles saved and automatic copies of one measurement', async () => {
  __resetDrawingMarkupRestoreForTests();
  __resetSymbolicAnnotationsCacheForTests();
  const source = await seedStore('copy-source');
  useViewerStore.setState({ dimensions2D: [], tagAnnotations2D: [] });
  let release = fakeWasmReplyWith(oneMeasureFlat());
  ensureParseFor([source]);
  await new Promise(resolve => setTimeout(resolve, 0)); release();
  await new Promise(resolve => setTimeout(resolve, 0));
  const { restoreDrawingMarkupFromModel } = await import('@/lib/drawing2d-markup/drawing-markup-restore');
  const measure = restoreDrawingMarkupFromModel('copy-source')!.measure2DResults[0];
  for (const id of [measure.id, 'automatic-copy']) {
    const modelId = `copy-${id}`;
    const saved = JSON.stringify({ item: { kind: 'measure', value: { ...measure, id } }, plane: { axis: 'down', position: 1, flipped: false } });
    const mixed = fixture().replace('ENDSEC;\nEND-ISO', `#60=IFCANNOTATION('0Annot000000000000060d',#4,'Measurement','${saved}','IfcLite:DrawingAnnotation:1',$,$);\nENDSEC;\nEND-ISO`);
    const store = await seedStore(modelId, mixed);
    release = fakeWasmReplyWith(oneMeasureFlat());
    ensureParseFor([store]);
    await new Promise(resolve => setTimeout(resolve, 0)); release();
    await new Promise(resolve => setTimeout(resolve, 0));
    tryRestoreDrawingMarkup(modelId);
    assert.equal(useViewerStore.getState().measure2DResults.length, 1);
    assert.equal(useViewerStore.getState().measure2DResults[0].id, id, 'automatic payload preserves the editable identity');
  }
});
