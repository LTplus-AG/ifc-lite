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
import { decodeSceneSnapshot, OPAQUE_ALPHA_CUTOFF, type Renderer, type SceneContents } from '@ifc-lite/renderer/core';
import { decodeInstancedShard, type CoordinateInfo, type DecodedInstancedShard, type MeshData } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import type { StoreApi } from 'zustand';
import { useViewerStore } from '../store/index.js';
import { instancedShardRevision, noteInstancedShardModel, noteInstancedShardsWithdrawn } from '../store/instancedShardModels.js';
import { announceAdoptedInstancedShards, completeInstancedShardSupply, enqueueInstancedShards, instancedShardModelRemoved, instancedShardSupplyCurrent, instancedShardSupplyToken, noteStoredOccurrences, unattestInstancedShards } from '../store/instancedShardQueue.js';
import { tellPartMissing } from '../components/viewer/tell-part-missing.js';
import { fitCameraToSnapshot, type SnapshotCameraFit, setPendingSceneSnapshot, withdrawPendingSceneSnapshot } from '../components/viewer/sceneSnapshotOwnership.js';
import { userMovedCamera } from '../components/viewer/streamingBounds.js';
import { assertCachedInOwnFrame } from './ingest/cachedModelFrame.js';
import { peekAuthoritativeScoutFit } from './ingest/earlyScoutSlot.js';
import { tapSceneSnapshot } from '../lib/perf/sceneIdentityTap.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { clearSceneSnapshot, type CacheResult } from '../services/cacheService.js';
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { modelIndices } from '../lib/model-placement/model-indices.js';
import { getGlobalRenderer, globalRendererFailure, isGlobalRendererConfigured, subscribeGlobalRenderer } from '../lib/renderer-ref.js';
import { RENDERER_START_MS, webGPUUnavailable } from './useWebGPU.js';
import { clearSnapshotTypeIndex, installSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import type { DecodedOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { DecodedCacheMetadata } from './ifcCacheDecode.js';
import type { SnapshotEntry } from './sceneSnapshotWrite.js';
import {
  armColdSceneCapture,
  armSceneCapture,
  coldCaptureEligible,
  sceneMatchesCachedGeometry,
  SNAPSHOT_CAPTURE_MAX_BYTES,
  snapshotKey,
  snapshotsEnabled,
  writeWhenSettled,
  type ColdSceneCapture,
} from './coldSceneCapture.js';

export { armColdSceneCapture, coldCaptureEligible, SNAPSHOT_CAPTURE_MAX_BYTES, type ColdSceneCapture };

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
  /** The model's shard revision after this upload, until the scene keeps the shards or lets go of them. */
  uploaded?: { modelId: string; revision: number };
  fit: SnapshotCameraFit;
  /** This load's snapshot type index (snapshot-type-index.ts), cleared once its meshes are published. */
  typeToken: object;
  firstVisible: Promise<void>;
}

async function readSnapshotShards(entry: Blob, shards: SnapshotHostData['shards']): Promise<ArrayBuffer[]> {
  if (!shards) return [];
  return readInstancedShards(new BufferReader(await entry.slice(shards.offset, shards.offset + shards.size).arrayBuffer()));
}

/** How often a wait looks for what nothing announces: a cancelled load, a settled WebGPU probe. */
const RENDERER_POLL_MS = 50;
/** A capture only saves a copy for the next opening, so it holds back the meshes of this one no longer than this. */
const CAPTURE_RENDERER_WAIT_MS = 3_000;

/**
 * The renderer, once it can draw; null, with the reason logged and traced, when the load should go on without it (#14639).
 *
 * A load mounts the viewport, so a first file can get here while the renderer is still starting. Loading the file anew
 * cannot draw before that either, so a stored scene waits as long as every other load does: `RENDERER_START_MS`, counted
 * from the start of the load, so that the waits of one load never add up. A browser that never answers its adapter request
 * is reported as failed well before that. A failed start, missing WebGPU and a load that is no longer wanted end the wait.
 */
export async function waitRendererReady(isStale: (() => boolean) | undefined, trace?: LoadTrace, limitMs = RENDERER_START_MS): Promise<Renderer | null> {
  const began = performance.now();
  const deadline = Math.min(began + limitMs, (trace?.start || began) + RENDERER_START_MS);
  const giveUp = (reason: string): null => {
    const now = performance.now();
    trace?.record('renderer.wait', began, now, { outcome: reason });
    console.warn(`[Renderer] stopped waiting for the 3D view after ${((now - began) / 1000).toFixed(1)} s: ${reason}`);
    return null;
  };
  if (!(globalThis.navigator as { gpu?: unknown } | undefined)?.gpu) return giveUp('this browser has no WebGPU');
  let watched: Renderer | null = null;
  const rejected = new Map<Renderer, string>();
  let wake = () => {};
  const unsubscribe = subscribeGlobalRenderer(() => wake());
  try {
    for (;;) {
      const renderer = getGlobalRenderer();
      if (renderer?.getGPUDevice() && renderer.getPipeline() && isGlobalRendererConfigured(renderer)) {
        if (watched) trace?.record('renderer.wait', began, performance.now(), { outcome: 'ready' });
        return renderer;
      }
      if (isStale?.()) return giveUp('the load no longer needs it');
      if (!renderer && webGPUUnavailable()) return giveUp('no usable GPU was found');
      const failure = renderer ? globalRendererFailure(renderer) ?? rejected.get(renderer) : undefined;
      if (failure !== undefined) return giveUp(`it failed to start (${failure})`);
      const remaining = deadline - performance.now();
      if (remaining <= 0) return giveUp('it is still starting, and the time limit has passed');
      const changed = new Promise<void>((resolve) => { wake = resolve; });
      if (renderer && watched !== renderer && typeof renderer.whenReady === 'function') {
        watched = renderer;
        renderer.whenReady().then(() => wake(), (error: unknown) => { rejected.set(renderer, error instanceof Error ? error.message : String(error)); wake(); });
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([changed, new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.min(RENDERER_POLL_MS, remaining)); })]);
      clearTimeout(timer);
    }
  } finally {
    unsubscribe();
  }
}

/** Direct, unlike a stream's queued shards (`instancedShardQueue`): the first frame is complete, and an abandoned adoption can remove them. */
export function uploadSnapshotShards(scene: Pick<SceneContents, 'addInstancedShard'>, device: GPUDevice, modelId: string, shards: readonly DecodedInstancedShard[]): boolean {
  if (shards.length > 0) noteInstancedShardModel(modelId);
  let all = true;
  // The whole set is known, so the scene can pick its instancing path before the first upload.
  const occurrences = shards.map(({ instances }) => instances.reduce((n, { color }) => n + (color[3] >= OPAQUE_ALPHA_CUTOFF ? 1 : 0), 0));
  let upcoming = occurrences.reduce((sum, n) => sum + n, 0);
  shards.forEach((shard, i) => {
    upcoming -= occurrences[i];
    try {
      scene.addInstancedShard(device, shard, 0, upcoming);
    } catch (err) {
      all = false;
      console.warn('[useIfcCache] snapshot shard upload failed (device lost?), skipping:', err);
    }
  });
  // Partly drawn (or not at all): the scene's set is no longer any backing's, even before commit.
  if (!all) unattestInstancedShards(modelId);
  return all;
}

/** Stage every draw before the renderer validates the GPU-only pick plan.
 * A refusal, or an error after the commit, rolls back both flat/compact batches and the staged shards. */
export function commitOpfsSceneSnapshot(
  renderer: Pick<Renderer, 'getScene' | 'clearCaches' | 'requestRender'>,
  device: GPUDevice,
  pipeline: NonNullable<ReturnType<Renderer['getPipeline']>>,
  { snapshot, decodedShards }: Pick<DecodedOpfsGpuSnapshot, 'snapshot' | 'decodedShards'>,
  modelId: string,
  trace: LoadTrace,
): object | null {
  const scene = renderer.getScene();
  const adoption = trace.span('scene.snapshotAdopt', () => scene.adoptSceneSnapshot(snapshot, device, pipeline),
    { batches: snapshot.batches.length, compactPages: snapshot.compactPages?.length ?? 0 });
  if (!adoption) return null;
  let shardsUploaded = false;
  let committed = false;
  try {
    // Separate spans: on instanced-heavy reopens this window sat untraced between adoption and the first frame.
    shardsUploaded = trace.span('scene.shardUpload', () => uploadSnapshotShards(scene, device, modelId, decodedShards),
      { shards: decodedShards.length });
    if (shardsUploaded) committed = trace.span('scene.commitDirect', () => scene.commitDirectSnapshot?.(adoption, 0) === true);
    if (committed) {
      try {
        noteStoredOccurrences(modelId, decodedShards, (id) => scene.isInstancedEntity(id));
      } catch (error) {
        // Nobody owns the scene yet, so the file read instead would be drawn over it. The stored copy itself is good (#14790).
        console.warn('[OPFS Cache] the shapes of the stored scene could not be listed; withdrawing it:', error);
        committed = false;
        scene.clearDirectSnapshot?.();
      }
    }
    return committed ? adoption : null;
  } finally {
    if (!committed) {
      if (decodedShards.length) {
        scene.removeInstancedTemplatesForModel(0);
        if (shardsUploaded) unattestInstancedShards(modelId);
        noteInstancedShardsWithdrawn(modelId); // last: nothing of the scene is left to attest
      }
      scene.abandonSceneSnapshot(adoption);
      renderer.clearCaches();
      renderer.requestRender();
    }
  }
}

/**
 * A committed adoption's shards, attested to the geometry backing only when every one reached
 * the scene. Otherwise the user is told, nothing is attested and the model's instancing fails
 * closed: a backing must never hold an occurrence the scene does not draw.
 */
export function attestAdoptedShards(modelId: string, adopted: Pick<AdoptedSceneSnapshot, 'shards' | 'shardsUploaded'>,
  token: Parameters<typeof instancedShardSupplyCurrent>[1],
  store: Pick<StoreApi<{ models: ReadonlyMap<string, { idOffset?: number }> }>, 'getState' | 'subscribe'> = useViewerStore): void {
  const announce = () => {
    if (!adopted.shardsUploaded) { if (instancedShardSupplyCurrent(modelId, token)) tellPartMissing(modelId); return; }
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

/**
 * Draw the entry's finished scene, or return null so the hit streams. Throws, with nothing
 * drawn, when the entry holds a shard that cannot be read or sits at a distant model's offset: the caller drops the entry and
 * the file is read again, instead of showing the model without that part.
 */
export async function adoptCachedSceneSnapshot(
  cacheResult: CacheResult,
  modelId: string,
  isStale: (() => boolean) | undefined,
  trace: LoadTrace,
): Promise<AdoptedSceneSnapshot | null> {
  const supply = instancedShardSupplyToken(modelId); // before the first await, as the ordinary cache path does
  const { sceneSnapshot, sceneSnapshotKey, buffer: entry } = cacheResult;
  if (!snapshotsEnabled() || !sceneSnapshot || !(entry instanceof Blob) || !sceneMatchesCachedGeometry()) return null;
  const renderer = await waitRendererReady(isStale, trace);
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
  assertCachedInOwnFrame(cacheResult, shards);
  const decodedShards = shards.map((bytes) => decodeInstancedShard(new Uint8Array(bytes)));
  // The viewport hides the stored type index's ids under the current toggles before the first frame.
  const typeToken = {};
  if (!(await installSnapshotTypeIndex(typeToken, host.typeIndex)) || isStale?.() || !instancedShardSupplyCurrent(modelId, supply)) return failClosed(typeToken);
  // Synchronous from here to the shard upload, which targets index 0.
  if (!canAdoptSingleModelSnapshot(modelId)) return failClosed(typeToken);
  const adoption = trace.span('scene.snapshotAdopt', () => scene.adoptSceneSnapshot(snapshot, device, pipeline), { batches: snapshot.batches.length });
  if (!adoption) return failClosed(typeToken);
  trace.milestone('scene.snapshotAdopted');
  tapSceneSnapshot('adopted', snapshot);
  const shardsUploaded = uploadSnapshotShards(scene, device, modelId, decodedShards);
  const uploaded = decodedShards.length > 0 ? { modelId, revision: instancedShardRevision(modelId) } : undefined;
  const preserveNavigation = userMovedCamera(renderer, peekAuthoritativeScoutFit()?.cameraSnapshot ?? null);
  if (!preserveNavigation) renderer.getCamera().reset();
  fitCameraToSnapshot(renderer, host, preserveNavigation);
  renderer.clearCaches();
  renderer.requestRender();
  return { adoption, shards, supply, shardsUploaded, uploaded, fit: host, typeToken, firstVisible: recordFirstVisible(trace, trace.milestone('geometry.firstAppend')) };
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
  if (isStale?.() || instancedShardModelRemoved(modelId, shardGeneration)) {
    clearSnapshotTypeIndex(adopted.typeToken);
    return null;
  }
  const meshes = chunks.flat();
  setPendingSceneSnapshot(adopted.adoption, () => {
    withdrawAdoptedShards(adopted); // the scene dropped them; the requeued ones count anew
    enqueueInstancedShards(modelId, adopted.shards, shardGeneration);
    completeInstancedShardSupply(modelId, adopted.shards.length, shardGeneration);
    forgetRefusedSnapshot(cacheResult, cacheKey);
  }, adopted.fit, trace, () => { adopted.uploaded = undefined; attestAdoptedShards(modelId, adopted, shardGeneration); });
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
  withdrawAdoptedShards(adopted);
}

/** The scene let go of the adopted shards: they no longer count as the model's. Nothing to do once the scene has kept them. */
function withdrawAdoptedShards(adopted: AdoptedSceneSnapshot): void {
  const { uploaded } = adopted;
  adopted.uploaded = undefined;
  if (uploaded) noteInstancedShardsWithdrawn(uploaded.modelId, uploaded.revision);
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
  const renderer = await waitRendererReady(isStale, trace, CAPTURE_RENDERER_WAIT_MS);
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
