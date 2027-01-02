/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The WASM half of the #2388 geometry attribution, driven for real: the real
 * `loadFile` runs a blank model to completion on a stream whose `complete`
 * event carries CSG diagnostics, and the `ifc_model_loaded` event that leaves
 * the `posthog.capture` seam must carry them (the capture moved to
 * `ingest/wasmLoadTelemetry.ts` in #13379). Values no default can produce, so a
 * capture site that dropped the diagnostics cannot pass. The fidelity inputs, the
 * retry flag, the skipped elements and the notices the stream raises go the same way.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Blob as NativeBlob } from 'node:buffer';
import { act } from 'react';
import { GeometryProcessor, type CoordinateInfo, type GeometryDiagnostics, type MeshData, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { posthog } from '@/lib/analytics';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { waitFor } from '@/test/render.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';
import { installRealCacheCompressionTransport } from '@/test/cache-compression-transport.js';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo: CoordinateInfo = { originalBounds: bounds, shiftedBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
const mesh: MeshData = { expressId: 31, positions: Float32Array.of(0,0,0,1,0,0,0,1,0), normals: new Float32Array(9), indices: Uint32Array.of(0,1,2), color: [0.6,0.6,0.6,1] };
const diagnostics: GeometryDiagnostics = {
  schemaVersion: 6, totalCsgFailures: 7, productsWithFailures: 3, hostsWithOpenings: 0,
  classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
  failuresByReason: [{ reason: 'disjoint-cutter', count: 5 }, { reason: 'degenerate', count: 2 }], silentNoOps: 2,
  rectFast: { fired: 0, openingsCut: 0, deferHostNotBox: 0, deferNotThrough: 0, deferOffFace: 0, deferNearEdge: 0, deferNoOpenings: 0 },
  worstHosts: [],
};

type LoadOptions = NonNullable<Parameters<NonNullable<typeof hook>['loadFile']>[2]>;
type CompleteEvent = Extract<StreamingGeometryEvent, { type: 'complete' }>;

/** One real load over a stream of these events: its `ifc_model_loaded` payloads and the notices shown. */
async function loadOver(
  { complete = {}, before = [], options }: { complete?: Partial<CompleteEvent>; before?: StreamingGeometryEvent[]; options?: LoadOptions } = {},
): Promise<{ payload: Record<string, unknown>; infos: string[]; errors: string[] }> {
  assert.ok(hook);
  const captured: Array<Record<string, unknown>> = [];
  const infos: string[] = [], errors: string[] = [];
  mock.method(posthog, 'capture', (...[event, props]: Parameters<typeof posthog.capture>) => {
    if (event === 'ifc_model_loaded') captured.push({ ...(props ?? {}) });
    return undefined;
  });
  mock.method(toast, 'info', (message: string) => { infos.push(message); });
  mock.method(toast, 'error', (message: string) => { errors.push(message); });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 1 };
    yield* before;
    yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 1 };
    yield { type: 'complete', coordinateInfo, totalMeshes: 1, diagnostics, ...complete };
  });
  await act(async () => hook?.loadFile(blankFile('METRE'), { kind: 'primary' }, options));
  await waitFor(() => captured.length > 0, 'the WASM load must capture ifc_model_loaded');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].load_path, 'wasm');
  return { payload: captured[0], infos, errors };
}

it('#2388 the WASM ifc_model_loaded event carries the complete event\'s CSG diagnostics', { skip }, async () => {
  const { payload } = await loadOver();
  assert.equal(payload.total_csg_failures, 7);
  assert.equal(payload.csg_products_with_failures, 3);
  assert.equal(payload.csg_silent_no_ops, 2);
  assert.equal(payload.csg_top_failure_reason, 'disjoint-cutter');
});

// Two loads that differ in every input, so no constant at the capture site satisfies both.
for (const { geometryMode, options, tier, skipSmallCuts, retry } of [
  { geometryMode: 'fast', options: { tierOverride: 'lowest', isResourceRetry: true }, tier: 'lowest', skipSmallCuts: true, retry: true },
  { geometryMode: 'exact', options: undefined, tier: 'medium', skipSmallCuts: false, retry: false },
] as const) {
  it(`#2388 the WASM event states the fidelity a ${retry ? 'retried ' : ''}${geometryMode} load ran with`, { skip }, async () => {
    useViewerStore.setState({ geometryMode });
    const { payload } = await loadOver({ options });
    assert.equal(payload.tessellation_tier, tier);
    assert.equal(payload.skip_small_cuts, skipSmallCuts);
    assert.equal(payload.is_resource_retry, retry);
  });
}

it('#4884 elements the stream skipped reach both the event and the user', { skip }, async () => {
  const { payload, infos } = await loadOver({ complete: { skippedHungElements: {
    expressIds: [812, 9041, 9042], byType: [{ ifcType: 'IFCBEAM', count: 2 }, { ifcType: 'IFCWALL', count: 1 }],
  } } });
  assert.equal(payload.hung_elements_skipped, 3);
  assert.equal(payload.hung_element_types, 'IFCBEAM:2,IFCWALL:1');
  assert.equal(infos.filter((message) => /loaded without 3 elements .*\(IFCBEAM, IFCWALL\)/.test(message)).length, 1, infos.join('\n'));
});

it('#8341 the user is told how many type definitions the stream omitted', { skip }, async () => {
  const { infos } = await loadOver({ complete: { omittedTypeRecords: 3 } });
  assert.equal(infos.filter((message) => /3 type definitions could not be read/.test(message)).length, 1, infos.join('\n'));
});

it('#7678 a refused length unit is shown as an error', { skip }, async () => {
  const { errors } = await loadOver({ before: [{ type: 'unitRefused' }] });
  assert.equal(errors.filter((message) => /has an unusable length unit/.test(message)).length, 1, errors.join('\n'));
});

it('an ordinary load raises none of these notices', { skip }, async () => {
  const { payload, infos, errors } = await loadOver();
  assert.equal(payload.hung_elements_skipped, undefined);
  assert.deepEqual([...infos, ...errors].filter((message) => /loaded without|could not be read|length unit/.test(message)), []);
});

it('#16104 reopening a cache-sized file after a partial unit refusal replays the notice instead of serving cache', { skip }, async (t) => {
  const priorBlob = globalThis.Blob;
  Reflect.set(globalThis, 'Blob', NativeBlob);
  t.after(() => { Reflect.set(globalThis, 'Blob', priorBlob); });
  const transport = installRealCacheCompressionTransport();
  t.after(() => transport.dispose());

  assert.ok(hook);
  const baseText = await blankFile('METRE').text();
  const makeCacheableFile = (name: string, padExtra: number) => {
    const padded = baseText.replace(/ENDSEC;\s*END-ISO-10303-21;/, ' '.repeat(CACHE_SIZE_THRESHOLD + padExtra) + '$&');
    const bytes = new TextEncoder().encode(padded);
    assert.ok(bytes.byteLength >= CACHE_SIZE_THRESHOLD, 'padded file must reach cache threshold');
    return () => new File([bytes], name, { lastModified: 4321 });
  };

  let beforeEvents: StreamingGeometryEvent[] = [];
  const captured: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  mock.method(posthog, 'capture', (...[event, props]: Parameters<typeof posthog.capture>) => {
    if (event === 'ifc_model_loaded') captured.push({ ...(props ?? {}) });
    return undefined;
  });
  mock.method(toast, 'error', (message: string) => { errors.push(message); });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 1 };
    yield* beforeEvents;
    yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 1 };
    yield { type: 'complete', coordinateInfo, totalMeshes: 1, diagnostics };
  });

  const waitForWrite = async (id: string) => {
    if (useViewerStore.getState().models.get(id)?.cacheState !== 'writing') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { stop(); reject(new Error('Cache write did not finish')); }, 60_000);
      const stop = useViewerStore.subscribe(({ models }) => {
        if (models.get(id)?.cacheState === 'writing') return;
        clearTimeout(timer);
        stop();
        resolve();
      });
    });
  };

  const openAndWait = async (file: File) => {
    const beforeCount = captured.length;
    await act(async () => hook?.loadFile(file, { kind: 'primary' }));
    await waitFor(() => captured.length > beforeCount, 'load must capture ifc_model_loaded');
    const modelId = useViewerStore.getState().activeModelId;
    assert.ok(modelId);
    await waitForWrite(modelId);
    return { payload: captured.at(-1)!, model: useViewerStore.getState().models.get(modelId)! };
  };

  // Positive control: an ordinary cache-sized file writes to IDB and reopens from cache.
  const cleanFile = makeCacheableFile('clean-reopen.ifc', 0);
  const firstClean = await openAndWait(cleanFile());
  assert.equal(firstClean.payload.load_path, 'wasm');
  await act(async () => { useViewerStore.getState().clearAllModels(); });
  const secondClean = await openAndWait(cleanFile());
  assert.equal(secondClean.payload.load_path, 'cache');
  assert.equal(secondClean.model.cacheState, 'hit');
  await act(async () => { useViewerStore.getState().clearAllModels(); });

  // Mixed-unit partial refusal with surviving meshes: skip cache so reopening repeats the notice.
  beforeEvents = [{ type: 'unitRefused', partial: true }];
  const mixedFile = makeCacheableFile('mixed-partial-reopen.ifc', 64);
  const firstMixed = await openAndWait(mixedFile());
  assert.equal(firstMixed.payload.load_path, 'wasm');
  assert.equal(firstMixed.model.cacheState, 'none');
  assert.equal(errors.filter((message) => /One or more projects.*unusable length unit/.test(message)).length, 1, errors.join('\n'));

  await act(async () => { useViewerStore.getState().clearAllModels(); });
  const secondMixed = await openAndWait(mixedFile());
  assert.equal(secondMixed.payload.load_path, 'wasm');
  assert.equal(secondMixed.model.cacheState, 'none');
  assert.equal(errors.filter((message) => /One or more projects.*unusable length unit/.test(message)).length, 2, errors.join('\n'));
});
