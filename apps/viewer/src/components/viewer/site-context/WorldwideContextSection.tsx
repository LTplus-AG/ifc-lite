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
import { loadWorldwideContext } from '@/lib/site-context/worldwide-context-load';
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
const MAX_ISSUES = 10;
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
  const [radius, setRadius] = useState<SiteContextRadius>(100);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(KINDS));
  const [massing, setMassing] = useState<FootprintMassingMode>('estimated');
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
          {!plan.verticalCrs && <p className="text-xs text-warn">{t('siteContext.worldwide.heightRequired')}</p>}
          {choices.some(layer => layer.approximatePreview) && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.caveat')}</p>}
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
              const issues = [...new Set(result?.issues.map(issue => issue.message))];
              const loaded = result?.modelId ? models.get(result.modelId) : undefined;
              const unavailable = plan.unavailable.includes(kind);
              const credits = result?.attribution.length ? result.attribution : choice?.dataset.attribution;
              return (
                <div key={kind} className="min-w-0 space-y-1">
                  <Checkbox
                    containerClassName="text-xs"
                    label={t(`siteContext.category.${kind}`)}
                    checked={Boolean(choice) && selected.has(kind)} disabled={!choice}
                    onCheckedChange={checked => {
                      const next = new Set(selected);
                      if (checked) next.add(kind); else next.delete(kind);
                      setSelected(next);
                    }}
                  />
                  {choice ? (
                    <p className="text-2xs text-muted-foreground break-words">
                      {t(SOURCE_KEY[kind][choice.approximatePreview ? 'approximate' : 'measured'])}
                      {choice.dataset.coverage.confidence !== 'verified' && ` · ${t('siteContext.worldwide.coverageUnconfirmed')}`}
                    </p>
                  ) : !unavailable && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.noCompatibleSource')}</p>}
                  {unavailable && (
                    <div className="space-y-1">
                      <p className="text-2xs text-warn">{t('siteContext.worldwide.sourceUnavailable')}</p>
                      {retry}
                    </div>
                  )}
                  {result && <output className="block text-2xs text-muted-foreground">{t(`siteContext.status.${result.status}`)}</output>}
                  {result?.status === 'error' && <p role="alert" className="text-2xs text-error">{t('siteContext.worldwide.loadFailed')}</p>}
                  {issues.length > 0 && (
                    <details className="text-2xs text-muted-foreground break-words">
                      <summary>{t('siteContext.card.issues')} ({issues.length})</summary>
                      {issues.slice(0, MAX_ISSUES).map(message => <p key={message}>{message}</p>)}
                      {issues.length > MAX_ISSUES && <p>{t('siteContext.card.issuesMore', { count: issues.length - MAX_ISSUES })}</p>}
                    </details>
                  )}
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
              onValueChange={value => setMassing(value as FootprintMassingMode)}
            />
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy || !layers.length} onClick={() => {
              void loadWorldwideContext(modelId, plan, radius, layers, massing, addModel, removeModel);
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
          {error && <p role="alert" className="text-xs text-error">{error}</p>}
        </>
      )}
    </div>
  );
}
