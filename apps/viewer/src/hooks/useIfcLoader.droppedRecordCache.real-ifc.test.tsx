/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { after, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Blob as NativeBlob } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { act, useRef, type RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { BinaryCacheReader, computeSourceFingerprint } from '@ifc-lite/cache';
import { getCached, deleteCached } from '@/services/cacheService.js';
import { useViewerStore } from '@/store';
import { instancedShardDrops } from '@/store/instancedShardQueue';
import { useInstancedShardDrain } from '@/components/viewer/useInstancedShardDrain';
import { cleanup, render } from '@/test/render.js';
import { resolveLoadTessellationTier } from '@/store/constants.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { toast } from '@/components/ui/toast';
import { GeometryStreamState } from './ingest/geometryStreamState.js';
import { buildGeometryCacheKey } from './geometryCacheKey.js';
import { compactGeometryExpected } from '../utils/compactGeometryLoad.js';
import * as harness from '@/test/blank-ifc-loader-harness.js';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { installRealCacheCompressionTransport } from '@/test/cache-compression-transport.js';

const priorBlob = globalThis.Blob;
Reflect.set(globalThis, 'Blob', NativeBlob);
after(() => { Reflect.set(globalThis, 'Blob', priorBlob); });
const fixture = new URL('../../../../tests/models/ara3d/C20-Institute-Var-2.ifc', import.meta.url);
const skip = !existsSync(fixture) ? 'Run pnpm fixtures for a real model large enough to cache.' : harness.skip;

/**
 * A model the scanner reported short warns when it loads, but its store used
 * to be cached like any other, so the next open was a cache hit that restored
 * it without the warning. Like a recovered load (#4884) or omitted type
 * records (#8341), it is not cached, so every open re-parses and warns
 * (#12226 review). A real 10.8 MB model with one record cut off before its ';'.
 */
it('a model with a dropped record warns and is not cached, so a reopen warns again', { skip }, async () => {
  const text = readFileSync(fixture, 'latin1');
  const end = text.lastIndexOf('ENDSEC;');
  const bytes = new Uint8Array(Buffer.from(`${text.slice(0, end)}#99999999=IFCWALL('0Dropped0000000000000a',$,'d',$,$,$,$,$,$)\n${text.slice(end)}`, 'latin1'));
  const { notices, stored } = await loadAndWatchCache(bytes, 'C20-dropped.ifc', { expect: 'no write' });
  assert.equal(stored, null);
  assert.ok(notices.some(n => n.startsWith('C20-dropped.ifc loaded with missing records')), notices.join(' | '));
});

/** The viewport's drain, on the renderer the load uses. */
function Drain() {
  useInstancedShardDrain({ rendererRef: useRef(getGlobalRenderer()), isInitialized: true, gpuRecoveryEpoch: 0, geometryKernel: 'exact', geometry: null,
    cameraFittedRef: useRef(true), cameraSnapshotRef: useRef(null), geometryBoundsRef: useRef({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }),
    finalBoundsRefittedRef: useRef(true), lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null) });
  return null;
}

/** Adds one more part to the first geometry batch of the next load, so the load queues it and a cache write would store it. */
function addPartToStream(part: ArrayBuffer): void {
  let added = false;
  const { addBatch } = GeometryStreamState.prototype;
  mock.method(GeometryStreamState.prototype, 'addBatch', function (this: GeometryStreamState, ...[event, received]: Parameters<typeof addBatch>) {
    if (added) return addBatch.call(this, event, received);
    added = true;
    addBatch.call(this, { ...event, instancedShards: [...event.instancedShards ?? [], part] }, received);
  });
}

type Gone = 'removed' | 'cleared';
for (const [when, { drawn = true, gone, federated }] of Object.entries<{ drawn?: boolean; gone?: Gone; federated?: boolean }>({
  'once it is drawn': {},
  'when it is removed before the write': { gone: 'removed' },
  'when every model is cleared before the write': { gone: 'cleared' },
  'when it is removed before the part was ever read': { gone: 'removed', drawn: false },
  'when every model is cleared before the part was ever read': { gone: 'cleared', drawn: false },
  'when it loads as a federated model': { federated: true },
})) {
  it(`a model with a part that could not be read is not cached ${when}`, { skip }, async () => {
    const before = instancedShardDrops().unreadable;
    addPartToStream(new ArrayBuffer(12));
    try {
      const { stored } = await loadAndWatchCache(new Uint8Array(readFileSync(fixture)), 'C20-unreadable-part.ifc',
        { expect: 'refusal', mount: drawn ? () => { render(<Drain />); } : undefined, gone, federated });
      assert.equal(stored, null);
      assert.equal(instancedShardDrops().unreadable, before + (drawn ? 1 : 0));
    } finally { cleanup(); }
  });
}

// The same added part, readable: without this, the cases above would also pass if nothing were ever cached here.
for (const federated of [false, true]) {
  it(`a ${federated ? 'federated ' : ''}model whose added part can be read is cached with that part`, { skip }, async () => {
    const part = buildShardBytes(6);
    addPartToStream(part);
    try {
      const { stored } = await loadAndWatchCache(new Uint8Array(readFileSync(fixture)), 'C20-readable-part.ifc',
        { expect: 'write', mount: () => { render(<Drain />); }, federated });
      assert.ok(stored, 'the model is cached');
      const { geometry } = await new BinaryCacheReader().read(stored instanceof ArrayBuffer ? stored : await stored.arrayBuffer());
      assert.ok(geometry?.instancedShards?.some(shard => Buffer.from(shard).equals(Buffer.from(part))), 'the stored copy holds the part');
    } finally { cleanup(); }
  });
}

interface WatchOptions {
  /** What ends the wait: the stored copy, the refusal of an unreadable part, or (nothing to wait for) a fixed time. */
  expect: 'write' | 'refusal' | 'no write';
  mount?: () => void;
  gone?: Gone;
  federated?: boolean;
}

/** Load the file, wait for the decision on its cache write, and return the notices shown and the copy stored. */
async function loadAndWatchCache(bytes: Uint8Array<ArrayBuffer>, name: string, { expect, mount, gone, federated = false }: WatchOptions): Promise<{ notices: string[]; stored: Blob | ArrayBuffer | null }> {
  const file = new File([bytes], name, { lastModified: 4321 });
  const state = useViewerStore.getState();
  const key = buildGeometryCacheKey(bytes.length, computeSourceFingerprint(bytes).hex,
    state.mergeLayers, undefined, state.geometryMode === 'fast',
    resolveLoadTessellationTier(bytes.length / (1024 * 1024), state.geometryMode), compactGeometryExpected(federated ? 'federated' : 'primary', bytes.length));
  const notices: string[] = [];
  mock.method(toast, 'info', (message: string) => { notices.push(message); });
  let writes = 0, refusals = 0;
  const { log, error } = console;
  const logMock = mock.method(console, 'log', (...args: unknown[]) => { if (String(args[0]).includes('Starting cache write')) writes++; log(...args); });
  const errorMock = mock.method(console, 'error', (...args: unknown[]) => { if (String(args[0]).startsWith('[instancedShardsReadable]')) refusals++; error(...args); });
  // A settled scene, so a cache write would start straight after finalize.
  let busy = gone !== undefined; // holds the write back until the model is gone
  const scene = new Proxy({ hasQueuedMeshes: () => busy, hasStreamingFragments: () => false,
    isFinalizeInProgress: () => false, drainColdTier: async () => {} } as Record<string, unknown>, {
    get: (target, k) => (k === 'then' ? undefined : typeof k === 'string' && k in target ? target[k] : () => undefined),
  });
  const renderer = new Proxy({ getScene: () => scene, getGPUDevice: () => ({}) } as Record<string, unknown>, {
    get: (target, k) => (k === 'then' ? undefined : typeof k === 'string' && k in target ? target[k] : () => undefined),
  }) as unknown as Renderer;
  setGlobalRendererRef({ current: renderer } as RefObject<Renderer | null>);
  const transport = installRealCacheCompressionTransport();
  try {
    await deleteCached(key);
    mount?.();
    if (gone) {
      const stop = useViewerStore.subscribe((s) => {
        if (!busy || !s.activeModelId || s.models.get(s.activeModelId)?.loadState !== 'complete') return;
        busy = false;
        if (gone === 'removed') s.removeModel(s.activeModelId); else s.clearAllModels();
      });
      await act(async () => harness.hook?.loadFile(file, { kind: 'primary' }));
      stop();
      assert.equal(busy, false, 'the model was complete, then taken away');
    } else if (federated) await harness.load(file, 'federated-model');
    else assert.equal((await harness.load(file)).loadState, 'complete');
    let stored: Blob | ArrayBuffer | null = null;
    const deadline = performance.now() + (expect === 'no write' ? 15000 : 60000);
    while (performance.now() < deadline && !stored && !(expect === 'refusal' && refusals > 0)) {
      if (expect !== 'write') assert.equal(writes, 0, 'an incomplete model starts no cache write');
      stored = (await getCached(key))?.buffer ?? null;
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    // A write that a refusal failed to stop starts in the same turn, so it shows here however slow the machine is.
    assert.equal(writes, expect === 'write' ? 1 : 0, 'cache writes started');
    if (expect === 'refusal') assert.ok(refusals > 0, 'the load asked whether its parts can be read');
    return { notices, stored };
  } finally {
    setGlobalRendererRef({ current: null } as RefObject<Renderer | null>);
    await transport.dispose();
    await deleteCached(key);
    logMock.mock.restore();
    errorMock.mock.restore();
  }
}
