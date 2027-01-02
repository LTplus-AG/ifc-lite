/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared BCF ID lookup utilities.
 *
 * Provides conversion between IFC GlobalId strings and expressIds,
 * accounting for multi-model federation offsets, single-model fallback,
 * and effective mutation overlays (authored, renamed, and deleted entities).
 */

import type { EntityRef, FederatedModel } from '@/store/types';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { toGlobalIdFromModels } from '@/store/globalId';
import {
  isMutationRuntimeBridgeLoaded,
  readEffectiveMetadataRecord,
} from '@/store/slices/mutationRuntimeBridge.entry';

export interface IdLookupResult {
  expressId: number;
  modelId: string;
}

export type ComponentRef = number | EntityRef;
export type ResolvedGlobalIds = string | readonly string[] | null;

interface OverlayGlobalIdIndex {
  revision: number;
  bridgeLoaded: boolean;
  overlayByGuid: Map<string, number>;
  overriddenExpressIds: Set<number>;
}

const overlayIndexCache = new WeakMap<IfcDataStore, WeakMap<MutablePropertyView, OverlayGlobalIdIndex>>();

function getOverlayGlobalIdIndex(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView,
): OverlayGlobalIdIndex {
  const revision = mutationView.getMutationRevision();
  const bridgeLoaded = isMutationRuntimeBridgeLoaded();
  let byView = overlayIndexCache.get(dataStore);
  const cached = byView?.get(mutationView);
  if (cached && cached.revision === revision && cached.bridgeLoaded === bridgeLoaded) {
    return cached;
  }

  const overlayByGuid = new Map<string, number>();
  const overriddenExpressIds = new Set<number>();

  for (const expressId of mutationView.getEditedEntityIds()) {
    if (mutationView.isDeleted(expressId)) continue;
    const isNew = mutationView.hasNewEntity(expressId);
    const hasTypeMutation = mutationView.getEntityTypeMutation(expressId) !== null;
    const hasPositionalGuid = mutationView.getPositionalMutationsForEntity(expressId)?.has(0) === true;
    const hasNamedGuid = mutationView.getAttributeMutationsForEntity(expressId).some((row) => row.name === 'GlobalId');
    if (!isNew && !hasTypeMutation && !hasPositionalGuid && !hasNamedGuid) continue;

    if (!isNew) overriddenExpressIds.add(expressId);
    const record = readEffectiveMetadataRecord(dataStore, expressId, mutationView);
    if (!record || record.names[0] !== 'GlobalId') continue;
    const guid = (isNew || hasPositionalGuid || hasNamedGuid)
      ? record.attributes[0]
      : dataStore.entities?.getGlobalId?.(expressId);
    if (typeof guid === 'string' && guid.length > 0 && !overlayByGuid.has(guid)) {
      overlayByGuid.set(guid, expressId);
    }
  }

  const next: OverlayGlobalIdIndex = { revision, bridgeLoaded, overlayByGuid, overriddenExpressIds };
  if (!byView) {
    byView = new WeakMap();
    overlayIndexCache.set(dataStore, byView);
  }
  byView.set(mutationView, next);
  return next;
}

function resolveLocalExpressIdByGlobalId(
  dataStore: IfcDataStore | null | undefined,
  mutationView: MutablePropertyView | undefined,
  globalIdString: string,
): number | null {
  if (!dataStore || !globalIdString) return null;
  if (!mutationView || !mutationView.hasPendingChanges()) {
    const parsedId = dataStore.entities?.getExpressIdByGlobalId(globalIdString);
    return parsedId !== undefined && parsedId > 0 ? parsedId : null;
  }

  const index = getOverlayGlobalIdIndex(dataStore, mutationView);
  const parsedId = dataStore.entities?.getExpressIdByGlobalId(globalIdString);
  if (
    parsedId !== undefined
    && parsedId > 0
    && !mutationView.isDeleted(parsedId)
    && !index.overriddenExpressIds.has(parsedId)
  ) {
    return parsedId;
  }

  return index.overlayByGuid.get(globalIdString) ?? null;
}

function globalIdsOf(value: ResolvedGlobalIds): readonly string[] {
  if (value === null) return [];
  return typeof value === 'string' ? [value] : value;
}

/** Resolve refs to IFC GlobalIds once, preserving first-seen order. Passing a
 * shared `seen` set deduplicates across several serialized BCF groups. */
export function resolveUniqueGlobalIds<T>(
  refs: Iterable<T>,
  resolve: (ref: T) => ResolvedGlobalIds,
  seen = new Set<string>(),
): string[] {
  const guids: string[] = [];
  for (const ref of refs) {
    for (const guid of globalIdsOf(resolve(ref))) {
      if (seen.has(guid)) continue;
      seen.add(guid);
      guids.push(guid);
    }
  }
  return guids;
}

/** Resolve every model-qualified IFC entity affected by one renderer id.
 * Overlapping model ranges are possible while a collaboration-room model and
 * an ordinary model coexist, so a numeric component is intentionally plural. */
export function resolveCapturedRefGlobalIds(
  ref: ComponentRef,
  modelIds: Iterable<string>,
  resolveInModel: (modelId: string, globalId: number) => EntityRef | null,
  resolveGlobalId: (ref: EntityRef) => string | null,
): string[] {
  const exactRefs: EntityRef[] = [];
  if (typeof ref !== 'number') {
    exactRefs.push(ref);
  } else {
    const ids = [...modelIds];
    if (ids.length === 0) exactRefs.push({ modelId: 'legacy', expressId: ref });
    else {
      for (const modelId of ids) {
        const exact = resolveInModel(modelId, ref);
        if (exact) exactRefs.push(exact);
      }
    }
  }
  return resolveUniqueGlobalIds(exactRefs, resolveGlobalId);
}

/**
 * Convert IFC GlobalId string to expressId (with model offset for federation).
 * Searches federated models first, then falls back to the legacy single-model store.
 * When `mutationViews` is provided, reflects authored overlay entities, renamed
 * GlobalIds, and deleted tombstones at the view's current revision.
 */
export function globalIdToExpressId(
  globalIdString: string,
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  mutationViews?: ReadonlyMap<string, MutablePropertyView>,
): IdLookupResult | null {
  if (!globalIdString) return null;
  // Multi-model path
  for (const [modelId, model] of models.entries()) {
    const localExpressId = resolveLocalExpressIdByGlobalId(
      model.ifcDataStore,
      mutationViews?.get(modelId),
      globalIdString,
    );
    if (localExpressId !== null) {
      return {
        expressId: toGlobalIdFromModels(models, modelId, localExpressId),
        modelId,
      };
    }
  }
  // Single-model fallback
  if (models.size === 0 && ifcDataStore?.entities) {
    const localExpressId = resolveLocalExpressIdByGlobalId(
      ifcDataStore,
      mutationViews?.get('legacy'),
      globalIdString,
    );
    if (localExpressId !== null) {
      return { expressId: localExpressId, modelId: 'legacy' };
    }
  }
  return null;
}
