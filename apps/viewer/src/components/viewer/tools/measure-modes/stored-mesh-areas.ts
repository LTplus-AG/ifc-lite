/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand triangulated surface area cache and resolution for flat meshes kept
 * in a reopened model's OPFS stored copy (#14770).
 *
 * Flat `MeshData[]` are read through {@link readStoredFlatMeshes} only from a
 * committed subscription when a selection actually asks for a non-resident flat
 * element, summed immediately via {@link collectMeshAreas}, and dropped so no
 * mesh vertex buffers are retained in memory. Only the small per-entity area
 * map (keyed by model-local expressId) lives in a WeakMap tied to the model's
 * `IfcDataStore`. Transient read failures are scoped to the request token so
 * they never loop on the same selection and still allow retry on reselection
 * or remount.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as resolveI18n } from '@/i18n/registry';
import { geometryVolumesSurviveAlignment } from '@/lib/compare/alignmentTrust';
import { isSeededSnapshot, sharedMeshedIds } from '@/lib/object-count';
import { keepsFlatMeshesStored, ModelShapesUnreadableError, readStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead, storedSceneReadFor, storedSceneReadRevision, subscribeStoredSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import {
  getOpfsAnalysisBacking,
  hasOpfsFlatEntity,
  subscribeOpfsAnalysisBacking,
  type OpfsAnalysisBacking,
} from '@/services/opfs-cache/opfs-analysis-backing';
import { toGlobalIdFromModels } from '@/store/globalId';
import { storedOccurrenceOwners } from '@/store/instancedShardQueue';
import type { EntityRef, FederatedModel } from '@/store/types';
import { collectMeshAreas, type MeshAreaEntry } from './mesh-area';

export type StoredAreaModel = Pick<
  FederatedModel,
  'id' | 'name' | 'ifcDataStore' | 'geometryResult' | 'federationAlignmentStatus'
>;

export interface ResidentModelMeshAreas {
  readonly residentIds: ReadonlySet<number>;
  readonly areas: ReadonlyMap<number, MeshAreaEntry>;
}

export interface StoredMeshAreaPlan {
  readonly request: object;
  readonly targets: ReadonlyMap<string, StoredAreaModel>;
}

interface CachedAreas {
  readonly backing: OpfsAnalysisBacking | undefined;
  readonly areas: ReadonlyMap<number, MeshAreaEntry>;
}

type ReadOutcome =
  | { readonly status: 'ok'; readonly areas: ReadonlyMap<number, MeshAreaEntry> }
  | { readonly status: 'rejected'; readonly reason: string }
  | { readonly status: 'superseded' };

interface PendingRead {
  readonly backing: OpfsAnalysisBacking | undefined;
  readonly promise: Promise<ReadOutcome>;
}

const storedAreasByKey = new WeakMap<object, CachedAreas>();
const inFlightByKey = new WeakMap<object, PendingRead>();
const requestErrorsByToken = new WeakMap<object, ReadonlyMap<string, string>>();
const listeners = new Set<() => void>();
let revision = 0;

function notify(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

export function storedMeshAreasRevision(): number {
  return revision + storedSceneReadRevision();
}

const cacheKeyFor = (model: StoredAreaModel): object | null =>
  (model.ifcDataStore as IfcDataStore | null | undefined) ?? model.geometryResult ?? null;

const backingFor = (model: StoredAreaModel): OpfsAnalysisBacking | undefined => {
  const store = model.ifcDataStore as IfcDataStore | null | undefined;
  return store ? getOpfsAnalysisBacking(store) : undefined;
};

function occurrenceOwnersFor(
  cache: Map<string, ReadonlySet<number>>,
  modelId: string,
): ReadonlySet<number> {
  let owners = cache.get(modelId);
  if (!owners) {
    owners = storedOccurrenceOwners(modelId);
    cache.set(modelId, owners);
  }
  return owners;
}

/**
 * Whether `localId` has a flat mesh stored in `model`'s OPFS copy (or is a
 * meshed element on a seeded snapshot whose backing is missing, so readback
 * surfaces an honest unreadable error instead of silently claiming no mesh).
 */
function hasStoredFlatMesh(
  model: StoredAreaModel,
  localId: number,
  globalId: number,
  occurrenceOwnersCache: Map<string, ReadonlySet<number>>,
): boolean {
  if (!keepsFlatMeshesStored(model)) return false;
  const store = model.ifcDataStore as IfcDataStore | null | undefined;
  const backing = store ? getOpfsAnalysisBacking(store) : undefined;
  if (backing && store) {
    if (hasOpfsFlatEntity(store, localId)) return true;
    // Secondary owners of a stored colour-merged mesh appear in sharedMeshedIds
    // without a dedicated flatEvidence row; exclude instanced-only entities.
    return Boolean(
      model.geometryResult
      && isSeededSnapshot(model.geometryResult)
      && sharedMeshedIds(model.geometryResult).has(globalId)
      && !occurrenceOwnersFor(occurrenceOwnersCache, model.id).has(localId)
      && !model.geometryResult.instancedGeometryHashes?.has(globalId)
      && !model.geometryResult.instancedGeometryAabbs?.has(globalId)
      && !model.geometryResult.instancedGeometryVolumes?.has(globalId),
    );
  }
  return Boolean(
    model.geometryResult
    && isSeededSnapshot(model.geometryResult)
    && sharedMeshedIds(model.geometryResult).has(globalId),
  );
}

/** Synchronously return the cached local-id area map if already computed for this store/backing. */
function getCachedStoredMeshAreas(
  model: StoredAreaModel,
): ReadonlyMap<number, MeshAreaEntry> | undefined {
  const key = cacheKeyFor(model);
  if (!key) return undefined;
  const backing = backingFor(model);
  const cached = storedAreasByKey.get(key);
  return cached && cached.backing === backing ? cached.areas : undefined;
}

/**
 * Read `model`'s stored flat meshes once for its current `(key, backing)`,
 * compute per-entity surface areas, and drop `MeshData[]` immediately.
 * Concurrent calls for the same `(key, backing)` share one readback; if a newer
 * backing supersedes this read before settlement, both cache writes and
 * notifications are skipped so late settlements never clobber the newer backing.
 */
function loadStoredMeshAreas(model: StoredAreaModel): Promise<ReadOutcome> {
  const cached = getCachedStoredMeshAreas(model);
  if (cached) return Promise.resolve({ status: 'ok', areas: cached });

  const key = cacheKeyFor(model);
  const backing = backingFor(model);
  if (key) {
    const existing = inFlightByKey.get(key);
    if (existing && existing.backing === backing) return existing.promise;
  }

  let entry: PendingRead | undefined;
  const isCurrent = (): boolean =>
    !key || (inFlightByKey.get(key) === entry && backingFor(model) === backing);

  const promise: Promise<ReadOutcome> = (async (): Promise<ReadOutcome> => {
    try {
      const meshes = await readStoredFlatMeshes(model);
      if (!isCurrent()) return { status: 'superseded' };
      const areas = meshes ? collectMeshAreas([meshes]) : new Map<number, MeshAreaEntry>();
      if (key) {
        storedAreasByKey.set(key, { backing, areas });
        inFlightByKey.delete(key);
      }
      notify();
      return { status: 'ok', areas };
    } catch (err) {
      if (!isCurrent()) return { status: 'superseded' };
      if (key) inFlightByKey.delete(key);
      const reason = err instanceof ModelShapesUnreadableError
        ? err.message
        : new ModelShapesUnreadableError(model, err).message;
      return { status: 'rejected', reason };
    }
  })();

  if (key) {
    entry = { backing, promise };
    inFlightByKey.set(key, entry);
  }
  return promise;
}

/**
 * Committed subscription for `useSyncExternalStore`: listens for area cache and
 * stored-scene-read changes, and kicks off any needed OPFS reads for `plan`
 * strictly after commit (never during render). Failures are recorded on
 * `plan.request` only while the subscription stays active and unsuperseded.
 */
export function subscribeStoredMeshAreaPlan(
  plan: StoredMeshAreaPlan,
  onStoreChange: () => void,
): () => void {
  let active = true;
  let backingCheckQueued = false;
  listeners.add(onStoreChange);
  const unsubRead = subscribeStoredSceneRead(onStoreChange);
  const seenBackings = new Map<string, OpfsAnalysisBacking | undefined>();

  const runPlan = () => {
    if (!active || plan.targets.size === 0) return;
    const entries: Array<{ modelKey: string; model: StoredAreaModel; backing: OpfsAnalysisBacking | undefined }> = [];
    for (const [modelKey, model] of plan.targets) {
      const backing = backingFor(model);
      seenBackings.set(modelKey, backing);
      if (!getCachedStoredMeshAreas(model)) entries.push({ modelKey, model, backing });
    }
    if (entries.length === 0) return;
    void Promise.all(entries.map(({ model }) => loadStoredMeshAreas(model))).then((outcomes) => {
      if (!active) return;
      const errors = new Map<string, string>();
      let needsRetry = false;
      let hasActiveOutcome = false;
      outcomes.forEach((outcome, index) => {
        const { modelKey, model, backing } = entries[index];
        const current = backingFor(model);
        if (outcome.status === 'superseded' || current !== backing) {
          if (seenBackings.get(modelKey) !== current) needsRetry = true;
          return;
        }
        hasActiveOutcome = true;
        if (outcome.status === 'rejected') errors.set(modelKey, outcome.reason);
      });
      if (needsRetry) {
        requestErrorsByToken.delete(plan.request);
        revision += 1;
        onStoreChange();
        runPlan();
        return;
      }
      if (!hasActiveOutcome) return;
      requestErrorsByToken.set(plan.request, errors);
      revision += 1;
      onStoreChange();
    });
  };

  const unsubBacking = subscribeOpfsAnalysisBacking(() => {
    if (!active || backingCheckQueued || plan.targets.size === 0) return;
    backingCheckQueued = true;
    queueMicrotask(() => {
      backingCheckQueued = false;
      if (!active) return;
      if (![...plan.targets].some(([key, model]) => seenBackings.get(key) !== backingFor(model))) return;
      requestErrorsByToken.delete(plan.request);
      revision += 1;
      onStoreChange();
      runPlan();
    });
  });

  if (plan.targets.size > 0 && !requestErrorsByToken.has(plan.request)) runPlan();

  return () => {
    active = false;
    listeners.delete(onStoreChange);
    unsubRead();
    unsubBacking();
  };
}

interface StoredAreaLookupContext {
  readonly refs: readonly EntityRef[];
  readonly models: ReadonlyMap<string, FederatedModel>;
  readonly legacyModel: StoredAreaModel | undefined;
  readonly residentByModel: ReadonlyMap<string, Pick<ResidentModelMeshAreas, 'residentIds'>>;
  readonly mutationViews: ReadonlyMap<string, MutablePropertyView>;
}

const modelKeyFor = (models: ReadonlyMap<string, FederatedModel>, ref: EntityRef): string =>
  (models.size === 0 || ref.modelId === 'legacy' ? '__legacy__' : ref.modelId);

/**
 * Pure planner identifying reopened models whose OPFS flat meshes are needed
 * for `refs` and not yet cached on their store. Skips resident, deleted,
 * instanced-only, and federation-alignment-rescaled models.
 */
export function planStoredMeshAreaTargets({
  refs, models, legacyModel, residentByModel, mutationViews,
}: StoredAreaLookupContext): Map<string, StoredAreaModel> {
  const targets = new Map<string, StoredAreaModel>();
  const occurrenceOwnersCache = new Map<string, ReadonlySet<number>>();
  for (const ref of refs) {
    const modelKey = modelKeyFor(models, ref);
    const globalId = toGlobalIdFromModels(models, ref.modelId, ref.expressId);
    if (residentByModel.get(modelKey)?.residentIds.has(globalId)) continue;
    const model: StoredAreaModel | undefined = models.size === 0 ? legacyModel : models.get(modelKey);
    if (!model || targets.has(modelKey) || mutationViews.get(modelKey)?.isDeleted(ref.expressId)) continue;
    if (!hasStoredFlatMesh(model, ref.expressId, globalId, occurrenceOwnersCache)) continue;
    if (!geometryVolumesSurviveAlignment(model.federationAlignmentStatus)) continue;
    targets.set(modelKey, model);
  }
  return targets;
}

export interface SelectionMeshAreaResolution {
  readonly meshAreas: Array<number | undefined>;
  readonly meshAreaIncomplete: number;
  readonly meshAreaLoading: number;
  readonly meshAreaUnreadable: number;
  readonly meshAreaUnreadableReasons: string[];
  readonly meshAreaRescaled: number;
  readonly meshAreaRescaledReasons: string[];
}

/**
 * Pure resolver for per-element triangulated mesh areas for `refs`, combining
 * resident (and released-CPU) meshes with cached OPFS stored areas (#14770).
 * Starts no side effects during render; reads are started by
 * {@link subscribeStoredMeshAreaPlan} on commit.
 */
export function resolveSelectionMeshAreas(
  context: StoredAreaLookupContext & {
    readonly meshAreasByModel: ReadonlyMap<string, ResidentModelMeshAreas>;
    readonly request: object;
  },
): SelectionMeshAreaResolution {
  const { refs, models, legacyModel, meshAreasByModel, mutationViews, request } = context;
  const requestErrors = requestErrorsByToken.get(request);
  const storedSettled = requestErrors !== undefined;
  let meshAreaIncomplete = 0;
  let meshAreaLoading = 0;
  let meshAreaUnreadable = 0;
  let meshAreaRescaled = 0;
  const meshAreaUnreadableReasons = new Set<string>();
  const meshAreaRescaledReasons = new Set<string>();
  const meshAreas: Array<number | undefined> = [];
  const occurrenceOwnersCache = new Map<string, ReadonlySet<number>>();
  const pushEntry = (entry: MeshAreaEntry | undefined) => {
    if (entry?.incomplete) meshAreaIncomplete += 1;
    meshAreas.push(entry?.area);
  };

  for (const ref of refs) {
    const modelKey = modelKeyFor(models, ref);
    const globalId = toGlobalIdFromModels(models, ref.modelId, ref.expressId);
    if (mutationViews.get(modelKey)?.isDeleted(ref.expressId)) { meshAreas.push(undefined); continue; }
    const residentSource = meshAreasByModel.get(modelKey);
    if (residentSource?.residentIds.has(globalId)) { pushEntry(residentSource.areas.get(globalId)); continue; }

    const model: StoredAreaModel | undefined = models.size === 0 ? legacyModel : models.get(modelKey);
    const targetReading = ref.modelId === 'legacy'
      ? (storedSceneReadFor('legacy') !== undefined || (models.size === 0 && storedSceneRead() !== undefined))
      : storedSceneReadFor(ref.modelId) !== undefined;
    if (targetReading && (!model || !model.ifcDataStore || !model.geometryResult)) { meshAreaLoading += 1; continue; }
    const cachedStored = model ? getCachedStoredMeshAreas(model) : undefined;
    if (model && (cachedStored?.has(ref.expressId) || hasStoredFlatMesh(model, ref.expressId, globalId, occurrenceOwnersCache))) {
      if (!geometryVolumesSurviveAlignment(model.federationAlignmentStatus)) {
        meshAreaRescaled += 1;
        meshAreaRescaledReasons.add(resolveI18n('modelLoad.shapesDisplaced', { model: model.name }));
        continue;
      }
      if (cachedStored) { pushEntry(cachedStored.get(ref.expressId)); continue; }
      const errorReason = requestErrors?.get(modelKey);
      if (errorReason) { meshAreaUnreadable += 1; meshAreaUnreadableReasons.add(errorReason); continue; }
      if (!storedSettled) { meshAreaLoading += 1; continue; }
    }

    meshAreas.push(undefined);
  }

  return {
    meshAreas,
    meshAreaIncomplete,
    meshAreaLoading,
    meshAreaUnreadable,
    meshAreaUnreadableReasons: [...meshAreaUnreadableReasons],
    meshAreaRescaled,
    meshAreaRescaledReasons: [...meshAreaRescaledReasons],
  };
}
