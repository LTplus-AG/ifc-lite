/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure dialog calculations and async export runner extracted from
 * `ExportDialog.tsx` (`ExportDialog` retains UI state, subscriptions, and JSX).
 */

import { hasFilterableIfc5Properties } from '@/lib/export/ifc5-filterable-properties.js';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ExportFormat, ExportSurface } from '@/lib/analytics-export-events';
import { trackExportCompleted } from '@/lib/analytics';
import { ifcxElementNotes, lostPropertyCollisionsNote, roundedIntegersNote, unrepresentedPsetsNote } from '@/lib/export/changed-model-export';
import { ifcxScheduleRefusalForModel, singleStepScheduleSource } from '@/lib/export/model-changes';
import { exportableModels } from '@/lib/export/capture-export';
import { downloadFile, modelExportFilename } from '@/lib/export/download';
import { landXmlIfcExportOutcome, type LandXmlIfcDownloadInput } from '@/lib/export/landXmlIfcDownload.js';
import { exportFailureMessage, exportModelStep } from '@/lib/export/model-step-export';
import { assertPortableMergeSupported, packagePortableIfcAsync } from '@/lib/export/portable-ifc';
import { mergedExportSummary, stepExportSummary } from '@/lib/export/step-export-summary';
import { formatMergedExportProgress, stepExportProgress } from '@/lib/export/step-progress.js';
import { sectionMergeInputs } from '@/lib/export/section-export';
import { roomMergeVisibility } from '@/lib/collab/room-merged-export';
import { roomExportPathPrefix } from '@/lib/collab/room-export-paths';
import { writesGeoreferencing } from '@/lib/geo/georef-changes';
import { ifcxGeorefEdits, pendingGeoreferencing } from '@/lib/geo/georef-in-file';
import type { UseTranslationResult } from '@/i18n';
import { ensureModelExportReady } from '@/services/desktop-export';
import type { ExtensionHostService } from '@/services/extensions/host.js';
import { hasScheduleChangesForModel, pendingScheduleRefusal, reportMergedScheduleRefusal, writesScheduleChanges } from '@/sdk/adapters/export-schedule-splice';
import { countGeneratedTasks, useViewerStore } from '@/store';
import { hasRetainedSectionExport, hasRetainedShapeOnlyModel, RETAINED_EXACT_ONLY_REASON, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import type { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import type { ExportProgress, SectionExportOptions } from '@ifc-lite/export';
import { askBeforeExport } from './ask-before-export';
import { activeChangesJsonMutations, changedEntityIds, changesJsonCount, exportChangesJson } from './export-changes-json.js';
import { buildMergeInputs, emptyMergeRefusal, mergedModels, mergeSkipNotice } from './export-merge-inputs';
import type { resolveExportModel } from './export-model-selection';
import type { ExportOutputInfo } from './export-output-format.js';
import { stepExportResult } from './export-step-result';
import type { ExportDialogShellResult } from './ExportDialogShell';

export type ExportScope = 'single' | 'merged';
export type SchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';
export type UnitReconciliationMode = 'auto' | 'normalize' | 'assume-shared';

export interface ExportProgressState {
  phase: string; percent: number; entitiesProcessed: number; entitiesTotal: number; currentModel?: string;
}

type ViewerState = ReturnType<typeof useViewerStore.getState>;

/** Determine whether targeting `targetSchema` upgrades or downgrades `sourceSchema`. */
export function getSchemaConversionDirection(
  sourceSchema: SchemaVersion | '',
  targetSchema: SchemaVersion | '',
  isLandXmlCovered: boolean,
): 'upgrade' | 'downgrade' | null {
  // A covered LandXML source has no IFC schema of origin, so an "upgraded
  // from" banner would describe a fiction.
  if (!sourceSchema || !targetSchema || isLandXmlCovered) return null;
  const order: Record<string, number> = { IFC2X3: 1, IFC4: 2, IFC4X3: 3, IFC5: 4 };
  const src = order[sourceSchema] ?? 0;
  const dst = order[targetSchema] ?? 0;
  if (src === dst) return null;
  return src < dst ? 'upgrade' : 'downgrade';
}

/** Parameter bag for `countExportModifications`. */
export interface CountExportModificationsParams {
  exportScope: ExportScope; changesOnly: boolean;
  selectedModelId: string;
  /** The selected model's store, also for a model opened on its own, which `models` does not hold. */
  selectedDataStore: IfcDataStore | null | undefined;
  schema: SchemaVersion | '';
  models: ViewerState['models'];
  getMutationView: ViewerState['getMutationView'];
  georefMutations: ViewerState['georefMutations'];
  scheduleData: ViewerState['scheduleData'] | null;
  scheduleIsEdited: boolean;
  scheduleSourceModelId: string | null;
  /** Revision token invalidating memoized counts when `MutablePropertyView` mutates in place. */
  mutationVersion: number;
}

/** Count property, georeferencing, and schedule edits included in the selected export scope. */
export function countExportModifications(p: CountExportModificationsParams): number {
  if (p.changesOnly && p.schema !== 'IFC5') return changesJsonCount(p.selectedModelId, p.getMutationView(p.selectedModelId), useViewerStore);
  if (p.exportScope === 'single') {
    const view = p.getMutationView(p.selectedModelId), store = p.selectedDataStore;
    let count = view?.getModifiedEntityCount() ?? 0;
    if (view && p.schema === 'IFC5' && store?.sourceKind === 'step') {
      for (const id of view.getAttributeOverrideEntityIds()) {
        // @raw-entity-enumeration-ok IFCX omits raw conversion edits even when the table calls the scaled STEP record Unknown (#14804).
        const record = store.entityIndex?.byId.get(id) ?? store.deferredEntityIndex?.get(id);
        const type = (record?.type ?? store.entities.getTypeName(id)).toUpperCase();
        if (type !== 'IFCMAPCONVERSION' && type !== 'IFCMAPCONVERSIONSCALED') continue;
        const edits = view.getEffectiveChanges(id);
        if (edits.length && edits.every(edit => edit.kind === 'attribute')) count--;
      }
    }
    if (pendingGeoreferencing(p.schema, store, p.georefMutations.get(p.selectedModelId), view).written) count += 1;
    if (writesScheduleChanges(p.selectedModelId, p.schema, store, { ...p, loadedModelCount: p.models.size }, view)) count += countGeneratedTasks(p.scheduleData) || 1;
    return count;
  }
  // Merged STEP counts included models and writable georeferencing, but splices no schedule (#10669).
  return mergedModels(p.models).reduce((count, { id, ifcDataStore }) => count + (p.getMutationView(id)?.getModifiedEntityCount() ?? 0)
    + (p.schema !== 'IFC2X3' && writesGeoreferencing(ifcDataStore, p.georefMutations.get(id), p.getMutationView(id)) ? 1 : 0), 0);
}

/** Parameter bag for `hasFilterableExportProperties`. */
export interface FilterableExportPropertiesParams {
  isIfc5: boolean; dataStore: IfcDataStore | null | undefined;
  mutationView: MutablePropertyView | null | undefined;
  /** Revision token invalidating memoized probes when `mutationView` mutates in place. */
  mutationVersion: number;
}

/** Probe whether an IFC5 export has custom properties outside the known schema set. */
export function hasFilterableExportProperties(p: FilterableExportPropertiesParams): boolean {
  void p.mutationVersion;
  if (!p.isIfc5 || !p.dataStore) return false;
  return hasFilterableIfc5Properties(p.dataStore, p.mutationView);
}

export interface ExecuteExportDialogParams {
  selectedModel: ReturnType<typeof resolveExportModel>;
  selectedModelId: string;
  schema: SchemaVersion | '';
  isIfc5: boolean;
  exportScope: ExportScope;
  includeGeometry: boolean;
  applyMutations: boolean;
  changesOnly: boolean;
  visibleOnly: boolean;
  unitReconciliation: UnitReconciliationMode;
  onlyKnownProperties: boolean;
  getMutationView: ViewerState['getMutationView'];
  getLocalHiddenIds: (modelId: string) => Set<number>;
  getLocalIsolatedIds: (modelId: string) => Set<number> | null;
  modifiedCount: number;
  models: ViewerState['models'];
  extensionHost: ExtensionHostService | null;
  outputInfo: ExportOutputInfo;
  exportAllowed: boolean;
  canExportIfc: boolean;
  landXmlSource: LandXmlIfcDownloadInput | null;
  t: UseTranslationResult['t'];
  confirmDialog: ReturnType<typeof useDialogs>['confirmDialog'];
  surface: ExportSurface;
  sectionOptions: (modelId?: string) => SectionExportOptions | undefined;
  setExportProgress: (progress: ExportProgressState | null) => void;
}

/** Execute the selected ExportDialog export workflow (LandXML, merged STEP, JSON delta, IFC5, or STEP). `null`: the user cancelled it. */
export async function executeExportDialog(params: ExecuteExportDialogParams): Promise<ExportDialogShellResult | null> {
  const {
    selectedModel, selectedModelId, schema, isIfc5, exportScope, includeGeometry, applyMutations,
    changesOnly, visibleOnly, unitReconciliation, onlyKnownProperties, getMutationView,
    getLocalHiddenIds, getLocalIsolatedIds, modifiedCount, models, extensionHost, outputInfo,
    exportAllowed, canExportIfc, landXmlSource, t, confirmDialog, surface, sectionOptions, setExportProgress,
  } = params;
  if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
    return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
  }
  if (!isIfc5 && !changesOnly && visibleOnly && includeGeometry && hasRetainedSectionExport(useViewerStore.getState(), exportScope === 'merged' ? models.keys() : [selectedModelId])) {
    return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
  }
  if (!schema || (exportScope === 'single' && !selectedModel)) {
    return { success: false, message: t('exportDialog.notReadyError') };
  }
  if (!exportAllowed) {
    const message = t(canExportIfc ? 'exportDialog.noStepRecords.error' : 'exportDialog.landXml.error');
    toast.error(message);
    return { success: false, message };
  }

  // Action log: content-free emit so the miner can spot
  // "load → export" patterns. Format label only — no path / data.
  extensionHost?.emitAction('export.run', { format: outputInfo.ext.replace(/^\./, '') });

  setExportProgress(null);

  // LandXML has no IfcDataStore to re-serialise: it is DERIVED into IFC4X3
  // through the mapping, never converted to the selector's schema.
  if (landXmlSource && !changesOnly) {
    const outcome = await landXmlIfcExportOutcome(landXmlSource, t);
    if (outcome.success) {
      trackExportCompleted({ format: 'ifc', surface });
    }
    return outcome;
  }

  // Set per success branch; captured once in `finally` so a thrown export
  // never counts. Format reflects what was actually written (the IFC5 vs
  // STEP vs changes-JSON branch), not just the schema-derived extension.
  let exportedFormat: ExportFormat | null = null;
  try {
    if (!isIfc5 && exportScope === 'merged' && !changesOnly) {
      const mergeModels = exportableModels(models), mergeModelIds = mergeModels.map(model => model.id);
      assertPortableMergeSupported(mergeModelIds);
      const hydratedModels = await Promise.all(mergeModels.map(async (model) => ({
        model,
        dataStore: await ensureModelExportReady(model.id),
      })));
      const { georefMutations } = useViewerStore.getState(); // at export time: this callback does not re-memoize on georef edits
      const { inputs: mergeInputs, portableByModel, skipped } = buildMergeInputs(hydratedModels, {
        applyMutations, getMutationView, georefMutations,
      });
      const refusal = emptyMergeRefusal(mergeInputs, t);
      if (refusal) { toast.error(refusal); return { success: false, message: refusal }; }

      const visibility = visibleOnly
        ? roomMergeVisibility(mergeModelIds, portableByModel, getLocalHiddenIds, getLocalIsolatedIds)
        : { hidden: new Map<string, Set<number>>(), isolated: new Map<string, Set<number> | null>() };

      const prepared = await sectionMergeInputs(mergeInputs, visibility, schema, sectionOptions);
      // Loaded on use: the merged export is its own lazy chunk, off the startup bundle.
      const [{ MergedExporter }, { mergeWarningLabel }, { exportWarnings }, { shownRoomWarnings }] = await Promise.all([
        import('@ifc-lite/export/merged-exporter'), import('@/lib/export/step-export-runtime'), import('@/lib/export/export-warnings'), import('@/lib/export/room-warnings')]);
      const mergedExporter = new MergedExporter(prepared.inputs);
      // Assemble the merged download off-heap so it does not materialise as
      // one contiguous Uint8Array on the JS heap.
      const result = await mergedExporter.exportBlobAsync({
        schema,
        projectStrategy: 'keep-first',
        unitReconciliation,
        visibleOnly,
        hiddenEntityIdsByModel: prepared.visibility.hidden,
        isolatedEntityIdsByModel: prepared.visibility.isolated,
        description: `Merged export of ${mergeInputs.length} models from IFClite`,
        application: 'IFClite',
        onProgress: (p: ExportProgress) => setExportProgress(formatMergedExportProgress(p)),
      });

      setExportProgress(null);
      const warnings = [...prepared.shownWarnings, ...exportWarnings(result.stats), ...shownRoomWarnings(portableByModel)];
      const written = new Map(mergeInputs.map(input => [mergeWarningLabel(input, mergeInputs), input.id]));
      const told = await askBeforeExport([{ name: '', models: written, warnings }], georefMutations, t, confirmDialog);
      if (!told) return null;
      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };

      // Named for the first model: `keep-first` makes its IfcProject the merged file's.
      downloadFile(result.content, modelExportFilename(mergeInputs[0]?.name ?? '', 'ifc', '_merged'), 'text/plain');

      if (applyMutations) reportMergedScheduleRefusal(mergeInputs, schema, { ...useViewerStore.getState(), loadedModelCount: models.size });
      const msg = mergedExportSummary(result.stats, mergeSkipNotice(skipped, t), prepared.warnings.length > 0, t);
      exportedFormat = 'ifc';
      return stepExportResult(msg, told[0], t);
    }

    if (!selectedModel) {
      return { success: false, message: t('exportDialog.notReadyError') };
    }
    const mutationView = getMutationView(selectedModelId);

    // ── Changes only (pre-IFC5) → JSON ───────────────────────────────
    // Runs before the data-store guard so LandXML models without a store can export (#5310).
    if (changesOnly && !isIfc5) {
      const state = useViewerStore.getState(), jsonMsg = exportChangesJson(selectedModelId, selectedModel.name,
        activeChangesJsonMutations(selectedModelId, mutationView?.getMutations() || [], useViewerStore));
      exportedFormat = 'json';
      if (hasScheduleChangesForModel(selectedModelId, { ...state, loadedModelCount: state.models.size }, selectedModel.ifcDataStore, mutationView)) {
        return stepExportResult(jsonMsg, [t('notices.export.scheduleNotInChangesJson')], t);
      }
      toast.success(jsonMsg); return { success: true, message: jsonMsg };
    }

    // Every remaining branch needs a parsed data store + geometry.
    // Native-metadata models don't carry these, so bail with a descriptive
    // error rather than passing nulls through.
    if (!selectedModel.ifcDataStore) {
      throw new Error(t('notices.export.noIfcData'));
    }

    // ── IFC5 → always IFCX ──────────────────────────────────────────
    if (isIfc5) {
      // IFC5 carries the meshes the viewer holds; a retained model that is incomplete or shape-only would export
      // them as if they were the model (the same guard the GLB/KMZ/USD ribbon commands use).
      const federatedModel = models.get(selectedModelId);
      if (includeGeometry && !changesOnly && federatedModel && hasRetainedShapeOnlyModel(new Map([[selectedModelId, federatedModel]]))) {
        return { success: false, message: t(RETAINED_SHAPE_ONLY_REASON) };
      }
      const state = useViewerStore.getState(), idOffset = federatedModel?.idOffset ?? 0, georefEdits = state.georefMutations.get(selectedModelId);
      const scheduleLeftOut = (changesOnly || applyMutations)
        ? (pendingScheduleRefusal(selectedModelId, 'IFC5', selectedModel.ifcDataStore, { ...state, loadedModelCount: state.models.size }, mutationView) ?? ifcxScheduleRefusalForModel(selectedModelId, state)) : null;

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
        effectiveVisibleOnly = true; effectiveApplyMutations = true;
      } else if (visibleOnly) {
        localHidden = getLocalHiddenIds(selectedModelId);
        localIsolated = getLocalIsolatedIds(selectedModelId) ?? undefined;
        effectiveVisibleOnly = true;
      }

      const { exportModelIfcx } = await import('@/lib/export/model-ifcx-export');
      const result = await exportModelIfcx({
        modelId: selectedModelId, dataStore: selectedModel.ifcDataStore,
        geometryResult: selectedModel.geometryResult, mutationView: mutationView ?? undefined,
        idOffset, maxExpressId: federatedModel ? federatedModel.maxExpressId ?? 0 : undefined, models: useViewerStore.getState().models, options: {
          includeGeometry: changesOnly ? false : includeGeometry,
          includeProperties: true,
          applyMutations: effectiveApplyMutations, georefMutations: ifcxGeorefEdits(selectedModel.ifcDataStore, georefEdits),
          visibleOnly: effectiveVisibleOnly, changesOnly,
          hiddenEntityIds: localHidden,
          isolatedEntityIds: localIsolated,
          onlyKnownProperties,
          author: 'IFClite',
          stripPathPrefix: roomExportPathPrefix(useViewerStore.getState(), selectedModelId), // room path -> file path, #4444
        },
      });

      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      const suffix = changesOnly ? '_changes' : (visibleOnly ? '_visible' : '_export');
      downloadFile(result.content, modelExportFilename(selectedModel.name, 'ifcx', suffix), 'application/json');

      const { nodeCount: nodes, meshCount: meshes, propertyCount: properties, skippedCount, propertyCollisions, roundedIntegers } = result.stats;
      const losses = unrepresentedPsetsNote(skippedCount) + lostPropertyCollisionsNote(propertyCollisions) + roundedIntegersNote(roundedIntegers);
      const ifcxMsg = t('notices.export.ifcx', { nodes, meshes, properties }) + losses;
      exportedFormat = 'ifcx';
      const notes = [...(scheduleLeftOut ? [t(scheduleLeftOut)] : []), ...ifcxElementNotes(result.stats, changesOnly), ...(result.stats.warnings ?? [])];
      if (notes.length) return stepExportResult(ifcxMsg, notes, t);
      toast[losses ? 'info' : 'success'](ifcxMsg); // #5201, #5376: not a plain success
      return { success: true, message: ifcxMsg };

    // ── Pre-IFC5 full export → STEP ──────────────────────────────────
    } else {
      const exportDataStore = await ensureModelExportReady(selectedModelId);
      if (!exportDataStore) {
        throw new Error(t('anonymizedExport.dialog.modelDataUnavailableError'));
      }

      const state = useViewerStore.getState();
      const section = sectionOptions(selectedModelId);
      const preserveSource = includeGeometry && !visibleOnly && !section ? 'prefer' : false;
      const result = await exportModelStep({
        modelId: selectedModelId,
        section,
        dataStore: exportDataStore,
        mutationView: mutationView ?? undefined,
        options: {
          schema,
          includeGeometry,
          applyMutations,
          visibleOnly,
          hiddenEntityIds: visibleOnly ? getLocalHiddenIds(selectedModelId) : undefined,
          isolatedEntityIds: visibleOnly ? getLocalIsolatedIds(selectedModelId) : undefined,
          georefMutations: applyMutations ? state.georefMutations?.get(selectedModelId) ?? undefined : undefined,
          preserveSource,
          description: `Exported from IFClite with ${applyMutations ? modifiedCount : 0} modifications`,
          application: 'IFClite',
          onProgress: p => setExportProgress(stepExportProgress(p)),
        },
        scheduleState: { scheduleData: state.scheduleData ?? null, scheduleIsEdited: state.scheduleIsEdited === true, scheduleSourceModelId: singleStepScheduleSource(state), loadedModelCount: state.models.size },
      });
      setExportProgress(null);

      const artifact = await packagePortableIfcAsync(selectedModelId, result.content, result.resources);
      const told = await askBeforeExport([{ name: '', models: selectedModelId, warnings: result.shownWarnings }], state.georefMutations, t, confirmDialog);
      if (!told) return null;
      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      downloadFile(artifact.content, modelExportFilename(selectedModel.name, artifact.ext, visibleOnly ? '_visible' : '_export'), artifact.mime);

      const stepMsg = stepExportSummary({ entityCount: result.stats.entityCount, pendingChanges: modifiedCount, applyMutations, visibleOnly });
      exportedFormat = artifact.ext;
      return stepExportResult(stepMsg, told[0], t);
    }
  } catch (error) {
    console.error('Export failed:', error);
    const errMsg = exportFailureMessage(error, t, selectedModel?.name);
    toast.error(errMsg);
    return { success: false, message: errMsg };
  } finally {
    if (exportedFormat) {
      trackExportCompleted({
        surface,
        format: exportedFormat,
        scope: exportScope,
        changes_only: changesOnly,
        visible_only: visibleOnly,
        include_geometry: includeGeometry,
      });
    }
  }
}
