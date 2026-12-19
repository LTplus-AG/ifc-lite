/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worldwide site-context loader shown for georeferenced models outside Switzerland (W11 / P3).
 * Uses declarative `WORLDWIDE_CONTEXT_CATALOG` planning and loads every selected layer
 * through the canonical `addModel(file)` (`useIfcLoader.loadFile`) pipeline.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { Mountain, Scissors } from 'lucide-react';
import { FOOTPRINT_PREVIEW_ADAPTER_ID } from '@ifc-lite/site-context';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { Button } from '@/components/ui/button';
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
  subscribeWorldwideContextPlan,
  worldwideContextPlanKey,
} from '@/lib/site-context/worldwide-context-plan';
import { loadWorldwideContext } from '@/lib/site-context/worldwide-context-load';
import { worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { StreetscapePlanView } from './StreetscapePlanView';
import { WorldContextToggle } from './WorldContextToggle';
import { CityCoverage } from '../properties/CityCoverage';
import { RestoreContextBuildings } from './ContextBuildingVisibility';

const STYLE_LABEL_KEY = {
  'architectural-clay': 'siteContext.style.clay',
  'satellite-natural': 'siteContext.style.natural',
  'topographic-elevation': 'siteContext.style.topo',
  'shadow-study': 'siteContext.style.shadow',
} as const;
const MASSING_OPTIONS = [
  { value: 'source-heights', labelKey: 'siteContext.massing.sourceHeights' },
  { value: 'estimated', labelKey: 'siteContext.massing.estimated' },
] as const;
const KINDS = ['terrain', 'buildings'] as const;

export function WorldwideContextSection({ modelId, addModel, removeModel, onConfirmVerticalDatum }: {
  modelId: string;
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>;
  removeModel: (modelId: string) => void;
  onConfirmVerticalDatum?: (value: string) => void;
}) {
  const { t, locale } = useTranslation();
  const models = useViewerStore(s => s.models);
  const categories = useViewerStore(s => s.siteContextCategories);
  const visualStyle = useViewerStore(s => s.siteContextVisualStyle);
  const running = useViewerStore(s => s.siteContextAbort !== null);
  const progress = useViewerStore(s => s.siteContextProgress);
  const planError = useViewerStore(s => s.siteContextError);
  const streetPlan = useViewerStore(s => s.siteStreetscapePlan);
  const [includePlan, setIncludePlan] = useState(true);
  const [radius, setRadius] = useState<SiteContextRadius>(100);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(KINDS));
  const [massing, setMassing] = useState<FootprintMassingMode>('source-heights');
  const [cutting, setCutting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useViewerStore(() => worldwideContextPlanKey(modelId, radius));
  const plan = useSyncExternalStore(
    useCallback(listener => subscribeWorldwideContextPlan(modelId, radius, listener, key), [modelId, radius, key]),
    useCallback(() => getWorldwideContextPlanSnapshot(modelId, radius, key), [modelId, radius, key]),
  );
  const choices = plan?.layers ?? [];
  const layers = choices.filter(layer => selected.has(layer.kind));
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

  return (
    <div className="space-y-2" data-testid="worldwide-context-section">
      <WorldContextToggle />
      <details className="space-y-2">
        <summary className="cursor-pointer text-xs font-medium">{t('siteContext.cityCoverage.title')}</summary>
        <CityCoverage />
      </details>
      {plan && (
        <>
          <p className="text-xs text-muted-foreground">
            {plan.lat.toFixed(4)}°, {plan.lon.toFixed(4)}° · {plan.crs}{plan.verticalCrs && ` / ${plan.verticalCrs}`}
          </p>
          {!plan.verticalCrs && <p className="text-xs text-warn">{t('siteContext.worldwide.heightRequired')}</p>}
          {onConfirmVerticalDatum && plan.heightReferences.length > 0 && (
            <details className="space-y-1">
              <summary className="cursor-pointer text-xs font-medium">{t('siteContext.worldwide.confirmHeightTitle')}</summary>
              <p className="text-xs text-muted-foreground">{t('siteContext.worldwide.confirmHeightDescription')}</p>
              <div className="flex flex-wrap gap-1">
                {plan.heightReferences.map(crs => (
                  <Button key={crs} type="button" variant="outline" size="sm" disabled={busy} onClick={() => onConfirmVerticalDatum(crs)}>
                    {t('siteContext.worldwide.confirmHeight', { crs })}
                  </Button>
                ))}
              </div>
            </details>
          )}
          <SegmentedControl
            label={t('siteContext.section.radius')}
            size="sm"
            value={String(radius)}
            disabled={busy}
            options={SITE_CONTEXT_RADII.map(r => ({ value: String(r), label: t('siteContext.section.radiusValue', { radius: r }) }))}
            onValueChange={value => setRadius(Number(value) as SiteContextRadius)}
          />
          <fieldset className="min-w-0 space-y-2" disabled={busy}>
            <legend className="text-xs text-muted-foreground">{t('siteContext.section.categories')}</legend>
            {KINDS.map(kind => {
              const choice = choices.find(layer => layer.kind === kind);
              const result = categories[kind];
              const loaded = result?.modelId ? models.get(result.modelId) : undefined;
              const credits = result?.attribution.length ? result.attribution : choice?.dataset.attribution;
              return (
                <div key={kind} className="min-w-0 space-y-1">
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox" checked={Boolean(choice) && selected.has(kind)} disabled={!choice}
                      onChange={event => {
                        const next = new Set(selected);
                        if (event.currentTarget.checked) next.add(kind); else next.delete(kind);
                        setSelected(next);
                      }}
                    />
                    {t(`siteContext.category.${kind}`)}
                  </label>
                  {choice ? (
                    <p className="text-2xs text-muted-foreground break-words">
                      {choice.dataset.quality.geometry}
                      {choice.dataset.coverage.confidence !== 'verified' && ` · ${t('siteContext.worldwide.coverageUnconfirmed')}`}
                    </p>
                  ) : <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.noCompatibleSource')}</p>}
                  {result && <output className="block text-2xs text-muted-foreground">{t(`siteContext.status.${result.status}`)}</output>}
                  {result?.status === 'error' && result.issues[0] && <p role="alert" className="text-2xs text-error break-words">{result.issues[0].message}</p>}
                  {result?.status !== 'error' && result?.issues.length ? (
                    <details className="text-2xs text-muted-foreground break-words">
                      <summary>{t('siteContext.card.issues')} ({result.issues.length})</summary>
                      {[...new Set(result.issues.map(issue => issue.count === undefined ? issue.message : `${issue.message} (${formatLocaleNumber(locale, issue.count)})`))]
                        .slice(0, 10).map(message => <p key={message}>{message}</p>)}
                    </details>
                  ) : null}
                  {credits?.length ? (
                    <details className="text-2xs text-muted-foreground break-words">
                      <summary>{t('siteContext.card.attribution')}</summary>
                      {credits.map(credit => (
                        <p key={`${credit.datasetId}:${credit.text}`}>
                          {credit.text} · {credit.licence}{' '}
                          <a href={credit.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{t('siteContext.card.terms')}</a>
                        </p>
                      ))}
                    </details>
                  ) : null}
                  {loaded && (
                    <label className="flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={loaded.visible} onChange={event => useViewerStore.getState().setModelVisibility(loaded.id, event.currentTarget.checked)} />
                      {t('siteContext.worldwide.showLayer', { layer: t(`siteContext.category.${kind}`) })}
                    </label>
                  )}
                  {loaded && kind === 'buildings' && result?.anchorModelId === modelId && (
                    <>
                      <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.hideContextBuildingHint')}</p>
                      <RestoreContextBuildings modelId={loaded.id} />
                    </>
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
              onValueChange={value => setMassing(value as FootprintMassingMode)}
            />
          )}
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" disabled={busy} checked={includePlan} onChange={event => setIncludePlan(event.currentTarget.checked)} />
            {t('siteContext.plan.load')}
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy || (!layers.length && !includePlan)} onClick={() => {
              void loadWorldwideContext(modelId, plan, radius, layers, massing, addModel, removeModel, includePlan);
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
          {planError && <p role="alert" className="text-xs text-error">{planError}</p>}
          {error && <p role="alert" className="text-xs text-error">{error}</p>}
        </>
      )}
    </div>
  );
}
