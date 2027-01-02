/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { CloudUpload, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useViewerStore } from '@/store';
import { hasRetainedGeometryModel, RETAINED_EXACT_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { useTranslation } from '@/i18n';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { exportModelStep } from '@/lib/export/model-step-export';
import { mapStepSchema } from '@/lib/export/artifact-naming';
import { modelExportFilename } from '@/lib/export/download';
import { IonUploadError, ionAssetUrl, uploadToCesiumIon, type IonUploadPhase } from '@/lib/geo/cesium-ion-upload';
import { listIonExportModels, resolveExportModel } from './export-model-selection';
import { preferredExportModelId } from './export-model-default';
import { ExportDialogShell, type ExportDialogShellActivity, type ExportDialogShellResult } from './ExportDialogShell';
import { askBeforeExport } from './ask-before-export';

import { modelHasGeoreference } from '@/lib/geo/kmz-export';
import { ExportGeorefNotice } from './ExportGeorefNotice';

export interface CesiumIonExportDialogProps {
  trigger?: React.ReactNode;
  surface: ExportSurface;
  /** Network transport only; serialization always uses the real shared exporter. */
  upload?: typeof uploadToCesiumIon;
}

export function CesiumIonExportDialog({ trigger, upload = uploadToCesiumIon }: CesiumIonExportDialogProps) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const models = useViewerStore(s => s.models);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const legacyStore = useViewerStore(s => s.ifcDataStore);
  const legacyGeometry = useViewerStore(s => s.geometryResult);
  const georefMutations = useViewerStore(s => s.georefMutations);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [token, setToken] = useState('');
  /** The token the 3D World uses. This is the only place to enter one. */
  const keptToken = useViewerStore(s => s.cesiumIonToken);
  const keepToken = useViewerStore(s => s.setCesiumIonToken);
  const isCurrentTokenKept = keptToken !== '' && token.trim() === keptToken;
  const [assetId, setAssetId] = useState<number>();
  const [assetName, setAssetName] = useState('');
  const [phase, setPhase] = useState<'serialize' | IonUploadPhase>();
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const modelList = useMemo(() => listIonExportModels(models, legacyStore), [models, legacyStore]);
  if (!modelList.some(model => model.id === selectedId)) {
    const fallbackId = preferredExportModelId(modelList.map(model => model.id), activeModelId);
    if (fallbackId !== selectedId) setSelectedId(fallbackId);
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  const selected = resolveExportModel(models, selectedId, legacyStore, legacyGeometry);

  const missingGeoref = useMemo(() => open && !!selected?.ifcDataStore && !modelHasGeoreference(
    selected.ifcDataStore, georefMutations.get(selectedId),
  ), [open, selected?.ifcDataStore, selectedId, georefMutations]);

  async function onUpload(activity: ExportDialogShellActivity): Promise<ExportDialogShellResult | null> {
    const abort = new AbortController();
    controller.current = abort;
    activity.registerCancellation(abort);
    setAssetId(undefined);
    setPhase('serialize');
    let exportedAssetName = '';
    try {
      // Resolve again at invocation: never export a removed model or stale view.
      const state = useViewerStore.getState();
      if (hasUnboundedStreamingModel(state.models)) {
        return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      }
      if (hasRetainedGeometryModel(state.models)) {
        return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
      }
      const model = resolveExportModel(state.models, selectedId, state.ifcDataStore, state.geometryResult);
      if (!model?.ifcDataStore || model.schemaVersion === 'IFC5' || model.ifcDataStore.sourceKind === 'tabular' || model.sourceSchema) {
        return { success: false, message: t('ionUpload.noModel') };
      }
      // Preserve the invocation's export identity through asynchronous failures.
      exportedAssetName = model.name.replace(/\.[^.]+$/, '');
      const fileName = modelExportFilename(model.name, 'ifc');
      const schema = mapStepSchema(model.ifcDataStore.schemaVersion ?? '');
      const normalizeCoordinates = schema === 'IFC4' || schema === 'IFC4X3';
      const result = await exportModelStep({
        modelId: selectedId, dataStore: model.ifcDataStore,
        mutationView: state.getMutationView(selectedId) ?? undefined,
        options: {
          schema,
          includeGeometry: true, applyMutations: true, visibleOnly: false,
          normalizeMapUnitsToMetres: normalizeCoordinates, normalizeMapGeometry: normalizeCoordinates,
          normalizeVerticalDatumToEgm2008: normalizeCoordinates,
          georefMutations: state.georefMutations.get(selectedId) ?? undefined,
          application: 'IFClite', description: 'Exported from IFClite for Cesium ion',
          onProgress: () => abort.signal.throwIfAborted(),
        },
        scheduleState: {
          scheduleData: state.scheduleData, scheduleIsEdited: state.scheduleIsEdited,
          scheduleSourceModelId: state.scheduleSourceModelId, loadedModelCount: state.models.size,
        },
      });
      abort.signal.throwIfAborted();
      // A value saved without its unit does not change what ion shows, so it is reported with the upload instead of stopping it (#14672).
      const unitWarnings = result.stats.unitWarnings ?? [];
      if (result.stats.warnings.length > unitWarnings.length) {
        return { success: false, message: t('ionUpload.exportWarnings', { count: result.stats.warnings.length }),
          warnings: result.shownWarnings };
      }
      if (result.resources.exportResources().resources.size) {
        return { success: false, message: t('ionUpload.texturesUnsupported') };
      }
      if (mounted.current) setPhase(undefined);
      const remaining = await askBeforeExport(
        [{ name: fileName, models: selectedId, warnings: result.shownWarnings }],
        state.georefMutations, t, confirmDialog, 'all',
        { confirmLabel: t('ionUpload.upload'), signal: abort.signal },
      );
      if (abort.signal.aborted) return { success: false, cancelled: true, message: t('ionUpload.cancelled') };
      if (!remaining || !mounted.current) return null;
      const live = useViewerStore.getState();
      if (hasUnboundedStreamingModel(live.models)) {
        return { success: false, message: t(UNBOUNDED_READ_ONLY_REASON) };
      }
      if (hasRetainedGeometryModel(live.models)) {
        return { success: false, message: t(RETAINED_EXACT_ONLY_REASON) };
      }
      const current = resolveExportModel(live.models, selectedId, live.ifcDataStore, live.geometryResult);
      if (!current || current.ifcDataStore !== model.ifcDataStore) return null;
      const response = await upload({
        token, name: exportedAssetName,
        fileName,
        bytes: typeof result.content === 'string' ? new TextEncoder().encode(result.content) : result.content,
        signal: abort.signal, onPhase: next => { if (mounted.current) setPhase(next); },
      });
      abort.signal.throwIfAborted();
      if (mounted.current) { setAssetId(response.assetId); setAssetName(response.name ?? exportedAssetName); }
      return { success: true, message: t('ionUpload.accepted'), ...(remaining[0].length ? { warnings: remaining[0] } : {}) };
    } catch (error) {
      if (mounted.current && error instanceof IonUploadError) {
        setAssetId(error.assetId); setAssetName(exportedAssetName);
      }
      if (abort.signal.aborted) return { success: false, cancelled: true, message: t('ionUpload.cancelled') };
      // Serialization errors can contain model content; show a safe explanation.
      return { success: false, message: error instanceof IonUploadError
        ? t('ionUpload.failed', { phase: t(`ionUpload.phase.${error.phase}`), status: error.status ?? '—',
          help: t(`ionUpload.failure.${error.reason}`) })
        : t('ionUpload.serializationFailed') };
    } finally {
      if (controller.current === abort) controller.current = null;
      if (mounted.current) setPhase(undefined);
    }
  }

  return <ExportDialogShell
    trigger={trigger ?? <Button variant="outline" size="sm"><CloudUpload className="h-4 w-4 mr-2" />{t('exportCommands.ion.menuLabel')}</Button>}
    icon={<CloudUpload className="h-5 w-5" />}
    title={t('ionUpload.title')} description={t('ionUpload.description')}
    cancelLabel={t('common.close')} exportLabel={t('ionUpload.upload')} exportingLabel={t('ionUpload.uploading')}
    successTitle={t('ionUpload.successTitle')} errorTitle={t('ionUpload.errorTitle')}
    open={open}
    exportDisabled={!selected?.ifcDataStore || !token.trim() || missingGeoref}
    onOpenStateChange={open => { setOpen(open); setToken(open ? keptToken : ''); if (open) setAssetId(undefined); }}
    onExport={onUpload}
    footerLeading={({ isExporting }) => isExporting && <Button variant="outline" onClick={() => controller.current?.abort()}>{t('ionUpload.abort')}</Button>}
    resultDetails={assetId !== undefined && <Button asChild className="h-auto min-h-9 w-full min-w-0 whitespace-normal">
      <a href={ionAssetUrl(assetId)} target="_blank" rel="noopener noreferrer">
        <ExternalLink aria-hidden className="h-4 w-4 shrink-0" /><span className="min-w-0 break-words">{t('ionUpload.openAsset', { name: assetName })}</span>
      </a>
    </Button>}
  >{({ isExporting }) => <>
    {missingGeoref && <ExportGeorefNotice modelId={selectedId} disabled={isExporting} onClose={() => { setToken(''); setOpen(false); }} />}
    <div className="grid gap-2">
      <Label htmlFor="ion-model">{t('common.model')}</Label>
      <Select value={selectedId} onValueChange={setSelectedId} disabled={isExporting}>
        <SelectTrigger id="ion-model"><SelectValue placeholder={t('ionUpload.noModel')} /></SelectTrigger>
        <SelectContent>{modelList.map(model => <SelectItem key={model.id} value={model.id}>{model.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>
    <div className="grid gap-2">
      <Label htmlFor="ion-token">{t('ionUpload.token')}</Label>
      <Input id="ion-token" type="password" autoComplete="off" value={token} disabled={isExporting} onChange={event => setToken(event.target.value)} />
      <p className="text-xs text-muted-foreground">{t('ionUpload.tokenHelp')}{' '}<a className="underline" href="https://ion.cesium.com/tokens" target="_blank" rel="noopener noreferrer">{t('ionUpload.createToken')}</a></p>
      <Label className="flex items-start gap-2 text-xs font-normal">
        <Checkbox checked={isCurrentTokenKept} disabled={!token.trim() && !keptToken} onCheckedChange={keep => keepToken(keep === true ? token : '')} />
        {t('ionUpload.keepToken')}
      </Label>
    </div>
    <p className="text-sm text-muted-foreground">{t('ionUpload.placement')}</p>
    {phase && <output className="text-sm">{t(`ionUpload.phase.${phase}`)}</output>}
  </>}</ExportDialogShell>;
}
