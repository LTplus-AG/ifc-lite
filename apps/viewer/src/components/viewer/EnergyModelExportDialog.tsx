/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Energy Model export dialog. Builds a Ladybug Tools model analytically from IFC bytes
 * (rooms from IfcSpace volumes). When the model's mutation overlay carries actual edits,
 * the bytes are the CURRENT model re-serialized through `StepExporter` — NOT the retained
 * source bytes — so spaces created in-app (e.g. by the Room tool) are included
 * (#1908). An unedited model falls straight through to its source bytes; see
 * `energy-export-source.ts` for why the gate is `hasPendingChanges()` and not merely
 * "a mutation view exists". Two targets, and BOTH go through that same gate — DFJSON
 * originally read the source bytes directly and silently dropped every in-app edit:
 *   - HBJSON (Honeybee): full energy + daylight model with apertures, doors, shades, and
 *     constructions.
 *   - DFJSON (Dragonfly): extruded Room2D floor plates + heights, the simpler target for
 *     mostly-vertical-wall models (recommended by Ladybug for that case).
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
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { toast } from '@/components/ui/toast';
import { downloadBlob, modelExportFilename } from '@/lib/export/download';
import { produceNativeEnergy } from '@/lib/export/native-energy';
import { radianceRefusalReason } from '@/lib/export/radiance-export-messages';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { askBeforeExport } from './ask-before-export';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { RadianceSkySummary } from './RadianceSkySummary';
import { ExportDialogShell, type ExportDialogShellResult } from './ExportDialogShell';
import {
  ExportMissingModelAlert,
  ExportModelSelectRow,
  ExportTriggerButton,
  useSelectedExportModel,
} from './export-dialog-controls';

type EnergyFormat = 'hbjson' | 'dfjson' | 'radiance';

const FORMATS: Record<EnergyFormat, {
  label: string;
  tool: string;
  ext: string;
  blurbKey: TranslationKey;
}> = {
  hbjson: {
    label: 'HBJSON',
    tool: 'Honeybee',
    ext: 'hbjson',
    blurbKey: 'geometryExport.energy.hbjsonBlurb',
  },
  dfjson: {
    label: 'DFJSON',
    tool: 'Dragonfly',
    ext: 'dfjson',
    blurbKey: 'geometryExport.energy.dfjsonBlurb',
  },
  radiance: {
    label: 'Radiance',
    tool: 'Radiance',
    ext: 'radiance.zip',
    blurbKey: 'geometryExport.energy.radianceBlurb',
  },
};

interface EnergyModelExportDialogProps {
  surface: ExportSurface;
  trigger?: React.ReactNode;
}

export function EnergyModelExportDialog({ surface, trigger }: EnergyModelExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const models = useViewerStore((s) => s.models);

  const [format, setFormat] = useState<EnergyFormat>('hbjson');

  // Any loaded IFC model can be exported — the energy model is rebuilt from the
  // model's analytic geometry (re-serialized with in-app edits applied), not the
  // tessellated mesh. Non-IFC sources (GLB / point clouds) are omitted.
  const modelList = useMemo(
    () =>
      Array.from(models.values())
        .filter((m) => m.ifcDataStore && (!m.sourceFile || /\.(ifc|ifcx|ifczip)$/i.test(m.sourceFile.name))),
    [models],
  );
  const { selectedModelId, setSelectedModelId, selectedModel } = useSelectedExportModel(modelList);

  const spec = FORMATS[format];

  const handleExport = useCallback(async (): Promise<ExportDialogShellResult | null> => {
    // #8415: a dialog can stay open while a model switches kernels; recheck the live launch policy.
    if (hasRetainedGeometryModel(useViewerStore.getState().models)) {
      return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
    }
    if (!selectedModel) {
      return { success: false, message: t('geometryExport.energy.noModelDescription') };
    }

    const spec = FORMATS[format];
    const { georefMutations } = useViewerStore.getState();
    try {
      const result = await produceNativeEnergy(selectedModel, format);
      const { blob, hbjsonSkipNote } = result;
      const remaining = await askBeforeExport(
        [{ name: selectedModel.name, models: selectedModel.id, warnings: result.stepWarnings }],
        georefMutations, t, confirmDialog, 'sizes',
      );
      if (!remaining) return null;
      const live = useViewerStore.getState().models;
      if (hasUnboundedStreamingModel(live)) return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      if (hasRetainedGeometryModel(live)) return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
      const current = live.get(selectedModel.id);
      if (!current || current.sourceFile !== selectedModel.sourceFile || current.ifcDataStore !== selectedModel.ifcDataStore) return null;
      const warnings = [...remaining[0], ...result.warnings];
      downloadBlob(blob, modelExportFilename(selectedModel.name, spec.ext));
      trackExportCompleted({ format, surface, size_kb: Math.round(blob.size / 1024) });

      const msg = t('geometryExport.energy.exportedMessage', {
        formatLabel: spec.label,
        sizeKb: (blob.size / 1024).toFixed(0),
        skipNote: hbjsonSkipNote,
      });
      if (warnings.length > 0) toast.info(msg); else toast.success(msg);
      return { success: true, message: msg, warnings, warningLimit: 50 };
    } catch (err) {
      const refusal = radianceRefusalReason(err);
      if (!refusal) console.error(`${spec.label} export failed:`, err);
      const errMsg = t('geometryExport.energy.failedMessage', {
        formatLabel: spec.label,
        reason: refusal ?? (err instanceof Error ? err.message : t('geometryExport.shared.unknownError')),
      });
      toast.error(errMsg);
      return { success: false, message: errMsg };
    }
  }, [selectedModel, format, t, surface, confirmDialog]);

  const filenamePreview = selectedModel ? modelExportFilename(selectedModel.name, spec.ext) : undefined;

  return (
    <ExportDialogShell
      trigger={trigger || <ExportTriggerButton label={t('geometryExport.energy.triggerButton')} />}
      icon={<Download className="h-5 w-5" />}
      title={t('geometryExport.energy.dialogTitle')}
      description={t('geometryExport.energy.dialogDescription')}
      contentClassName="sm:max-w-md"
      cancelLabel={t('common.cancel')}
      exportLabel={t('geometryExport.energy.exportButton', { formatLabel: spec.label })}
      exportingLabel={t('geometryExport.energy.exportingButton')}
      exportIcon={<Download className="h-4 w-4 mr-2" />}
      successTitle={t('geometryExport.energy.successTitle')}
      errorTitle={t('common.error')}
      filenamePreview={filenamePreview}
      exportDisabled={!selectedModel}
      onExport={handleExport}
    >
      {(state) => (
        <>
          {/* Format selector — segmented control */}
          <div className="flex items-center gap-4">
            <span className="w-32">{t('geometryExport.energy.formatLabel')}</span>
            <SegmentedControl
              label={t('geometryExport.energy.formatLabel')}
              value={format}
              options={(Object.keys(FORMATS) as EnergyFormat[]).map((f) => ({ value: f, label: FORMATS[f].label }))}
              onValueChange={setFormat}
              disabled={state.isExporting}
            />
          </div>

          <ExportModelSelectRow
            models={modelList}
            value={selectedModelId}
            onValueChange={setSelectedModelId}
            label={t('common.model')}
            placeholder={t('geometryExport.energy.selectModelPlaceholder')}
            disabled={state.isExporting}
            maxLength={24}
          />

          {/* Output indicator + per-format description */}
          <div className="flex items-center gap-4">
            <Label className="w-32 text-muted-foreground">{t('geometryExport.energy.outputLabel')}</Label>
            <span className="text-sm">{t('geometryExport.energy.outputModel', { tool: spec.tool })}</span>
            <span className="text-xs text-muted-foreground">.{spec.ext}</span>
          </div>

          <p className="text-xs text-muted-foreground">{t(spec.blurbKey)}</p>

          {format === 'radiance' && selectedModel && <RadianceSkySummary modelId={selectedModel.id} />}

          {!selectedModel && (
            <ExportMissingModelAlert
              title={t('geometryExport.energy.noModelTitle')}
              description={t('geometryExport.energy.noModelDescription')}
            />
          )}
        </>
      )}
    </ExportDialogShell>
  );
}
