/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A served cache entry that fails to decode falls to the next servable entry before the load parses (r4813414875).
 *
 * The lookup chooses from what it knows before any decode (`servableCacheEntries`), so with the compact code loaded it
 * serves the compact entry (`-cg`) and never reads the f32 one. If that entry's payload is corrupt, `loadFromCache`
 * rejects it and deletes it; the loader then looks up again and serves the f32 entry beside it. (With no f32 entry the
 * load parses: a row of the cache key matrix in `compactGeometryConfig.test.ts`.) An entry that fails the source check
 * (the file changed) does not fall to the f32 one, which a legacy entry's missing mtime would let serve stale geometry. A compact load needs a worker pool (`compactGeometryExpected`),
 * which node lacks, so the case stubs `Worker` for the load only; the compact code itself loads for real. Fixtures as
 * `useIfcLoader.cacheLookupRemoval`.
 */
import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { StringTable, EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder } from '@ifc-lite/data';
import { BinaryCacheWriter, computeSourceFingerprint, type CacheDataStore } from '@ifc-lite/cache';
import { posthog } from '@/lib/analytics';
import { advance } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { resolveLoadTessellationTier } from '@/store/constants.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import { getCached, setCached } from '../services/cacheService.js';
import { useIfcLoader } from './useIfcLoader.js';

/** A STEP file of an exact byte length; its interior is never parsed when a hit is served. */
function buildStepFile(name: string, targetBytes: number): File {
  const header = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
  const footer = new TextEncoder().encode('ENDSEC;\nEND-ISO-10303-21;\n');
  const bytes = new Uint8Array(targetBytes);
  bytes.set(header, 0);
  bytes.fill(0x20, header.length, targetBytes - footer.length);
  bytes.set(footer, targetBytes - footer.length);
  return new File([bytes], name);
}

/** Enough of a `CacheDataStore` for `BinaryCacheReader` to restore a store, so a primary hit serves (metadata only). */
function buildMinimalCacheDataStore(): CacheDataStore {
  const strings = new StringTable();
  const entityBuilder = new EntityTableBuilder(1, strings);
  entityBuilder.add(1, 'IfcProject', 'guid-project', 'Test Project', '', '', false, false);
  return {
    schema: 1,
    entityCount: 1,
    strings,
    entities: entityBuilder.build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: new RelationshipGraphBuilder().build(),
  };
}

/** Store `payload` under `key` as an `ArrayBuffer` (fake-indexeddb does not clone happy-dom's `Blob`; see cacheHitSpans). */
async function storePayloadAsArrayBuffer(key: string, payload: ArrayBuffer): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('ifc-lite-cache');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('models', 'readwrite');
    const store = tx.objectStore('models');
    const get = store.get(key);
    get.onsuccess = () => {
      const entry = get.result as Record<string, unknown> | undefined;
      assert.ok(entry, `setCached must have written an entry for ${key}`);
      store.put({ ...entry, buffer: payload });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

/** The loader's key for this buffer, compact (`-cg`) or f32, from the same helpers and store fields. */
function cacheKeyFor(buffer: ArrayBuffer, compact: boolean): string {
  const state = useViewerStore.getState();
  return buildGeometryCacheKey(buffer.byteLength, computeSourceFingerprint(buffer).hex, state.mergeLayers, undefined,
    state.geometryMode === 'fast', resolveLoadTessellationTier(buffer.byteLength / (1024 * 1024), state.geometryMode), compact);
}

/**
 * A worker that fails to start: its presence is what matters (`canRunWorkerPool`), and every worker client on the load
 * path must already survive a worker error (e.g. the source-identity hash falls back to `undefined`). A worker that
 * never answered would hang those awaits instead.
 */
class FailingWorker {
  onmessage: unknown = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private readonly errorListeners = new Set<(event: { message: string }) => void>();
  postMessage(): void {
    queueMicrotask(() => {
      const event = { message: 'no workers in this test' };
      this.onerror?.(event);
      for (const listener of this.errorListeners) listener(event);
    });
  }
  terminate(): void {}
  addEventListener(type: string, listener: (event: { message: string }) => void): void { if (type === 'error') this.errorListeners.add(listener); }
  removeEventListener(type: string, listener: (event: { message: string }) => void): void { if (type === 'error') this.errorListeners.delete(listener); }
}

let hookApi: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  hookApi = useIfcLoader();
  return null;
}
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let captured: Array<Record<string, unknown>> = [];
let fileSerial = 0;
const realCapture = posthog.capture;
const globals = globalThis as { Worker?: unknown };
const realWorker = globals.Worker;
const realConcurrency = Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency');

beforeEach(async () => {
  hookApi = null;
  captured = [];
  posthog.capture = ((event: string, props?: Record<string, unknown>) => {
    if (event === 'ifc_model_loaded') captured.push({ ...(props ?? {}) });
    return undefined;
  }) as typeof posthog.capture;
  globals.Worker = FailingWorker;
  if (!((navigator.hardwareConcurrency ?? 1) > 1)) Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4, configurable: true });
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
  assert.ok(hookApi, 'the hook must expose loadFile');
});

afterEach(async () => {
  posthog.capture = realCapture;
  globals.Worker = realWorker;
  if (realConcurrency) Object.defineProperty(navigator, 'hardwareConcurrency', realConcurrency);
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

/**
 * Seed a compact entry beside a legacy f32 one (no mtime, so the source check cannot see a change), load the file, and
 * report what happened. `compact`: a corrupt payload, or a valid one whose stored mtime says the file changed since.
 */
async function loadBesideF32(name: string, compact: 'corrupt' | 'source changed') {
  const file = buildStepFile(name, CACHE_SIZE_THRESHOLD + 4096 + 512 * fileSerial++); // its own length, so its own keys
  const buffer = await file.arrayBuffer();
  assert.equal(compactGeometryExpected('primary', buffer.byteLength), true, 'with a worker pool this is a compact load');
  const compactKey = cacheKeyFor(buffer, true), f32Key = cacheKeyFor(buffer, false);
  const entry = await new BinaryCacheWriter().write(buildMinimalCacheDataStore(), undefined, buffer, { includeGeometry: false, omitSourceHash: true });
  const compactPayload = compact === 'corrupt' ? new Uint8Array(4096).fill(0xa5).buffer : entry as ArrayBuffer;
  await setCached(compactKey, compactPayload, file.name, buffer.byteLength, buffer, compact === 'corrupt' ? undefined : { lastModified: file.lastModified + 5000 });
  await storePayloadAsArrayBuffer(compactKey, compactPayload);
  await setCached(f32Key, entry as ArrayBuffer, file.name, buffer.byteLength, buffer);
  await storePayloadAsArrayBuffer(f32Key, entry as ArrayBuffer);
  let parsed = false; // the parse a miss falls to announces itself
  const unsubscribe = useViewerStore.subscribe((state) => { if (state.progress?.phase === 'Starting geometry streaming') parsed = true; });
  const start = captured.length;
  try {
    const servedHit = () => captured.slice(start).some((p) => p.load_path === 'cache');
    // Not awaited to the end: a load that parses would run on the failing stub pool. Its first parse step is enough.
    let settled = false;
    void hookApi!.loadFile(file, { kind: 'primary', modelId: `model-${name}` }).finally(() => { settled = true; });
    for (let i = 0; i < 400 && !servedHit() && !parsed && !settled; i++) await act(async () => { await advance(5); });
    for (let i = 0; i < 200 && !servedHit() && !parsed; i++) await advance(5);
    globals.Worker = realWorker; // the lookups are done: nothing after them may start the stub pool
    return { served: servedHit(), parsed, compactLeft: await getCached(compactKey), f32Left: await getCached(f32Key) };
  } finally {
    unsubscribe();
  }
}

describe('useIfcLoader: a served cache entry that fails to decode', () => {
  it('falls to the f32 entry beside a corrupt compact entry, with no parse', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    const { served, parsed, compactLeft, f32Left } = await loadBesideF32('decode-fallback-f32.ifc', 'corrupt');
    assert.equal(compactLeft, null, 'the compact entry was served and its decode rejected it (deleted)');
    assert.equal(served, true, 'the f32 entry was served');
    assert.equal(parsed, false, 'and the file was not parsed');
    assert.ok(f32Left, 'the f32 entry is kept');
  });

  // CodeRabbit r4813937674: an entry that fails the source check means the file changed. A legacy f32 entry has no mtime
  // or hash for that check to compare, so it is not tried: the load parses.
  it('a compact entry that fails the source check does not fall to a legacy f32 entry', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    const { served, parsed, compactLeft } = await loadBesideF32('decode-fallback-stale.ifc', 'source changed');
    assert.equal(compactLeft, null, 'the stale compact entry was deleted by the source check');
    assert.equal(served, false, 'the legacy f32 entry was not served');
    assert.equal(parsed, true, 'the load parses');
  });
});
