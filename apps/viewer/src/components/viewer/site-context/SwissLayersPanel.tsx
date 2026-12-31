/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Swiss site-context layer controls (swisstopo terrain, parcel, buildings,
 * aerial imagery) and optional street plan of `SiteContextSection`.
 * The Swiss layers load through the canonical `loadSiteContext` -> `addModel` path.
 */

import { useSyncExternalStore } from 'react';
import { Mountain, X } from 'lucide-react';
import { SWISS_CONTEXT_CATALOG, type SiteContextLayerKind, type SiteContextProgress } from '@ifc-lite/site-context';
import { useTranslation, type TranslationKey } from '@/i18n';
import { crsLabel, useEpsgIndex } from '@/hooks/useEpsgIndex';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { formatFileSize } from '@/lib/recent-files';
import {
  SITE_CONTEXT_CATEGORIES,
  SITE_CONTEXT_RADII,
  siteContextCategoryFor,
  type SiteContextCategoryStatus,
  type SiteContextRadius,
} from '@/store/slices/siteContextSlice';
import {
  runForCurrentSiteContextAnchor,
  type SiteContextAnchor,
} from '@/lib/site-context/site-context-anchor';
import { CONTEXT_VISUAL_STYLES, type ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import { shownIssue } from '@/lib/site-context/shown-issue';
import { swissPlanRequest } from '@/lib/site-context/streetscape-queries';
import { currentPlanOwner } from '@/lib/site-context/worldwide-context-lifetime';
import { StreetscapeError, StreetscapeSources } from './StreetscapeCredit';
import { StreetscapePlanView } from './StreetscapePlanView';
import { IssueList } from './IssueList';
import { UnloadSurroundings } from './UnloadSurroundings';
import { LabeledChoice } from './LabeledChoice';
import { WorldContextToggle } from './WorldContextToggle';

const STYLE_LABEL_KEY: Record<ContextVisualStyle, 'siteContext.style.clay' | 'siteContext.style.natural' | 'siteContext.style.topo' | 'siteContext.style.shadow'> = {
  'architectural-clay': 'siteContext.style.clay',
  'satellite-natural': 'siteContext.style.natural',
  'topographic-elevation': 'siteContext.style.topo',
  'shadow-study': 'siteContext.style.shadow',
};

const CATEGORY_KEY = {
  terrain: 'siteContext.category.terrain',
  parcel: 'siteContext.category.parcel',
  buildings: 'siteContext.category.buildings',
  vegetation: 'siteContext.category.vegetation',
} as const satisfies Record<SiteContextLayerKind, string>;

/** The package reports its stage in English; the panel words it. */
const STAGE_KEY: Record<SiteContextProgress['stage'], TranslationKey> = {
  'terrain-grid': 'siteContext.worldwide.loadingTerrain', 'terrain-mesh': 'featureRefusal.site.stage.terrainMesh',
  parcel: 'featureRefusal.site.stage.parcel', oereb: 'featureRefusal.site.stage.oereb',
  buildings: 'siteContext.worldwide.loadingBuildings', vegetation: 'featureRefusal.site.stage.vegetation', done: 'featureRefusal.site.stage.done',
};

const STATUS_KEY = {
  idle: 'siteContext.status.idle',
  fetching: 'siteContext.status.fetching',
  partial: 'siteContext.status.partial',
  done: 'siteContext.status.done',
  error: 'siteContext.status.error',
} as const satisfies Record<SiteContextCategoryStatus, string>;

const SWISS_CRS = 'EPSG:2056';
const SWISS_HEIGHTS = 'EPSG:5728';

export type SwissContextLoader = () => Promise<Pick<typeof import('@/lib/site-context/site-context-fetch'), 'loadSiteContext'>>;

export interface SwissLayersPanelProps {
  modelId: string;
  anchor: Extract<SiteContextAnchor, { ok: true }>;
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>;
  removeModel: (modelId: string) => void;
  loadContext: SwissContextLoader;
}

function defaultSwissAttribution(kind: SiteContextLayerKind) {
  return SWISS_CONTEXT_CATALOG.datasets.find(dataset => dataset.layers.includes(kind))?.attribution;
}

/** Load stays available while an attempt still prepares, so an earlier one can fail after a later one has loaded. */
let latestAttempt = 0;
let preparingCount = 0;
const preparingListeners = new Set<() => void>();
const subscribePreparing = (listener: () => void) => {
  preparingListeners.add(listener);
  return () => { preparingListeners.delete(listener); };
};
const isPreparing = () => preparingCount > 0;
const bumpPreparing = (delta: number) => {
  preparingCount = Math.max(0, preparingCount + delta);
  for (const listener of preparingListeners) listener();
};

export function SwissLayersPanel({
  modelId,
  anchor,
  addModel,
  removeModel,
  loadContext,
}: SwissLayersPanelProps) {
  const { t, locale } = useTranslation();
  const epsg = useEpsgIndex();
  const models = useViewerStore((s) => s.models);
  const categories = useViewerStore((s) => s.siteContextCategories);
  const contextModels = useViewerStore((s) => s.siteContextModels);
  const progress = useViewerStore((s) => s.siteContextProgress);
  const running = useViewerStore((s) => s.siteContextAbort !== null);
  const ownRun = useViewerStore((s) => s.siteContextRunModelId === modelId);
  const stats = useViewerStore((s) => (ownRun ? s.siteContextStats : null));
  const error = useViewerStore((s) => (ownRun ? s.siteContextError : null));
  const visualStyle = useViewerStore((s) => s.siteContextVisualStyle);
  const otherAnchorName = useViewerStore((s) => {
    const other = Object.values(s.siteContextCategories).find(
      (c) => c?.anchorModelId && c.anchorModelId !== modelId && s.models.has(c.anchorModelId) && c.modelId,
    );
    return other ? s.models.get(other.anchorModelId!)?.name : null;
  });

  const plan = useViewerStore(s => s.siteStreetscapePlan);
  const planError = useViewerStore(s => s.siteStreetscapeError);
  const preparing = useSyncExternalStore(subscribePreparing, isPreparing, () => false);
  const { radius, categories: selected, imagery, sitePlan } = useViewerStore((s) => s.swissContextChoice);
  const choose = useViewerStore((s) => s.setSwissContextChoice);

  const request = sitePlan ? swissPlanRequest(epsg, anchor.centre, radius) : null;

  const failureOf = (kind: SiteContextLayerKind) => {
    const record = siteContextCategoryFor(categories[kind], modelId);
    return record?.status === 'error' && record.issues[0] ? shownIssue(record.issues[0], t) : undefined;
  };
  /** One outage fails several layers for one reason, which is said once. */
  const newFailureOf = (kind: SiteContextLayerKind) => {
    const failure = failureOf(kind);
    return failure !== error && SITE_CONTEXT_CATEGORIES.find((other) => failureOf(other) === failure) === kind ? failure : undefined;
  };

  const start = () => {
    const attempt = ++latestAttempt;
    bumpPreparing(1);
    useViewerStore.getState().setSiteContextError(null, modelId, null);
    void runForCurrentSiteContextAnchor(
      modelId,
      anchor,
      Promise.resolve()
        .then(loadContext)
        .then(({ loadSiteContext }) => (fresh) =>
          loadSiteContext({
            anchorModelId: modelId,
            centre: fresh.centre,
            radius,
            ...(fresh.subject ? { subject: fresh.subject } : {}),
            categories: [...selected],
            ...(request ? { sitePlan: request } : {}),
            imagery: imagery && selected.includes('terrain'),
            addModel,
            removeModel,
          }),
        ),
    ).catch((failure: unknown) => {
      console.warn('[site-context] load failed:', failure);
      if (attempt === latestAttempt) useViewerStore.getState().setSiteContextError(null, modelId, failure instanceof Error ? failure.message : String(failure));
    }).finally(() => {
      bumpPreparing(-1);
    });
  };

  return (
    <div className="space-y-2" data-testid="swiss-context-section">
      <p className="text-xs text-muted-foreground">{t('siteContext.section.intro')}</p>
      <p className="text-2xs font-mono text-muted-foreground">
        {SWISS_CRS} / {crsLabel(epsg, SWISS_HEIGHTS)}
      </p>
      <WorldContextToggle />
      <LabeledChoice
        label={t('siteContext.section.radius')}
        value={String(radius)}
        disabled={running}
        options={SITE_CONTEXT_RADII.map((value) => ({
          value: String(value),
          label: t('siteContext.section.radiusValue', { radius: value }),
        }))}
        onValueChange={(value) => choose({ radius: Number(value) as SiteContextRadius })}
      />
      <LabeledChoice
        label={t('siteContext.style.label')}
        value={visualStyle}
        disabled={running}
        options={CONTEXT_VISUAL_STYLES.map((s) => ({ value: s, label: t(STYLE_LABEL_KEY[s]) }))}
        onValueChange={(value) => applySiteContextVisualStyle(value as ContextVisualStyle)}
      />
      <fieldset className="min-w-0 space-y-3" disabled={running}>
        <legend className="text-xs text-muted-foreground">{t('siteContext.section.categories')}</legend>
        {SITE_CONTEXT_CATEGORIES.map((kind) => {
          const record = categories[kind];
          const result = siteContextCategoryFor(record, modelId);
          const loaded = record?.modelId ? models.get(record.modelId) : undefined;
          const failure = newFailureOf(kind);
          // The category forgets its credits when a load starts, while its layer is still in the scene.
          const inScene = contextModels.get(record?.modelId ?? '')?.attribution;
          const credits = inScene?.length ? inScene : defaultSwissAttribution(kind);
          return (
            <div key={kind} className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={selected.includes(kind)}
                  onCheckedChange={(on) => choose({ categories: SITE_CONTEXT_CATEGORIES.filter((other) => (other === kind ? on : selected.includes(other))) })}
                  label={t(CATEGORY_KEY[kind])}
                />
                {result && (
                  <span className="ml-auto text-xs text-muted-foreground" data-status={result.status}>
                    {t(STATUS_KEY[result.status])}
                  </span>
                )}
              </div>
              {failure && <p role="alert" className="text-2xs text-error break-words">{failure}</p>}
              {/* The first issue of a failed layer is its alert. */}
              <IssueList summary={t('siteContext.card.issues')} messages={result?.issues.map((issue) => shownIssue(issue, t)).filter((message) => message !== failureOf(kind)) ?? []} />
              {credits?.length ? (
                <details className="text-2xs text-muted-foreground break-words">
                  <summary>{t('siteContext.card.attribution')}</summary>
                  {credits.map((credit) => (
                    <p key={`${credit.datasetId}:${credit.text}`}>
                      {credit.text} · {credit.licence}{' '}
                      <a href={credit.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">
                        {t('siteContext.card.terms')}
                      </a>
                    </p>
                  ))}
                </details>
              ) : null}
              {loaded && (
                <Checkbox
                  containerClassName="ml-6 text-xs"
                  label={t('siteContext.worldwide.showLayer', { layer: t(CATEGORY_KEY[kind]) })}
                  checked={loaded.visible}
                  onCheckedChange={(checked) => useViewerStore.getState().setModelVisibility(loaded.id, checked)}
                />
              )}
            </div>
          );
        })}
        <Checkbox
          checked={imagery && selected.includes('terrain')}
          disabled={!selected.includes('terrain')}
          onCheckedChange={(on) => choose({ imagery: on })}
          label={t('siteContext.section.imagery')}
        />
        {selected.length > 0 && <p className="text-2xs text-muted-foreground">{t('siteContext.section.privacy')}</p>}
        <div className="min-w-0 space-y-1">
          <Checkbox containerClassName="text-xs" label={t('siteContext.plan.load')}
            checked={sitePlan} onCheckedChange={checked => choose({ sitePlan: checked })} />
          {sitePlan && (
            <div className="space-y-1 text-2xs text-muted-foreground break-words" data-testid="site-plan-sources">
              {request ? <StreetscapeSources open sources={[{ provider: 'osm', ...request.fallback }]} />
                : <p className="text-warn">{t(epsg ? 'siteContext.worldwide.locationFailed' : 'siteContext.worldwide.planning')}</p>}
            </div>
          )}
        </div>
      </fieldset>
      {otherAnchorName && (
        <p className="text-xs text-muted-foreground" data-testid="site-context-other-anchor">
          {t('siteContext.section.otherAnchor', { model: otherAnchorName })}
        </p>
      )}
      {anchor.crsAssumedFromName && (
        <p className="text-xs text-muted-foreground">
          {t('siteContext.section.crsAssumed', { crs: anchor.crsAssumedFromName })}
        </p>
      )}
      {anchor.heightAssumed && (
        <p className="text-xs text-warn">{t('siteContext.section.heightAssumed')}</p>
      )}
      {anchor.mapUnitAssumed && (
        <p className="text-xs text-warn">{t('siteContext.section.mapUnitAssumed')}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={running || (!selected.length && !request)}
          onClick={start}
        >
          <Mountain className="h-3 w-3" />
          {t('siteContext.section.load')}
        </Button>
        <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={running || preparing} />
        {running && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => useViewerStore.getState().abortSiteContextRequest()}
          >
            <X className="h-3 w-3" />
            {t('siteContext.section.cancel')}
          </Button>
        )}
      </div>
      {progress && <output className="block text-xs text-muted-foreground">{t(progress.stage === 'site-plan' ? 'siteContext.worldwide.loadingPlan' : STAGE_KEY[progress.stage])}</output>}
      {error && <p role="alert" className="text-xs text-error break-words">{error}</p>}
      {stats && (
        <p className="text-xs text-muted-foreground">
          {t('siteContext.section.stats', {
            requests: formatLocaleNumber(locale, stats.requests),
            size: formatFileSize(stats.bytes),
            seconds: formatLocaleNumber(locale, stats.elapsedMs / 1000, { maximumFractionDigits: 1 }),
            cacheHits: formatLocaleNumber(locale, stats.cacheHits),
          })}
        </p>
      )}
      {planError?.modelId === modelId && planError.swissArea && <StreetscapeError message={planError.message} />}
      {plan?.modelId === modelId && plan.swissArea && plan.radius === radius
        && currentPlanOwner(plan) && <StreetscapePlanView plan={plan} />}
    </div>
  );
}
