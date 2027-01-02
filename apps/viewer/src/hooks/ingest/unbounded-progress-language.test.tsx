/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Progress texts of large-file local streaming follow the viewer language while scripts still read English (#14777). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { act } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { StatusBar } from '@/components/viewer/StatusBar.js';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index.js';
import { driveFullBackgroundScan } from '@/lib/unbounded/unbounded-scan-driver.js';
import type { ScanReply } from '@/lib/unbounded/unbounded-scan-protocol.js';
import { useViewerStore } from '@/store/index.js';
import { MemoryOpfs, MemoryStorageWorker } from '@/test/memory-opfs.js';
import { cleanup, render, settle, waitFor } from '@/test/render.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

Object.assign(globalThis, { __APP_VERSION__: '0.0.0-test' });
const TAGS = ['de', 'fr', 'it', 'ru'] as const;
const state = () => useViewerStore.getState();

const previousRenderer = getGlobalRenderer();
const gpuDesc = Object.getOwnPropertyDescriptor(navigator, 'gpu');
const storageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');
const workerDesc = Object.getOwnPropertyDescriptor(globalThis, 'Worker');

before(async () => {
  for (const tag of TAGS) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
});

afterEach(() => {
  cleanup();
  act(() => {
    setLocale('en');
    state().setLoading(false);
    state().setProgress(null);
    state().setError(null);
    state().clearAllModels();
  });
  setGlobalRendererRef({ current: previousRenderer });
  for (const [key, desc] of [['gpu', gpuDesc], ['storage', storageDesc]] as const) {
    if (desc) Object.defineProperty(navigator, key, desc);
    else Reflect.deleteProperty(navigator, key);
  }
  if (workerDesc) Object.defineProperty(globalThis, 'Worker', workerDesc);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

it('#14726 the status bar follows the streamed index after the preview releases the loading UI', async () => {
  const root = render(<StatusBar />);
  const status = () => root.querySelector('footer > div > span')?.textContent;
  act(() => {
    state().setLoading(false);
    state().upsertModel({
      id: 'large', name: 'large.ifc', ifcDataStore: null, geometryResult: null,
      visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 13,
      idOffset: 0, maxExpressId: 0xffffffff, loadState: 'complete', isUnboundedStreaming: true,
      metadataLoadState: 'bootstrapping', geometryLoadState: 'streaming', interactiveReady: false,
    });
  });
  await settle();
  assert.equal(status(), 'Indexing IFC file…');
  act(() => { setLocale('de'); });
  await settle();
  assert.equal(status(), 'IFC-Datei wird indiziert…');
  act(() => {
    setLocale('en');
    state().updateModel('large', { metadataLoadState: 'lazy', interactiveReady: true });
  });
  await settle();
  assert.equal(status(), 'Ready');
  act(() => { state().updateModel('large', { loadState: 'error', metadataLoadState: 'error' }); });
  await settle();
  assert.equal(status(), 'Failed');
  act(() => { state().clearAllModels(); });
  await settle();
  assert.equal(status(), 'Ready');
});

it('#14777 loadUnboundedIfc cold-start header progress translates live and keeps English phase', async () => {
  const opfs = new MemoryOpfs();
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      persisted: async () => true,
      persist: async () => true,
      estimate: async () => ({ quota: 1e10, usage: 0 }),
      getDirectory: async () => ({}),
    },
  });
  let scoutWorkerStarted = false;
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    value: class {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      private readonly storageWorker = new MemoryStorageWorker(opfs);
      constructor() {
        this.storageWorker.onmessage = (ev) => this.onmessage?.(ev);
      }
      postMessage(msg: { kind?: string; id?: number }, transfer: Transferable[] = []) {
        if (msg?.kind === 'scout') {
          scoutWorkerStarted = true;
          return;
        }
        this.storageWorker.postMessage(msg as Parameters<MemoryStorageWorker['postMessage']>[0], transfer);
      }
      terminate() {
        this.storageWorker.terminate();
      }
    },
  });
  const renderer = {
    getGPUDevice: () => ({}),
    getPipeline: () => ({}),
    getExternalTileLayer: () => null,
    getScene: () => undefined,
  } as unknown as Renderer;
  setGlobalRendererRef({ current: renderer });

  const abort = new AbortController();
  const root = render(<StatusBar />);
  act(() => { state().setLoading(true); });

  const loadPromise = loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'large.ifc'),
    modelId: 'large',
    signal: abort.signal,
    isCurrent: () => !abort.signal.aborted,
    begin: () => {
      state().upsertModel({
        id: 'large', name: 'large.ifc', ifcDataStore: null, geometryResult: null,
        visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 13,
        idOffset: 0, maxExpressId: 0xffffffff, loadState: 'streaming-geometry', isUnboundedStreaming: true,
      });
      state().setLoading(true);
    },
    publish: () => {},
    settle: () => {},
    onError: () => {},
  });

  try {
    await waitFor(() => Boolean(scoutWorkerStarted && state().progress), 'cold-start scout emits header progress');
    const expected = {
      en: 'Reading the IFC header and first products…',
      de: 'IFC-Kopfdaten und erste Bauteile werden gelesen…',
      fr: 'Lecture de l’en-tête IFC et des premiers éléments…',
      it: 'Lettura dell’intestazione IFC e dei primi elementi…',
      ru: 'Чтение заголовка IFC и первых элементов…',
    };
    for (const [tag, text] of Object.entries(expected)) {
      act(() => setLocale(tag));
      await settle();
      assert.ok(root.textContent?.includes(text), `${tag}: ${root.textContent}`);
    }
    assert.equal(state().progress?.phase, expected.en);
  } finally {
    abort.abort();
    await loadPromise.catch(() => { /* swallow-ok: test aborts mid-scout */ });
  }
});

it('#14777 background scan indexing and OPFS merge phases translate across locales', async () => {
  type Options = Parameters<typeof driveFullBackgroundScan>[0];
  const controller = new AbortController();
  const index = new EntityBlockIndex();
  index.appendBatch(Uint32Array.of(1), Uint32Array.of(7), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(4));
  const blocks = index.finalize();

  let scanStarted!: () => void;
  const started = new Promise<void>((resolve) => { scanStarted = resolve; });
  const acks: Array<() => void> = [];
  const worker: Options['worker'] = {
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    postMessage(msg) {
      if (msg.kind === 'scanFull') scanStarted();
    },
    terminate() {},
  };
  let committedLengthScale: number | undefined;
  const opfs: Options['opfs'] = {
    deferAbortForRollback() { return undefined; },
    async beginCold() { return { folder: 'm_i18n-test' }; },
    appendScan() {
      return new Promise<void>((ack) => { acks.push(ack); });
    },
    async writeCachedTile() { return true; },
    async finalizeCold({ manifestBase }) { committedLengthScale = manifestBase.lengthScale; },
    async invalidate() {},
  };

  const root = render(<StatusBar />);
  act(() => { state().setLoading(true); });

  const empty = new Uint32Array();
  const scanPromise = driveFullBackgroundScan({
    worker,
    opfs,
    signal: controller.signal,
    fingerprint: 'i18n-test',
    file: new File(['0123456789'], 'site.ifc'),
    scout: {
      schema: 'IFC4', lengthScale: 1, planeAngleToRadians: 1, unitReports: [], rtcZup: [0, 0, 0], needsShift: false,
      blocks, preamble: new TextEncoder().encode('DATA;'), firstProductIds: empty, repMapIds: empty,
      voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty, matKeys: empty, matVals: empty,
      typeKeys: empty, typeVals: empty,
      window0BoundsMin: [0, 0, 0], window0BoundsMax: [0, 0, 0],
    },
    onProgress(phase, percent) {
      act(() => { state().setProgress({ ...phase, percent }); });
    },
  });

  await started;
  const send = (data: ScanReply) => worker.onmessage?.(new MessageEvent('message', { data }));

  // Singular: 1 entity
  send({ kind: 'scanBatch', batch: { propKeys: Uint32Array.of(1), propVals: Uint32Array.of(2) }, bytesScanned: 2, totalEntities: 1 });
  acks.shift()?.();
  const singular = {
    en: 'Indexing 1 entity…',
    de: '1 Entität wird indiziert…',
    fr: 'Indexation : 1 entité…',
    it: 'Indicizzazione: 1 entità…',
    ru: 'Индексация (1 сущность)…',
  };
  for (const [tag, text] of Object.entries(singular)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `singular ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, singular.en);

  // Plural: 42 entities
  send({ kind: 'scanBatch', batch: { propKeys: Uint32Array.of(3), propVals: Uint32Array.of(4) }, bytesScanned: 4, totalEntities: 42 });
  acks.shift()?.();
  const plural = {
    en: 'Indexing 42 entities…',
    de: '42 Entitäten werden indiziert…',
    fr: 'Indexation : 42 entités…',
    it: 'Indicizzazione: 42 entità…',
    ru: 'Индексация (42 сущности)…',
  };
  for (const [tag, text] of Object.entries(plural)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `plural ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, plural.en);

  // Exact million: triggers CLDR "many" in French (d’entités) and Italian (di entità) with locale grouping
  send({ kind: 'scanBatch', batch: { propKeys: Uint32Array.of(5), propVals: Uint32Array.of(6) }, bytesScanned: 6, totalEntities: 1_000_000 });
  acks.shift()?.();
  const million = {
    en: 'Indexing 1,000,000 entities…',
    de: '1.000.000 Entitäten werden indiziert…',
    fr: 'Indexation : 1\u202f000\u202f000 d’entités…',
    it: 'Indicizzazione: 1.000.000 di entità…',
    ru: 'Индексация (1\u00a0000\u00a0000 сущностей)…',
  };
  for (const [tag, text] of Object.entries(million)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `million ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, million.en);

  // Grouped non-million > 1M: locale grouping + "other" in French/Italian (bytesScanned === file.size)
  send({ kind: 'scanBatch', batch: { propKeys: Uint32Array.of(7), propVals: Uint32Array.of(8) }, bytesScanned: 10, totalEntities: 1_234_567 });
  acks.shift()?.();
  const grouped = {
    en: 'Indexing 1,234,567 entities…',
    de: '1.234.567 Entitäten werden indiziert…',
    fr: 'Indexation : 1\u202f234\u202f567 entités…',
    it: 'Indicizzazione: 1.234.567 entità…',
    ru: 'Индексация (1\u00a0234\u00a0567 сущностей)…',
  };
  for (const [tag, text] of Object.entries(grouped)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `grouped ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, grouped.en);

  // Duplicate-record replay pass: translates across all five locales while keeping English `phase`
  for (const ack of acks) ack();
  acks.length = 0;
  send({ kind: 'scanReplay' });
  await waitFor(() => acks.length > 0, 'replay reset ack queued');
  acks.shift()?.();
  await settle();
  send({ kind: 'scanBatch', batch: { propKeys: Uint32Array.of(9), propVals: Uint32Array.of(10) }, bytesScanned: 10, totalEntities: 1_234_567 });
  acks.shift()?.();
  const replaying = {
    en: 'Rebuilding the IFC index with the final record definitions…',
    de: 'IFC-Index wird mit den endgültigen Datensatzdefinitionen neu aufgebaut …',
    fr: 'Reconstruction de l’index IFC avec les définitions finales des enregistrements…',
    it: 'Ricostruzione dell’indice IFC con le definizioni finali dei record…',
    ru: 'Перестроение индекса IFC по последним определениям записей…',
  };
  for (const [tag, text] of Object.entries(replaying)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `replay ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, replaying.en);

  // Merge OPFS indices phase
  for (const ack of acks) ack();
  send({
    kind: 'scanComplete',
    result: {
      totalEntities: 1_234_567, totalProducts: 0, truncatedRecordCount: 0, oversizedIdCount: 0,
      stripeHashes: ['0000000000000000'], knownRepMapIds: empty,
      blocks, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [0, 0, 0],
      spatialTree: { nodes: [], truncated: false },
      shadowedRecords: new File([new Uint8Array(1)], 'shadowed.bin'),
      replayUnits: { lengthScale: 0.001, planeAngleToRadians: 1, unitReports: [] },
    },
  });
  await scanPromise;
  assert.equal(committedLengthScale, 0.001, '#15458 the merged index uses replay units instead of the scout scale');

  const merging = {
    en: 'Merging external OPFS indices…',
    de: 'Externe OPFS-Indizes werden zusammengeführt…',
    fr: 'Fusion des index OPFS externes…',
    it: 'Unione degli indici OPFS esterni…',
    ru: 'Объединение внешних индексов OPFS…',
  };
  for (const [tag, text] of Object.entries(merging)) {
    act(() => setLocale(tag));
    await settle();
    assert.ok(root.textContent?.includes(text), `merge ${tag}: ${root.textContent}`);
  }
  assert.equal(state().progress?.phase, merging.en);
});
