/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { useTranslation } from '@/i18n';
import { trackExportCompleted } from '@/lib/analytics';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { downloadBlob } from '@/lib/export/download';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef';
import { shownWarning } from '@/lib/export/shown-warning';
import { refusal } from '@/lib/refusal';
import { cityJsonEngine, cityJsonFilename, produceNativeCityJson, type CityJsonEngine } from '@/lib/export/native-cityjson';
import { askBeforeExport, loadExportWarningsEnglish } from './ask-before-export';
import { hasGeorefEdits, isStepSourceModel, writesSessionGeoref } from './step-export-source';
import { ExportDialogShell, type ExportDialogShellResult } from './ExportDialogShell';
import { ExportTriggerButton, useSelectedExportModel } from './export-dialog-controls';


/** STEP-based export: preserve the producer's local-coordinate fallback (#10607); session georeferencing is written (#10602). */
export function CityJsonExportDialog({ surface, trigger }: { surface: ExportSurface; trigger?: React.ReactNode }) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const models = useViewerStore((s) => s.models);
  const getMutationView = useViewerStore((s) => s.getMutationView);
  const modelList = useMemo(() => [...models.values()].filter(isStepSourceModel), [models]);
  const { selectedModelId: selectedId, setSelectedModelId: setSelectedId, selectedModel: model } = useSelectedExportModel(modelList);
  const [sequence, setSequence] = useState(false);
  const [open, setOpen] = useState(false);
  // Session georeferencing edits are written into the STEP the exporter reads when the model can take them, so
  // the notices then follow the effective georeferencing: the file's own with this session's edits applied.
  // Edits the exporter still refuses (a partial position) come back as export warnings.
  const georefMutations = useViewerStore((s) => (model ? s.georefMutations.get(model.id) : undefined));
  const writesSession = !!model && writesSessionGeoref(model) && hasGeorefEdits(georefMutations);
  const georef = useMemo(() => {
    if (!open || !model?.ifcDataStore) return null;
    return writesSession ? getEffectiveGeoreference(model.ifcDataStore, undefined, georefMutations) : extractGeoreferencingOnDemand(model.ifcDataStore);
  }, [open, model, writesSession, georefMutations]);
  const localCoordinates = open && !!model && !georef?.hasGeoreference;
  const sessionCrs = writesSession ? georef?.projectedCRS?.name.trim() || null : null;

  async function handleExport(): Promise<ExportDialogShellResult | null> {
    if (!model) return { success: false, message: t('cityJsonExport.noSource') };
    const { georefMutations: capturedGeoref } = useViewerStore.getState();
    const modelGeoref = capturedGeoref.get(model.id);
    const expectedGeoref = model.ifcDataStore
      ? (writesSessionGeoref(model) && hasGeorefEdits(modelGeoref)
        ? getEffectiveGeoreference(model.ifcDataStore, undefined, modelGeoref)
        : extractGeoreferencingOnDemand(model.ifcDataStore))
      : null;
    let engine: CityJsonEngine | undefined;
    try {
      engine = await cityJsonEngine.load();
      const result = await produceNativeCityJson(engine, model, getMutationView, modelGeoref, sequence);
      const warnings = [...result.stepWarnings];
      const sourceGeoreferenced = expectedGeoref ? expectedGeoref.hasGeoreference : result.sourceHasGeoref;
      if (sourceGeoreferenced && result.referenceSystem === null
        && !warnings.some((w) => typeof w !== 'string' && /^exportWarning\.sessionLeftOut/.test(w.message?.labelKey ?? ''))) {
        await loadExportWarningsEnglish();
        warnings.push(refusal('exportWarning.cityJson.localFallback'));
      }
      const remaining = await askBeforeExport(
        [{ name: model.name, models: model.id, warnings }],
        capturedGeoref, t, confirmDialog,
      );
      if (!remaining) return null;
      const live = useViewerStore.getState().models;
      if (hasUnboundedStreamingModel(live)) {
        return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      }
      const current = live.get(model.id);
      if (!current || current.sourceFile !== model.sourceFile || current.ifcDataStore !== model.ifcDataStore) return null;
      const { blob } = result;
      downloadBlob(blob, result.filename);
      const message = t('cityJsonExport.exported');
      const leftover = [...remaining[0], ...result.converterWarnings];
      // Keep diagnostics visible and bounded; retain the full list inline.
      if (leftover.length) {
        const listed = leftover.slice(0, 5).map((w) => shownWarning(w, t).slice(0, 300)).join('\n');
        toast.info(t('cityJsonExport.warnings', { warnings: listed, count: String(leftover.length) }));
      } else toast.success(message);
      trackExportCompleted({ surface, format: sequence ? 'cityjsonseq' : 'cityjson', size_kb: Math.round(blob.size / 1024) });
      return { success: true, message, warnings: leftover };
    } catch (error) {
      // A failed chunk load has no refusal parser yet; it is still a failed export, not an escaped rejection.
      const reason = engine?.cityJsonRefusalReason(error) ?? null;
      if (reason === null) console.error('CityJSON export failed:', error);
      return { success: false, message: t('cityJsonExport.failed', {
        reason: reason ?? (error instanceof Error ? error.message : t('geometryExport.shared.unknownError')),
      }) };
    }
  }

  return <ExportDialogShell
    trigger={trigger ?? <ExportTriggerButton label={t('exportCommands.cityjson.menuLabel')} />}
    icon={<Download className="h-5 w-5" />}
    title={t('exportCommands.cityjson.menuLabel')}
    description={t('cityJsonExport.description')}
    cancelLabel={t('common.cancel')}
    exportLabel={t('geometryExport.kmz.exportButton')}
    exportingLabel={t('geometryExport.kmz.exportingButton')}
    successTitle={t('geometryExport.kmz.successTitle')}
    errorTitle={t('common.error')}
    filenamePreview={model ? cityJsonFilename(model.name, sequence) : undefined}
    exportDisabled={!model} onExport={handleExport} onOpenStateChange={setOpen}
  >{({ isExporting }) => <>
    {localCoordinates && <Alert><AlertDescription>{t('cityJsonExport.localNotice')}</AlertDescription></Alert>}
    {sessionCrs && <p className="text-sm text-muted-foreground">{t('cityJsonExport.sessionCrs', { crs: sessionCrs })}</p>}
    {!model && <Alert><AlertDescription>{t('cityJsonExport.noSource')}</AlertDescription></Alert>}
    {modelList.length > 1 && <div className="space-y-2">
      <Label htmlFor="cityjson-model">{t('common.model')}</Label>
      <Select value={selectedId} onValueChange={setSelectedId} disabled={isExporting}>
        <SelectTrigger id="cityjson-model"><SelectValue /></SelectTrigger>
        <SelectContent>{modelList.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>}
    <div className="space-y-2">
      <Label htmlFor="cityjson-format">{t('geometryExport.kmz.outputLabel')}</Label>
      <Select value={sequence ? 'sequence' : 'document'} onValueChange={(v) => setSequence(v === 'sequence')} disabled={isExporting}>
        <SelectTrigger id="cityjson-format"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="document">{t('cityJsonExport.document')}</SelectItem>
          <SelectItem value="sequence">{t('cityJsonExport.sequence')}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  </>}</ExportDialogShell>;
}
