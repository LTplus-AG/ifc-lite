/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export dialog for Rhino `.3dm` (spec: `docs/architecture/rhino-3dm-export.md`).
 *
 * Like USD, the scene is rebuilt from the IFC STEP bytes, so it shares USD's
 * source resolution (`step-export-source.ts`): pending edits are regenerated
 * through `StepExporter`, `.ifczip` exports its unwrapped STEP, and only
 * `.ifc` / `.ifczip` models are offered.
 *
 * The scene build and the rhino3dm write both run in a Web Worker
 * (`lib/export/rhino-export-client.ts`); this component only resolves the
 * bytes and the visibility on the main thread, where the store lives.
 */

import type { ExportSurface } from '@/lib/analytics-export-events';
import { trackExportCompleted } from '@/lib/analytics';
import { useState, useCallback, useMemo, useRef } from 'react';
import { Download } from 'lucide-react';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { toast } from '@/components/ui/toast';
import { isNoRenderGeometryError } from '@ifc-lite/geometry';
import { downloadFile, modelExportFilename } from '@/lib/export/download';
import { type RhinoExportProgress } from '@/lib/export/rhino-export-client';
import { isStepSourceModel } from './step-export-source';
import {
  DEFAULT_RHINO_EXPORT_SETTINGS,
  type RhinoExportSettings,
} from './rhino-export-options';
import { RhinoExportFields, RhinoExportProgressRow } from './RhinoExportFields';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { askBeforeExport } from './ask-before-export';
import { useTranslation } from '@/i18n';
import { produceNativeRhino } from '@/lib/export/native-scenes';
import { isAbortError } from '@/lib/runs/abort';
import { ExportDialogShell, type ExportDialogShellActivity, type ExportDialogShellResult } from './ExportDialogShell';
import {
  ExportMissingModelAlert,
  ExportModelSelectRow,
  ExportTriggerButton,
  useSelectedExportModel,
} from './export-dialog-controls';

interface RhinoExportDialogProps {
  surface: ExportSurface;
  trigger?: React.ReactNode;
}

export function RhinoExportDialog({ surface, trigger }: RhinoExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const models = useViewerStore((s) => s.models);
  const getMutationView = useViewerStore((s) => s.getMutationView);

  const [settings, setSettings] = useState<RhinoExportSettings>(DEFAULT_RHINO_EXPORT_SETTINGS);
  const [progress, setProgress] = useState<RhinoExportProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const modelList = useMemo(() => Array.from(models.values()).filter(isStepSourceModel), [models]);
  const { selectedModelId, setSelectedModelId, selectedModel } = useSelectedExportModel(modelList);

  const updateSettings = useCallback(
    (patch: Partial<RhinoExportSettings>) => setSettings((prev) => ({ ...prev, ...patch })),
    [],
  );

  const handleExport = useCallback(async (activity: ExportDialogShellActivity): Promise<ExportDialogShellResult | null> => {
    // #8415: a dialog can stay open while a model switches kernels; recheck the live launch policy.
    if (hasRetainedGeometryModel(useViewerStore.getState().models)) {
      return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
    }
    if (!selectedModel) {
      return { success: false, message: t('rhinoExport.noSourceDescription') };
    }

    const controller = new AbortController();
    abortRef.current = controller;
    activity.registerCancellation(controller);
    setProgress({ phase: 'scene' });
    const { georefMutations } = useViewerStore.getState();
    try {
      const result = await produceNativeRhino(selectedModel, settings, getMutationView, setProgress, controller.signal);
      setProgress(null);
      const remaining = await askBeforeExport(
        [{ name: selectedModel.name, models: selectedModel.id, warnings: result.stepWarnings }],
        georefMutations, t, confirmDialog, settings.properties === 'all' ? 'all' : 'sizes',
      );
      if (!remaining || controller.signal.aborted) return null;
      const live = useViewerStore.getState().models;
      if (hasUnboundedStreamingModel(live)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      if (hasRetainedGeometryModel(live)) return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
      const current = live.get(selectedModel.id);
      if (!current || current.sourceFile !== selectedModel.sourceFile || current.ifcDataStore !== selectedModel.ifcDataStore) return null;
      const warnings = [...remaining[0], ...result.warnings];
      downloadFile(result.bytes, modelExportFilename(selectedModel.name, '3dm'));
      const sizeKb = Math.round(result.bytes.byteLength / 1024);
      trackExportCompleted({ format: '3dm', surface, size_kb: sizeKb, visible_only: settings.visibleOnly });

      const msg = t('rhinoExport.exportedMessage', { sizeKb: String(sizeKb) });
      if (warnings.length > 0) toast.info(msg); else toast.success(msg);
      return { success: true, message: msg, warnings };
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return { success: false, cancelled: true, message: t('rhinoExport.cancelledMessage') };
      }
      let errMsg: string;
      if (isNoRenderGeometryError(err)) {
        errMsg = t('rhinoExport.noRenderGeometryError'); // a typed refusal is expected (#7766)
      } else {
        console.error('Rhino export failed:', err);
        errMsg = t('rhinoExport.failedMessage', {
          reason: err instanceof Error ? err.message : t('geometryExport.shared.unknownError'),
        });
      }
      toast.error(errMsg);
      return { success: false, message: errMsg };
    } finally {
      abortRef.current = null;
      setProgress(null);
    }
  }, [selectedModel, getMutationView, settings, t, surface, confirmDialog]);

  const filenamePreview = selectedModel
    ? modelExportFilename(selectedModel.name, '3dm')
    : undefined;

  return (
    <ExportDialogShell
      trigger={trigger || <ExportTriggerButton label={t('rhinoExport.triggerButton')} />}
      icon={<Download className="h-5 w-5" />}
      title={t('rhinoExport.dialogTitle')}
      description={t('rhinoExport.dialogDescription')}
      cancelLabel={t('common.cancel')}
      exportLabel={t('rhinoExport.exportButton')}
      exportingLabel={t('rhinoExport.exportingButton')}
      exportIcon={<Download className="h-4 w-4 mr-2" />}
      successTitle={t('rhinoExport.successTitle')}
      errorTitle={t('common.error')}
      filenamePreview={filenamePreview}
      exportDisabled={!selectedModel}
      onExport={handleExport}
    >
      {({ isExporting }) => (
        <>
          <ExportModelSelectRow
            models={modelList}
            value={selectedModelId}
            onValueChange={setSelectedModelId}
            label={t('common.model')}
            placeholder={t('rhinoExport.selectModelPlaceholder')}
            disabled={isExporting}
          />

          <RhinoExportFields settings={settings} onChange={updateSettings} disabled={isExporting} />

          {progress && <RhinoExportProgressRow progress={progress} onStop={() => abortRef.current?.abort()} />}

          {!selectedModel && (
            <ExportMissingModelAlert
              title={t('rhinoExport.noSourceTitle')}
              description={t('rhinoExport.noSourceDescription')}
            />
          )}
        </>
      )}
    </ExportDialogShell>
  );
}
