/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `loadFromCache` must never write into the ACTIVE model slot once a newer load
 * owns it (PR #2301).
 *
 * The window is real and wide: the caller awaits `getCached` (IndexedDB), then
 * this function awaits the Blob materialization, `reader.read`, and — worst —
 * one `readChunk` PLUS an event-loop yield per geometry chunk. Anything the
 * function writes after those awaits (progress, the streaming flag, geometry
 * batches, instanced shards, the data store) lands in whatever model is active
 * *at that moment*, which for a superseded load is the file the user just
 * opened. The symptom is the new model blanking and then repopulating with the
 * previous file's geometry and properties.
 *
 * These tests drive the real function against a real multi-chunk v13 cache
 * buffer and flip the injected `isStale` predicate at each point where the
 * window opens, asserting that NOTHING moved afterwards. The two controls at
 * the bottom are what keep the fix honest: "guard everything" would satisfy
 * every staleness assertion here by breaking cache loads outright, so a
 * non-stale load must still write the full set, and a corrupt entry must still
 * report the plain miss that sends the caller to a fresh parse.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Blob as NativeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  StringTable,
  EntityTableBuilder,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  RelationshipType,
} from '@ifc-lite/data';
import {
  BinaryCacheWriter,
  openGeometryChunksV13,
  SectionType,
  BinaryCacheReader,
  type CacheDataStore,
} from '@ifc-lite/cache';
import type { MeshData, CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { discardInstancedShards, instancedShardDrops, subscribeInstancedShards } from '@/store/instancedShardQueue';
import { useViewerStore } from '@/store';
import { buildShardBytes, loseInstancedPart } from '@/test/instanced-shard-fixture';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { loadFederatedCacheHit } from './ifcCacheDecode.js';
import { getCached, setCached } from '@/services/cacheService';
import { useIfcCache, type CacheResult, type CacheLoadResult } from './useIfcCache.js';

// ─── Fixture: a cache entry whose geometry spans SEVERAL chunks ──────────
//
// Chunking is spatial (a 32m grid cell per chunk, then a soft byte cap), so
// three tiny meshes 1000m apart give three chunks for a few hundred bytes —
// the cheap way to get the per-chunk `await` + yield the race needs. The
// `chunks.length >= 3` assertion below pins that: if chunking ever changed and
// collapsed these into one chunk, the between-chunks tests would silently stop
// testing anything.

function mesh(expressId: number, at: [number, number, number]): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.5, 0.25, 0.125, 1],
    ifcType: 'IFCWALL',
    geometryClass: 0,
    origin: at,
  };
}

const MESHES: MeshData[] = [
  mesh(4, [0, 0, 0]),
  mesh(5, [1000, 0, 0]),
  mesh(6, [2000, 0, 0]),
];

const COORD_INFO: CoordinateInfo = {
  originShift: { x: 0, y: 0, z: 0 },
  originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2001, y: 1, z: 0 } },
  shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2001, y: 1, z: 0 } },
  hasLargeCoordinates: false,
  wasmRtcFrame: { x: 5_000_000, y: -0, z: 407, needsShift: false },
};

const SOURCE_TEXT = [
  'ISO-10303-21;',
  'HEADER;',
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('guid-project');",
  "#3=IFCBUILDING('guid-building');",
  "#4=IFCWALL('guid-wall-1');",
  "#5=IFCWALL('guid-wall-2');",
  "#6=IFCWALL('guid-wall-3');",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

function buildCacheDataStore(): CacheDataStore {
  const strings = new StringTable();
  const entityBuilder = new EntityTableBuilder(10, strings);
  entityBuilder.add(1, 'IfcProject', 'guid-project', 'Test Project', '', '', false, false);
  entityBuilder.add(3, 'IfcBuilding', 'guid-building', 'Test Building', '', '', false, false);
  entityBuilder.add(4, 'IfcWall', 'guid-wall-1', 'Wall 1', '', '', true, false);
  entityBuilder.add(5, 'IfcWall', 'guid-wall-2', 'Wall 2', '', '', true, false);
  entityBuilder.add(6, 'IfcWall', 'guid-wall-3', 'Wall 3', '', '', true, false);
  const relationshipBuilder = new RelationshipGraphBuilder();
  relationshipBuilder.addEdge(3, 4, RelationshipType.ContainsElements, 100);
  relationshipBuilder.addEdge(3, 5, RelationshipType.ContainsElements, 101);
  relationshipBuilder.addEdge(3, 6, RelationshipType.ContainsElements, 102);
  return {
    schema: 1,
    entityCount: 5,
    strings,
    entities: entityBuilder.build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: relationshipBuilder.build(),
  };
}

/** GPU-instancing payloads: one the loader can decode, and one it cannot. */
const SHARD_BYTES = buildShardBytes(6);
const UNREADABLE_SHARD = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;

/**
 * Build the real v13 cache buffer the loader would have written.
 *
 * `withShards` defaults ON so the instanced-shard append (an active-slot write
 * that sat BELOW the old post-loop guard) is actually exercised. The truncation
 * fixtures turn it off: the shards section is written after the geometry one,
 * so with shards present a truncated tail would corrupt the shards instead of
 * a geometry chunk and never reach the chunk loop's error path.
 */
async function buildCacheEntry(
  options: { withGeometry?: boolean; withShards?: boolean; shards?: ArrayBuffer[] } = {},
): Promise<CacheResult> {
  const { withGeometry = true, withShards = true, shards = [SHARD_BYTES] } = options;
  const sourceBuffer = new TextEncoder().encode(SOURCE_TEXT).buffer as ArrayBuffer;
  const buffer = await new BinaryCacheWriter().write(
    buildCacheDataStore(),
    withGeometry
      ? {
          meshes: MESHES,
          totalVertices: 9,
          totalTriangles: 3,
          coordinateInfo: COORD_INFO,
          instancedShards: withShards ? shards : undefined,
        }
      : undefined,
    sourceBuffer,
    { includeGeometry: withGeometry, omitSourceHash: true },
  );
  return { buffer, sourceBuffer };
}

function openGeometry(buffer: ArrayBuffer) {
  const header = new BinaryCacheReader().readHeader(buffer);
  const section = header.sections.find((s) => s.type === SectionType.Geometry);
  assert.ok(section, 'the fixture must carry a geometry section');
  return { open: openGeometryChunksV13(buffer, section.offset, header.version), section };
}

/** How many geometry chunks the fixture entry actually holds. */
function chunkCountOf(buffer: ArrayBuffer): number {
  return openGeometry(buffer).open.chunks.length;
}

/**
 * Corrupt chunk 1's payload in-place while retaining valid outer section bounds
 * so metadata validation succeeds, chunk 0 decodes and lands cleanly, and
 * chunk 1 throws during streaming decode.
 */
function corruptSecondChunk(buffer: ArrayBuffer): ArrayBuffer {
  const { open, section } = openGeometry(buffer);
  assert.ok(open.chunks.length >= 2, 'need at least two chunks to corrupt the second');
  const first = open.chunks[0];
  const second = open.chunks[1];
  assert.ok(
    second.byteOffset >= first.byteOffset + first.byteLength,
    'chunk 0 must be stored entirely before chunk 1',
  );
  const copy = buffer.slice(0);
  new Uint8Array(copy, section.offset + second.byteOffset, second.byteLength).fill(0xff);
  return copy;
}

// ─── Harness: the real hook, rendered ────────────────────────────────────

type LoadFromCache = ReturnType<typeof useIfcCache>['loadFromCache'];

let root: Root | null = null;
let loadFromCache: LoadFromCache | null = null;

function Probe() {
  loadFromCache = useIfcCache().loadFromCache;
  return null;
}

/** Shards the cache path queued for the renderer (outside the store since NEW-1). No drain runs here. */
const queuedShards: Array<{ modelId: string }> = [];
subscribeInstancedShards((event) => {
  if (event.kind === 'enqueued') for (const modelId of event.modelIds) queuedShards.push({ modelId });
  else queuedShards.length = 0;
});

/** Progress/streaming/geometry/shards/store — the whole active-slot surface. */
function snapshot() {
  const s = useViewerStore.getState();
  return {
    geometryMeshIds: (s.geometryResult?.meshes ?? []).map((m) => m.expressId),
    geometryResultIsNull: s.geometryResult === null,
    shards: queuedShards.length > 0 ? [...queuedShards] : null,
    ifcDataStore: s.ifcDataStore,
    progress: s.progress,
    streaming: s.geometryStreamingActive,
  };
}

/** The state a newer load has already painted into the active slot. */
const NEWER_LOADS_GEOMETRY: GeometryResult = {
  meshes: [mesh(999, [0, 0, 0])],
  totalVertices: 3,
  totalTriangles: 1,
  coordinateInfo: COORD_INFO,
};
const NEWER_LOADS_PROGRESS = { phase: 'Newer load in flight', percent: 42 };

/**
 * Seed the store as the NEWER load left it — geometry painted, its own progress
 * line up, its stream still open. Every staleness assertion below is then
 * "this is untouched", which is exactly the user-visible contract: the file the
 * user just opened must not flicker back to the previous one.
 */
function seedNewerLoadState() {
  useViewerStore.setState({
    geometryResult: NEWER_LOADS_GEOMETRY,
    ifcDataStore: null,
    progress: { ...NEWER_LOADS_PROGRESS },
    geometryStreamingActive: true,
  });
  discardInstancedShards();
}

/**
 * The assertion for a load that started LIVE and was superseded mid-stream.
 *
 * Such a load legitimately owned the slot for its first two writes — the
 * "Loading from cache" progress line and the `setGeometryResult(null)` reset,
 * both of which happen before any await — so those two are not violations. What
 * must not happen afterwards is everything the streamed section writes: further
 * geometry, shards, the data store, the per-chunk / completion progress lines,
 * and lowering the newer load's streaming flag.
 */
function assertStreamAbandoned(result: CacheLoadResult, expectedMeshCount: number) {
  const after = snapshot();
  assert.equal(result.success, false, 'a superseded load must not report success');
  assert.equal(
    after.geometryMeshIds.length,
    expectedMeshCount,
    'no further geometry chunk may be appended after supersession',
  );
  assert.equal(after.shards, null, 'instanced shards must not be appended');
  assert.equal(after.ifcDataStore, null, 'the IFC data store must not be written');
  assert.equal(after.streaming, true, "the newer load's streaming flag must not be lowered");
  assert.equal(
    after.progress?.phase,
    'Loading from cache',
    'no progress past the pre-supersession line may be posted',
  );
}

function assertNothingMoved(before: ReturnType<typeof snapshot>, result: CacheLoadResult) {
  const after = snapshot();
  assert.equal(result.success, false, 'a superseded load must not report success');
  assert.deepEqual(after.geometryMeshIds, before.geometryMeshIds, 'geometry must not move');
  assert.equal(after.shards, before.shards, 'instanced shards must not move');
  assert.equal(after.ifcDataStore, before.ifcDataStore, 'the IFC data store must not move');
  assert.deepEqual(after.progress, before.progress, 'progress must not move');
  assert.equal(after.streaming, before.streaming, 'the streaming flag must not move');
}

beforeEach(async () => {
  loadFromCache = null;
  seedNewerLoadState();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Probe />);
  });
  assert.ok(loadFromCache, 'the hook must expose loadFromCache');
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  // The shard queue is module state outside the store: a shard one test left
  // undrained must not appear in the next test's snapshot.
  discardInstancedShards();
  useViewerStore.setState({
    geometryResult: null,
    ifcDataStore: null,
    geometryStreamingActive: false,
    activeModelId: null,
    models: new Map(),
  });
});

type ViewerModels = ReturnType<typeof useViewerStore.getState>['models'];

async function load(entry: CacheResult, isStale: () => boolean, trace?: import('@ifc-lite/load-trace').LoadTrace, cacheKey?: string): Promise<CacheLoadResult> {
  // useIfcLoader upserts the primary model (making it active) before it calls
  // loadFromCache, and appendGeometryBatch only files meshes under a known or
  // active model (#4922). Register it the same way here, or every chunk is dropped.
  useViewerStore.setState({
    activeModelId: 'model-old',
    models: new Map([['model-old', { id: 'model-old', geometryResult: null }]]) as unknown as ViewerModels,
  });
  let result!: CacheLoadResult;
  await act(async () => {
    result = await loadFromCache!(entry, 'old.ifc', 'model-old', cacheKey, undefined, isStale, trace);
  });
  return result;
}

describe('loadFromCache — a superseded load writes nothing (#2301)', () => {
  it('the fixture really does span several geometry chunks', async () => {
    const entry = await buildCacheEntry();
    assert.ok(
      chunkCountOf(entry.buffer as ArrayBuffer) >= 3,
      'the between-chunks tests are meaningless with a single chunk',
    );
  });

  it('supersession BEFORE the first cache state write leaves everything alone', async () => {
    // The caller awaited `getCached`; by the time this runs a newer load owns
    // the slot. Not even the "Loading from cache" progress line may land.
    const entry = await buildCacheEntry();
    const before = snapshot();
    const result = await load(entry, () => true);
    assertNothingMoved(before, result);
  });

  it('supersession while the entry is being read never opens a stream', async () => {
    // Flip the predicate on the very first progress write — i.e. after the
    // entry guard passed but before the awaited `reader.read` resolves. The
    // streaming flag is global active-model state, so a superseded load must
    // not raise it: `useGeometryStreaming` would then be waiting on a stream
    // that belongs to nobody.
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let stale = false;
    const unsubscribe = useViewerStore.subscribe((s) => {
      if (s.progress?.phase === 'Loading from cache') stale = true;
    });
    try {
      const result = await load(entry, () => stale);
      assert.ok(stale, 'the supersession must actually have been triggered');
      const after = snapshot();
      assert.equal(result.success, false, 'a superseded load must not report success');
      assert.equal(after.streaming, false, 'a superseded load must not open a geometry stream');
      assert.equal(after.geometryMeshIds.length, 0, 'no geometry may be appended');
      assert.equal(after.shards, null, 'instanced shards must not be appended');
      assert.equal(after.ifcDataStore, null, 'the IFC data store must not be written');
    } finally {
      unsubscribe();
    }
  });

  it('supersession BETWEEN geometry chunks stops the stream mid-flight', async () => {
    // The window between raising the streaming flag and the first append holds
    // no store write at all (it is one `await readChunk`), so there is no state
    // change to hang the flip on — the predicate is driven by call ORDER
    // instead: call 1 is the entry guard, call 2 the pre-stream guard, call 3
    // the in-loop guard for chunk 0. Supersession therefore lands strictly
    // inside the loop, and ONLY the in-loop guard can catch it.
    //
    // The premise is asserted, not assumed: the streaming flag starts down and
    // must be UP afterwards, which proves the two earlier guards let this load
    // through and the loop really was entered.
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let calls = 0;
    const result = await load(entry, () => ++calls >= 3);
    assert.ok(calls >= 3, 'the in-loop guard must have been reached');
    assert.equal(result.superseded, true, 'the result says superseded, so the loader never reparses (r4655016554)');
    // Not one chunk may land: the flip happens while `readChunk(0)` is still in
    // flight, so the very first append is already superseded.
    assertStreamAbandoned(result, 0);
  });

  it('supersession AFTER a chunk landed appends no further chunk, shards or store', async () => {
    // The harsher interleaving: chunk 0 is already in the scene when the newer
    // load takes over. The old load cannot un-append it, but it must append
    // nothing MORE — no later chunk, no shards, no data store, no completion
    // progress — and it must not lower the newer load's streaming flag.
    const entry = await buildCacheEntry();
    // Start from an empty scene so "chunk 0 landed" is unambiguous.
    useViewerStore.setState({ geometryResult: null });
    let stale = false;
    const unsubscribe = useViewerStore.subscribe((s) => {
      if (s.geometryResult && s.geometryResult.meshes.length > 0) stale = true;
    });
    let result: CacheLoadResult;
    try {
      result = await load(entry, () => stale);
    } finally {
      unsubscribe();
    }
    assert.ok(stale, 'at least one chunk must have landed before supersession');
    // Each fixture mesh sits in its own spatial cell, so chunk 0 carries
    // exactly one — and chunks 1..n must never follow it.
    assertStreamAbandoned(result, 1);
  });

  it('a superseded load that then hits a corrupt chunk does not blank the new model', async () => {
    // The partial-geometry rollback in the chunk-loop `catch` is an active-slot
    // write too. On a superseded load the partial geometry in the store is the
    // NEWER model's, so rolling it back would blank the file the user is
    // looking at — and this load's own fallback reparse is abandoned anyway.
    const entry = await buildCacheEntry({ withShards: false });
    const corrupted = corruptSecondChunk(entry.buffer as ArrayBuffer);
    useViewerStore.setState({ geometryResult: null });
    let stale = false;
    const unsubscribe = useViewerStore.subscribe((s) => {
      if (s.geometryResult && s.geometryResult.meshes.length > 0) stale = true;
    });
    let result: CacheLoadResult;
    try {
      result = await load({ ...entry, buffer: corrupted }, () => stale);
    } finally {
      unsubscribe();
    }
    assert.ok(stale, 'a chunk must have landed before the corrupted one threw');
    assert.equal(result.success, false);
    // Whatever is in the slot at this point belongs to the load that owns it,
    // not to this one — it must still be there.
    assert.equal(
      snapshot().geometryResultIsNull,
      false,
      'a superseded load must not roll back geometry it no longer owns',
    );
  });

  it('supersession on a metadata-only entry does not write the store either', async () => {
    // The no-geometry branch is the `else` of the geometry branch, so it sees
    // NEITHER of the guards that branch carries — yet it still crosses the
    // awaited `reader.read` (and the Blob materialization), and it writes both
    // the data store and progress.
    //
    // Supersession has to land AFTER the entry guard or that guard catches it
    // and this branch is never reached, so the predicate goes by call order:
    // call 1 is the entry guard, call 2 is this branch's own guard. The
    // "Loading from cache" progress line below is the premise check — it only
    // exists if the entry guard let this load through.
    const entry = await buildCacheEntry({ withGeometry: false });
    useViewerStore.setState({ ifcDataStore: null });
    let calls = 0;
    const result = await load(entry, () => ++calls >= 2);
    assert.ok(calls >= 2, "the no-geometry branch's guard must have been reached");
    const after = snapshot();
    assert.equal(result.success, false, 'a superseded load must not report success');
    assert.equal(
      after.progress?.phase,
      'Loading from cache',
      'the entry guard must have let this load through (otherwise this proves nothing)',
    );
    assert.equal(after.ifcDataStore, null, 'the IFC data store must not be written');
  });
});

describe('loadFromCache — a model discarded and re-added while its hit loads (#10888)', () => {
  it('r4655425393 a discard inside the metadata decode (isStale false) publishes no metadata into the re-added model', async () => {
    const { NOOP_LOAD_TRACE } = await import('@ifc-lite/load-trace');
    // A metadata-only entry: no pre-stream re-check follows, so only the after-metadata check can refuse it.
    const entry = await buildCacheEntry({ withGeometry: false });
    useViewerStore.setState({ ifcDataStore: null } as never);
    const trace = Object.create(NOOP_LOAD_TRACE) as typeof NOOP_LOAD_TRACE;
    trace.span = ((name: string, fn: () => unknown, attrs?: Record<string, unknown>) => {
      if (name === 'cache.decode') discardInstancedShards('model-old'); // the model is removed while its metadata decodes
      return NOOP_LOAD_TRACE.span(name, fn as never, attrs as never);
    }) as typeof NOOP_LOAD_TRACE.span;
    const result = await load(entry, () => false, trace);
    assert.equal(result.superseded, true);
    assert.equal(useViewerStore.getState().ifcDataStore, null, 'no old metadata reaches the re-added model');
  });

  it('r4655425345 a discard while the hit\'s scene capture is armed (isStale false) never raises the streaming flag', async () => {
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let raised = false;
    const unsubscribe = useViewerStore.subscribe((state) => { if (state.geometryStreamingActive) raised = true; });
    let calls = 0;
    try {
      // Call 2 is the pre-stream guard; the queued discard runs during the capture await right after it.
      const result = await load(entry, () => { if (++calls === 2) queueMicrotask(() => discardInstancedShards('model-old')); return false; });
      assert.equal(result.superseded, true);
    } finally { unsubscribe(); }
    assert.equal(raised, false, 'the old hit never raises the replacement model\'s streaming flag');
  });

  it('r4655099399 a discard between geometry chunks (isStale false) stops the stream as superseded', async () => {
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let calls = 0;
    // Call 3 is the in-loop guard for chunk 0 (see "supersession BETWEEN geometry chunks"): the discard lands there.
    const result = await load(entry, () => { if (++calls === 3) discardInstancedShards('model-old'); return false; });
    assert.ok(calls >= 3, 'the in-loop guard must have been reached');
    assert.equal(result.superseded, true, 'superseded, never a served or fallen-back hit');
    assert.equal(useViewerStore.getState().geometryStreamingActive, false);
    assert.equal(queuedShards.filter((shard) => shard.modelId === 'model-old').length, 0, 'no old shard queued for the re-added model');
  });

  it('r4655084060 / r4655084108 a discard of the model\'s shard supply mid-load, isStale still false, streams and publishes nothing', async () => {
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let discarded = false;
    // The model is removed and re-added under the same id while the hit reads (no newer load session).
    const result = await load(entry, () => { if (!discarded) { discarded = true; discardInstancedShards('model-old'); } return false; });
    assert.equal(result.success, false);
    assert.equal(result.superseded, true, 'superseded: no fallback parse either');
    assert.equal(useViewerStore.getState().geometryResult, null, 'the old entry never streams into the re-added model');
    assert.equal(useViewerStore.getState().geometryStreamingActive, false);
  });

  it('#14581 a part lost at any point of the load does not end it: geometry and metadata still arrive', async () => {
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, ifcDataStore: null, geometryStreamingActive: false });
    let lost = 0;
    const result = await load(entry, () => { lost++; loseInstancedPart('model-old'); return false; });
    assert.ok(lost >= 3, 'parts were lost before and between the geometry chunks');
    assert.equal(result.superseded, undefined);
    assert.equal(result.success, true);
    assert.equal(useViewerStore.getState().geometryResult?.meshes.length, result.meshCount);
    assert.ok(result.meshCount > 1);
    assert.ok(useViewerStore.getState().ifcDataStore, 'the metadata is published');
  });
});

describe('loadFromCache — bounding controls: the fix must not disable caching', () => {
  it('a NON-stale load still serves the entry and writes everything', async () => {
    // Without this, "guard every write" would pass every test above by
    // refusing to load from cache at all.
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    const result = await load(entry, () => false);

    assert.equal(result.success, true, 'a live load must serve the cache hit');
    assert.equal(result.meshCount, MESHES.length);
    assert.equal(result.totalVertices, 9);
    assert.equal(result.totalTriangles, 3);

    const after = snapshot();
    assert.deepEqual(
      [...after.geometryMeshIds].sort((a, b) => a - b),
      MESHES.map((m) => m.expressId),
      'every chunk must have been appended',
    );
    assert.equal(after.shards?.length, 1, 'the instanced shards must be restored');
    assert.equal(after.shards?.[0].modelId, 'model-old', 'shards must be attributed to the model');
    assert.ok(after.ifcDataStore, 'the data store must be written');
    const restoredFrame = useViewerStore.getState().geometryResult?.coordinateInfo.wasmRtcFrame;
    assert.deepEqual(
      restoredFrame,
      COORD_INFO.wasmRtcFrame,
      'the viewer cache reload must retain exact producer-frame provenance',
    );
    assert.equal(Object.is(restoredFrame?.y, -0), true, 'the cache reload must retain signed zero');
    assert.equal(after.progress?.phase, 'Complete (from cache)', 'the load must report completion');
    assert.equal(after.streaming, false, 'the stream must be closed so the fragments finalize');
  });

  it('a full clear during a live hit\'s chunk reads refuses its shards (queue generation, #9628 review)', async () => {
    // The session check alone cannot see this: the load stays current, but a
    // full clear (e.g. a federation rebuild) bumped the queue generation while
    // its chunks were being read, so the shards it then restores belong to a
    // scene that is gone.
    const entry = await buildCacheEntry();
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    const before = instancedShardDrops().superseded;
    let cleared = false;
    const unsubscribe = useViewerStore.subscribe((s) => {
      if (!cleared && s.geometryResult && s.geometryResult.meshes.length > 0) { cleared = true; discardInstancedShards(); }
    });
    try {
      const result = await load(entry, () => false);
      assert.equal(result.success, true, 'the load itself is live and completes');
    } finally {
      unsubscribe();
    }
    assert.ok(cleared, 'the clear landed between chunk reads');
    assert.equal(snapshot().shards, null, 'no shard of the cleared scene is queued');
    assert.equal(instancedShardDrops().superseded - before, 1, 'the refusal is counted');
  });

  it('a non-stale load with no geometry section still hydrates the store', async () => {
    const entry = await buildCacheEntry({ withGeometry: false });
    useViewerStore.setState({ ifcDataStore: null });
    const result = await load(entry, () => false);
    assert.equal(result.success, true);
    assert.equal(result.meshCount, 0);
    assert.ok(useViewerStore.getState().ifcDataStore, 'the data store must be written');
  });

  it('a corrupt mid-stream entry still rolls partial geometry back for the load that OWNS the slot', async () => {
    // The other half of the rollback guard — and the proof that the corrupted
    // fixture really does land chunk 0 before throwing mid-stream.
    const entry = await buildCacheEntry({ withShards: false });
    const corrupted = corruptSecondChunk(entry.buffer as ArrayBuffer);
    useViewerStore.setState({ geometryResult: null });
    let landed = false;
    const unsubscribe = useViewerStore.subscribe((s) => {
      if (s.geometryResult && s.geometryResult.meshes.length > 0) landed = true;
    });
    let result: CacheLoadResult;
    try {
      result = await load({ ...entry, buffer: corrupted }, () => false);
    } finally {
      unsubscribe();
    }
    assert.ok(landed, 'chunk 0 must have landed before chunk 1 threw');
    assert.equal(result.success, false, 'a corrupt entry must fail the load');
    assert.equal(
      snapshot().geometryResultIsNull,
      true,
      'the owning load must clear its own partial geometry for the fallback reparse',
    );
  });

  it('an entry with a shard that cannot be read is a miss, before any of it is drawn', async () => {
    const entry = await buildCacheEntry({ shards: [SHARD_BYTES, UNREADABLE_SHARD] });
    useViewerStore.setState({ geometryResult: null, geometryStreamingActive: false });
    let drawn = 0;
    const unsubscribe = useViewerStore.subscribe((s) => { drawn = Math.max(drawn, s.geometryResult?.meshes.length ?? 0); });
    const result = await load(entry, () => false);
    unsubscribe();
    assert.equal(result.success, false, 'the caller parses the file instead');
    assert.ok(!result.superseded);
    assert.equal(drawn, 0);
    assert.equal(snapshot().shards, null);
    assert.equal(snapshot().ifcDataStore, null);
  });

  it('deletes the stored copy whose shard cannot be read, and only that copy', async () => {
    const priorBlob = globalThis.Blob;
    Reflect.set(globalThis, 'Blob', NativeBlob); // the stored value must survive the database's structured clone
    try {
      const bad = (await buildCacheEntry({ shards: [UNREADABLE_SHARD] })).buffer as ArrayBuffer;
      const good = (await buildCacheEntry()).buffer as ArrayBuffer;
      const sourceBuffer = new TextEncoder().encode(SOURCE_TEXT).buffer as ArrayBuffer;
      const stored = async () => ({ ...(await getCached('bad-shard'))!, sourceBuffer });

      assert.ok(await setCached('bad-shard', bad, 'old.ifc', bad.byteLength));
      assert.equal((await load(await stored(), () => false, undefined, 'bad-shard')).success, false);
      assert.equal(await getCached('bad-shard'), null, 'the next open cannot meet it again');

      assert.ok(await setCached('bad-shard', bad, 'old.ifc', bad.byteLength));
      const read = await stored();
      await new Promise((resolve) => setTimeout(resolve, 2));
      assert.ok(await setCached('bad-shard', good, 'old.ifc', good.byteLength)); // another tab stored it afresh meanwhile
      assert.equal((await load(read, () => false, undefined, 'bad-shard')).success, false);
      assert.equal((await load(await stored(), () => false, undefined, 'bad-shard')).success, true, 'the newer copy stayed');
    } finally {
      Reflect.set(globalThis, 'Blob', priorBlob);
    }
  });

  it('a federated hit with a shard that cannot be read registers nothing and is a miss', async () => {
    const hit = async (shards: ArrayBuffer[]) => {
      const entry = await buildCacheEntry({ shards });
      let registered = 0;
      const result = await loadFederatedCacheHit(entry, 'key', entry.sourceBuffer!, () => false, NOOP_LOAD_TRACE, async () => { registered++; });
      return [result.success, registered];
    };
    assert.deepEqual(await hit([SHARD_BYTES, UNREADABLE_SHARD]), [false, 0]);
    assert.deepEqual(await hit([SHARD_BYTES]), [true, 1]);
  });

  it('an ordinary MISS still reports failure so the caller reparses', async () => {
    // A corrupt entry with NO staleness: `success: false` is what sends the
    // caller through to the server/WASM path. An early return that swallowed
    // this would leave the model permanently unloaded.
    const corrupt = new Uint8Array(512);
    corrupt.set(new TextEncoder().encode('not-a-cache-file'));
    const result = await load({ buffer: corrupt.buffer }, () => false);
    assert.equal(result.success, false, 'a corrupt entry must report a plain miss');
    assert.equal(result.meshCount, 0);
  });
});
