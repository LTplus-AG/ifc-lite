/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export Dialog for KMZ (Google Earth) export. Embeds the model as COLLADA — the
 * only format Google Earth's KML <Model> loads — placed at the model's real-world
 * location (#1427). Requires a georeferenced model.
 *
 * Chrome (open/busy/result state, the Dialog shell, the result alert, the
 * guarded Cancel/Export footer) lives in `ExportDialogShell.tsx` (#5848);
 * this component keeps only its own options and export logic.
 */

import type { ExportSurface } from '@/lib/analytics-export-events';
import { useCallback, useMemo, useState } from 'react';
import { Globe2, AlertCircle } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useViewerStore } from '@/store';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { trackExportCompleted } from '@/lib/analytics';
import { toast } from '@/components/ui/toast';
import { DatumNotice } from './properties/DatumNotice';
import { resolveKmzGeoreference, buildKmzForModel, kmzDocumentName, kmzSuggestsAbsoluteAltitude, type KmzBuildError } from '@/lib/geo/kmz-export';
import { instancedModelRangeOf, type InstancedModelRange } from '@/utils/instancedExport';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { KmzAltitudeMode } from '@/lib/geo/kmz-exporter';
import { downloadBlob, modelExportFilename } from '@/lib/export/download';
import { useTranslation } from '@/i18n';
import { exportableModels } from '@/lib/export/capture-export';
import type { TranslationKey } from '@/i18n';
import { ExportDialogShell, type ExportDialogShellResult } from './ExportDialogShell';
import { ExportModelSelectRow, ExportTriggerButton, useSelectedExportModel } from './export-dialog-controls';

import { ExportGeorefNotice } from './ExportGeorefNotice';

interface KmzExportDialogProps {
  surface: ExportSurface;
  trigger?: React.ReactNode;
}

const ERROR_MESSAGE_KEY: Record<KmzBuildError, TranslationKey> = {
  'not-georeferenced': 'geometryExport.kmz.notGeoreferencedError',
  unprojectable: 'geometryExport.kmz.unprojectableError',
  'no-geometry': 'geometryExport.kmz.noGeometryError',
};

export function KmzExportDialog({ surface, trigger }: KmzExportDialogProps) {
  const { t } = useTranslation();
  const models = useViewerStore((s) => s.models);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);
  const legacyDataStore = useViewerStore((s) => s.ifcDataStore);

  // KML vertical placement. Default "Rest on ground" (clampToGround): the model
  // drapes on Google Earth's terrain and can never float, regardless of the
  // model's OrthogonalHeight (#1427). "True elevation" places it at MSL.
  const [altitudeMode, setAltitudeMode] = useState<KmzAltitudeMode>('clampToGround');
  const [open, setOpenMirror] = useState(false);

  // Models that have both geometry and a parsed store. Falls back to the legacy
  // single-model slot when no federated model is registered (mirrors GLBExportDialog,
  // including the name read outside the memo: `t` keeps its identity in every language).
  const fallbackName = t('geometryExport.shared.currentModelFallbackName');
  const modelList = useMemo(() => {
    const list: {
      id: string;
      name: string;
      geometryResult: GeometryResult;
      dataStore: IfcDataStore;
      instancedModelRange: InstancedModelRange | null;
    }[] = exportableModels(models)
      .filter((m) => m.geometryResult && m.ifcDataStore)
      .map((m) => ({
        id: m.id,
        name: m.name,
        geometryResult: m.geometryResult!,
        dataStore: m.ifcDataStore!,
        instancedModelRange: instancedModelRangeOf(m.id, models),
      }));
    if (list.length === 0 && legacyGeometryResult && legacyDataStore) {
      list.push({
        id: '__legacy__',
        name: fallbackName,
        geometryResult: legacyGeometryResult,
        dataStore: legacyDataStore,
        instancedModelRange: null,
      });
    }
    return list;
  }, [models, legacyGeometryResult, legacyDataStore, fallbackName]);
  const { selectedModelId, setSelectedModelId, selectedModel } = useSelectedExportModel(modelList, true);

  // True when the model's elevation appears baked into geometry Z (min Z >> 0
  // while the merged conversion's OrthogonalHeight is ~0): the clampToGround
  // default pins project zero to the terrain and would float the building by
  // that baked Z, so hint at "True elevation" instead (#1427 follow-up).
  const suggestTrueElevation = useMemo(() => {
    if (!open || !selectedModel) return false;
    try {
      return kmzSuggestsAbsoluteAltitude({
        geometryResult: selectedModel.geometryResult,
        dataStore: selectedModel.dataStore,
        mutations: georefMutations.get(selectedModel.id),
      });
    } catch (err) {
      // A hint must never break the dialog — log and fall back to no hint.
      console.debug('[kmz] altitude hint evaluation failed:', err);
      return false;
    }
  }, [open, selectedModel, georefMutations]);

  const handleExport = useCallback(async (): Promise<ExportDialogShellResult> => {
    const liveModels = useViewerStore.getState().models;
    if (hasUnboundedStreamingModel(liveModels)) {
      return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
    }
    // #8415: the model can become incomplete while this dialog is already open.
    const live = liveModels.get(selectedModelId);
    if (live && hasRetainedShapeOnlyModel(new Map([[selectedModelId, live]]))) {
      return { success: false, message: t(RETAINED_SHAPE_ONLY_REASON) };
    }
    if (!selectedModel) {
      return { success: false, message: t('geometryExport.kmz.noGeometryError') };
    }
    try {
      const result = await buildKmzForModel({
        geometryResult: selectedModel.geometryResult,
        instancedModelRange: selectedModel.instancedModelRange,
        dataStore: selectedModel.dataStore,
        mutations: georefMutations.get(selectedModel.id),
        name: kmzDocumentName(selectedModel.name),
        altitudeMode,
      });

      if (typeof result === 'string') {
        toast.error(t('geometryExport.kmz.exportFailedToast'));
        return { success: false, message: t(ERROR_MESSAGE_KEY[result]) };
      }

      if (hasUnboundedStreamingModel(useViewerStore.getState().models)) {
        return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      }
      const blob = new Blob([new Uint8Array(result)], { type: 'application/vnd.google-earth.kmz' });
      downloadBlob(blob, modelExportFilename(selectedModel.name, 'kmz'));
      const msg = t('geometryExport.kmz.exportedMessage', { sizeKb: (blob.size / 1024).toFixed(0) });
      toast.success(msg);
      trackExportCompleted({ surface, format: 'kmz', size_kb: Math.round(blob.size / 1024) });
      return { success: true, message: msg };
    } catch (err) {
      console.error('KMZ export failed:', err);
      const errMsg = t('geometryExport.kmz.failedMessage', {
        reason: err instanceof Error ? err.message : t('geometryExport.shared.unknownError'),
      });
      toast.error(errMsg);
      return { success: false, message: errMsg };
    }
  }, [selectedModel, selectedModelId, georefMutations, altitudeMode, t, surface]);

  const georef = useMemo(() => open && selectedModel ? resolveKmzGeoreference(
    selectedModel.dataStore, georefMutations.get(selectedModel.id),
  ) : null, [open, selectedModel, georefMutations]);
  const missingGeoref = open && !!selectedModel && !georef;

  const filenamePreview = selectedModel ? modelExportFilename(selectedModel.name, 'kmz') : undefined;

  return (
    <ExportDialogShell
      trigger={
        trigger || (
          <ExportTriggerButton
            label={t('geometryExport.kmz.triggerButton')}
            icon={<Globe2 className="h-4 w-4 mr-2" />}
          />
        )
      }
      icon={<Globe2 className="h-5 w-5" />}
      title={t('geometryExport.kmz.dialogTitle')}
      description={t('geometryExport.kmz.dialogDescription')}
      contentClassName="sm:max-w-md"
      cancelLabel={t('common.cancel')}
      exportLabel={t('geometryExport.kmz.exportButton')}
      exportingLabel={t('geometryExport.kmz.exportingButton')}
      exportIcon={<Globe2 className="h-4 w-4 mr-2" />}
      successTitle={t('geometryExport.kmz.successTitle')}
      errorTitle={t('common.error')}
      filenamePreview={filenamePreview}
      open={open}
      exportDisabled={!selectedModel || missingGeoref}
      onExport={handleExport}
      onOpenStateChange={setOpenMirror}
    >
      {({ isExporting }) => <>
        {georef && <DatumNotice crs={georef.crs} className="" />}
        {missingGeoref && selectedModel && <ExportGeorefNotice modelId={selectedModel.id} disabled={isExporting} onClose={() => setOpenMirror(false)} />}
        {/* Google Earth Web does not support KML <Model>, so it cannot render a KMZ 3D
            model — only Earth Pro (desktop) can. Web users should export GLB instead. */}
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>{t('geometryExport.kmz.webNoticeTitle')}</AlertTitle>
          <AlertDescription>
            {t('geometryExport.kmz.webNoticeDescription')}
          </AlertDescription>
        </Alert>

        <ExportModelSelectRow
          models={modelList}
          value={selectedModelId}
          onValueChange={setSelectedModelId}
          label={t('common.model')}
          placeholder={t('geometryExport.kmz.selectModelPlaceholder')}
          maxLength={24}
        />

        <div className="flex items-center gap-4">
          <Label className="w-32 text-muted-foreground">{t('geometryExport.kmz.outputLabel')}</Label>
          <Badge variant="secondary">{t('geometryExport.kmz.outputFormat')}</Badge>
          <span className="text-xs text-muted-foreground">{t('geometryExport.kmz.fileExtension')}</span>
        </div>

        <div className="flex items-start gap-4">
          <Label className="w-32 pt-2" htmlFor="kmz-altitude-mode">
            {t('geometryExport.kmz.placementLabel')}
          </Label>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Select
              value={altitudeMode}
              onValueChange={(v) => setAltitudeMode(v as KmzAltitudeMode)}
            >
              <SelectTrigger id="kmz-altitude-mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="clampToGround">{t('geometryExport.kmz.placementClampToGround')}</SelectItem>
                <SelectItem value="absolute">{t('geometryExport.kmz.placementAbsolute')}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {altitudeMode === 'clampToGround'
                ? t('geometryExport.kmz.placementClampHint')
                : t('geometryExport.kmz.placementAbsoluteHint')}
            </p>
            {altitudeMode === 'clampToGround' && suggestTrueElevation && (
              <p className="text-xs text-warn">
                {t('geometryExport.kmz.suggestTrueElevationHint')}
              </p>
            )}
          </div>
        </div>
      </>}
    </ExportDialogShell>
  );
}
