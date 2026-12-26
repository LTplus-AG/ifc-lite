/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `requestRemesh`: rebuild the rendered meshes of edited elements with the
 * same wasm mesher the load used (#6232 WP1). The seam every authoring
 * commit calls — today `resizeWall` and undo/redo through
 * `remesh-registry.ts`; the authoring transaction (WP2) next.
 *
 *   1. expand the edited ids to what the edit moves (`affected-set.ts`);
 *   2. serialize just those elements and their context to a mini STEP file
 *      (`serializeEntitySubgraph`, O(affected), edits applied);
 *   3. mesh it in the long-lived re-mesh worker, in the model's load RTC
 *      frame, with the model's style wire (captured once per model);
 *   4. take the meshes to the render frame (`render-frame.ts`);
 *   5. swap them in with one `replaceEntityMeshes` update, which
 *      `useMeshEditDrain` hands to the renderer.
 *
 * A request superseded by a later one for any of the same elements, for a
 * model that was unloaded or reloaded, or for an element deleted meanwhile
 * is dropped ('stale'). A request that cannot be honoured says why in a
 * notice, once per model and reason; the edit itself is always kept.
 */

import type { StoreApi } from 'zustand';
import type { IfcDataStore } from '@ifc-lite/parser';
import { serializeEntitySubgraph } from '@ifc-lite/export';
import { RemeshClient, filterStyleWire, type RemeshConfig, type RemeshRequest, type RemeshResult, type StyleWire } from '@ifc-lite/geometry/remesh';
import type { ViewerState } from '@/store';
import { holdSettledState } from '@/store/settled-store';
import { getGpuParametricEntityIds } from '@/store/gpuParametricQueue';
import type { FederatedModel } from '@/store/types';
import { isIfcxDataStore } from '@/store/types';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { PreAlignmentMeshBaseline } from '@/store/slices/data-mesh-prealign';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { movesInFile } from '@/lib/model-placement/move-element';
import { remeshEditSource, type MeshEditSource } from '@/lib/collab/sent-edits';
import { snapshotFilePlacements } from '@/lib/collab/session-attempt';
import { expandAffectedSet, type RemeshCause } from './affected-set';
import { withAuthoredStyles } from './authored-style-wire';
import { forgetNotices, notice, refuse, type RemeshRefusal } from './remesh-notices';
import { contentStamp } from './content-stamp';
import { noteEditWhileLoading } from './edited-while-loading';
import { alignLoadFrame, applyLoadFrame, loadRtcFrame, sameAlignment, sameLoadFrame, sourceCoordinateInfo, type RenderFrameResult } from './render-frame';
import { colourMergedAmong, groupByGlobalId } from './remesh-mesh-groups';
import { awaitStoredSceneForRemesh, hydrateStoredForRemesh } from '@/lib/geometry-backing/hydrate-stored-model';

export type { RemeshCause } from './affected-set';
export type { RemeshRefusal } from './remesh-notices';
type Get = () => ViewerState;

export interface RemeshTimings { walk: number; styles: number; worker: number; prepass: number; produce: number; frame: number; total: number }
export type RemeshOutcome =
  | { status: 'applied'; globalIds: number[]; producedGlobalIds: number[]; csgFailures: number; ms: RemeshTimings }
  | { status: 'stale' }
  | { status: 'refused'; reason: RemeshRefusal }
  | { status: 'failed'; message: string };

/** What the service needs of a `RemeshClient`; tests pass a scripted one. */
export interface RemeshClientLike {
  readonly alive: boolean;
  remesh(request: RemeshRequest): Promise<RemeshResult>;
  styleWire(source: Uint8Array): Promise<StyleWire>;
  setConfig(config: RemeshConfig): void;
  dispose(): void;
}
type ClientFactory = (config: RemeshConfig) => Promise<RemeshClientLike>;

const defaultFactory: ClientFactory = (config) => RemeshClient.create(config);
let factory: ClientFactory = defaultFactory;
let client: Promise<RemeshClientLike> | null = null;
/** The started client, for the synchronous fast path below. */
let readyClient: RemeshClientLike | null = null;
let clientConfig = '';
const styleWires = new WeakMap<IfcDataStore, Promise<StyleWire>>();
const readyWires = new WeakMap<IfcDataStore, StyleWire>();
const generations = new Map<string, number>();
const storedNoticed = new Set<string>();
/** Bumped by every deliberate dispose, so a request it cut off reads as stale, not failed. */
let disposals = 0;

/** Swap the worker factory (tests; `null` restores the real worker). Disposes the current client. */
export function setRemeshClientFactory(next: ClientFactory | null): void {
  disposeRemeshClient();
  factory = next ?? defaultFactory;
}

/** Terminate the re-mesh worker; the next request starts a new one. */
export function disposeRemeshClient(): void {
  const current = client;
  if (current) disposals += 1;
  client = null;
  readyClient = null;
  clientConfig = '';
  void current?.then((c) => c.dispose(), () => undefined);
}

/**
 * Terminate the worker whenever a model is unloaded or reloaded. The worker
 * keeps whatever its wasm heap grew to (a style-wire pre-pass parses the whole
 * file, and wasm memory never shrinks), so an idle worker would otherwise pin
 * a closed model's footprint for the rest of the session. The next edit starts
 * a fresh one; style wires stay cached on the main thread, per data store.
 * Returns the unsubscribe.
 */
export function watchModelUnloads(subscribe: StoreApi<ViewerState>['subscribe']): () => void {
  return subscribe((state, previous) => {
    if (state.models === previous.models) return;
    for (const [id, model] of previous.models) {
      if (model.ifcDataStore && state.models.get(id)?.ifcDataStore !== model.ifcDataStore) {
        disposeRemeshClient();
        return;
      }
    }
  });
}

/**
 * The worker for `config`. Synchronous once it has started, so a commit's
 * request is posted before the commit's own re-render runs and the worker
 * meshes while the main thread renders.
 */
function clientFor(config: RemeshConfig): RemeshClientLike | Promise<RemeshClientLike> {
  if (readyClient?.alive) {
    const key = JSON.stringify(config);
    if (key !== clientConfig) {
      readyClient.setConfig(config);
      clientConfig = key;
    }
    return readyClient;
  }
  return startClient(config);
}

async function startClient(config: RemeshConfig): Promise<RemeshClientLike> {
  let current = client ? await client.catch(() => /* swallow-ok: failed prior start triggers fresh client below */ null) : null;
  if (!current?.alive) {
    const started = factory(config);
    client = started;
    clientConfig = JSON.stringify(config);
    try {
      current = await started;
    } catch (error) {
      if (client === started) client = null;
      throw error;
    }
  }
  const key = JSON.stringify(config);
  if (key !== clientConfig) {
    current.setConfig(config);
    clientConfig = key;
  }
  readyClient = current;
  return current;
}

/** The load toggles that change mesh output, as this model was loaded. */
function configFor(state: ViewerState, model: FederatedModel): RemeshConfig {
  return {
    mergeLayers: state.mergeLayers,
    tessellationQuality: model.tessellationTier ?? null,
    skipSmallCuts: model.skipSmallCuts ?? false,
    rectParamFastPath: true,
  };
}

/** The model's style wire, captured once per load; synchronous once captured. */
function styleWireFor(worker: RemeshClientLike, store: IfcDataStore): StyleWire | Promise<StyleWire> {
  const ready = readyWires.get(store);
  if (ready) return ready;
  let wire = styleWires.get(store);
  if (!wire) {
    wire = store.source.withMaterializedAsync((bytes) => worker.styleWire(bytes));
    styleWires.set(store, wire);
    wire.then((captured) => readyWires.set(store, captured), () => styleWires.delete(store));
  }
  return wire;
}

function stamp(modelId: string, ids: Iterable<number>): Map<string, number> {
  const stamps = new Map<string, number>();
  for (const id of ids) {
    const key = `${modelId}:${id}`;
    const next = (generations.get(key) ?? 0) + 1;
    generations.set(key, next);
    stamps.set(key, next);
  }
  return stamps;
}

/** Targets still owned by this request on the same load and not deleted; null if the model went away. */
function currentTargets(get: Get, modelId: string, store: IfcDataStore, stamps: Map<string, number>, ids: Iterable<number>): number[] | null {
  const state = get();
  if (state.models.get(modelId)?.ifcDataStore !== store) return null;
  const tombstones = state.mutationViews.get(modelId)?.getTombstones();
  return [...ids].filter((id) => generations.get(`${modelId}:${id}`) === stamps.get(`${modelId}:${id}`) && !tombstones?.has(id));
}

/** Whether any requested target had drawn geometry (flat non-opening mesh, instanced, or GPU-parametric) and received no replacement. */
function hasMissingDrawnTarget(modelId: string, model: FederatedModel, globalIds: ReadonlySet<number>, byGlobalId: ReadonlyMap<number, readonly unknown[]>): boolean {
  for (const m of model.geometryResult?.meshes ?? []) {
    if (globalIds.has(m.expressId) && !/^IfcOpening(?:Element|StandardCase)$|^IfcVoidingFeature$/i.test(m.ifcType ?? '') && !byGlobalId.get(m.expressId)?.length) return true;
  }
  const scene = getGlobalRenderer()?.getScene(), instanced = model.geometryResult?.instancedGeometryAabbs, gpu = getGpuParametricEntityIds(modelId);
  return [...globalIds].some((gid) => !byGlobalId.get(gid)?.length && Boolean(scene?.isInstancedEntity(gid) || instanced?.has(gid) || gpu?.has(gid)));
}

/** Requests still in flight per loaded model, by what they ask for and the edit state they asked it of. */
const inFlight = new WeakMap<object, Map<string, Promise<RemeshOutcome>>>();
/** What an edit did. A turn moves what a changed host moves, but nothing else draws it: a refusal always says so (#14913). */
export type EditCause = RemeshCause | 'turned';
type MeshRequestCause = EditCause | 'gpu-fallback';

const remeshCauseId = (get: Get, modelId: string): string | undefined =>
  get().undoStacks.get(modelId)?.at(-1)?.id ?? (get().redoStacks.get(modelId)?.length ? '' : undefined);

/**
 * Re-mesh `expressIds` (model-local) of `modelId` after an edit and mirror to collab.
 * Identical in-flight requests made before any further edit share one promise.
 */
export function requestRemesh(
  get: Get, modelId: string, expressIds: Iterable<number>, cause: MeshRequestCause, source?: MeshEditSource,
): Promise<RemeshOutcome> {
  const raw = [...expressIds], primaryId = cause === 'turned' ? raw[0] : undefined;
  const ids = raw.sort((a, b) => a - b), causeId = remeshCauseId(get, modelId);
  if (cause !== 'gpu-fallback' && source !== 'view') noteEditWhileLoading(get(), modelId, ids);
  const store = get().models.get(modelId)?.ifcDataStore;
  if (!store) return remesh(get, modelId, ids, cause, false, primaryId, source, causeId);
  let pending = inFlight.get(store);
  if (!pending) inFlight.set(store, pending = new Map());
  const key = `${cause}|${source ?? ''}|${get().mutationVersion}|${ids.join(',')}`;
  const shared = pending.get(key);
  if (shared) return shared;
  const request = remesh(get, modelId, ids, cause, false, primaryId, source, causeId);
  pending.set(key, request);
  const forget = () => { if (pending!.get(key) === request) pending!.delete(key); };
  void request.then(forget, forget);
  return request;
}

/** Panels wait for the edit's geometry, up to the settle cap (#10535). */
async function remesh(
  get: Get, modelId: string, expressIds: Iterable<number>, cause: MeshRequestCause, exact = false, primaryId?: number, source?: MeshEditSource, causeId?: string,
): Promise<RemeshOutcome> {
  const release = holdSettledState();
  try {
    return await remeshHeld(get, modelId, expressIds, cause, exact, primaryId, source, causeId);
  } finally {
    release();
  }
}

async function remeshHeld(
  get: Get, modelId: string, expressIds: Iterable<number>, cause: MeshRequestCause, exact = false, primaryId?: number, source?: MeshEditSource, causeId?: string,
): Promise<RemeshOutcome> {
  const start = performance.now(), turned = cause === 'turned';
  const waitScene = awaitStoredSceneForRemesh(modelId);
  if (waitScene && await waitScene === 'stale') return { status: 'stale' };
  const state = get(), model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!model || !store) return { status: 'stale' };
  if (!store.source || store.source.byteLength === 0 || isIfcxDataStore(store) || store.sourceKind === 'tabular') return refuse(modelId, 'noSource', turned);
  const frame = loadRtcFrame(model), madeIn = sourceCoordinateInfo(model);
  if (!frame) return refuse(modelId, 'noFrame', turned);
  let liveState = state, liveModel = model;
  const hydrateJob = hydrateStoredForRemesh(
    get, modelId, store, turned ? new Set() : storedNoticed, (message) => notice(modelId, 'remesh.failed', { message }, turned),
  );
  if (hydrateJob) {
    const hydrated = await hydrateJob;
    if (!hydrated.ok) return hydrated.outcome;
    liveState = hydrated.state;
    liveModel = hydrated.model;
  }
  const view = liveState.mutationViews.get(modelId) ?? null;
  const fallbackIds = cause === 'gpu-fallback' ? new Set(expressIds) : undefined;
  const targets = exact
    ? new Set([...expressIds].filter((id) => !view?.isDeleted(id)))
    : expandAffectedSet(store, view, fallbackIds ?? expressIds, cause === 'gpu-fallback' ? 'shape' : turned ? 'hostsChanged' : cause);
  if (fallbackIds) {
    // There was no edit. Only replace the products diverted from CPU meshing at load time.
    for (const id of targets) if (!fallbackIds.has(id)) targets.delete(id);
  }
  if (targets.size === 0) return { status: 'stale' };
  const mergedGlobalIds = colourMergedAmong(liveModel, new Set([...targets].map((id) => toGlobalIdFromModels(liveState.models, modelId, id))));
  const merged = [...targets].filter((id) => mergedGlobalIds.has(toGlobalIdFromModels(liveState.models, modelId, id)));
  if (merged.length > 0) {
    // A colour-merged mesh can't be swapped on its own. If every edited
    // element is colour-merged (or a shape edit hits one), refuse whole so
    // hosted children never detach from an unchanged host; otherwise drop
    // only the merged elements, warn, and mesh the rest (#6232, #14913).
    const mergedSet = new Set(merged);
    const primaryMerged = primaryId !== undefined ? mergedSet.has(primaryId) : [...expressIds].every((id) => mergedSet.has(id));
    if (cause === 'shape' || cause === 'gpu-fallback' || merged.length === targets.size || primaryMerged) {
      return refuse(modelId, 'colourMerged', turned);
    }
    notice(modelId, 'remesh.refused.colourMerged', undefined, turned);
    for (const id of merged) targets.delete(id);
  }
  const globalIds = new Set([...targets].map((id) => toGlobalIdFromModels(liveState.models, modelId, id)));
  const stamps = stamp(modelId, targets);
  const epoch = disposals;

  try {
    const dropMeshedMoves = movesInFile(get, modelId), bakedPlacements = snapshotFilePlacements(store, targets), sub = serializeEntitySubgraph(store, view, { targets });
    if (sub.unreadable.length > 0) return refuse(modelId, 'unreadable', turned);
    const revision = view?.getMutationRevision(), sent = contentStamp(sub.bytes); // the bytes go to the worker
    const walked = performance.now();
    // Awaited only while the worker or the wire is still starting, so a warm
    // request is posted within the commit that asked for it.
    const pendingWorker = clientFor(configFor(liveState, liveModel));
    const worker = pendingWorker instanceof Promise ? await pendingWorker : pendingWorker;
    const pendingWire = styleWireFor(worker, store);
    const wire = pendingWire instanceof Promise ? await pendingWire : pendingWire;
    const styled = performance.now();
    const result = await worker.remesh({
      buffer: sub.bytes,
      targets: Uint32Array.from(targets),
      frame,
      ...(cause === 'gpu-fallback' ? { geometryEvidence: 'with-meshes' as const } : {}),
      ...withAuthoredStyles(filterStyleWire(wire.styleIds, wire.styleColors, sub.ids), view, sub.ids),
      materialElementIds: wire.materialElementIds,
      materialColorCounts: wire.materialColorCounts,
      materialColors: wire.materialColors,
    });
    const meshed = performance.now();
    // If another edit superseded or deleted only some targets, re-mesh the remaining ones from the current file so e.g. a host never applies an old opening cut (#14913).
    // `gpu-fallback` owns its own stale-retry loop (`oversized-instances.ts`, `gpu-parametric-fallback.ts`).
    const keptAfterMesh = currentTargets(get, modelId, store, stamps, targets);
    if (!keptAfterMesh?.length || (cause === 'gpu-fallback' && keptAfterMesh.length < targets.size)) return { status: 'stale' };
    if (keptAfterMesh.length < targets.size) return remeshHeld(get, modelId, keptAfterMesh, cause, true, primaryId, source, causeId);
    // Moved onto another origin meanwhile: mesh again there, in the precision that origin gives (#14950).
    const moved = () => !sameLoadFrame(madeIn, sourceCoordinateInfo(get().models.get(modelId)!));
    if (moved()) return await remesh(get, modelId, exact ? targets : expressIds, cause, exact, primaryId, source, causeId);
    applyLoadFrame(result.meshes, get().models.get(modelId)!);
    // The alignment may wait for a map projection. If the whole model was
    // re-aligned meanwhile, the meshes go where the model stands now (#14950).
    let framed: RenderFrameResult, current: FederatedModel;
    do {
      current = get().models.get(modelId)!;
      framed = await alignLoadFrame(result.meshes, current, store, get().georefMutations.get(modelId));
      const keptAfterAlign = currentTargets(get, modelId, store, stamps, targets);
      if (!keptAfterAlign?.length || (cause === 'gpu-fallback' && keptAfterAlign.length < targets.size)) return { status: 'stale' };
      if (keptAfterAlign.length < targets.size) return remeshHeld(get, modelId, keptAfterAlign, cause, true, undefined, source, causeId);
      if (moved()) return await remesh(get, modelId, exact ? targets : expressIds, cause, exact, undefined, source, causeId);
      if (cause === 'gpu-fallback' && !sameAlignment(get().models.get(modelId), current)) return { status: 'stale' };
    } while (!sameAlignment(get().models.get(modelId), current));
    if (!framed.ok) return refuse(modelId, 'alignment', turned);
    // A move asks for no re-mesh, so it does not supersede this one. The new
    // meshes stand where the file had the elements before it: mesh them again (#14913).
    const now = get().mutationViews.get(modelId) ?? null;
    if ((now !== view || now?.getMutationRevision() !== revision)
      && contentStamp(serializeEntitySubgraph(store, now, { targets }).bytes) !== sent) return remeshHeld(get, modelId, targets, cause, exact, undefined, source, remeshCauseId(get, modelId));
    const byGlobalId = groupByGlobalId(globalIds, framed.meshes, framed.meshes);
    const preAligned = framed.preAligned
      ? groupByGlobalId<PreAlignmentMeshBaseline>(globalIds, framed.meshes, framed.preAligned)
      : undefined;
    const drawnMissing = turned && hasMissingDrawnTarget(modelId, current, globalIds, byGlobalId);
    dropMeshedMoves(new Set(byGlobalId.keys()));
    get().replaceEntityMeshes(modelId, byGlobalId, preAligned, remeshEditSource(now, sub.ids, cause, source), causeId);
    for (const id of targets) {
      const meshes = byGlobalId.get(toGlobalIdFromModels(get().models, modelId, id));
      if (meshes?.length) get().mirrorEntityGeometry(modelId, id, meshes, bakedPlacements);
    }
    const producedGlobalIds = [...byGlobalId.entries()].filter(([, m]) => m.length > 0).map(([id]) => id);
    if (producedGlobalIds.length > 0) {
      forgetNotices(modelId);
      for (const key of storedNoticed) if (key.startsWith(`${modelId}:`)) storedNoticed.delete(key);
    }
    if (drawnMissing) notice(modelId, 'remesh.refused.unreadable', undefined, true);
    const end = performance.now();
    return {
      status: 'applied',
      globalIds: [...globalIds],
      producedGlobalIds,
      csgFailures: result.csgFailures,
      ms: {
        walk: walked - start, styles: styled - walked, worker: meshed - styled,
        prepass: result.ms.prepass, produce: result.ms.produce, frame: end - meshed, total: end - start,
      },
    };
  } catch (error) {
    // The worker was terminated on purpose (another model unloaded) while
    // this ran: ask again on a fresh one unless the request went stale anyway.
    if (disposals !== epoch) {
      const kept = currentTargets(get, modelId, store, stamps, targets);
      if (!kept?.length || (cause === 'gpu-fallback' && kept.length < targets.size)) return { status: 'stale' };
      return remesh(get, modelId, kept, cause, exact || kept.length < targets.size, undefined, source, causeId);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error('[remesh] failed:', error);
    notice(modelId, 'remesh.failed', { message }, turned);
    return { status: 'failed', message };
  }
}
