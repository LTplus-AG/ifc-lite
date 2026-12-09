/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The finished scene on a primary cache hit (kill switch `perf.sceneSnapshot=0`). A hit whose
 * entry holds a snapshot draws the complete model before its metadata decodes,
 * then attaches the decoded meshes with no upload. Any other hit streams as
 * before, and leaves a snapshot behind for the next one.
 */

import { BufferReader, readInstancedShards, SectionType, type openGeometryChunksV13 } from '@ifc-lite/cache';
import { decodeSceneSnapshot, type Renderer, type SceneContents, type SceneSnapshot } from '@ifc-lite/renderer/core';
import { decodeInstancedShard, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { StoreApi } from 'zustand';
import { useViewerStore } from '../store/index.js';
import { noteInstancedShardModel } from '../store/instancedShardModels.js';
import { announceAdoptedInstancedShards, completeInstancedShardSupply, enqueueInstancedShards, instancedShardModelEpoch, instancedShardSupplyCurrent, instancedShardSupplyToken, unattestInstancedShards } from '../store/instancedShardQueue.js';
import { fitCameraToSnapshot, lastFinalFitBounds, sceneSnapshotKey, type SnapshotCameraFit, setPendingColdCapture, setPendingSceneSnapshot, withdrawPendingColdCapture, withdrawPendingSceneSnapshot } from '../components/viewer/sceneSnapshotOwnership.js';
import { userMovedCamera } from '../components/viewer/streamingBounds.js';
import { peekAuthoritativeScoutFit } from './ingest/earlyScoutSlot.js';
import { readPerfFlag } from '../lib/perf/flags.js';
import { tapSceneSnapshot } from '../lib/perf/sceneIdentityTap.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { clearSceneSnapshot, type CacheResult } from '../services/cacheService.js';
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { modelIndices } from '../lib/model-placement/model-indices.js';
import { getGlobalRenderer } from './useBCF.js';
import { clearSnapshotTypeIndex, installSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import type { DecodedCacheMetadata } from './ifcCacheDecode.js';
import type { CapturedScene, SnapshotEntry } from './sceneSnapshotWrite.js';

/** What the viewer stores beside the batches (sceneSnapshotWrite.ts): the fit they were finalized under, and where the shards are. */
interface SnapshotHostData extends SnapshotCameraFit {
  shards: { offset: number; size: number } | null;
  /** The captured meshes' type index (`TypeHiddenIndex.metadataOf`); entries without one are not adopted. */
  typeIndex?: unknown;
}

export interface AdoptedSceneSnapshot {
  adoption: object;
  shards: ArrayBuffer[];
  /** The model's shard supply when adoption BEGAN (before any await): a reset or discard since supersedes these shards. */
  supply: ReturnType<typeof instancedShardSupplyToken>;
  /** Every shard reached the scene; a failed upload means nothing may attest the set (#10264). */
  shardsUploaded: boolean;
  fit: SnapshotCameraFit;
  /** This load's snapshot type index (snapshot-type-index.ts), cleared once its meshes are published. */
  typeToken: object;
  firstVisible: Promise<void>;
}

/** On by default; `perf.sceneSnapshot=0` (or `__IFC_LITE_SCENE_SNAPSHOT = 0`) turns it off. */
function snapshotsEnabled(): boolean {
  const raw = readPerfFlag('sceneSnapshot');
  return raw === undefined || raw === null || raw === 1 || raw === true;
}

function snapshotKey(scene: SceneContents): string {
  return sceneSnapshotKey(scene.sceneSnapshotPolicy());
}

/** Level display moves pieces at arrival, so the batches would not be the cached geometry. */
function sceneMatchesCachedGeometry(): boolean {
  return useViewerStore.getState().appliedEntityLevelOffsets.size === 0;
}

async function readSnapshotShards(entry: Blob, shards: SnapshotHostData['shards']): Promise<ArrayBuffer[]> {
  if (!shards) return [];
  return readInstancedShards(new BufferReader(await entry.slice(shards.offset, shards.offset + shards.size).arrayBuffer()));
}

/** A load mounts the viewport, so a first file can reach its hit while the renderer is still starting. */
async function rendererReady(isStale: (() => boolean) | undefined, timeoutMs = 3000): Promise<Renderer | null> {
  if (!(globalThis.navigator as { gpu?: unknown } | undefined)?.gpu) return null; // no WebGPU: no renderer is coming
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const renderer = getGlobalRenderer();
    if (renderer?.getGPUDevice() && renderer.getPipeline()) return renderer;
    if (isStale?.() || performance.now() > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

/** Direct, unlike a stream's queued shards (`instancedShardQueue`): the first frame is complete, and an abandoned adoption can remove them. */
export function uploadSnapshotShards(scene: Pick<SceneContents, 'addInstancedShard'>, device: GPUDevice, modelId: string, shards: ArrayBuffer[]): boolean {
  if (shards.length > 0) noteInstancedShardModel(modelId);
  let all = true;
  for (const bytes of shards) {
    try {
      const shard = decodeInstancedShard(new Uint8Array(bytes));
      if (shard) scene.addInstancedShard(device, shard, 0);
      else all = false;
    } catch (err) {
      all = false;
      console.warn('[useIfcCache] snapshot shard upload failed (device lost?), skipping:', err);
    }
  }
  // Partly drawn (or not at all): the scene's set is no longer any backing's, even before commit.
  if (!all) unattestInstancedShards(modelId);
  return all;
}

/**
 * A committed adoption's shards, attested to the geometry backing only when every one reached
 * the scene. Otherwise nothing is attested and the model's instancing fails closed: a backing
 * must never hold an occurrence the scene does not draw.
 */
export function attestAdoptedShards(modelId: string, adopted: Pick<AdoptedSceneSnapshot, 'shards' | 'shardsUploaded'>,
  token: Parameters<typeof instancedShardSupplyCurrent>[1],
  store: Pick<StoreApi<{ models: ReadonlyMap<string, { idOffset?: number }> }>, 'getState' | 'subscribe'> = useViewerStore): void {
  if (!adopted.shardsUploaded) return;
  const announce = () => {
    announceAdoptedInstancedShards(modelId, adopted.shards, token);
    completeInstancedShardSupply(modelId, adopted.shards.length, token);
  };
  // A first primary load commits its snapshot during geometry sync, BEFORE the model is registered:
  // the backing places shard ids with the model's id offset, so announce only once the model is
  // registered. A registered model without an idOffset is model 0's space (offset 0), as the tap and
  // the drain read it (r4647509027). A reset or discard of the model meanwhile (its supply moved)
  // supersedes the attestation entirely.
  const registered = () => store.getState().models.has(modelId);
  if (registered()) { announce(); return; }
  const off = store.subscribe(() => {
    if (!instancedShardSupplyCurrent(modelId, token)) { off(); return; }
    if (registered()) { off(); announce(); }
  });
}

/** Draw the entry's finished scene, or return null so the hit streams. */
export async function adoptCachedSceneSnapshot(
  cacheResult: CacheResult,
  modelId: string,
  isStale: (() => boolean) | undefined,
  trace: LoadTrace,
): Promise<AdoptedSceneSnapshot | null> {
  const supply = instancedShardSupplyToken(modelId); // before the first await, as the ordinary cache path does
  const { sceneSnapshot, sceneSnapshotKey, buffer: entry } = cacheResult;
  if (!snapshotsEnabled() || !sceneSnapshot || !(entry instanceof Blob) || !sceneMatchesCachedGeometry()) return null;
  const renderer = await rendererReady(isStale);
  const device = renderer?.getGPUDevice();
  const pipeline = renderer?.getPipeline();
  if (!renderer || !device || !pipeline) return null;
  const scene = renderer.getScene();
  // Admission is asynchronous after viewport init, and a reload can get here first.
  if (snapshotKey(scene) !== sceneSnapshotKey && isQuantizedEnabled()) await renderer.enableQuantizedBatches();
  if (snapshotKey(scene) !== sceneSnapshotKey) return null;
  const bytes = await trace.span('cache.snapshotRead', () => sceneSnapshot.arrayBuffer());
  const snapshot = decodeSceneSnapshot(bytes);
  const host = snapshot?.hostData as SnapshotHostData | undefined;
  // A snapshot without its type index would draw hidden classes until the meshes decode: stream instead.
  if (!snapshot || !host?.fitBounds || !host.sceneBounds || !host.typeIndex || isStale?.()) return null;
  const shards = await readSnapshotShards(entry, host.shards);
  // The last awaits: a reset or discard of the model since adoption began supersedes the snapshot itself,
  // whatever the optional isStale says. Nothing is adopted or uploaded; the hit streams instead.
  if (isStale?.() || !instancedShardSupplyCurrent(modelId, supply)) return null;
  // The viewport hides the stored type index's ids under the current toggles before the first frame.
  const typeToken = {};
  if (!(await installSnapshotTypeIndex(typeToken, host.typeIndex)) || isStale?.() || !instancedShardSupplyCurrent(modelId, supply)) return failClosed(typeToken);
  // Synchronous from here to the shard upload, which targets index 0.
  if (!canAdoptSingleModelSnapshot(modelId)) return failClosed(typeToken);
  const adoption = trace.span('scene.snapshotAdopt', () => scene.adoptSceneSnapshot(snapshot, device, pipeline), { batches: snapshot.batches.length });
  if (!adoption) return failClosed(typeToken);
  trace.milestone('scene.snapshotAdopted');
  tapSceneSnapshot('adopted', snapshot);
  const shardsUploaded = uploadSnapshotShards(scene, device, modelId, shards);
  const preserveNavigation = userMovedCamera(renderer, peekAuthoritativeScoutFit()?.cameraSnapshot ?? null);
  if (!preserveNavigation) renderer.getCamera().reset();
  fitCameraToSnapshot(renderer, host, preserveNavigation);
  renderer.clearCaches();
  renderer.requestRender();
  return { adoption, shards, supply, shardsUploaded, fit: host, typeToken, firstVisible: recordFirstVisible(trace, trace.milestone('geometry.firstAppend')) };
}

/**
 * A snapshot is the whole scene of one model at renderer index 0: adoption uploads its shards there
 * and a refused hydration removes templates there. A primary load registers its placeholder in a
 * cleared store before the cache lookup, so it holds index 0 (never reassigned). An unregistered
 * model adopts only into an empty scene, where it registers at 0. Anything else streams instead.
 */
function canAdoptSingleModelSnapshot(modelId: string): boolean {
  const models = useViewerStore.getState().models;
  const index = modelIndices(models).get(modelId);
  if (modelIndices.hasReservations()) return false; // An in-flight upload can own a slot before it publishes a model.
  return models.size === 0 || (models.size === 1 && index === 0);
}

function failClosed(typeToken: object): null {
  clearSnapshotTypeIndex(typeToken);
  return null;
}

/**
 * Decode every mesh and publish it; Scene sync hydrates the adopted batches with what it receives.
 * `null` when the load was superseded during the decode, by `isStale` or by a reset or discard of the
 * model since adoption began (its captured supply): nothing is registered or appended, and the caller
 * abandons the adoption, so neither the old adoption nor its meshes enter a re-added model.
 */
export async function publishAdoptedSceneMeshes(
  adopted: AdoptedSceneSnapshot,
  open: ReturnType<typeof openGeometryChunksV13>,
  modelId: string,
  cacheResult: CacheResult,
  cacheKey: string | undefined,
  isStale: (() => boolean) | undefined,
  trace: LoadTrace,
  append: (modelId: string, meshes: MeshData[], coordinateInfo?: CoordinateInfo) => void,
): Promise<MeshData[] | null> {
  const shardGeneration = adopted.supply; // captured when adoption began: a reset or discard since supersedes the requeue below
  const chunks = await Promise.all(open.chunks.map((_, i) => trace.span('cache.chunkDecode', () => open.readChunk(i), { chunk: i })));
  // Superseded by a discard of THIS model only; a full clear (#9628) keeps the hit live, and its shards are refused by the token below.
  if (isStale?.() || instancedShardModelEpoch(modelId) !== shardGeneration.epoch) {
    clearSnapshotTypeIndex(adopted.typeToken);
    return null;
  }
  const meshes = chunks.flat();
  setPendingSceneSnapshot(adopted.adoption, () => {
    enqueueInstancedShards(modelId, adopted.shards, shardGeneration);
    completeInstancedShardSupply(modelId, adopted.shards.length, shardGeneration);
    forgetRefusedSnapshot(cacheResult, cacheKey);
  }, adopted.fit, trace, () => attestAdoptedShards(modelId, adopted, shardGeneration));
  append(modelId, meshes, open.coordinateInfo);
  // The published meshes carry the same ids; the stored index stops answering in the same render.
  clearSnapshotTypeIndex(adopted.typeToken);
  return meshes;
}

/** It would be refused on every open: drop it so the next hit streams and captures a new one. */
function forgetRefusedSnapshot({ createdAt, fullSourceHash }: CacheResult, cacheKey: string | undefined): void {
  if (!cacheKey || createdAt === undefined) return;
  void clearSceneSnapshot(cacheKey, { createdAt, fullSourceHash }).catch((err: unknown) => {
    console.warn('[useIfcCache] Refused scene snapshot was not cleared:', err);
  });
}

/** The load is over without serving its snapshot: the adopted batches must not outlive it. */
export function abandonAdoptedSceneSnapshot(adopted: AdoptedSceneSnapshot | null): void {
  if (!adopted) return;
  clearSnapshotTypeIndex(adopted.typeToken);
  withdrawPendingSceneSnapshot(adopted.adoption);
  getGlobalRenderer()?.getScene().abandonSceneSnapshot(adopted.adoption);
}

/**
 * Merged flat geometry a capture may keep from the swap until it is stored.
 * Above it the capture is skipped (`over-cap`): a capture holds one more copy of
 * the merged batches across the cache write. 64 MiB is twice the largest the
 * load corpus produced (BWK, a 327 MB file: 31.8 MB), so every measured model
 * keeps its first-reopen gain, and the extra copy stays at or below about 1.3%
 * of the cold peaks measured on those models (Holter 3.7 GiB, BWK 5.0 GiB).
 */
export const SNAPSHOT_CAPTURE_MAX_BYTES = 64 * 1024 * 1024;

function mergedBytes(snapshot: SceneSnapshot): number {
  let bytes = 0;
  for (const b of snapshot.batches) bytes += b.vertexData.byteLength + b.indices.byteLength + (b.lod1Indices?.byteLength ?? 0) + b.expressIds.byteLength + b.ordinals.byteLength;
  return bytes;
}

/**
 * Arm the capture of the next finalize. At the swap, keep the scene with the
 * fit and type-visibility key it was built under, or nothing when it is not
 * the cached geometry. Synchronous at the swap; all later work is deferred.
 */
function armSceneCapture(renderer: Renderer, isStale: () => boolean, trace: LoadTrace, onCaptured: (captured: CapturedScene) => void,
  loadFailed: () => boolean = () => false): void {
  renderer.getScene().captureNextFinalize((snapshot: SceneSnapshot, sources: readonly MeshData[], sceneUnchanged: () => boolean) => {
    const camera = renderer.getCamera();
    const sceneBounds = camera.getSceneBounds();
    const fitBounds = lastFinalFitBounds();
    const skipped = isStale() ? 'superseded' : loadFailed() ? 'load-failed' : mergedBytes(snapshot) > SNAPSHOT_CAPTURE_MAX_BYTES ? 'over-cap'
      : !sceneBounds ? 'no-scene-bounds' : !fitBounds ? 'no-fit-bounds' : !sceneMatchesCachedGeometry() ? 'level-offsets' : null;
    if (skipped || !sceneBounds || !fitBounds) return noteSnapshotSkip(trace, 'not-captured', skipped ?? 'no-bounds');
    onCaptured({ snapshot, sources, key: snapshotKey(renderer.getScene()), fit: { fitBounds, sceneBounds, orbitAnchorBounds: camera.getOrbitAnchorBounds() },
      policyNow: () => renderer.getScene().sceneSnapshotPolicy(), loadFailed,
      // The entry is serialized from the live meshes after the swap: an edit since then would make it disagree.
      changedSince: () => (!sceneUnchanged() ? 'scene-changed' : !sceneMatchesCachedGeometry() ? 'level-offsets' : null) });
  }, (dropped) => noteSnapshotSkip(trace, 'not-captured', dropped));
}

/**
 * A load that could have left a snapshot but will not, and why: one zero-length
 * `cache.writeSceneSnapshot` span, so every eligible load ends with that span
 * and an outcome. `not-armed` reasons: snapshots-off, level-offsets,
 * superseded (another load registered first), no-geometry (the load wrote its
 * entry without its geometry ever reaching the viewport), not-streamed (its
 * first sync uploaded directly: the renderer started after the stream ended),
 * load-failed (it failed before its geometry reached the viewport). `not-captured`
 * reasons: a renderer drop (cleared, ephemeral, replaced, not-exact, failed)
 * or a swap-time guard (superseded, load-failed, over-cap, no-scene-bounds,
 * no-fit-bounds, level-offsets).
 */
function noteSnapshotSkip(trace: LoadTrace, outcome: 'not-armed' | 'not-captured', reason: string): void {
  const now = performance.now();
  trace.record('cache.writeSceneSnapshot', now, now, { outcome, reason });
}

/**
 * Begin the pending write's span at the swap and hand the capture to the deferred
 * writer. The writer runs only after the load is interactive, so it is loaded
 * then, outside the eager bundle.
 */
function writeWhenSettled(captured: CapturedScene, entry: Promise<SnapshotEntry | null>, isStale: () => boolean, trace: LoadTrace, modelId: string | null): void {
  const span = trace.begin('cache.writeSceneSnapshot', { batches: captured.snapshot.batches.length });
  // Taken now, at the swap: a model removed while the writer module loads must not read as a record-less one.
  const model = modelId === null ? undefined : useViewerStore.getState().models.get(modelId);
  const swap = { hadRecord: model !== undefined, store: model?.ifcDataStore ?? null };
  import('./sceneSnapshotWrite.js').then(({ writeCapturedScene }) => writeCapturedScene(captured, entry, isStale, trace, span, modelId, swap), (err: unknown) => {
    console.warn('[useIfcCache] Scene snapshot writer did not load:', err);
    trace.end(span, { outcome: 'failed', reason: 'writer-load' });
  });
}

/** Store the scene this hit is about to finalize, once it has. Resolves true when the load was superseded while it waited. */
export async function captureSceneSnapshotOfHit(
  cacheResult: CacheResult,
  cacheKey: string | undefined,
  decoded: Pick<DecodedCacheMetadata, 'headerInfo'>,
  isStale: (() => boolean) | undefined,
  trace: LoadTrace,
  modelId: string | null = null,
): Promise<boolean> {
  const { createdAt, fullSourceHash, buffer: entry } = cacheResult;
  if (!snapshotsEnabled() || !cacheKey || createdAt === undefined || !(entry instanceof Blob) || !sceneMatchesCachedGeometry()) return false;
  const renderer = await rendererReady(isStale);
  if (!renderer) return isStale?.() ?? false;
  // Batches built before admission stay f32, and a snapshot would keep them that way for good.
  if (isQuantizedEnabled()) await renderer.enableQuantizedBatches();
  if (isStale?.()) return true;
  const section = decoded.headerInfo.sections.find((s) => s.type === SectionType.InstancedShards);
  const target: SnapshotEntry = { cacheKey, write: { createdAt, fullSourceHash }, shards: section ? { offset: section.offset, size: section.size } : null };
  const stale = isStale ?? (() => false);
  armSceneCapture(renderer, stale, trace, (captured) => writeWhenSettled(captured, Promise.resolve(target), stale, trace, modelId));
  return false;
}

/** A cold load's capture: the entry it belongs to is known only once the load's cache write committed. */
export interface ColdSceneCapture {
  /** The committed entry, or null when nothing was written; the first call wins. */
  entryWritten(entry: SnapshotEntry | null): void;
}

/** Which loads keep their finished scene (W2): primary loads the cache plan writes, without textures the format cannot hold. */
export function coldCaptureEligible(load: { primary: boolean; shouldCache: boolean; textured: boolean }): boolean {
  return load.primary && load.shouldCache && !load.textured;
}

/**
 * Capture the scene a primary cold load is about to stream, so the first reopen
 * adopts it instead of streaming the hit (W2). Never awaits on the load's path.
 * The capture is registered here and armed by the viewport's first sync of
 * this load's geometry, before any piece is queued (sceneSnapshotOwnership.ts).
 * A load that fails releases it: `modelId`'s `loadState` turning `error`.
 */
export function armColdSceneCapture(isStale: () => boolean, trace: LoadTrace, modelId: string): ColdSceneCapture {
  let settleEntry!: (entry: SnapshotEntry | null) => void;
  const entry = new Promise<SnapshotEntry | null>((resolve) => { settleEntry = resolve; });
  if (!snapshotsEnabled() || !sceneMatchesCachedGeometry()) {
    noteSnapshotSkip(trace, 'not-armed', snapshotsEnabled() ? 'level-offsets' : 'snapshots-off');
    return { entryWritten: (written) => settleEntry(written) };
  }
  const loadFailed = () => useViewerStore.getState().models.get(modelId)?.loadState === 'error';
  let stopWatching = () => {};
  // Every way the registration ends records exactly one outcome and stops the failure watch.
  const end = (outcome: 'not-armed', reason: string) => { stopWatching(); noteSnapshotSkip(trace, outcome, reason); };
  const pending = {
    arm: (renderer: Renderer) => {
      stopWatching();
      if (isStale()) return noteSnapshotSkip(trace, 'not-armed', 'superseded');
      armSceneCapture(renderer, isStale, trace, (captured) => writeWhenSettled(captured, entry, isStale, trace, modelId), loadFailed);
    },
    replaced: () => end('not-armed', 'superseded'),
    notStreamed: () => end('not-armed', 'not-streamed'),
  };
  setPendingColdCapture(pending);
  // A load that fails before its geometry reaches the viewport would otherwise wait for the next load.
  stopWatching = useViewerStore.subscribe(() => {
    if (loadFailed() && withdrawPendingColdCapture(pending)) end('not-armed', 'load-failed');
  });
  return {
    entryWritten: (written) => {
      if (withdrawPendingColdCapture(pending)) end('not-armed', 'no-geometry');
      settleEntry(written);
    },
  };
}
