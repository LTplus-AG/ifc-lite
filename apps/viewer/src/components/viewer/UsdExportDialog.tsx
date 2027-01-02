/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export Dialog for OpenUSD (`.usda` ASCII) — a real Z-up USD stage, distinct
 * from the IFCX export (which is USD-*flavored JSON*). The stage mirrors the
 * IFC spatial hierarchy as `Xform` prims with `UsdGeomMesh` geometry,
 * `UsdPreviewSurface` materials, and IFC metadata as custom attributes; it
 * opens in usdview / Blender / Omniverse.
 *
 * Like HBJSON, USD is rebuilt analytically from the IFC STEP bytes (not from
 * the tessellated viewer geometry), so when the model's mutation view carries
 * real edits (e.g. Room tool spaces) those bytes are regenerated through
 * `StepExporter` first — the same source resolution HBJSON/STEP export use —
 * so anything authored in the editor is reflected in the exported stage. The
 * common case (a mutation view with no pending edits) falls straight through
 * to the original file bytes. There are no per-export settings beyond the
 * model name, so the dialog is a picker + a short description.
 *
 * Chrome (open/busy/result state, the Dialog shell, the result alert, the
 * guarded Cancel/Export footer) lives in `ExportDialogShell.tsx` (#5848);
 * this component keeps only its own options and export logic.
 */

import type { ExportSurface } from '@/lib/analytics-export-events';
import { trackExportCompleted } from '@/lib/analytics';
import { useState, useCallback, useMemo } from 'react';
import { Download } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { toast } from '@/components/ui/toast';
import { isNoRenderGeometryError } from '@ifc-lite/geometry';
import { downloadBlob, buildExportFilename, stripExtension } from '@/lib/export/download';
import { isStepSourceModel } from './step-export-source';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { askBeforeExport } from './ask-before-export';
import { useTranslation } from '@/i18n';
import { produceNativeUsd, produceNativeUsdz } from '@/lib/export/native-scenes';
import { usdzRefusalReason } from '@/lib/export/usdz-export-messages';
import { ExportDialogShell, type ExportDialogShellResult } from './ExportDialogShell';
import {
  ExportMissingModelAlert,
  ExportModelSelectRow,
  ExportTriggerButton,
  useSelectedExportModel,
} from './export-dialog-controls';

type UsdFormat = 'usda' | 'usdz';

interface UsdExportDialogProps {
  surface: ExportSurface;
  trigger?: React.ReactNode;
}

export function UsdExportDialog({ surface, trigger }: UsdExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const models = useViewerStore((s) => s.models);
  const getMutationView = useViewerStore((s) => s.getMutationView);
  const [format, setFormat] = useState<UsdFormat>('usda');

  // Only STEP-backed IFC models can be exported — USD is rebuilt from the
  // source, not the tessellated geometry. `isStepSourceModel` also excludes
  // cache-restored models (no `sourceFile`) and `.ifcx` (a separate exporter).
  const modelList = useMemo(() => Array.from(models.values()).filter(isStepSourceModel), [models]);
  const { selectedModelId, setSelectedModelId, selectedModel } = useSelectedExportModel(modelList);

  const handleExport = useCallback(async (): Promise<ExportDialogShellResult | null> => {
    // #8415: a dialog can stay open while a model switches kernels; recheck the live launch policy.
    if (hasRetainedGeometryModel(useViewerStore.getState().models)) {
      return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
    }
    if (!selectedModel?.sourceFile) {
      return { success: false, message: t('geometryExport.usd.noSourceDescription') };
    }

    const { georefMutations } = useViewerStore.getState();
    try {
      const result =
        format === 'usdz'
          ? await produceNativeUsdz(selectedModel, { units: 'centimeters', upAxis: 'Y', centerAtOrigin: true }, getMutationView)
          : await produceNativeUsd(selectedModel, getMutationView);
      const { blob } = result;
      const remaining = await askBeforeExport(
        [{ name: selectedModel.name, models: selectedModel.id, warnings: result.stepWarnings }],
        georefMutations, t, confirmDialog, result.writer === 'usd' ? 'all' : 'sizes',
      );
      if (!remaining) return null;
      const live = useViewerStore.getState().models;
      if (hasUnboundedStreamingModel(live)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      if (hasRetainedGeometryModel(live)) return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
      const current = live.get(selectedModel.id);
      if (!current || current.sourceFile !== selectedModel.sourceFile || current.ifcDataStore !== selectedModel.ifcDataStore) return null;
      const warnings = [...remaining[0], ...result.warnings];
      downloadBlob(blob, buildExportFilename(stripExtension(selectedModel.name), format));
      trackExportCompleted({ format, surface, size_kb: Math.round(blob.size / 1024) });

      const msg = t('geometryExport.usd.exportedMessage', { sizeKb: (blob.size / 1024).toFixed(0) });
      if (warnings.length > 0) toast.info(msg); else toast.success(msg);
      return { success: true, message: msg, warnings, warningLimit: 50 };
    } catch (err) {
      const refusal = usdzRefusalReason(err);
      if (!refusal && !isNoRenderGeometryError(err)) console.error('USD export failed:', err); // a typed refusal is expected (#7766)
      // The Rust boundary refuses a model with nothing to draw (#7695); say
      // so rather than forwarding the engine's error code.
      const errMsg = isNoRenderGeometryError(err)
        ? t('geometryExport.usd.noRenderGeometryError')
        : t('geometryExport.usd.failedMessage', {
            reason: refusal ?? (err instanceof Error ? err.message : t('geometryExport.shared.unknownError')),
          });
      toast.error(errMsg);
      return { success: false, message: errMsg };
    }
  }, [selectedModel, format, getMutationView, t, surface, confirmDialog]);

  const filenamePreview = selectedModel
    ? buildExportFilename(stripExtension(selectedModel.name), format)
    : undefined;

  return (
    <ExportDialogShell
      trigger={trigger || <ExportTriggerButton label={t('geometryExport.usd.triggerButton')} />}
      icon={<Download className="h-5 w-5" />}
      title={t('geometryExport.usd.dialogTitle')}
      description={t('geometryExport.usd.dialogDescription', { usdaExt: '.usda' })}
      cancelLabel={t('common.cancel')}
      exportLabel={t('geometryExport.usd.exportButton')}
      exportingLabel={t('geometryExport.usd.exportingButton')}
      exportIcon={<Download className="h-4 w-4 mr-2" />}
      successTitle={t('geometryExport.usd.successTitle')}
      errorTitle={t('common.error')}
      filenamePreview={filenamePreview}
      exportDisabled={!selectedModel}
      onExport={handleExport}
    >
      {(state) => (
        <>
          <ExportModelSelectRow
            models={modelList}
            value={selectedModelId}
            onValueChange={setSelectedModelId}
            label={t('common.model')}
            placeholder={t('geometryExport.usd.selectModelPlaceholder')}
            disabled={state.isExporting}
          />

          {/* Output format selector (USDA desktop stage vs USDZ phone package) */}
          <div className="flex items-center gap-4">
            <span className="w-32 text-sm text-muted-foreground">{t('geometryExport.usd.formatLabel')}</span>
            <SegmentedControl
              label={t('geometryExport.usd.formatLabel')}
              value={format}
              options={[
                { value: 'usda', label: 'USDA' },
                { value: 'usdz', label: 'USDZ' },
              ]}
              onValueChange={setFormat}
              disabled={state.isExporting}
            />
          </div>

          {/* Output format indicator */}
          <div className="flex items-center gap-4">
            <Label className="w-32 text-muted-foreground">{t('geometryExport.usd.outputLabel')}</Label>
            <Badge variant="secondary">
              {format === 'usdz' ? t('geometryExport.usd.usdzOutputFormat') : t('geometryExport.usd.outputFormat')}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {format === 'usda' ? t('geometryExport.usd.fileExtension') : `.${format}`}
            </span>
          </div>

          <p className="text-xs text-muted-foreground">
            {format === 'usdz'
              ? t('geometryExport.usd.usdzBlurb', {
                  upAxis: 'upAxis = "Y"',
                  metersPerUnit: 'metersPerUnit = 0.01',
                })
              : t('geometryExport.usd.blurb', {
                  upAxis: 'upAxis = "Z"',
                  metersPerUnit: 'metersPerUnit = 1',
                  xform: 'Xform',
                  usdGeomMesh: 'UsdGeomMesh',
                  usdPreviewSurface: 'UsdPreviewSurface',
                  purposeGuide: 'purpose = "guide"',
                })}
          </p>

          {!selectedModel && (
            <ExportMissingModelAlert
              title={t('geometryExport.usd.noSourceTitle')}
              description={t('geometryExport.usd.noSourceDescription')}
            />
          )}
        </>
      )}
    </ExportDialogShell>
  );
}
