/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { modelDisplayLabels } from '@/lib/model-labels.js';
import { useSectionExport } from '@/lib/export/section-export';
import { modelAppearanceAssets } from '@/lib/appearance/model-assets';

/**
 * Export Dialog for IFC export with property mutations
 *
 * Schema drives the output format automatically:
 * - IFC2X3 / IFC4 / IFC4X3 → .ifc (STEP), or .ifczip with image resources
 * - IFC5 → .ifcx (JSON + USD geometry)
 *
 * "Changes only" exports just mutations:
 * - Below IFC5 → .json
 * - IFC5 → .ifcx
 *
 * `ExportDialogShell` owns open/busy/result state and guarded chrome (#5848).
 * This component owns the options and delegates execution to `export-dialog-runner`.
 */

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Download } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { Progress } from '@/components/ui/progress';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { resolveExportVisibility } from '@/store/exportVisibility';
import { useOptionalExtensionHost } from '@/sdk/extension-host-context';
import { landXmlDownloadInput } from '@/lib/export/landXmlIfcDownload.js';
import { landXmlExportPlan } from '@/lib/export/landXmlIfcPlan.js';
import { landXmlExportExtension } from '@/lib/export/landXmlIfcImagery.js';
import { preferredExportModelId } from './export-model-default';
import { canExportRoomAsStep } from '@/lib/collab/room-step-export';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { hasScheduleChangesForModel, mergedScheduleRefusal, pendingScheduleRefusal } from '@/sdk/adapters/export-schedule-splice';
import { ifcxScheduleRefusalForModel, singleStepScheduleSource } from '@/lib/export/model-changes';
import { scheduleRefusalNotice, scheduleStopsIfc2x3 } from '@/sdk/adapters/schedule-refusal';
import { canWriteIfcFromStores, listExportModels, resolveExportModel, stepSkipReason } from './export-model-selection';
import { mergedModels, mergeSkipNotice, statedMergeSkips } from './export-merge-inputs';
import { exportOutputInfo } from './export-output-format.js';
import { ExportDialogShell } from './ExportDialogShell';
import { ExportDialogScopeOptions } from './export-dialog-scope-options';
import { ExportDialogSchemaOptions } from './export-dialog-schema-options';
import { ExportDialogToggleOptions } from './export-dialog-toggle-options';
import {
  countExportModifications,
  executeExportDialog,
  getSchemaConversionDirection,
  hasFilterableExportProperties,
  type ExportProgressState,
  type ExportScope,
  type SchemaVersion,
  type UnitReconciliationMode,
} from './export-dialog-runner';
import { ifcxGeoreferencing, ifcxGeorefNotes } from '@/lib/geo/georef-in-file';

interface ExportDialogProps { surface: ExportSurface; trigger?: React.ReactNode; initialChangesOnly?: boolean }
export function ExportDialog({ surface, trigger, initialChangesOnly = false }: ExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs(); // In the window this is shown in.
  const models = useViewerStore((s) => s.models);
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const dirtyModels = useViewerStore((s) => s.dirtyModels);
  const getMutationView = useViewerStore((s) => s.getMutationView);
  // Subscribed so the pending-changes count refreshes while the dialog is open
  // (getMutationView is a stable action ref). Schedule
  // edits don't bump mutationVersion, so the schedule fields are subscribed too.
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const scheduleData = useViewerStore((s) => s.scheduleData);
  const scheduleIsEdited = useViewerStore((s) => s.scheduleIsEdited);
  const storedScheduleSource = useViewerStore((s) => s.scheduleSourceModelId);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  // Keep visibility subscriptions so the options refresh when Class, storey,
  // or type filters change; export reads the live store snapshot (#4328).
  const classFilter = useViewerStore((s) => s.classFilter);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const lensHiddenIds = useViewerStore((s) => s.lensHiddenIds);
  // Also get legacy single-model state for backward compatibility
  const legacyIfcDataStore = useViewerStore((s) => s.ifcDataStore);
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);
  // Optional extension host — emits the export.run action when present
  // so the local pattern miner can spot load → export workflows.
  const extensionHost = useOptionalExtensionHost();

  const [schema, setSchema] = useState<SchemaVersion | ''>('');
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [exportScope, setExportScope] = useState<ExportScope>('single');
  const [includeGeometry, setIncludeGeometry] = useState(true);
  const [applyMutations, setApplyMutations] = useState(true);
  const [changesOnly, setChangesOnly] = useState(initialChangesOnly);
  const [visibleOnly, setVisibleOnly] = useState(false);
  // How a merged export reconciles models with different length, angle, area or volume units.
  const [unitReconciliation, setUnitReconciliation] = useState<UnitReconciliationMode>('auto');
  const [onlyKnownProperties, setOnlyKnownProperties] = useState(true);
  const [exportProgress, setExportProgress] = useState<ExportProgressState | null>(null);
  // Scroll progress into the shell's own scrollable container.
  const progressAnchorRef = useRef<HTMLDivElement>(null);
  const prevProgressRef = useRef<ExportProgressState | null>(null);

  // Auto-scroll when progress first appears
  useEffect(() => {
    if (exportProgress && !prevProgressRef.current) {
      progressAnchorRef.current?.scrollIntoView({ block: 'end' });
    }
    prevProgressRef.current = exportProgress;
  }, [exportProgress]);

  const exportModelLabels = useMemo(() => modelDisplayLabels(models, 32), [models]);
  const modelList = useMemo(
    () => listExportModels(models, dirtyModels, legacyIfcDataStore),
    [models, dirtyModels, legacyIfcDataStore],
  );

  // Keep a removed selection from stranding the dialog. The open handler below
  // deliberately re-seeds from the active model each time: authoring commands
  // select their destination, so Export follows the object the user just made.
  if (selectedModelId && !modelList.some(model => model.id === selectedModelId)) {
    setSelectedModelId(modelList[0]?.id ?? '');
  }

  // #5605 (via the shell): re-seed the model selection every time the dialog
  // opens, same as the pre-#5848 `onOpen` handler did. The shell clears the
  // rendered result itself.
  const handleDialogOpenStateChange = useCallback((open: boolean) => {
    if (open) {
      setSelectedModelId(preferredExportModelId(modelList.map(model => model.id), activeModelId));
      setChangesOnly(initialChangesOnly);
    }
  }, [modelList, activeModelId, initialChangesOnly]);

  const selectedModel = useMemo(
    () => resolveExportModel(models, selectedModelId, legacyIfcDataStore, legacyGeometryResult),
    [models, selectedModelId, legacyIfcDataStore, legacyGeometryResult],
  );
  const selectedMutationView = useViewerStore((s) => (selectedModelId ? s.getMutationView(selectedModelId) : null));
  const selectedRoomView = selectedMutationView ?? undefined;
  // #4937: not a blanket refusal any more — "are the loaded records covered by
  // the mapping?", answered without building the file.
  const landXmlPlan = useMemo(() => landXmlExportPlan(models, selectedModel, exportScope === 'merged'),
    [models, selectedModel, exportScope]);
  const portableRoomStore = selectedModel?.ifcDataStore
    && canExportRoomAsStep(selectedModel.ifcDataStore, selectedRoomView)
    ? roomSymbolicSource(selectedModel.ifcDataStore)?.dataStore
    : undefined;

  // Ensure mutation view exists for selected model
  useEffect(() => {
    if (!selectedModel?.ifcDataStore || !selectedModelId) return;
    getOrCreateMutationView(useViewerStore, selectedModelId);
  }, [selectedModel?.ifcDataStore, selectedModelId]);

  // A covered LandXML model has only one target: the mapping derives IFC4X3.
  const modelSchema = (landXmlPlan?.covered ? 'IFC4X3'
    : portableRoomStore?.schemaVersion ?? selectedModel?.schemaVersion) as SchemaVersion | undefined;
  if (useChanged([selectedModel?.schemaVersion, portableRoomStore?.schemaVersion, landXmlPlan?.covered]) && modelSchema) {
    setSchema(modelSchema);
  }

  const isIfc5 = schema === 'IFC5';
  if (isIfc5 && exportScope !== 'single') setExportScope('single');
  const sectionExport = useSectionExport(visibleOnly && includeGeometry && !changesOnly && !isIfc5);
  const sectionOptions = sectionExport.options;

  const canExportIfc = landXmlPlan === null || (landXmlPlan.covered && schema === 'IFC4X3');
  // Mutation deltas are source-independent JSON; only full IFC synthesis is refused.
  const exportAllowed = (canExportIfc && canWriteIfcFromStores(models, exportScope, isIfc5)) || (changesOnly && !isIfc5);

  // Determine schema conversion direction
  const sourceSchema = ((portableRoomStore?.schemaVersion ?? selectedModel?.schemaVersion) as SchemaVersion) || '';
  const schemaConversion = useMemo(
    () => getSchemaConversionDirection(sourceSchema, schema, Boolean(landXmlPlan?.covered)),
    [sourceSchema, schema, landXmlPlan?.covered],
  );

  const scheduleSourceModelId = useMemo(() =>
    exportScope === 'single' && !changesOnly && !isIfc5 && applyMutations && storedScheduleSource === null
      ? singleStepScheduleSource({
          ...useViewerStore.getState(), models, scheduleData, scheduleIsEdited, scheduleSourceModelId: storedScheduleSource,
        })
      : storedScheduleSource,
    [exportScope, changesOnly, isIfc5, applyMutations, storedScheduleSource, models, scheduleData, scheduleIsEdited]);
  const modifiedCount = useMemo(
    () => countExportModifications({
      exportScope,
      changesOnly,
      selectedModelId,
      selectedDataStore: selectedModel?.ifcDataStore,
      schema,
      models,
      getMutationView,
      georefMutations,
      scheduleData: scheduleData ?? null,
      scheduleIsEdited: scheduleIsEdited === true,
      scheduleSourceModelId: scheduleSourceModelId ?? null,
      mutationVersion,
    }),
    [exportScope, changesOnly, selectedModelId, selectedModel?.ifcDataStore, schema, models, getMutationView, georefMutations, scheduleData, scheduleIsEdited, scheduleSourceModelId, mutationVersion],
  );

  const georefLeftOut = useMemo(() => {
    void mutationVersion; // the view changes in place
    if (!isIfc5) return [];
    const georeferencing = ifcxGeoreferencing(selectedModel?.ifcDataStore, georefMutations.get(selectedModelId), getMutationView(selectedModelId), changesOnly, applyMutations || changesOnly);
    return ifcxGeorefNotes(georeferencing.leftOut);
  }, [isIfc5, applyMutations, changesOnly, selectedModelId, selectedModel?.ifcDataStore, georefMutations, getMutationView, mutationVersion]);

  /**
   * Resolve local (per-model) hidden/isolated expressIds for `modelId` from
   * EVERY active visibility channel — hidden/isolated entities, the Class
   * tab filter, storey selection, and type-visibility toggles — through the
   * single shared resolver (`resolveExportVisibility`) every export path
   * routes through (#4328). Reading the live store at click time also
   * includes the structural mode and avoids stale dialog state.
   */
  const getExportVisibility = useCallback(
    (modelId: string) => resolveExportVisibility(useViewerStore.getState(), modelId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models, hiddenEntities, isolatedEntities, classFilter, selectedStoreys, typeVisibility, structuralViewMode, lensHiddenIds],
  );

  const getLocalHiddenIds = useCallback(
    (modelId: string): Set<number> => getExportVisibility(modelId).hiddenLocalIds,
    [getExportVisibility],
  );

  const getLocalIsolatedIds = useCallback(
    (modelId: string): Set<number> | null => getExportVisibility(modelId).isolatedLocalIds,
    [getExportVisibility],
  );

  const hasFilterableProperties = useMemo(
    () => hasFilterableExportProperties({
      isIfc5,
      dataStore: selectedModel?.ifcDataStore,
      mutationView: selectedMutationView,
      mutationVersion,
    }),
    [isIfc5, selectedModel?.ifcDataStore, selectedMutationView, mutationVersion],
  );
  const landXmlSource = useMemo(() => landXmlDownloadInput(landXmlPlan, schema, selectedModel), [landXmlPlan, schema, selectedModel]);
  // Merged scope has no per-model list, so the description is where the dialog
  // says which models the merge will leave out, before the file is written.
  // A LandXML source takes its own single-file branch, so nothing is merged.
  const mergeSkipNote = !isIfc5 && !changesOnly && exportScope === 'merged' && !landXmlSource
    ? mergeSkipNotice(statedMergeSkips(models), t) : '';
  // Still offered (`exportModelStep` refuses it by name, #10099); said before the click.
  const noRecordsNote = !isIfc5 && !changesOnly && exportScope === 'single' && !landXmlSource && selectedModel && stepSkipReason(selectedModel.ifcDataStore) === 'noRecords' ? t('exportDialog.stepRecords.noRecords', { model: selectedModel.name }) : '';
  // An export that a schedule in the file stops writes nothing, so nothing is said about its changes.
  const isJsonDelta = changesOnly && !isIfc5;
  const includeScheduleRefusal = isJsonDelta || (!landXmlSource && (isIfc5 ? (applyMutations || changesOnly) : (!changesOnly && applyMutations)));
  const scheduleSources = !includeScheduleRefusal ? []
    : (exportScope === 'merged' && !isJsonDelta ? mergedModels(models) : selectedModel ? [selectedModel] : []).map(({ id, ifcDataStore }) => ({ id, dataStore: ifcDataStore, mutationView: getMutationView(id) }));
  const scheduleState = { scheduleData, scheduleIsEdited, scheduleSourceModelId, loadedModelCount: models.size };
  const scheduleRefusal = isJsonDelta
    ? (selectedModel && hasScheduleChangesForModel(selectedModelId, scheduleState, scheduleSources[0]?.dataStore, scheduleSources[0]?.mutationView) ? 'notices.export.scheduleNotInChangesJson' : null)
    : schema === 'IFC2X3' && scheduleSources.some(({ dataStore, mutationView }) => dataStore && scheduleStopsIfc2x3(dataStore, mutationView)) ? null
      : exportScope === 'merged' ? mergedScheduleRefusal(scheduleSources, schema, scheduleState)
        : pendingScheduleRefusal(selectedModelId, schema, scheduleSources[0]?.dataStore, scheduleState, scheduleSources[0]?.mutationView)
          ?? (isIfc5 && includeScheduleRefusal ? ifcxScheduleRefusalForModel(selectedModelId, useViewerStore.getState()) : null);
  const scheduleNote = scheduleRefusal ? scheduleRefusalNotice(scheduleRefusal) : '';
  const leftOutNote = [mergeSkipNote, scheduleNote].filter(Boolean).join(' ');
  const stepContainer = landXmlSource ? landXmlExportExtension(landXmlSource.document, landXmlSource.imagery)
    : exportScope === 'single' && modelAppearanceAssets.hasResources(selectedModelId) ? '.ifczip' : '.ifc';
  const outputInfo = useMemo(() => exportOutputInfo(isIfc5, changesOnly, stepContainer), [isIfc5, changesOnly, stepContainer]);

  const handleExport = useCallback(
    () => executeExportDialog({
      selectedModel,
      selectedModelId,
      schema,
      isIfc5,
      exportScope,
      includeGeometry,
      applyMutations,
      changesOnly,
      visibleOnly,
      unitReconciliation,
      onlyKnownProperties,
      getMutationView,
      getLocalHiddenIds,
      getLocalIsolatedIds,
      modifiedCount,
      models,
      extensionHost,
      outputInfo,
      exportAllowed,
      canExportIfc,
      landXmlSource,
      t,
      confirmDialog,
      surface,
      sectionOptions,
      setExportProgress,
    }),
    [selectedModel, selectedModelId, schema, isIfc5, exportScope, includeGeometry, applyMutations, changesOnly, visibleOnly, unitReconciliation, onlyKnownProperties, getMutationView, getLocalHiddenIds, getLocalIsolatedIds, modifiedCount, models, extensionHost, outputInfo, exportAllowed, canExportIfc, landXmlSource, t, confirmDialog, surface, sectionOptions],
  );

  return (
    <ExportDialogShell
      trigger={
        trigger || (
          <Button variant="outline" size="sm">
            <Download className="h-4 w-4 mr-2" />
            {t('exportDialog.trigger')}
          </Button>
        )
      }
      icon={<Download className="h-5 w-5" />}
      title={t('exportDialog.title')}
      description={!exportAllowed && canExportIfc && !changesOnly ? t('exportDialog.noStepRecords.error') : noRecordsNote || leftOutNote || (isIfc5 && !changesOnly ? t('exportDialog.description.ifc5') : t('exportDialog.description.default'))}
      cancelLabel={t('common.cancel')}
      exportLabel={t('exportDialog.exportButton')}
      exportingLabel={t('exportDialog.exportingLabel')}
      exportIcon={<Download className="h-4 w-4 mr-2" />}
      successTitle={t('exportDialog.resultSuccessTitle')}
      errorTitle={t('common.error')}
      exportDisabled={!selectedModel || !schema || !exportAllowed}
      onExport={handleExport}
      onOpenStateChange={handleDialogOpenStateChange}
    >
      {({ isExporting }) => (
      <>
      <ExportDialogScopeOptions
        isIfc5={isIfc5}
        changesOnly={changesOnly}
        modelList={modelList}
        exportScope={exportScope}
        setExportScope={setExportScope}
        unitReconciliation={unitReconciliation}
        setUnitReconciliation={setUnitReconciliation}
        selectedModelId={selectedModelId}
        setSelectedModelId={setSelectedModelId}
        exportModelLabels={exportModelLabels}
      />

      <ExportDialogSchemaOptions
        landXmlPlan={landXmlPlan}
        changesOnly={changesOnly}
        isIfc5={isIfc5}
        schema={schema}
        setSchema={setSchema}
        sourceFile={selectedModel?.sourceFile}
        sourceSchema={sourceSchema}
        schemaConversion={schemaConversion}
        outputInfo={outputInfo}
      />

      <ExportDialogToggleOptions
        visibleOnly={visibleOnly}
        setVisibleOnly={setVisibleOnly}
        changesOnly={changesOnly}
        setChangesOnly={setChangesOnly}
        exportScope={exportScope}
        includeGeometry={includeGeometry}
        setIncludeGeometry={setIncludeGeometry}
        applyMutations={applyMutations}
        setApplyMutations={setApplyMutations}
        isIfc5={isIfc5}
        hasFilterableProperties={hasFilterableProperties}
        onlyKnownProperties={onlyKnownProperties}
        setOnlyKnownProperties={setOnlyKnownProperties}
        modifiedCount={modifiedCount}
        georefLeftOut={georefLeftOut}
      />

      {/* The LandXML-derived IFC download never consumes section options, so it must not offer them. */}
      {!(landXmlSource && !changesOnly) && sectionExport.control}
      {/* Export Progress */}
      {isExporting && exportProgress && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span className="flex items-center gap-2">
              <Spinner size="md" />
              {exportProgress.phase}
            </span>
            <span>
              {t('exportDialog.progressCount', { processed: exportProgress.entitiesProcessed.toLocaleString(), total: exportProgress.entitiesTotal.toLocaleString() })}
            </span>
          </div>
          <Progress value={exportProgress.percent * 100} />
        </div>
      )}
      <div ref={progressAnchorRef} />
      </>
      )}
    </ExportDialogShell>
  );
}
