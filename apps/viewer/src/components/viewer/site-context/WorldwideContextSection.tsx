/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worldwide site-context loader shown for georeferenced models outside Switzerland (W11 / P3).
 * Uses declarative `WORLDWIDE_CONTEXT_CATALOG` planning and loads every selected layer
 * through the canonical `addModel(file)` (`useIfcLoader.loadFile`) pipeline.
 */

import { Fragment, useCallback, useState, useSyncExternalStore } from 'react';
import { Mountain, Scissors } from 'lucide-react';
import { FOOTPRINT_PREVIEW_ADAPTER_ID, streetscapeCredits } from '@ifc-lite/site-context';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useViewerStore } from '@/store';
import { SITE_CONTEXT_RADII, type SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { CONTEXT_VISUAL_STYLES, type ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import { cutAnchorFootprintFromTerrain } from '@/lib/site-context/cut-terrain-footprint';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import {
  getWorldwideContextPlanSnapshot,
  getWorldwideContextPlanStatus,
  retryWorldwideContextPlan,
  subscribeWorldwideContextPlan,
  worldwideContextPlanKey,
} from '@/lib/site-context/worldwide-context-plan';
import { PLAN_SOURCE_EPSG } from '@/lib/site-context/streetscape-plan';
import { datumGridCredits } from '@/lib/geo/datum-grid-credits';
import { loadWorldwideContext } from '@/lib/site-context/worldwide-context-load';
import { isKeptLayer, worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { IssueList } from './IssueList';
import { StreetscapeCredit, StreetscapeReach } from './StreetscapeCredit';
import { StreetscapePlanView } from './StreetscapePlanView';
import { WorldContextToggle } from './WorldContextToggle';

const STYLE_LABEL_KEY = {
  'architectural-clay': 'siteContext.style.clay',
  'satellite-natural': 'siteContext.style.natural',
  'topographic-elevation': 'siteContext.style.topo',
  'shadow-study': 'siteContext.style.shadow',
} as const;
const MASSING_OPTIONS = [
  { value: 'source-heights', labelKey: 'siteContext.massing.sourceHeights' },
  { value: 'estimated', labelKey: 'siteContext.massing.estimated' },
  { value: 'planar', labelKey: 'siteContext.massing.planar' },
] as const;
const KINDS = ['terrain', 'buildings'] as const;
const SOURCE_KEY = {
  terrain: { measured: 'siteContext.source.terrainMeasured', approximate: 'siteContext.source.terrainWorldwide' },
  buildings: { measured: 'siteContext.source.buildingsMeasured', approximate: 'siteContext.source.buildingsWorldwide' },
} as const;

export function WorldwideContextSection({ modelId, addModel, removeModel }: {
  modelId: string;
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>;
  removeModel: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const models = useViewerStore(s => s.models);
  const categories = useViewerStore(s => s.siteContextCategories);
  const visualStyle = useViewerStore(s => s.siteContextVisualStyle);
  const running = useViewerStore(s => s.siteContextAbort !== null);
  const progress = useViewerStore(s => s.siteContextProgress);
  const contextModels = useViewerStore(s => s.siteContextModels);
  const planError = useViewerStore(s => s.siteStreetscapeError);
  const streetPlan = useViewerStore(s => s.siteStreetscapePlan);
  const { radius, kinds, massing, sitePlan } = useViewerStore(s => s.worldwideContextChoice);
  const choose = useViewerStore(s => s.setWorldwideContextChoice);
  const [cutting, setCutting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useViewerStore(() => worldwideContextPlanKey(modelId, radius));
  const subscribe = useCallback((listener: () => void) => subscribeWorldwideContextPlan(modelId, radius, listener, key), [modelId, radius, key]);
  const planStatus = useSyncExternalStore(subscribe, useCallback(() => getWorldwideContextPlanStatus(key), [key]));
  const plan = useSyncExternalStore(
    subscribe,
    useCallback(() => getWorldwideContextPlanSnapshot(modelId, radius, key), [modelId, radius, key]),
  );
  const choices = plan?.layers ?? [];
  const layers = choices.filter(layer => kinds.includes(layer.kind));
  /** A loaded layer is described by the source it came from, which need not be the planned one. */
  const inScene = (kind: typeof KINDS[number]) => contextModels.get(categories[kind]?.modelId ?? '');
  const loadedFrom = (kind: typeof KINDS[number]) => inScene(kind)?.worldwideAnchor;
  /** What Load asks first, unless the layer in the scene already is that source or stays without it. */
  const plannedFrom = (kind: typeof KINDS[number]) => {
    const source = loadedFrom(kind);
    const choice = choices.find(layer => layer.kind === kind);
    return isKeptLayer(source, modelId, worldwideAnchorDeclaration(modelId), radius) || (source?.approximate && choice?.approximatePreview) ? undefined : choice;
  };
  const planSources = plan ? [...plan.streetscape.queries, { provider: 'osm' as const, ...plan.streetscapeFallback }] : [];
  /** Placing the site, and what is loaded around it, relies on the grids of all these systems. */
  const grids = plan ? datumGridCredits([
    plan.crs, ...choices.flatMap(layer => [layer.dataset.frame.crs, layer.fallback?.dataset.frame.crs]),
    ...plan.streetscape.queries.map(({ provider }) => `EPSG:${PLAN_SOURCE_EPSG[provider]}`),
  ]) : [];
  const busy = running || cutting;
  const terrain = categories.terrain?.modelId;

  const cutBuildingPad = async () => {
    setCutting(true);
    setError(null);
    try {
      await cutAnchorFootprintFromTerrain(modelId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setCutting(false);
    }
  };

  const retry = (
    <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-2xs" disabled={busy} onClick={() => retryWorldwideContextPlan(modelId, radius, key)}>
      {t('siteContext.worldwide.retry')}
    </Button>
  );

  return (
    <div className="space-y-2" data-testid="worldwide-context-section">
      <WorldContextToggle />
      {planStatus === 'pending' && <output className="block text-xs text-muted-foreground">{t('siteContext.worldwide.planning')}</output>}
      {planStatus === 'failed' && (
        <div className="space-y-1">
          <p role="alert" className="text-xs text-error">{t('siteContext.worldwide.locationFailed')}</p>
          {retry}
        </div>
      )}
      {plan && (
        <>
          <p className="text-xs text-muted-foreground">
            {plan.lat.toFixed(4)}°, {plan.lon.toFixed(4)}° · {plan.crs}{plan.verticalCrs && ` / ${plan.verticalCrs}`}
          </p>
          {grids.length > 0 && (
            <p className="text-2xs text-muted-foreground break-words">
              {grids.map((credit, index) => <Fragment key={credit.text}>{index > 0 && ' · '}<StreetscapeCredit credit={credit} /></Fragment>)}
            </p>
          )}
          {!plan.verticalCrs && <p className="text-xs text-warn">{t('siteContext.worldwide.heightRequired')}</p>}
          {KINDS.some(kind => loadedFrom(kind)?.approximate || plannedFrom(kind)?.approximatePreview) && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.caveat')}</p>}
          <SegmentedControl
            label={t('siteContext.section.radius')}
            size="sm"
            value={String(radius)}
            disabled={busy}
            options={SITE_CONTEXT_RADII.map(r => ({ value: String(r), label: t('siteContext.section.radiusValue', { radius: r }) }))}
            onValueChange={value => choose({ radius: Number(value) as SiteContextRadius })}
          />
          <fieldset className="min-w-0 space-y-2" disabled={busy}>
            <legend className="text-xs text-muted-foreground">{t('siteContext.section.categories')}</legend>
            {KINDS.map(kind => {
              const choice = choices.find(layer => layer.kind === kind);
              const result = categories[kind];
              const loaded = result?.modelId ? models.get(result.modelId) : undefined;
              const source = loadedFrom(kind);
              const unavailable = plan.unavailable.includes(kind);
              const planned = plannedFrom(kind);
              const standIn = source?.approximate ? undefined : planned?.fallback;
              // The category forgets its credits when a load starts, while its layer is still in the scene.
              const shown = inScene(kind)?.attribution ?? [];
              // A loaded credit can carry its date after the text the plan already names.
              const next = [...planned?.dataset.attribution ?? [], ...standIn?.dataset.attribution ?? []]
                .filter(credit => !shown.some(other => other.datasetId === credit.datasetId && other.text.startsWith(credit.text)));
              const credits = new Map([...shown, ...next]
                .map(credit => [`${credit.datasetId}:${credit.text}`, credit]));
              const unconfirmed = planned && planned.dataset.coverage.confidence !== 'verified' && ` · ${t('siteContext.worldwide.coverageUnconfirmed')}`;
              return (
                <div key={kind} className="min-w-0 space-y-1">
                  <Checkbox
                    containerClassName="text-xs"
                    label={t(`siteContext.category.${kind}`)}
                    checked={Boolean(choice) && kinds.includes(kind)} disabled={!choice}
                    onCheckedChange={checked => choose({ kinds: KINDS.filter(other => other === kind ? checked : kinds.includes(other)) })}
                  />
                  {choice || source ? (
                    <p className="text-2xs text-muted-foreground break-words">
                      {t(SOURCE_KEY[kind][source?.approximate ?? choice?.approximatePreview ? 'approximate' : 'measured'])}{!source && unconfirmed}
                    </p>
                  ) : !unavailable && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.noCompatibleSource')}</p>}
                  {source && planned && (
                    <p className="text-2xs text-muted-foreground break-words">
                      {t('siteContext.worldwide.next', { source: t(SOURCE_KEY[kind][planned.approximatePreview ? 'approximate' : 'measured']) })}{unconfirmed}
                    </p>
                  )}
                  {standIn && (
                    <p className="text-2xs text-muted-foreground break-words">
                      {t('siteContext.worldwide.fallback', { source: t(SOURCE_KEY[kind][standIn.approximatePreview ? 'approximate' : 'measured']) })}
                    </p>
                  )}
                  {unavailable && (
                    <div className="space-y-1">
                      <p className="text-2xs text-warn">{t('siteContext.worldwide.sourceUnavailable')}</p>
                      {retry}
                    </div>
                  )}
                  {source?.standsIn && <p className="text-2xs text-warn">{t('siteContext.worldwide.standsIn')}</p>}
                  {result && <output className="block text-2xs text-muted-foreground">{t(`siteContext.status.${result.status}`)}</output>}
                  {result?.status === 'error' && <p role="alert" className="text-2xs text-error">{t('siteContext.worldwide.loadFailed')}</p>}
                  <IssueList summary={t('siteContext.card.issues')} messages={result?.issues.map(issue => issue.message) ?? []} />
                  {credits.size > 0 && (
                    <details className="text-2xs text-muted-foreground break-words">
                      <summary>{t('siteContext.card.attribution')}</summary>
                      {[...credits].map(([id, credit]) => (
                        <p key={id}>
                          {credit.text} · {credit.licence}{' '}
                          <a href={credit.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{t('siteContext.card.terms')}</a>
                        </p>
                      ))}
                    </details>
                  )}
                  {loaded && (
                    <Checkbox
                      containerClassName="text-xs"
                      label={t('siteContext.worldwide.showLayer', { layer: t(`siteContext.category.${kind}`) })}
                      checked={loaded.visible}
                      onCheckedChange={checked => useViewerStore.getState().setModelVisibility(loaded.id, checked)}
                    />
                  )}
                </div>
              );
            })}
          </fieldset>
          <SegmentedControl
            label={t('siteContext.style.label')}
            size="sm"
            value={visualStyle}
            disabled={busy}
            options={CONTEXT_VISUAL_STYLES.map(style => ({ value: style, label: t(STYLE_LABEL_KEY[style]) }))}
            onValueChange={value => applySiteContextVisualStyle(value as ContextVisualStyle)}
          />
          {choices.some(layer => layer.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID) && (
            <SegmentedControl
              label={t('siteContext.massing.label')}
              size="sm"
              value={massing}
              disabled={busy}
              options={MASSING_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey) }))}
              onValueChange={value => choose({ massing: value as FootprintMassingMode })}
            />
          )}
          <Checkbox
            containerClassName="text-xs" label={t('siteContext.plan.load')}
            disabled={busy} checked={sitePlan} onCheckedChange={checked => choose({ sitePlan: checked })}
          />
          {sitePlan && (
            <div className="text-2xs text-muted-foreground break-words" data-testid="site-plan-sources">
              <p>{t('siteContext.plan.sources')}</p>
              <ul className="ml-4 list-disc">
                {planSources.flatMap(({ provider, bounds, limitedRadius }) => streetscapeCredits(provider, bounds).map(credit => (
                  <li key={credit.datasetId}>
                    <StreetscapeCredit credit={credit} />{limitedRadius !== undefined && <> <StreetscapeReach radius={limitedRadius} /></>}
                  </li>
                )))}
              </ul>
              {plan.streetscape.unplaced.length > 0 && (
                <div className="space-y-1">
                  {plan.streetscape.unplaced.map(provider => (
                    <p key={provider} className="text-warn">{streetscapeCredits(provider, plan.bounds)[0].text} · {t('siteContext.worldwide.sourceUnavailable')}</p>
                  ))}
                  {retry}
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy || (!layers.length && !sitePlan)} onClick={() => {
              void loadWorldwideContext(modelId, plan, radius, layers, massing, addModel, removeModel, sitePlan);
            }}>
              <Mountain className="h-3 w-3" />{t('siteContext.section.load')}
            </Button>
            {running && (
              <Button type="button" size="sm" variant="ghost" onClick={() => useViewerStore.getState().abortSiteContextRequest()}>
                {t('siteContext.section.cancel')}
              </Button>
            )}
            {terrain && (
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => { void cutBuildingPad(); }}>
                <Scissors className="h-3 w-3" />{t('siteContext.worldwide.cutPad')}
              </Button>
            )}
          </div>
          <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.privacy')}</p>
          {streetPlan?.modelId === modelId && streetPlan.radius === radius
            && streetPlan.declaration === worldwideAnchorDeclaration(modelId) && <StreetscapePlanView plan={streetPlan} />}
          {running && progress && <output className="block text-2xs text-muted-foreground">{t(progress.stage === 'terrain-grid' ? 'siteContext.worldwide.loadingTerrain'
              : progress.stage === 'buildings' ? 'siteContext.worldwide.loadingBuildings' : 'siteContext.worldwide.loadingPlan')}</output>}
          {planError?.modelId === modelId && (
            <div className="text-2xs">
              <p role="alert" className="text-xs text-error">{t('siteContext.plan.loadFailed')}</p>
              <details className="text-muted-foreground break-words">
                <summary>{t('siteContext.card.issues')}</summary>
                <p>{planError.message}</p>
              </details>
            </div>
          )}
          {error && <p role="alert" className="text-xs text-error">{error}</p>}
        </>
      )}
    </div>
  );
}
