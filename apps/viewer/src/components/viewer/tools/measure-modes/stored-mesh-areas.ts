/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand triangulated surface area cache and resolution for flat meshes kept
 * in a reopened model's OPFS stored copy (#14770).
 *
 * Flat `MeshData[]` are read through {@link readStoredFlatMeshes} only when a
 * selection actually asks for a non-resident flat element, summed immediately
 * via {@link collectMeshAreas}, and dropped so no mesh vertex buffers are
 * retained in memory. Only the small per-entity area map (keyed by model-local
 * expressId) lives in a WeakMap tied to the model's `IfcDataStore`.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as resolveI18n } from '@/i18n/registry';
import { geometryVolumesSurviveAlignment } from '@/lib/compare/alignmentTrust';
import { isSeededSnapshot, sharedMeshedIds } from '@/lib/object-count';
import { keepsFlatMeshesStored, readStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import {
  getOpfsAnalysisBacking,
  hasOpfsFlatEntity,
  type OpfsAnalysisBacking,
} from '@/services/opfs-cache/opfs-analysis-backing';
import { toGlobalIdFromModels } from '@/store/globalId';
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

interface CachedAreas {
  readonly backing: OpfsAnalysisBacking;
  readonly areas: ReadonlyMap<number, MeshAreaEntry>;
}

interface PendingRead {
  readonly backing: OpfsAnalysisBacking;
  readonly promise: Promise<ReadonlyMap<number, MeshAreaEntry>>;
}

const storedAreasByStore = new WeakMap<IfcDataStore, CachedAreas>();
const inFlightByStore = new WeakMap<IfcDataStore, PendingRead>();

/**
 * Whether `localId` has a flat mesh stored in `model`'s OPFS copy (or is a
 * meshed element on a seeded snapshot whose backing is missing, so readback
 * surfaces an honest unreadable error instead of silently claiming no mesh).
 */
export function hasStoredFlatMesh(
  model: StoredAreaModel,
  localId: number,
  globalId: number,
): boolean {
  if (!keepsFlatMeshesStored(model)) return false;
  const store = model.ifcDataStore as IfcDataStore | null | undefined;
  const backing = store ? getOpfsAnalysisBacking(store) : undefined;
  if (backing && store) return hasOpfsFlatEntity(store, localId);
  return Boolean(
    model.geometryResult
    && isSeededSnapshot(model.geometryResult)
    && sharedMeshedIds(model.geometryResult).has(globalId),
  );
}

/** Synchronously return the cached local-id area map if already computed for this store/backing. */
export function getCachedStoredMeshAreas(
  model: StoredAreaModel,
): ReadonlyMap<number, MeshAreaEntry> | undefined {
  const store = model.ifcDataStore as IfcDataStore | null | undefined;
  if (!store) return undefined;
  const backing = getOpfsAnalysisBacking(store);
  if (!backing) return undefined;
  const cached = storedAreasByStore.get(store);
  return cached && cached.backing === backing ? cached.areas : undefined;
}

/**
 * Read `model`'s stored flat meshes once, compute per-entity surface areas,
 * drop the `MeshData[]` immediately, and cache only the area map on the store.
 * Concurrent calls for the same `(store, backing)` share one readback.
 */
export function loadStoredMeshAreas(
  model: StoredAreaModel,
): Promise<ReadonlyMap<number, MeshAreaEntry>> {
  const cached = getCachedStoredMeshAreas(model);
  if (cached) return Promise.resolve(cached);

  const store = model.ifcDataStore as IfcDataStore | null | undefined;
  const backing = store ? getOpfsAnalysisBacking(store) : undefined;
  if (store && backing) {
    const existing = inFlightByStore.get(store);
    if (existing && existing.backing === backing) return existing.promise;
  }

  const promise = (async (): Promise<ReadonlyMap<number, MeshAreaEntry>> => {
    const meshes = await readStoredFlatMeshes(model);
    if (!meshes) return new Map();
    const areas = collectMeshAreas([meshes]);
    if (store && backing) {
      storedAreasByStore.set(store, { backing, areas });
    }
    return areas;
  })();

  if (store && backing) {
    const entry: PendingRead = { backing, promise };
    inFlightByStore.set(store, entry);
    void promise.then(
      () => { if (inFlightByStore.get(store) === entry) inFlightByStore.delete(store); },
      () => { if (inFlightByStore.get(store) === entry) inFlightByStore.delete(store); },
    );
  }

  return promise;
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
 * Identify reopened models whose OPFS flat meshes are needed for `refs` and not
 * yet cached on their store. Skips resident, deleted, instanced-only, and
 * federation-alignment-rescaled models.
 */
export function planStoredMeshAreaTargets({
  refs,
  models,
  legacyModel,
  residentByModel,
  mutationViews,
}: StoredAreaLookupContext): Map<string, StoredAreaModel> {
  const targets = new Map<string, StoredAreaModel>();
  for (const ref of refs) {
    const modelKey = modelKeyFor(models, ref);
    const globalId = toGlobalIdFromModels(models, ref.modelId, ref.expressId);
    if (residentByModel.get(modelKey)?.residentIds.has(globalId)) continue;
    const model: StoredAreaModel | undefined = models.size === 0 ? legacyModel : models.get(modelKey);
    if (!model || targets.has(modelKey)) continue;
    if (mutationViews.get(modelKey)?.isDeleted(ref.expressId)) continue;
    if (!hasStoredFlatMesh(model, ref.expressId, globalId)) continue;
    if (!geometryVolumesSurviveAlignment(model.federationAlignmentStatus)) continue;
    if (getCachedStoredMeshAreas(model)) continue;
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
 * Resolve per-element triangulated mesh areas for `refs`, combining resident
 * (and released-CPU) meshes with cached OPFS stored areas (#14770).
 *
 * Surface area is invariant under rigid rotation and translation (including RTC
 * rebase), so only federation alignment rescaling (`!geometryVolumesSurviveAlignment`)
 * withholds un-rebaked stored areas. Resident meshes always override stored ones.
 */
export function resolveSelectionMeshAreas(
  context: StoredAreaLookupContext & {
    readonly meshAreasByModel: ReadonlyMap<string, ResidentModelMeshAreas>;
    readonly storedSettled: boolean;
    readonly storedErrors: ReadonlyMap<string, string>;
  },
): SelectionMeshAreaResolution {
  const { refs, models, legacyModel, meshAreasByModel, mutationViews, storedSettled, storedErrors } = context;
  let meshAreaIncomplete = 0;
  let meshAreaLoading = 0;
  let meshAreaUnreadable = 0;
  let meshAreaRescaled = 0;
  const meshAreaUnreadableReasons = new Set<string>();
  const meshAreaRescaledReasons = new Set<string>();
  const meshAreas: Array<number | undefined> = [];

  for (const ref of refs) {
    const modelKey = modelKeyFor(models, ref);
    const globalId = toGlobalIdFromModels(models, ref.modelId, ref.expressId);
    const residentSource = meshAreasByModel.get(modelKey);
    if (residentSource?.residentIds.has(globalId)) {
      const entry = residentSource.areas.get(globalId);
      if (!entry) {
        meshAreas.push(undefined);
      } else {
        if (entry.incomplete) meshAreaIncomplete += 1;
        meshAreas.push(entry.area);
      }
      continue;
    }

    const model: StoredAreaModel | undefined = models.size === 0 ? legacyModel : models.get(modelKey);
    if (storedSceneRead() && (!model || !model.ifcDataStore || !model.geometryResult)) {
      meshAreaLoading += 1;
      continue;
    }
    if (
      model
      && !mutationViews.get(modelKey)?.isDeleted(ref.expressId)
      && hasStoredFlatMesh(model, ref.expressId, globalId)
    ) {
      if (!geometryVolumesSurviveAlignment(model.federationAlignmentStatus)) {
        meshAreaRescaled += 1;
        meshAreaRescaledReasons.add(resolveI18n('modelLoad.shapesDisplaced', { model: model.name }));
        continue;
      }
      const cachedStored = getCachedStoredMeshAreas(model);
      if (cachedStored) {
        const entry = cachedStored.get(ref.expressId);
        if (!entry) {
          meshAreas.push(undefined);
        } else {
          if (entry.incomplete) meshAreaIncomplete += 1;
          meshAreas.push(entry.area);
        }
        continue;
      }
      const errorReason = storedErrors.get(modelKey);
      if (errorReason) {
        meshAreaUnreadable += 1;
        meshAreaUnreadableReasons.add(errorReason);
        continue;
      }
      if (!storedSettled) {
        meshAreaLoading += 1;
        continue;
      }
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
