/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Render panel (#12386): the switch and every setting of the path-traced
 * Render mode, docked in the right pane like Lighting (registry id `render`).
 *
 * Edits apply live. Grading (tone, exposure, contrast, saturation, vignette,
 * bloom) re-composes the finished image at once; quality, light, ground and
 * lens restart tracing, which the status line shows. Settings persist across
 * sessions (`photoreal-settings-store.ts`).
 */

import { isFeatureEnabled } from '@/lib/features';
import { isAbortError } from '@/lib/runs/abort';
import { useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Download, ImageDown, Play, RotateCcw, Square, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import { googleBlocksImages, NO_IMAGES_WITH_GOOGLE } from '@/lib/geo/google-image-export';
import { captureViewportFrame } from '@/lib/viewport-capture';
import { activeModelName, downloadDataUrl, downloadBlob, modelExportFilename } from '@/lib/export/download';
import '@/i18n/catalogues/render-panel.register';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { IconButton } from '@/components/ui/icon-button';
import { PanelHeader } from '@/components/ui/panel-header';
import { PanelHostHeaderContext } from '@/lib/panels/DeferredPanel';
import { PanelFrameContext } from '@/components/ui/panel-frame';
import { useTranslation, type TranslationKey } from '@/i18n';
import { HdriPicker, NumberField, SettingSelect, SettingSwitch, Slider } from './render-panel-controls';
import { RenderPanelIcon } from './render-panel-icon';
import { RenderStillExportDialog } from './RenderStillExportDialog';
import {
  capturePhotorealPng, photorealActive, photorealAvailable, photorealStats, subscribePhotoreal,
} from '@/lib/photoreal/photoreal-host';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { isIfcRenderEnabled } from '@/lib/ifcrender/availability';
import { RenderWorkspace, type RenderTab } from './ifcrender/RenderWorkspace';
import { useRenderAutoStart } from './useRenderAutoStart';
import { readLiveStatus, photorealRequested, requestPhotorealStart, stopPhotorealLazily } from '@/lib/photoreal/photoreal-state';
import {
  getPhotorealHdriName, getPhotorealSettings,
  resetPhotorealSettings, subscribePhotorealSettings, updatePhotorealSettings,
} from '@/lib/photoreal/photoreal-settings-store';
import {
  PHOTOREAL_LIMITS, PHOTOREAL_QUALITY_ORDER, PHOTOREAL_QUALITY_PRESETS,
  type PhotorealBackground, type PhotorealSettings, type PhotorealToneMapping,
} from '@/lib/photoreal/photoreal-settings';
import { photorealStatusKey } from '@/lib/photoreal/photoreal-status';
import { FocusPicker } from './RenderFocusPicker';
import { useViewerStore } from '@/store';

const TONE_OPTIONS: Array<{ value: PhotorealToneMapping; labelKey: TranslationKey }> = [
  { value: 'agx', labelKey: 'renderPanel.look.tone.agx' },
  { value: 'aces', labelKey: 'renderPanel.look.tone.aces' },
  { value: 'linear', labelKey: 'renderPanel.look.tone.linear' },
];

const BACKGROUND_OPTIONS: Array<{ value: PhotorealBackground; labelKey: TranslationKey }> = [
  { value: 'viewer', labelKey: 'renderPanel.scene.background.viewer' },
  { value: 'sky', labelKey: 'renderPanel.scene.background.sky' },
  { value: 'transparent', labelKey: 'renderPanel.scene.background.transparent' },
];

function useRenderState() {
  const settings = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings, getPhotorealSettings);
  const hdriName = useSyncExternalStore(subscribePhotorealSettings, getPhotorealHdriName, getPhotorealHdriName);
  const active = useSyncExternalStore(subscribePhotoreal, photorealActive, photorealActive);
  const stats = useSyncExternalStore(subscribePhotoreal, photorealStats, photorealStats);
  const available = useSyncExternalStore(subscribePhotoreal, photorealAvailable, photorealAvailable);
  // A start on its way already counts: the button reads Stop and cancels it.
  const requested = useSyncExternalStore(subscribePhotoreal, photorealRequested, photorealRequested);
  return { settings, hdriName, active, requested, stats, available };
}

export function RenderPanel({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<RenderTab>('local');
  const hosted = useContext(PanelHostHeaderContext);
  // A docked side panel's title row brings a Close while this tab has no header of its own.
  const hostHasHeader = useContext(PanelFrameContext) !== null || hosted;
  if (!isIfcRenderEnabled()) return <LocalRenderPanel onClose={onClose} />;

  return <Tabs value={tab} onValueChange={value => {
    if (value === 'local' || value === 'generate' || value === 'results') setTab(value);
  }} className="h-full">
    <RenderPanelLayout onClose={onClose} tab={tab}
      tabs={<div className="flex shrink-0 items-center border-b px-1">
        <TabsList scrollable className="min-w-0 flex-1 justify-start" aria-label={t('ribbon.view.render')}>
          <TabsTrigger className="flex-1 px-2" value="local">{t('ifcrender.local')}</TabsTrigger>
          <TabsTrigger className="flex-1 px-2" value="generate">{t('ifcrender.aiGenerate')}</TabsTrigger>
          <TabsTrigger className="flex-1 px-2" value="results">{t('ifcrender.results')}</TabsTrigger>
        </TabsList>
        {onClose && !hostHasHeader && tab !== 'local' &&
          <IconButton label={t('renderPanel.close')} onClick={onClose} data-panel-close=""><X className="size-4" /></IconButton>}
      </div>}
      content={<RenderWorkspace tab={tab} select={setTab} />} />
  </Tabs>;
}

// Local owns the renderer lifetime hold and the capture source on every tab.
function RenderPanelLayout({ onClose, tab, tabs, content }: {
  onClose?: () => void;
  tab: RenderTab;
  tabs: ReactNode;
  content: ReactNode;
}) {
  return <div className="flex h-full flex-col">
    {tabs}
    <TabsContent value="local" forceMount hidden={tab !== 'local'} className="mt-0 min-h-0 flex-1">
      <LocalRenderPanel onClose={onClose} />
    </TabsContent>
    {content}
  </div>;
}

function LocalRenderPanel({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const { settings, hdriName, active, requested, stats, available } = useRenderState();
  const set = (patch: Partial<PhotorealSettings>) => updatePhotorealSettings(patch);
  const L = PHOTOREAL_LIMITS;
  const { samples, bounces } = PHOTOREAL_QUALITY_PRESETS[settings.quality];
  const liveStatus = useSyncExternalStore(subscribePhotoreal, readLiveStatus, readLiveStatus);
  const live = !requested && liveStatus === 'ready';
  const settleAutoStart = useRenderAutoStart(available && liveStatus === 'unsupported');
  const [savingPng, setSavingPng] = useState(false);
  const showSavePng = isFeatureEnabled('export.files') && isFeatureEnabled('view.render');
  // While Google Maps is shown the button stays usable, to say why no image is saved.
  const googleShown = useViewerStore(showsGoogleMaps);
  const canSavePng = googleShown || ((live || (active && Boolean(stats?.presented))) && !savingPng);
  const handleSavePng = useCallback(async () => {
    if (googleBlocksImages()) { toast.error(t(NO_IMAGES_WITH_GOOGLE)); return; }
    setSavingPng(true);
    try {
      if (live) {
        const renderer = getGlobalRenderer();
        const image = renderer && await captureViewportFrame(renderer, {
          options: {
            hoverOutline: null, capHighlight: null, selectedItemId: undefined,
            selectedId: null, selectedIds: new Set<number>(), selectedModelIndex: undefined,
          },
          read: canvas => canvas.toDataURL('image/png'),
        });
        if (!image) throw new Error('Live capture failed');
        downloadDataUrl(image, modelExportFilename(activeModelName(useViewerStore.getState()), 'png', '_live'));
        toast.success(t('exportCommands.screenshot.saved'));
        return;
      }
      const blob = await capturePhotorealPng();
      if (!blob) {
        toast.error(t('exportCommands.screenshot.failed'));
        return;
      }
      downloadBlob(blob, modelExportFilename(activeModelName(useViewerStore.getState()), 'png', '_render'));
      toast.success(t('exportCommands.screenshot.saved'));
    } catch (error) {
      if (isAbortError(error)) return;
      console.error('[photoreal] PNG save failed', error);
      toast.error(t('exportCommands.screenshot.failed'));
    } finally {
      setSavingPng(false);
    }
  }, [live, t]);

  return (
    <div className="flex h-full flex-col">
      <PanelHeader
        icon={<RenderPanelIcon />}
        title={t('ribbon.view.render')}
        actions={[
          showSavePng && {
            id: 'render-save-png', label: t('exportCommands.screenshot.tooltip'), icon: <Download className="h-4 w-4" />,
            disabled: !canSavePng, onSelect: () => { void handleSavePng(); },
          },
        ]}
        onClose={onClose}
        closeLabel={t('renderPanel.close')}
      />

      {/* Not in the header: with this switch beside it, Close does not fit the narrowest panel. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5">
        {liveStatus === 'ready' || liveStatus === 'preparing' ? (
          <SegmentedControl size="sm" className="flex-wrap" label={t('ribbon.view.render')}
            value={requested ? 'trace' : 'live'}
            options={[
              { value: 'live', label: t('renderPanel.live') },
              { value: 'trace', label: t('renderPanel.trace'), disabled: !available },
            ]}
            onValueChange={mode => {
              settleAutoStart();
              if (mode === 'live') stopPhotorealLazily();
              else void requestPhotorealStart();
            }}
          />
        ) : <Button
          type="button"
          variant={requested ? 'outline' : 'default'}
          size="sm"
          disabled={!requested && !available}
          onClick={() => {
            settleAutoStart();
            if (photorealRequested()) stopPhotorealLazily(); else void requestPhotorealStart();
          }}
          className="h-7 gap-1.5 px-2.5 font-semibold"
        >
          {requested ? <Square className="h-3 w-3 fill-current" aria-hidden /> : <Play className="h-3 w-3 fill-current" aria-hidden />}
          {t(requested ? 'renderPanel.stop' : 'renderPanel.start')}
        </Button>}
        <output className="min-w-0 basis-full text-2xs text-muted-foreground">
          {live ? t('renderPanel.liveReady') : liveStatus === 'preparing' && !requested
            ? t('renderPanel.status.preparing') : active ? t(photorealStatusKey(stats), {
            samples: stats?.samples ?? 0,
            total: samples,
          }) : requested ? t('renderPanel.status.preparing')
            : t(available ? 'renderPanel.status.off' : 'renderPanel.status.unavailable')}
          {active && stats?.sunClamped && (
            <span className="block text-warning">{t('renderPanel.light.sunClamped')}</span>
          )}
          {active && stats?.hdriFailed && (
            <span className="block text-destructive">{t('renderPanel.light.hdriFailed')}</span>
          )}
        </output>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 flex flex-col gap-3 text-xs">
        <Section title={t('renderPanel.quality.title')}>
          <SegmentedControl size="sm" className="flex-wrap"
            label={t('renderPanel.quality.title')}
            value={settings.quality}
            options={PHOTOREAL_QUALITY_ORDER.map((q) => ({
              value: q,
              label: t(`renderPanel.quality.${q}`),
            }))}
            onValueChange={(quality) => set({ quality })}
          />
          <p className="text-muted-foreground">{live ? t('renderPanel.liveQuality') : t('renderPanel.quality.hint', { samples, bounces })}</p>
        </Section>

        <Section title={t('renderPanel.look.title')}>
          <SettingSelect
            label={t('renderPanel.look.tone.label')}
            value={settings.toneMapping}
            options={TONE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            onChange={(toneMapping) => set({ toneMapping })}
          />
          <Slider
            label={t('renderPanel.look.exposure')} value={settings.exposureEv} neutral={0}
            range={L.exposureEv} step={0.1} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`}
            resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.look.exposure') })} onChange={(exposureEv) => set({ exposureEv })}
          />
          {!live && <>
          <Slider
            label={t('renderPanel.look.contrast')} value={settings.contrast} neutral={1}
            range={L.contrast} step={0.05} format={(v) => `${v.toFixed(2)}×`}
            resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.look.contrast') })} onChange={(contrast) => set({ contrast })}
          />
          <Slider
            label={t('renderPanel.look.saturation')} value={settings.saturation} neutral={1}
            range={L.saturation} step={0.05} format={(v) => `${v.toFixed(2)}×`}
            resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.look.saturation') })} onChange={(saturation) => set({ saturation })}
          />
          <Slider
            label={t('renderPanel.look.vignette')} value={settings.vignette} neutral={0}
            range={L.vignette} step={0.05} format={(v) => `${Math.round(v * 100)} %`}
            resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.look.vignette') })} onChange={(vignette) => set({ vignette })}
          />
          <SettingSwitch label={t('renderPanel.look.bloom')} hint={t('renderPanel.look.bloomHint')} checked={settings.bloom} onChange={(bloom) => set({ bloom })} />
          </>}
        </Section>

        <Section title={t('renderPanel.light.title')}>
          <SegmentedControl size="sm" className="flex-wrap"
            label={t('renderPanel.light.environment')}
            value={settings.environment}
            options={[
              { value: 'sky', label: t('renderPanel.light.sky') },
              { value: 'hdri', label: t('renderPanel.light.hdri') },
            ]}
            onValueChange={(environment) => set({ environment })}
          />
          {settings.environment === 'hdri' && <HdriPicker name={hdriName} />}
          <Slider
            label={t('renderPanel.light.intensity')} value={settings.environmentIntensity} neutral={1}
            range={L.environmentIntensity} step={0.05} format={(v) => `${v.toFixed(2)}×`}
            resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.light.intensity') })} onChange={(environmentIntensity) => set({ environmentIntensity })}
          />
          {settings.environment === 'hdri' ? (
            <Slider
              label={t('renderPanel.light.rotation')} value={settings.environmentRotationDeg} neutral={0}
              range={L.environmentRotationDeg} step={1} format={(v) => `${Math.round(v)}°`}
              resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.light.rotation') })} onChange={(environmentRotationDeg) => set({ environmentRotationDeg })}
            />
          ) : (
            <>
              <SegmentedControl size="sm" className="flex-wrap"
                label={t('renderPanel.light.sun')}
                value={settings.sunSource}
                options={[
                  { value: 'lighting', label: t('renderPanel.light.sunLighting') },
                  { value: 'manual', label: t('renderPanel.light.sunManual') },
                ]}
                onValueChange={(sunSource) => set({ sunSource })}
              />
              {settings.sunSource === 'manual' && (
                <>
                  <Slider
                    label={t('renderPanel.light.elevation')} value={settings.sunElevationDeg} neutral={35}
                    range={L.sunElevationDeg} step={1} format={(v) => `${Math.round(v)}°`}
                    resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.light.elevation') })} onChange={(sunElevationDeg) => set({ sunElevationDeg })}
                  />
                  <Slider
                    label={t('renderPanel.light.azimuth')} value={settings.sunAzimuthDeg} neutral={225}
                    range={L.sunAzimuthDeg} step={1} format={(v) => `${Math.round(v)}°`}
                    resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.light.azimuth') })} onChange={(sunAzimuthDeg) => set({ sunAzimuthDeg })}
                  />
                </>
              )}
            </>
          )}
        </Section>

        {!live && <>
        <Section title={t('renderPanel.scene.title')}>
          <SettingSelect
            label={t('renderPanel.scene.background.label')}
            value={settings.background}
            options={BACKGROUND_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            onChange={(background) => set({ background })}
          />
          <SettingSwitch label={t('renderPanel.scene.ground')} hint={t('renderPanel.scene.groundHint')} checked={settings.ground} onChange={(ground) => set({ ground })} />
        </Section>

        <Section title={t('renderPanel.camera.title')}>
          <SettingSwitch label={t('renderPanel.camera.dof')} hint={t('renderPanel.camera.dofHint')} checked={settings.depthOfField} onChange={(depthOfField) => set({ depthOfField })} />
          {settings.depthOfField && (
            <>
              <Slider
                label={t('renderPanel.camera.fStop')} value={settings.fStop} neutral={5.6}
                range={L.fStop} step={0.1} format={(v) => `f/${v.toFixed(1)}`}
                resetTitle={t('renderPanel.resetValue', { setting: t('renderPanel.camera.fStop') })} onChange={(fStop) => set({ fStop })}
              />
              <SegmentedControl size="sm" className="flex-wrap"
                label={t('renderPanel.camera.focus')}
                value={settings.focus}
                options={[
                  { value: 'target', label: t('renderPanel.camera.focusTarget') },
                  { value: 'manual', label: t('renderPanel.camera.focusManual') },
                ]}
                onValueChange={(focus) => set({ focus })}
              />
              <FocusPicker available={available} focus={settings.focus} distance={settings.focusDistance} />
              {settings.focus === 'manual' && (
                <NumberField
                  label={t('renderPanel.camera.focusDistance')} value={settings.focusDistance}
                  range={L.focusDistance} unit="m" onChange={(focusDistance) => set({ focusDistance })}
                />
              )}
            </>
          )}
        </Section>

        </>}
        <RenderStillExportDialog surface="render_panel" trigger={
          <Button type="button" variant="outline" size="sm" className="self-start gap-1.5" disabled={!available}>
            <ImageDown className="h-3.5 w-3.5" />
            {t('exportCommands.renderStill.menuLabel')}
          </Button>
        } />
        <Button type="button" variant="ghost" size="sm" className="self-start gap-1.5 text-muted-foreground" onClick={resetPhotorealSettings}>
          <RotateCcw className="h-3.5 w-3.5" />
          {t('renderPanel.resetAll')}
        </Button>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t pt-2 first:border-t-0 first:pt-0">
      <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}
