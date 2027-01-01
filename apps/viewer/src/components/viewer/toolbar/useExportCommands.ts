/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runtime half of the export command registry: the handlers behind the
 * one-click exports (CSV / JSON / screenshot) plus the gating that decides
 * which registry entries are live right now.
 *
 * The ribbon renders `commands` through `RibbonExportGroup`, while palette
 * and mobile requests use the same handlers. The enabled/disabled rule for a
 * format is written once. Dialog formats keep their `trigger` prop.
 */

import { resolve as translate } from '@/i18n/registry';
import { useCallback, useMemo } from 'react';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { googleBlocksImages, NO_IMAGES_WITH_GOOGLE } from '@/lib/geo/google-image-export';
import { captureViewportFrame } from '@/lib/viewport-capture';
import { selectHasModelsLoaded, selectModelCount } from '@/hooks/model-presence';
import { useHasChangesToReview } from '@/hooks/useUnexportedChanges';
import { useExtensionExporters } from '@/components/extensions/useExtensionExporters';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import { listIonExportModels } from '../export-model-selection';
import { MESH_DERIVED_EXPORTS, EXACT_ONLY_EXPORTS, STEP_MODEL_EXPORTS, needsEnabledLayers } from '@/lib/export/native-policy';
import { activeModelName, downloadBlob, downloadFile, downloadDataUrl, modelExportFilename } from '@/lib/export/download';
import { LEGACY_MODEL_ID } from '@/lib/export/model-changes';
import { hasAllFederatedLayersDisabled, isFederatedIfcxStore } from '@/lib/export/step-records-reason';
import { capturePhotorealScreenshot, photorealActive } from '@/lib/photoreal/photoreal-host';
import { toast } from '@/components/ui/toast';
import { recordActivity } from '@/lib/activity/activity-journal';
import { trackExportCompleted } from '@/lib/analytics';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { EXPORT_COMMANDS, isExportCommandAvailable, type CsvExportType, type RegisteredExportCommand } from './export-commands';
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/i18n';
import {
  hasRetainedGeometryModel, hasRetainedShapeOnlyModel, RETAINED_EXACT_ONLY_REASON, RETAINED_SHAPE_ONLY_REASON,
} from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';

export type { CsvExportType };

/** A registry entry plus whether it can run against the current session. */
export interface ResolvedExportCommand {
  command: RegisteredExportCommand;
  disabled: boolean;
  /** Why it is disabled, when the reason is not just "nothing loaded" (shown as its tooltip). */
  disabledReasonKey?: TranslationKey;
}

/** 3D exports built from the loaded meshes: refused on a retained, shape-only model (#7955 M2). */

/**
 * Exports that re-mesh the FILE with the exact engine (USD, Rhino .3dm, the energy models, and Cesium ion, which uploads the
 * model's STEP for Cesium to re-mesh): for a retained model that is a different geometry from the one on screen,
 * so they are refused while any loaded model is retained, complete or not (#7955).
 */

/** `spatial` is the one table whose type id does not say what the file holds. */
const CSV_SUFFIX: Record<CsvExportType, string> = {
  entities: '_entities',
  properties: '_properties',
  quantities: '_quantities',
  spatial: '_spatial-hierarchy',
};

const CSV_ACTIVITY_TITLE = {
  entities: 'activityTray.job.csvEntities',
  properties: 'activityTray.job.csvProperties',
  quantities: 'activityTray.job.csvQuantities',
  spatial: 'activityTray.job.csvSpatial',
} as const;

function activeModelExportNote(modelCount: number): string {
  const otherModelCount = Math.max(0, modelCount - 1);
  return otherModelCount > 0 ? ` — ${translate('notices.export.activeModelOnly', { count: otherModelCount })}` : '';
}

export function useExportCommands(surface: ExportSurface) {
  const { t } = useTranslation();
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const models = useViewerStore((s) => s.models);
  const hasIonModel = useMemo(() => listIonExportModels(models, ifcDataStore).length > 0, [models, ifcDataStore]);
  // Same rule as `useFileCommands.hasModelsLoaded`: federated sessions fill
  // `models` and leave the legacy single-model `geometryResult` null.
  const hasModelsLoaded = useViewerStore(selectHasModelsLoaded);
  const canExport = hasModelsLoaded || Boolean(ifcDataStore);
  // The same live change set (or left-out IFCX schedule) the amber Export modified IFC button opens for.
  const hasChanges = useHasChangesToReview();
  const shapeOnly = useViewerStore((s) => hasRetainedShapeOnlyModel(s.models));
  const retained = useViewerStore((s) => hasRetainedGeometryModel(s.models));
  const unboundedStreaming = useViewerStore((s) => hasUnboundedStreamingModel(s.models));
  const { exporters: extensionExporters, extensionExportRunning, runExtensionExporter } = useExtensionExporters(surface);

  /**
   * The data exports (CSV / JSON) read the single `ifcDataStore` slot, which
   * `setActiveModel` keeps pointed at the ACTIVE model — so in a federated
   * session they cover that one model and none of the others. That predates
   * the registry (it is what `useExportCommands` did on main, and what both
   * toolbars gated on) and making them span the federation is a real change of
   * the output contract: express ids collide across models, so it means either
   * one file per model or a new model column / envelope, which would break
   * anything parsing today's shape. That decision belongs in its own change.
   *
   * What must not survive until then is a PARTIAL export presented as a whole
   * one, so the toast says which it is. The geometry exports (IFC/GLB/KMZ/USD)
   * are unaffected — they go through their own dialogs, which handle the
   * federation themselves.
   */
  const handleExportCSV = useCallback(async (type: CsvExportType) => {
    const state = useViewerStore.getState();
    const sourceStore = state.ifcDataStore;
    if (!sourceStore || hasUnboundedStreamingModel(state.models)) return;
    if (isFederatedIfcxStore(sourceStore)) {
      toast.error(t('notices.export.noStepSource'));
      return;
    }
    if (sourceStore.source.byteLength <= 0) return;
    try {
      const activeModelOnlyNote = activeModelExportNote(selectModelCount(state));
      const sourceName = activeModelName(state);
      const filename = modelExportFilename(sourceName, 'csv', CSV_SUFFIX[type]);
      const mutationView = state.getMutationView(state.activeModelId ?? LEGACY_MODEL_ID);
      await recordActivity({ kind: 'export', title: CSV_ACTIVITY_TITLE[type],
        subject: `${sourceName}${activeModelOnlyNote}` }, async () => {
        // The model as edited, not the file as loaded (#5397).
        const [{ editedModelBytes }, { exportCsvFromBytes }] = await Promise.all([
          import('@/lib/export/edited-model-bytes'),
          import('@/lib/export/csv'),
        ]);
        const bytes = editedModelBytes(sourceStore, mutationView);
        const csv = await exportCsvFromBytes(bytes, type, { includeProperties: type === 'entities' });
        if (hasUnboundedStreamingModel(useViewerStore.getState().models)) throw new Error(t(UNBOUNDED_READ_ONLY_REASON));
        downloadFile(csv, filename, 'text/csv');
      });
      trackExportCompleted({ format: 'csv', surface });
      toast.success(t(`notices.export.csv.${type}`) + activeModelOnlyNote);
    } catch (err) {
      console.error('CSV export failed:', err);
      toast.error(t('notices.export.csvFailed', { reason: err instanceof Error ? err.message : t('bulkPropertyEditor.unknownError') }));
    }
  }, [surface, t]);

  const handleExportJSON = useCallback(async () => {
    const state = useViewerStore.getState();
    const sourceStore = state.ifcDataStore;
    if (!sourceStore || hasUnboundedStreamingModel(state.models)) return;
    try {
      const note = activeModelExportNote(selectModelCount(state));
      const filename = modelExportFilename(activeModelName(state), 'json', '_data');
      const mutationView = state.getMutationView(state.activeModelId ?? LEGACY_MODEL_ID);
      // One row builder for both JSON exports; the model as edited (#5249).
      const { buildCommandPaletteJsonEntities } = await import('../commandPaletteJsonExport');
      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) throw new Error(t(UNBOUNDED_READ_ONLY_REASON));
      const entities = buildCommandPaletteJsonEntities(sourceStore, mutationView);
      if (entities.length === 0 && hasAllFederatedLayersDisabled(sourceStore)) {
        toast.error(t('notices.export.allLayersDisabled'));
        return;
      }

      const json = JSON.stringify({ entities }, null, 2);
      downloadFile(json, filename, 'application/json');
      trackExportCompleted({ format: 'json', surface, row_count: entities.length });
      toast.success(t('notices.export.json', { count: entities.length }) + note);
    } catch (err) {
      console.error('JSON export failed:', err);
      toast.error(t('notices.export.jsonFailed', { reason: err instanceof Error ? err.message : t('bulkPropertyEditor.unknownError') }));
    }
  }, [surface, t]);

  const googleShown = useViewerStore(showsGoogleMaps);
  const handleScreenshot = useCallback(async () => {
    if (googleBlocksImages()) { toast.error(t(NO_IMAGES_WITH_GOOGLE)); return; }
    try {
      if (photorealActive()) {
        const renderPng = await capturePhotorealScreenshot();
        if (renderPng) {
          downloadBlob(renderPng, modelExportFilename(activeModelName(useViewerStore.getState()), 'png', '_render'));
          trackExportCompleted({ format: 'png', surface });
          toast.success(t('exportCommands.screenshot.saved'));
          return;
        }
      }
      const renderer = getGlobalRenderer();
      if (!renderer) {
        toast.error(t('exportCommands.screenshot.notReady'));
        return;
      }
      const image = await captureViewportFrame(renderer, { read: canvas => canvas.toDataURL('image/png') });
      if (!image) throw new Error('viewport capture failed');
      downloadDataUrl(image, modelExportFilename(activeModelName(useViewerStore.getState()), 'png', '_screenshot'));
      trackExportCompleted({ format: 'png', surface });
      toast.success(t('exportCommands.screenshot.saved'));
    } catch (err) {
      console.error('Screenshot failed:', err);
      toast.error(t('exportCommands.screenshot.failed'));
    }
  }, [surface, t]);

  /** Dispatch for the registry's one-click (`kind: 'action'`) commands. */
  const runExportAction = useCallback((action: 'json' | 'screenshot') => {
    if (action === 'json') void handleExportJSON();
    else void handleScreenshot();
  }, [handleExportJSON, handleScreenshot]);

  // CSV targets the active model. Dialogs can choose another model, so
  // keep them available in mixed sessions and check the chosen source too.
  const activeLayered = !!ifcDataStore && isFederatedIfcxStore(ifcDataStore);
  const stores = models.size === 0 ? [ifcDataStore] : Array.from(models.values(), model => model.ifcDataStore);
  const allLayered = stores.every(store => store && isFederatedIfcxStore(store));
  const allOff = allLayered && stores.every(store => store && hasAllFederatedLayersDisabled(store));
  const commands = useMemo<ResolvedExportCommand[]>(
    () => EXPORT_COMMANDS.filter(isExportCommandAvailable).map((command) => googleShown && command.id === 'screenshot'
      ? { command, disabled: true, disabledReasonKey: NO_IMAGES_WITH_GOOGLE }
      : unboundedStreaming && command.id !== 'screenshot'
      ? { command, disabled: true, disabledReasonKey: UNBOUNDED_READ_ONLY_REASON }
      : shapeOnly && MESH_DERIVED_EXPORTS.has(command.id)
      ? { command, disabled: true, disabledReasonKey: RETAINED_SHAPE_ONLY_REASON }
      : retained && EXACT_ONLY_EXPORTS.has(command.id)
      ? { command, disabled: true, disabledReasonKey: RETAINED_EXACT_ONLY_REASON }
      : (command.id === 'csv' ? activeLayered : allLayered && STEP_MODEL_EXPORTS.has(command.id))
      ? { command, disabled: true, disabledReasonKey: 'notices.export.noStepSource' }
      : allOff && needsEnabledLayers(command.id)
      ? { command, disabled: true, disabledReasonKey: 'notices.export.allLayersDisabled' }
      : command.id === 'ion'
      ? { command, disabled: !hasIonModel, disabledReasonKey: hasIonModel ? undefined : 'ionUpload.noModel' }
      : {
        command,
        disabled: command.requires === 'dataStore' ? !ifcDataStore
          : command.requires === 'changes' ? !hasChanges
          : !canExport,
      }),
    [ifcDataStore, canExport, hasChanges, shapeOnly, retained, unboundedStreaming, hasIonModel, activeLayered, allLayered, allOff, googleShown],
  );

  return {
    ifcDataStore,
    canExport,
    commands,
    handleExportCSV,
    handleExportJSON,
    handleScreenshot,
    runExportAction,
    /** The registry's runtime half: installed extension exporters (#5838). */
    extensionExporters,
    /** One extension export at a time: every extension row is disabled while one runs. */
    extensionExportRunning,
    runExtensionExporter,
  };
}
