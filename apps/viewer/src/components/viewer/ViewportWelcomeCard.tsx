/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keep opening a local file first. On a fresh start, put the building sample
 * beside it. After a successful load, keep samples in the secondary section.
 *
 * Extracted from `ViewportContainer.tsx` (#5119): that file sits on the
 * module-size allowlist at a frozen budget.
 */

import { isFeatureEnabled } from '@/lib/features';
import { isPanelAvailable } from '@/lib/panels/availability';
import { isSurfaceCommandAvailable } from './surface-command-features';
import { openFederationSetup, surfaceCommand } from './surface-command-registry';
import { useEffect, useId, useRef, useState } from 'react';
import { Upload, Cloud, PackagePlus, Building2, FolderOpen, GitMerge, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useTranslation } from '@/i18n';
import { toast } from '@/components/ui/toast';
import { loadDemoProjectViaLazy } from '@/lib/tours/tour-meta';
import { useViewerStore } from '@/store';
import type { WebGPUStatus } from '@/hooks/useWebGPU';
import { useHasLoadedModel } from '@/lib/model-load-history';
import { getCachedFile, type RecentFileEntry } from '@/lib/recent-files';
import { openParamSample } from './welcome/param-sample';
import { WelcomeFormats } from './welcome/WelcomeFormats';
import { WelcomeRecentFiles } from './welcome/WelcomeRecentFiles';
import { WebGpuDisabledCaption } from './WebGpuTroubleshooting';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { EVENT_SHOW_SHORTCUTS } from '@/lib/tours/events';
import { trackUiEvent } from '@/lib/analytics';
import { onFieldTelemetry } from '@/lib/perf/fieldTelemetryLoader';
import { markLoadIntent } from '@/lib/load-intent';
import { OpenModelsKept } from '@/lib/load-request';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';
const ACTION = `inline-flex h-10 items-center gap-2 rounded-md px-4 text-sm font-semibold whitespace-nowrap transition-colors ${FOCUS} disabled:cursor-not-allowed disabled:opacity-45`;
const PRIMARY = `${ACTION} bg-primary text-primary-foreground hover:bg-primary/90`;
// One primary action (solid ink); the others are text links (IFClite
// `ifl-btn--text`), so the row never wraps into a stack of boxes.
const SECONDARY = `inline-flex h-10 items-center gap-2 px-2 text-sm font-medium whitespace-nowrap text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground ${FOCUS} disabled:cursor-not-allowed disabled:opacity-45`;
const MUTED = 'text-muted-foreground';
const SAMPLE = `group flex min-w-0 items-baseline gap-2 rounded-md py-1.5 text-left whitespace-normal ${FOCUS} disabled:cursor-not-allowed disabled:opacity-45`;
const SAMPLE_TITLE = 'flex items-center gap-1.5 text-sm font-semibold text-foreground group-enabled:group-hover:underline';

export interface ViewportWelcomeCardProps {
  webgpu: Pick<WebGPUStatus, 'supported' | 'checking'>;
  /** Open the file picker (File System Access API or the hidden input). */
  onOpenClick: () => void;
  /** Create an empty IFC and drop the user into the Model workspace's wall tool. */
  onStartBlank: () => void;
  recentFiles: RecentFileEntry[];
  /** Opens a cached recent file or the sample; rejects with `OpenModelsKept` when it did not. */
  loadFile: (file: File) => Promise<void>;
}

/** No way to pick a model on this page (`lib/features`): the page that embeds the viewer opens one. */
export function hostOpensModel(): boolean {
  return !isFeatureEnabled('files.local') && !isFeatureEnabled('files.samples') && !isPanelAvailable('sources')
    && !isFeatureEnabled('files.federation-setup')
    && !isSurfaceCommandAvailable(surfaceCommand('file:new-blank', 'palette'));
}

export function ViewportWelcomeCard({ webgpu, onOpenClick, onStartBlank, recentFiles, loadFile }: ViewportWelcomeCardProps) {
  const { t } = useTranslation();
  const actionsDisabled = !webgpu.supported || webgpu.checking;
  const [loadingSample, setLoadingSample] = useState<'building' | 'parametric' | null>(null);
  const demoLoading = loadingSample === 'building';
  const paramLoading = loadingSample === 'parametric';
  const paramHintId = useId();
  const paramFetch = useRef<AbortController | null>(null);
  useEffect(() => {
    // One impression per mount. A pending sample download belongs to this card.
    trackUiEvent('onboarding_surface', { surface: 'welcome_card', action: 'shown' });
    return () => paramFetch.current?.abort();
  }, []);
  // `viewer_boot` (#6961): navigation -> this drop target accepting a model.
  useEffect(() => {
    if (actionsDisabled) return;
    const at = performance.now();
    onFieldTelemetry((field) => field.noteDropTargetInteractive(at));
  }, [actionsDisabled]);

  // The sample the tours use ships with the viewer (#5840) and goes through
  // the same `loadFile` as every other open.
  const loadDemo = async () => {
    markLoadIntent(); // the sample is fetched before the load starts
    // Which way in a first visit takes; the panel empty state reports the same pair.
    trackUiEvent('onboarding_surface', { surface: 'welcome_card', action: 'load_sample' });
    setLoadingSample('building');
    try {
      await loadDemoProjectViaLazy(loadFile);
    } catch (err) {
      if (err instanceof OpenModelsKept) return;
      console.error('[welcome] demo project failed to load', err);
      toast.error(t('viewportLighting.container.emptyState.loadDemo.failed'));
    } finally {
      setLoadingSample(null);
    }
  };

  const loadParametric = async () => {
    markLoadIntent();
    const controller = new AbortController();
    paramFetch.current = controller;
    setLoadingSample('parametric');
    try {
      if (await openParamSample(loadFile, controller)) {
        toast.info(t('viewportLighting.container.emptyState.paramSample.guide'), undefined, 8000);
      }
    } catch (err) {
      if (err instanceof OpenModelsKept) return;
      console.error('[welcome] parametric sample failed to load', err);
      toast.error(t('viewportLighting.container.emptyState.loadDemo.failed'));
    } finally {
      paramFetch.current = null;
      setLoadingSample(null);
    }
  };

  const loadLayersDemo = () => {
    markLoadIntent(); // the demo stack chunk loads before its models do
    void import('@/lib/layers/demo-stack')
      .then((m) => m.loadDemoLayerStack())
      .catch((err: unknown) => {
        if (err instanceof OpenModelsKept) return;
        console.error('[welcome] layers demo stack failed to load', err);
        toast.error(t('viewportLighting.container.emptyState.loadDemo.failed'));
      });
  };

  const openRecent = async (file: RecentFileEntry) => {
    markLoadIntent(); // read from the recent-file cache before the load starts
    const cached = await getCachedFile(file);
    if (cached) {
      await loadFile(cached).catch((error: unknown) => { if (!(error instanceof OpenModelsKept)) throw error; });
      return;
    }
    onOpenClick();
  };

  // What a host switched off (`lib/features`) is left out, not disabled.
  const local = isFeatureEnabled('files.local');
  const samples = isFeatureEnabled('files.samples');
  const sources = isPanelAvailable('sources');
  const setup = isSurfaceCommandAvailable(surfaceCommand('file:open-federation-setup', 'palette'));
  const blank = isSurfaceCommandAvailable(surfaceCommand('file:new-blank', 'palette'));
  const returning = useHasLoadedModel(recentFiles.length > 0);
  const hasRecent = local && recentFiles.length > 0;
  const hostOpens = hostOpensModel();
  const layersDemo = samples && isPanelAvailable('layers');
  const sampleButton = samples && (
    <Button
      variant={returning ? 'ghost' : 'outline'}
      type="button"
      onClick={() => { void loadDemo(); }}
      disabled={actionsDisabled || loadingSample !== null}
      aria-busy={demoLoading}
      className={`${returning ? `${SAMPLE} h-auto justify-start px-0 font-normal hover:bg-transparent disabled:pointer-events-auto` : `${ACTION} border-border hover:bg-muted disabled:pointer-events-auto`}${demoLoading ? ' [&_svg]:size-3.5' : ''}`}
    >
      <span className={SAMPLE_TITLE}>
        {demoLoading ? <Spinner size="sm" /> : <Building2 className="h-4 w-4" aria-hidden="true" />}
        <span>{returning
          ? t('viewportLighting.container.emptyState.loadDemo.button')
          : t('viewportLighting.container.emptyState.loadDemo.explore')}</span>
      </span>
      {returning && <span className={`text-xs ${MUTED}`}>{t('viewportLighting.container.emptyState.noModel.demoHint')}</span>}
    </Button>
  );

  return (
    <div {...tourAnchor(TOUR_ANCHORS.emptyStateCard)} className="flex w-full max-w-125 flex-col">
      {/* The start screen's heading is the viewer's one page title: the
          brand's wide lettering, in capitals. */}
      <h2 className="text-3xl uppercase text-foreground [overflow-wrap:anywhere] hyphens-auto font-wide md:text-4xl" style={{ lineHeight: 1.05 }}>
        {hostOpens ? t('viewportLighting.container.emptyState.hostOpens.heading') : t('viewportLighting.container.emptyState.heading')}
      </h2>
      {((returning ? hasRecent : samples) || hostOpens) && <p className={`mt-4 text-base leading-relaxed ${MUTED}`}>
        {hostOpens
          ? t('viewportLighting.container.emptyState.hostOpens.lead')
          : returning
            ? t('viewportLighting.container.emptyState.lead.returning')
            : t('viewportLighting.container.emptyState.lead.firstVisit')}
      </p>}

      <div className="mt-7 flex flex-wrap items-center gap-1">
        {local && <Button
          variant="default"
          type="button"
          onClick={() => {
            trackUiEvent('onboarding_surface', { surface: 'welcome_card', action: 'open_file' });
            onOpenClick();
          }}
          disabled={actionsDisabled}
          className={`${PRIMARY} mr-1 disabled:pointer-events-auto`}
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>
            {webgpu.checking
              ? t('viewportLighting.container.emptyState.openButton.checking')
              : webgpu.supported
                ? t('viewportLighting.container.emptyState.openButton.open')
                : t('viewportLighting.container.emptyState.openButton.required')}
          </span>
        </Button>}
        {!returning && sampleButton}
      </div>

      {samples && isFeatureEnabled('edit.model') && (
        <Button
          variant="outline"
          type="button"
          disabled={actionsDisabled || loadingSample !== null}
          aria-busy={paramLoading}
          aria-label={t('viewportLighting.container.emptyState.paramSample.title')}
          aria-describedby={paramHintId}
          onClick={() => { void loadParametric(); }}
          className={`group mt-3 h-auto w-full items-start justify-start gap-3 px-4 py-3 text-left whitespace-normal disabled:pointer-events-auto ${FOCUS}`}
        >
          {paramLoading ? <Spinner size="sm" /> : <SlidersHorizontal className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
          <span className="flex min-w-0 flex-col gap-1">
            <span className={SAMPLE_TITLE}>{t('viewportLighting.container.emptyState.paramSample.title')}</span>
            <span id={paramHintId} className={`text-xs leading-relaxed font-normal ${MUTED}`}>
              {t('viewportLighting.container.emptyState.paramSample.select')} {t('viewportLighting.container.emptyState.paramSample.guide')}
            </span>
          </span>
        </Button>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1 empty:hidden">
        {sources && <Button
          variant="link"
          type="button"
          onClick={() => useViewerStore.getState().openPanelInHome('sources')}
          disabled={actionsDisabled}
          className={`${SECONDARY} disabled:pointer-events-auto`}
        >
          <Cloud className="h-4 w-4" aria-hidden="true" />
          {/* Provider-neutral: this opens the Cloud Sources panel, which
              lists every registered provider. */}
          <span>{t('viewportLighting.container.emptyState.openFromCloud')}</span>
        </Button>}
        {setup && <Button variant="link"
          type="button"
          disabled={actionsDisabled}
          className={SECONDARY}
          onClick={() => {
            trackUiEvent('onboarding_surface', { surface: 'welcome_card', action: 'open_setup' });
            openFederationSetup();
          }}
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
          {t('federationSetupControls.reopenTitle')}
        </Button>}
        {blank && <Button variant="link" type="button" onClick={onStartBlank} disabled={actionsDisabled} className={`${SECONDARY} disabled:pointer-events-auto`}>
          <PackagePlus className="h-4 w-4" aria-hidden="true" />
          <span>{t('viewportLighting.container.emptyState.startBlank')}</span>
        </Button>}
      </div>

      {!webgpu.checking && (local || !webgpu.supported) && <p className={`mt-3 text-xs leading-relaxed ${MUTED}`}>
        {webgpu.supported ? t('viewportLighting.container.emptyState.dragDropHint') : <WebGpuDisabledCaption />}
      </p>}
      {webgpu.supported && local && <WelcomeFormats />}

      {local && <WelcomeRecentFiles files={recentFiles} disabled={actionsDisabled} onOpen={(file) => { void openRecent(file); }} />}

      {samples && (returning || layersDemo) && <section className={returning ? 'mt-8' : 'mt-4 hidden md:block'}>
        {returning && <h3 className={`mb-1 text-xs font-medium ${MUTED}`}>{t('viewportLighting.container.emptyState.noModel.heading')}</h3>}
        <div className="flex flex-col">
          {returning && sampleButton}
          {/* The Layers demo stack (#1717). Desktop only: multi-file .ifcx
              layering is not a phone workflow. */}
          {layersDemo && <Button variant="ghost" type="button" onClick={loadLayersDemo} disabled={actionsDisabled} className={`${SAMPLE} hidden h-auto justify-start px-0 font-normal hover:bg-transparent disabled:pointer-events-auto md:flex [&_svg]:size-3.5`}>
            <span className={SAMPLE_TITLE}>
              <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('viewportLighting.container.emptyState.layersDemo')}</span>
            </span>
            <span className={`text-xs ${MUTED}`}>{t('viewportLighting.container.emptyState.noModel.layersHint')}</span>
          </Button>}
        </div>
      </section>}

      {/* Privacy footnote (#5119). The SAME catalogue key as `PrivacyBanner`
          in KeyboardShortcutsDialog.tsx — one key, two call sites, pinned by
          ViewportWelcomeCard.privacy.test.tsx. Clicking deep-links to the
          About tab, where the WASM / F12-verification detail lives. It is a
          claim about local files, so it goes when a host switched those off. */}
      {local && <Button
        variant="ghost"
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent(EVENT_SHOW_SHORTCUTS, { detail: { tab: 'about' } }))}
        title={t('viewportLighting.container.emptyState.privacyDetailsHint')}
        className={`group mt-8 flex h-auto min-h-6 items-center gap-1.5 self-start p-0 text-left text-xs font-normal whitespace-normal transition-colors hover:bg-transparent hover:text-foreground ${MUTED} ${FOCUS} [&_svg]:size-3.5`}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t('keyboardShortcuts.privacy.banner')}</span>
      </Button>}
    </div>
  );
}
