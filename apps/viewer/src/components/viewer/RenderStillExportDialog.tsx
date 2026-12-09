/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render a fixed-size path-traced still of the current view (#12437). One
 * dialog for File → Export, the command palette and the Render panel.
 */

import { useRef, useState, useSyncExternalStore } from 'react';
import { ImageDown, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { trackExportCompleted } from '@/lib/analytics';
import { isFeatureEnabled } from '@/lib/features';
import { isAbortError } from '@/lib/runs/abort';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { activeModelName, downloadBlob, modelExportFilename } from '@/lib/export/download';
import {
  exportPhotorealStill, photorealAvailable, photorealExportLimits, photorealViewportSize, subscribePhotoreal,
} from '@/lib/photoreal/photoreal-host';
import {
  PHOTOREAL_EXPORT_MIN_DIMENSION, PHOTOREAL_UNKNOWN_LIMITS, PhotorealExportSizeError, photorealExportSize, photorealExportSizeProblem,
  type PhotorealExportLimits, type PhotorealExportPreset, type PhotorealExportSizeProblem,
} from '@/lib/photoreal/photoreal-export-size';
import { PHOTOREAL_QUALITY_PRESETS } from '@/lib/photoreal/photoreal-settings';
import type { PhotorealBlocker } from '@/lib/photoreal/photoreal-watch';
import { getPhotorealSettings, subscribePhotorealSettings } from '@/lib/photoreal/photoreal-settings-store';
import type { PhotorealExportProgress } from '@/lib/photoreal/photoreal-worker-protocol';
import { useViewerStore } from '@/store';
import { ExportDialogShell, type ExportDialogShellActivity, type ExportDialogShellResult } from './ExportDialogShell';

const PRESETS: readonly PhotorealExportPreset[] = ['viewport', '1080p', '4k', 'custom'];

interface RenderExportDialogProps { surface: ExportSurface; trigger?: React.ReactNode }

/** Render exports need export and Render mode on, on every UI surface: the menus gate on export.files, the export registry on view.render. */
const renderExportsEnabled = (): boolean => isFeatureEnabled('export.files') && isFeatureEnabled('view.render');

export function RenderStillExportDialog(props: RenderExportDialogProps) {
  return renderExportsEnabled() ? <RenderExportDialog {...props} /> : null;
}

function RenderExportDialog({ surface, trigger }: RenderExportDialogProps) {
  const { t } = useTranslation();
  const available = useSyncExternalStore(subscribePhotoreal, photorealAvailable, photorealAvailable);
  const settings = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings, getPhotorealSettings);
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<PhotorealExportPreset>('1080p');
  const [custom, setCustom] = useState({ width: 2560, height: 1440 });
  const [alphaChoice, setAlpha] = useState<boolean | null>(null);
  const [progress, setProgress] = useState<PhotorealExportProgress | 'starting' | null>(null);
  const abort = useRef<AbortController | null>(null);

  const sky = settings.background === 'sky';
  const alpha = !sky && (alphaChoice ?? settings.background === 'transparent');
  const viewport = (open && photorealViewportSize()) || { width: 1920, height: 1080 };
  const filename = modelExportFilename(activeModelName(useViewerStore.getState()), 'png', '_render');
  const size = photorealExportSize(preset, viewport, custom);
  // Known once Render mode has started; the worker reports its device limits.
  const limits = useSyncExternalStore(subscribePhotoreal, photorealExportLimits, photorealExportLimits) ?? PHOTOREAL_UNKNOWN_LIMITS;
  const problem = photorealExportSizeProblem(size, limits);
  const describe = (p: PhotorealExportSizeProblem, l: PhotorealExportLimits) => t(`geometryExport.renderStill.problem.${p}`, {
    min: String(PHOTOREAL_EXPORT_MIN_DIMENSION),
    max: p === 'tooManyPixels' ? (l.maxPixels / 1e6).toFixed(1) : String(l.maxDimension),
  });

  async function handleExport({ registerCancellation }: ExportDialogShellActivity): Promise<ExportDialogShellResult> {
    const controller = new AbortController();
    abort.current = controller;
    registerCancellation(controller);
    setProgress('starting');
    try {
      // The viewport may have been resized since the dialog last rendered.
      const current = photorealExportSize(preset, photorealViewportSize() ?? viewport, custom);
      const blob = await exportPhotorealStill(current, alpha, setProgress, controller.signal);
      controller.signal.throwIfAborted(); // Stop pressed as the still arrived
      downloadBlob(blob, filename);
      trackExportCompleted({ surface, format: 'png-render', size_kb: Math.round(blob.size / 1024) });
      const message = t('geometryExport.renderStill.exported');
      toast.success(message);
      return { success: true, message };
    } catch (error) {
      // Stop, or Render mode turned off under the still.
      if (controller.signal.aborted || isAbortError(error)) return { success: false, cancelled: true, message: t('geometryExport.renderStill.cancelled') };
      if (error instanceof PhotorealExportSizeError) return { success: false, message: describe(error.problem, error.limits) };
      const blocker = (error as { blocker?: PhotorealBlocker } | null)?.blocker;
      // Loaded on demand: photoreal-controls registers Render's notice handler.
      if (blocker) return { success: false, message: (await import('@/lib/photoreal/photoreal-controls')).renderBlockedMessage(blocker) };
      console.error('Render export failed:', error);
      return { success: false, message: t('geometryExport.renderStill.failed', { reason: error instanceof Error ? error.message : String(error) }) };
    } finally {
      abort.current = null;
      setProgress(null);
    }
  }

  // Screen readers hear stage changes; the visible status adds the sample count.
  const stage = progress === 'starting' ? t('geometryExport.renderStill.starting')
    : progress?.stage === 'denoising' ? t('geometryExport.renderStill.denoising')
    : progress ? t('geometryExport.renderStill.tracing') : '';
  const status = progress && progress !== 'starting' && progress.stage !== 'denoising'
    ? t('geometryExport.renderStill.progress', { samples: String(progress.samples), total: String(progress.targetSamples) })
    : stage;
  const percent = progress && progress !== 'starting' && progress.targetSamples > 0
    ? Math.round((100 * progress.samples) / progress.targetSamples) : 0;

  return <ExportDialogShell
    trigger={trigger ?? <Button variant="outline" size="sm"><ImageDown className="h-4 w-4 mr-2" />{t('exportCommands.renderStill.menuLabel')}</Button>}
    icon={<ImageDown className="h-5 w-5" />}
    title={t('exportCommands.renderStill.menuLabel')}
    description={t('geometryExport.renderStill.description')}
    cancelLabel={t('geometryExport.kmz.cancelButton')}
    exportLabel={t('geometryExport.kmz.exportButton')}
    exportingLabel={t('geometryExport.kmz.exportingButton')}
    successTitle={t('geometryExport.kmz.successTitle')}
    errorTitle={t('geometryExport.kmz.errorTitle')}
    filenamePreview={filename}
    exportDisabled={!available || !!problem}
    onExport={handleExport}
    closeOnSuccess
    onOpenStateChange={setOpen}
    footerLeading={({ isExporting }) => isExporting && <Button variant="ghost" size="sm" onClick={() => abort.current?.abort()}>
      <Square className="h-4 w-4 mr-2" />{t('geometryExport.renderStill.stop')}
    </Button>}
  >{({ isExporting }) => <>
    {!available && <p className="text-sm text-muted-foreground">{t('geometryExport.renderStill.unavailable')}</p>}
    <div className="space-y-2">
      <Label htmlFor="render-still-size">{t('geometryExport.renderStill.sizeLabel')}</Label>
      <Select value={preset} onValueChange={(value) => setPreset(value as PhotorealExportPreset)} disabled={isExporting}>
        <SelectTrigger id="render-still-size"><SelectValue /></SelectTrigger>
        <SelectContent>{PRESETS.map((p) => <SelectItem key={p} value={p}>
          {t(`geometryExport.renderStill.size.${p}`, { width: String(viewport.width), height: String(viewport.height) })}
        </SelectItem>)}</SelectContent>
      </Select>
    </div>
    {preset === 'custom' && <div className="grid grid-cols-2 gap-2">
      {(['width', 'height'] as const).map((side) => <div key={side} className="space-y-1">
        <Label htmlFor={`render-still-${side}`}>{t(`geometryExport.renderStill.${side}`)}</Label>
        <Input id={`render-still-${side}`} type="number" inputMode="numeric" min={PHOTOREAL_EXPORT_MIN_DIMENSION} step={1}
          value={Number.isNaN(custom[side]) ? '' : custom[side]} disabled={isExporting}
          onChange={(event) => setCustom((c) => ({ ...c, [side]: event.target.valueAsNumber }))} />
      </div>)}
    </div>}
    {problem && <p role="alert" className="text-sm text-destructive">{describe(problem, limits)}</p>}
    <Checkbox checked={alpha} disabled={sky || isExporting} onCheckedChange={setAlpha}
      label={t('geometryExport.renderStill.alpha')} description={sky ? t('geometryExport.renderStill.alphaSky') : undefined} />
    <p className="text-sm text-muted-foreground">
      {t('geometryExport.renderStill.samples', { samples: PHOTOREAL_QUALITY_PRESETS[settings.quality].samples, count: PHOTOREAL_QUALITY_PRESETS[settings.quality].samples })}
    </p>
    {/* Mounted before the first status, so screen readers announce it. */}
    <p className="sr-only" aria-live="polite">{isExporting ? stage : ''}</p>
    {isExporting && status && <div className="space-y-1">
      <p className="text-sm">{status}</p>
      <Progress value={percent} />
    </div>}
  </>}</ExportDialogShell>;
}
