/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Target-model resolution (federated + legacy single-model fallback),
 * edit-permission gate, mutation-view lifecycle, and `CsvConnector` creation
 * for `DataConnector`.
 */

import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { CsvConnector } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { canMutateData } from '@/store/mutation-permission';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { defaultAuthoringModelId } from '@/lib/model-placement/history';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { mutationViewIdentity } from '@/utils/configureMutationView';
import { useAuthoringOperation } from './authoring-operation';

export interface DataConnectorModelOption {
  id: string;
  name: string;
}

export interface UseDataConnectorModelOptions {
  open: boolean;
  draftGeneration: number;
  fileReadGeneration: RefObject<number>;
}

export function useDataConnectorModel({
  open,
  draftGeneration,
  fileReadGeneration,
}: UseDataConnectorModelOptions) {
  const models = useViewerStore((s) => s.models);
  // Also get legacy single-model state for backward compatibility
  const legacyIfcDataStore = useViewerStore((s) => s.ifcDataStore);
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const [selectedModelId, setSelectedModelId] = useState<string>('');

  // Importing data edits properties in place, like the Properties panel (#9296).
  // Read reactively: a transient gate (a layer publish, #12340) clears without another change to the model.
  const editDenial = useMutationDenialReason(selectedModelId, 'data');
  const canEditInSession = editDenial === null;

  // Get list of models - includes both federated models and legacy single-model
  const modelList = useMemo<DataConnectorModelOption[]>(() => {
    const list = Array.from(models.values()).map((m) => ({
      id: m.id,
      name: m.name,
    }));

    // If no models in Map but legacy data exists, add a synthetic entry
    if (list.length === 0 && legacyIfcDataStore) {
      list.push({
        id: '__legacy__',
        name: 'Current Model',
      });
    }

    return list;
  }, [models, legacyIfcDataStore]);

  // Get selected model's data - supports both federated and legacy mode
  const selectedModel = useMemo(() => {
    if (selectedModelId === '__legacy__' && legacyIfcDataStore && legacyGeometryResult) {
      // Return a synthetic FederatedModel-like object for legacy mode
      return {
        id: '__legacy__',
        name: 'Current Model',
        ifcDataStore: legacyIfcDataStore,
        geometryResult: legacyGeometryResult,
        visible: true,
        collapsed: false,
      };
    }
    return models.get(selectedModelId);
  }, [models, selectedModelId, legacyIfcDataStore, legacyGeometryResult]);

  // Default to the active model: Undo replays the active model's history (#5958).
  if (open && !modelList.some((model) => model.id === selectedModelId)) {
    const fallbackId = defaultAuthoringModelId(modelList, activeModelId);
    if (fallbackId !== selectedModelId) setSelectedModelId(fallbackId);
  }

  const selectedMutationView = useViewerStore((s) => s.getMutationView(selectedModelId));
  const selectedView = mutationViewIdentity(selectedMutationView ?? undefined);
  const selectedDataStore = selectedModel?.ifcDataStore;
  const isCurrent = useAuthoringOperation(open, selectedModelId, selectedDataStore, selectedView);
  const isDraftCurrent = useCallback(
    () => isCurrent() && draftGeneration === fileReadGeneration.current,
    [isCurrent, draftGeneration, fileReadGeneration],
  );

  // Ensure mutation view exists for selected model
  useEffect(() => {
    if (!open || !selectedDataStore || !selectedModelId) return;
    getOrCreateMutationView(useViewerStore, selectedModelId);
  }, [open, selectedDataStore, selectedModelId]);

  // Create CsvConnector instance
  const csvConnector = useMemo(() => {
    if (!selectedModel?.ifcDataStore || !selectedMutationView) return null;

    const dataStore = selectedModel.ifcDataStore;

    return new CsvConnector(
      dataStore.entities,
      selectedMutationView,
      dataStore.strings || null,
      () => isDraftCurrent() && canMutateData(useViewerStore.getState(), selectedModelId),
      dataStore.schemaVersion,
    );
  }, [isDraftCurrent, selectedModel, selectedModelId, selectedMutationView]);

  return {
    modelList,
    selectedModelId,
    setSelectedModelId,
    selectedModel,
    selectedView,
    editDenial,
    canEditInSession,
    isCurrent,
    isDraftCurrent,
    csvConnector,
  };
}
