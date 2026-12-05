/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model removed while its cache lookup is in flight is not restored from the cache, on a primary or a federated load.
 *
 * The lookup awaits IndexedDB (twice when a compact load falls back to the f32 key) and may wait on the compact code.
 * A removal during those awaits bumps the model's shard-supply epoch (`discardInstancedShards(modelId)`); the hit
 * compares against the epoch taken before the lookup, so it is superseded instead of adopting the removed model's
 * entry. The removal is made inside the lookup's own IndexedDB read (`IDBObjectStore.get` on `models`), so it lands
 * exactly in that window. Fixtures and the payload re-store are those of `useIfcLoader.cacheHitSpans.test.tsx`.
 */
import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { StringTable, EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder } from '@ifc-lite/data';
import { BinaryCacheWriter, computeSourceFingerprint, type CacheDataStore } from '@ifc-lite/cache';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { posthog } from '@/lib/analytics';
import { advance } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { CACHE_SIZE_THRESHOLD } from '@/utils/ifcConfig.js';
import { resolveLoadTessellationTier } from '@/store/constants.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import { setCached } from '../services/cacheService.js';
import { useIfcLoader } from './useIfcLoader.js';

/** A STEP file of an exact byte length; its interior is never parsed (a hit is served before any parse). */
function buildStepFile(name: string, targetBytes: number): File {
  const header = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n");
  const footer = new TextEncoder().encode('ENDSEC;\nEND-ISO-10303-21;\n');
  const bytes = new Uint8Array(targetBytes);
  bytes.set(header, 0);
  bytes.fill(0x20, header.length, targetBytes - footer.length);
  bytes.set(footer, targetBytes - footer.length);
  return new File([bytes], name);
}

/** Enough of a `CacheDataStore` for `BinaryCacheReader` to restore a store, so the hit serves rather than misses. */
function buildMinimalCacheDataStore(): CacheDataStore {
  const strings = new StringTable();
  const entityBuilder = new EntityTableBuilder(2, strings);
  entityBuilder.add(1, 'IfcProject', 'guid-project', 'Test Project', '', '', false, false);
  entityBuilder.add(2, 'IfcWall', 'guid-wall', 'Wall', '', '', true, false);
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

/** Re-store the payload as an `ArrayBuffer`: fake-indexeddb does not clone happy-dom's `Blob` (see cacheHitSpans). */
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

/** The key `loadFile` looks up for a `kind` load in this environment, from the same helpers and store fields. */
function cacheKeyFor(buffer: ArrayBuffer, kind: 'primary' | 'federated'): string {
  const state = useViewerStore.getState();
  return buildGeometryCacheKey(buffer.byteLength, computeSourceFingerprint(buffer).hex, state.mergeLayers, undefined,
    state.geometryMode === 'fast', resolveLoadTessellationTier(buffer.byteLength / (1024 * 1024), state.geometryMode),
    compactGeometryExpected(kind, buffer.byteLength));
}

/** One triangle of the wall, the geometry a federated entry needs. */
const ONE_MESH = {
  meshes: [{ expressId: 2, positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2]), color: [0.5, 0.5, 0.5, 1], ifcType: 'IFCWALL', geometryClass: 0 } as MeshData],
  totalVertices: 3, totalTriangles: 1,
  coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }, hasLargeCoordinates: false } satisfies CoordinateInfo,
};

let fileSerial = 0;
let hookApi: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  hookApi = useIfcLoader();
  return null;
}
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let captured: Array<Record<string, unknown>> = [];
const realCapture = posthog.capture;
const realGet = IDBObjectStore.prototype.get;

beforeEach(async () => {
  hookApi = null;
  captured = [];
  posthog.capture = ((event: string, props?: Record<string, unknown>) => {
    if (event === 'ifc_model_loaded') captured.push({ ...(props ?? {}) });
    return undefined;
  }) as typeof posthog.capture;
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Probe />); });
  assert.ok(hookApi, 'the hook must expose loadFile');
});

afterEach(async () => {
  IDBObjectStore.prototype.get = realGet;
  posthog.capture = realCapture;
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

/** Seed a servable entry for `name`, load it as `modelId` (removing the model during the lookup when asked), and report whether the hit was served. */
async function loadSeeded(name: string, modelId: string, removeDuringLookup: boolean, kind: 'primary' | 'federated' = 'primary', seed = true): Promise<{ served: boolean; removedInLookup: boolean; registered: boolean; parsed: boolean }> {
  const file = buildStepFile(name, CACHE_SIZE_THRESHOLD + 4096 + 512 * fileSerial++); // its own length, so its own cache key: no test reads another's entry
  const buffer = await file.arrayBuffer();
  const key = cacheKeyFor(buffer, kind);
  if (seed) {
    // A primary hit serves a metadata-only entry; a federated hit decodes the entry's geometry, so its entry carries one mesh.
    const entry = kind === 'primary'
      ? await new BinaryCacheWriter().write(buildMinimalCacheDataStore(), undefined, buffer, { includeGeometry: false, omitSourceHash: true })
      : await new BinaryCacheWriter().write(buildMinimalCacheDataStore(), ONE_MESH, buffer, { includeGeometry: true, omitSourceHash: true });
    await setCached(key, entry as ArrayBuffer, file.name, buffer.byteLength, buffer);
    await storePayloadAsArrayBuffer(key, entry as ArrayBuffer);
  }
  let parsed = false; // the parse a miss falls to announces itself
  const unsubscribe = useViewerStore.subscribe((state) => { if (state.progress?.phase === 'Starting geometry streaming') parsed = true; });

  let removedInLookup = false;
  if (removeDuringLookup) {
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      if (this.name === 'models' && query === key && !removedInLookup) {
        removedInLookup = true;
        discardInstancedShards(modelId); // the user removes the model while its entry is being read
      }
      return realGet.call(this, query);
    };
  }
  const start = captured.length;
  try {
    await act(async () => { await hookApi!.loadFile(file, { kind, modelId }); });
    const servedHit = () => captured.slice(start).some((p) => p.load_path === 'cache');
    for (let i = 0; i < (seed ? 200 : 20) && !servedHit() && !parsed; i++) await advance(5);
    return { served: servedHit(), removedInLookup, registered: useViewerStore.getState().models.has(modelId), parsed };
  } finally {
    unsubscribe();
  }
}

describe('useIfcLoader: a model removed during its cache lookup', () => {
  it('serves the entry when nothing happens during the lookup (the control)', async () => {
    const { served } = await loadSeeded('lookup-control.ifc', 'model-control', false);
    assert.equal(served, true, 'the seeded entry is a servable hit');
  });

  it('is not restored from the cache: the hit is superseded', async () => {
    const { served, removedInLookup } = await loadSeeded('lookup-removed.ifc', 'model-removed', true);
    assert.equal(removedInLookup, true, 'the removal landed inside the lookup read');
    assert.equal(served, false, 'the removed model was not adopted from its cache entry');
  });

  // The federated arm reads its entry through `loadFederatedFromCache`, which takes no epoch of its own: the loader's
  // one guard (`removedSinceLookup`) covers it, before the read and through it (r4813215826).
  it('federated: serves the entry when nothing happens during the lookup (the control)', async () => {
    const { served, registered } = await loadSeeded('lookup-federated-control.ifc', 'model-federated-control', false, 'federated');
    assert.equal(served, true, 'the seeded entry is a servable federated hit');
    assert.equal(registered, true);
  });

  it('federated: is not restored from the cache either', async () => {
    const { served, removedInLookup, registered } = await loadSeeded('lookup-federated-removed.ifc', 'model-federated-removed', true, 'federated');
    assert.equal(removedInLookup, true, 'the removal landed inside the lookup read');
    assert.equal(served, false, 'the removed model was not adopted from its cache entry');
    assert.equal(registered, false, 'and it was not registered again');
  });

  // A lookup can miss after a removal (a kept `-cg` entry whose compact code then stalled): the miss is superseded too,
  // not parsed for the removed model (r4813247549). With no entry, the lookup's one read is a miss.
  it('a miss parses when nothing happens during the lookup (the control)', async () => {
    const { served, parsed } = await loadSeeded('lookup-miss-control.ifc', 'model-miss-control', false, 'primary', false);
    assert.equal(served, false);
    assert.equal(parsed, true, 'an ordinary miss falls back to the parse');
  });

  it('a miss after a removal during the lookup parses nothing', async () => {
    const { served, parsed, removedInLookup } = await loadSeeded('lookup-miss-removed.ifc', 'model-miss-removed', true, 'primary', false);
    assert.equal(removedInLookup, true, 'the removal landed inside the lookup read');
    assert.equal(served, false);
    assert.equal(parsed, false, 'the removed model is not parsed');
  });
});
