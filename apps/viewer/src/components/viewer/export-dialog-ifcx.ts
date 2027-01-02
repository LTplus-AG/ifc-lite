/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC5 (IFCX) export arm extracted from `export-dialog-runner.ts` so both
 * modules stay under the 400-line ceiling. Builds structured warnings for lost
 * georeferencing and server-assumed length units and asks before downloading (#16117).
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import type { UseTranslationResult } from '@/i18n';
import { roomExportPathPrefix } from '@/lib/collab/room-export-paths';
import {
  ifcxElementNotes,
  lostPropertyCollisionsNote,
  roundedIntegersNote,
  unrepresentedPsetsNote,
} from '@/lib/export/changed-model-export';
import { downloadFile, modelExportFilename } from '@/lib/export/download';
import { ifcxScheduleRefusalForModel } from '@/lib/export/model-changes';
import type { ExportWarning } from '@/lib/export/shown-warning';
import { ifcxGeorefEdits, ifcxGeorefNotes, pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import { refusal } from '@/lib/refusal';
import { pendingScheduleRefusal } from '@/sdk/adapters/export-schedule-splice';
import { useViewerStore } from '@/store';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { askBeforeExport } from './ask-before-export';
import { changedEntityIds } from './export-changes-json.js';
import type { ExecuteExportDialogParams } from './export-dialog-runner';
import { stepExportResult } from './export-step-result';
import type { ExportDialogShellResult } from './ExportDialogShell';

type DialogIfcxModel = NonNullable<ExecuteExportDialogParams['selectedModel']> & { ifcDataStore: IfcDataStore };

export interface RunDialogIfcxParams {
  selectedModel: DialogIfcxModel;
  selectedModelId: string;
  includeGeometry: boolean;
  applyMutations: boolean;
  changesOnly: boolean;
  visibleOnly: boolean;
  onlyKnownProperties: boolean;
  mutationView: MutablePropertyView | null;
  getLocalHiddenIds: (modelId: string) => Set<number>;
  getLocalIsolatedIds: (modelId: string) => Set<number> | null;
  models: ExecuteExportDialogParams['models'];
  t: UseTranslationResult['t'];
  confirmDialog: ReturnType<typeof useDialogs>['confirmDialog'];
}

/** Run the ExportDialog IFC5 -> IFCX branch. Returns `null` if the user cancels the warning dialog. */
export async function runDialogIfcx(params: RunDialogIfcxParams): Promise<ExportDialogShellResult | null> {
  const {
    selectedModel, selectedModelId, includeGeometry, applyMutations, changesOnly, visibleOnly,
    onlyKnownProperties, mutationView, getLocalHiddenIds, getLocalIsolatedIds, models, t, confirmDialog,
  } = params;

  // IFC5 carries the meshes the viewer holds; a retained model that is incomplete or shape-only would export
  // them as if they were the model (the same guard the GLB/KMZ/USD ribbon commands use).
  const federatedModel = models.get(selectedModelId);
  if (includeGeometry && !changesOnly && federatedModel && hasRetainedShapeOnlyModel(new Map([[selectedModelId, federatedModel]]))) {
    return { success: false, message: t(RETAINED_SHAPE_ONLY_REASON) };
  }
  const state = useViewerStore.getState();
  const capturedGeoref = state.georefMutations;
  const idOffset = federatedModel?.idOffset ?? 0;
  const georefEdits = capturedGeoref.get(selectedModelId);
  const scheduleLeftOut = (changesOnly || applyMutations)
    ? (pendingScheduleRefusal(selectedModelId, 'IFC5', selectedModel.ifcDataStore, { ...state, loadedModelCount: state.models.size }, mutationView) ?? ifcxScheduleRefusalForModel(selectedModelId, state))
    : null;

  let localHidden: Set<number> | undefined, localIsolated: Set<number> | undefined;
  let effectiveVisibleOnly = visibleOnly, effectiveApplyMutations = applyMutations;

  if (changesOnly) {
    // isolatedEntityIds is the allowlist: only the elements with an edit still in effect. Edited georeferencing needs none.
    localIsolated = changedEntityIds(selectedModelId, mutationView, useViewerStore);
    const georef = pendingGeoreferencing('IFC5', selectedModel.ifcDataStore, georefEdits, mutationView);
    if (localIsolated.size === 0 && !georef.written) {
      const message = [t('exportChangesReviewDialog.noPendingChanges'), georef.leftOut && t(georef.leftOut), scheduleLeftOut && t(scheduleLeftOut)].filter(Boolean).join(' ');
      toast.error(message);
      return { success: false, message };
    }
    effectiveVisibleOnly = true;
    effectiveApplyMutations = true;
  } else if (visibleOnly) {
    localHidden = getLocalHiddenIds(selectedModelId);
    localIsolated = getLocalIsolatedIds(selectedModelId) ?? undefined;
    effectiveVisibleOnly = true;
  }

  const { exportModelIfcx } = await import('@/lib/export/model-ifcx-export');
  const result = await exportModelIfcx({
    modelId: selectedModelId,
    dataStore: selectedModel.ifcDataStore,
    geometryResult: selectedModel.geometryResult,
    mutationView: mutationView ?? undefined,
    idOffset,
    maxExpressId: federatedModel ? federatedModel.maxExpressId ?? 0 : undefined,
    models: useViewerStore.getState().models,
    options: {
      includeGeometry: changesOnly ? false : includeGeometry,
      includeProperties: true,
      applyMutations: effectiveApplyMutations,
      georefMutations: ifcxGeorefEdits(selectedModel.ifcDataStore, georefEdits),
      visibleOnly: effectiveVisibleOnly,
      changesOnly,
      hiddenEntityIds: localHidden,
      isolatedEntityIds: localIsolated,
      onlyKnownProperties,
      author: 'IFClite',
      stripPathPrefix: roomExportPathPrefix(useViewerStore.getState(), selectedModelId), // room path -> file path, #4444
    },
  });

  const warnings: ExportWarning[] = [
    ...(scheduleLeftOut ? [t(scheduleLeftOut)] : []),
    ...ifcxElementNotes({ ...result.stats, georeferencingLeftOut: [], serverLengthUnitNote: undefined }, changesOnly),
    ...ifcxGeorefNotes(result.stats.georeferencingLeftOut).map((key) => refusal(key)),
    ...(result.stats.serverLengthUnitNote ? [refusal('notices.export.serverLengthUnitNote')] : []),
    ...(result.stats.warnings ?? []),
  ];
  const told = await askBeforeExport(
    [{ name: selectedModel.name, models: selectedModelId, warnings }],
    capturedGeoref, t, confirmDialog,
  );
  if (!told) return null;

  const liveModels = useViewerStore.getState().models;
  if (hasUnboundedStreamingModel(liveModels)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
  const liveModel = liveModels.get(selectedModelId);
  if (includeGeometry && !changesOnly && liveModel && hasRetainedShapeOnlyModel(new Map([[selectedModelId, liveModel]]))) {
    return { success: false, message: t(RETAINED_SHAPE_ONLY_REASON) };
  }
  if (federatedModel && (!liveModel || liveModel.ifcDataStore !== selectedModel.ifcDataStore)) return null;

  const suffix = changesOnly ? '_changes' : (visibleOnly ? '_visible' : '_export');
  downloadFile(result.content, modelExportFilename(selectedModel.name, 'ifcx', suffix), 'application/json');

  const { nodeCount: nodes, meshCount: meshes, propertyCount: properties, skippedCount, propertyCollisions, roundedIntegers } = result.stats;
  const losses = unrepresentedPsetsNote(skippedCount) + lostPropertyCollisionsNote(propertyCollisions) + roundedIntegersNote(roundedIntegers);
  const ifcxMsg = t('notices.export.ifcx', { nodes, meshes, properties }) + losses;
  const remaining = told[0];
  if (remaining.length) return stepExportResult(ifcxMsg, remaining, t);
  toast[losses ? 'info' : 'success'](ifcxMsg); // #5201, #5376: not a plain success
  return { success: true, message: ifcxMsg };
}
