/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model selection and `BulkQueryEngine` wiring for `BulkPropertyEditor`.
 *
 * All expensive computation is gated behind `open` so IFC loading is never impacted.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { BulkQueryEngine } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { canMutateData } from '@/store/mutation-permission';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { defaultAuthoringModelId } from '@/lib/model-placement/history';
import { effectiveSpatialMembers } from '@/lib/effective-spatial-members';
import type { BulkTargetSource } from './bulk-targets';
import { captureBulkTargetEngines } from './bulk-target-lifetime';

export function useBulkEditorEngines(
  open: boolean,
  targetSource: BulkTargetSource,
  targetGroups: ReadonlyMap<string, number[]>,
  models: ReadonlyMap<string, FederatedModel>,
  currentModelName: string,
) {
  const mutationViews = useViewerStore((s) => s.mutationViews);
  // Also get legacy single-model state for backward compatibility
  const legacyIfcDataStore = useViewerStore((s) => s.ifcDataStore);
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  // Get list of models - only when dialog is open
  const modelList = useMemo(() => {
    if (!open) return [];
    const list = Array.from(models.values()).map((m) => ({
      id: m.id,
      name: m.name,
      sourceFingerprint: m.sourceFingerprint,
    }));

    // If no models in Map but legacy data exists, add a synthetic entry
    if (list.length === 0 && legacyIfcDataStore) {
      list.push({
        id: '__legacy__',
        name: currentModelName,
        sourceFingerprint: undefined,
      });
    }

    return list;
  }, [open, models, legacyIfcDataStore, currentModelName]);

  // Default to the active model: Undo replays the active model's history (#5958).
  if (open && !modelList.some(model => model.id === selectedModelId)) {
    const fallbackId = defaultAuthoringModelId(modelList, activeModelId);
    if (fallbackId !== selectedModelId) setSelectedModelId(fallbackId);
  }

  // Get selected model's data - supports both federated and legacy mode
  const selectedModel = useMemo(() => {
    if (!open) return undefined;
    if (selectedModelId === '__legacy__' && legacyIfcDataStore && legacyGeometryResult) {
      // Return a synthetic FederatedModel-like object for legacy mode
      return {
        id: '__legacy__',
        name: currentModelName,
        ifcDataStore: legacyIfcDataStore,
        geometryResult: legacyGeometryResult,
        visible: true,
        collapsed: false,
      };
    }
    return models.get(selectedModelId);
  }, [open, models, selectedModelId, legacyIfcDataStore, legacyGeometryResult, currentModelName]);

  // Ensure mutation view exists for selected model — only when dialog is open
  useEffect(() => {
    if (!open || !selectedModel?.ifcDataStore || !selectedModelId) return;
    getOrCreateMutationView(useViewerStore, selectedModelId);
  }, [open, selectedModel?.ifcDataStore, selectedModelId]);

  // Create BulkQueryEngine instance — only when dialog is open
  const queryEngine = useMemo(() => {
    if (!open || !selectedModel?.ifcDataStore) return null;
    const mutationView = mutationViews.get(selectedModelId);
    if (!mutationView) return null;

    const dataStore = selectedModel.ifcDataStore;
    return new BulkQueryEngine(
      dataStore.entities, mutationView, dataStore.spatialHierarchy || null, dataStore.strings || null,
      () => canMutateData(useViewerStore.getState(), selectedModelId),
      dataStore.schemaVersion,
      (containerId) => effectiveSpatialMembers(dataStore, mutationView, containerId),
    );
  }, [open, selectedModel, selectedModelId, mutationViews]);

  // Non-query sources can span models; each must write through its own overlay.
  useEffect(() => {
    if (!open || targetSource === 'query') return;
    for (const modelId of targetGroups.keys()) {
      getOrCreateMutationView(useViewerStore, modelId);
    }
  }, [open, targetSource, targetGroups, models]);

  const targetEngines = useMemo(() => {
    const engines = new Map<string, BulkQueryEngine>();
    if (!open || targetSource === 'query') return engines;
    for (const modelId of targetGroups.keys()) {
      const dataStore = models.get(modelId)?.ifcDataStore;
      const view = mutationViews.get(modelId);
      if (!dataStore || !view) continue;
      engines.set(modelId, new BulkQueryEngine(dataStore.entities, view,
        dataStore.spatialHierarchy || null,
        dataStore.strings || null, () => canMutateData(useViewerStore.getState(), modelId), dataStore.schemaVersion,
        (containerId) => effectiveSpatialMembers(dataStore, view, containerId)));
    }
    return engines;
  }, [open, targetSource, targetGroups, models, mutationViews]);

  const captureTargets = useCallback(() => captureBulkTargetEngines(
    targetSource === 'query' ? new Map([[selectedModelId, queryEngine]]) : targetEngines,
    id => id === '__legacy__' ? legacyIfcDataStore : models.get(id)?.ifcDataStore, mutationViews),
  [targetSource, selectedModelId, queryEngine, targetEngines, legacyIfcDataStore, models, mutationViews]);

  return { modelList, selectedModelId, setSelectedModelId, selectedModel, queryEngine, targetEngines, captureTargets };
}
