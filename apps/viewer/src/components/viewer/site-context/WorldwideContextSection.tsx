/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worldwide site-context loader shown for georeferenced models outside Switzerland (W11 / P3).
 * Uses declarative `WORLDWIDE_CONTEXT_CATALOG` planning and loads every selected layer
 * through the canonical `addModel(file)` (`useIfcLoader.loadFile`) pipeline.
 */

import { Fragment, useCallback, useMemo, useSyncExternalStore } from 'react';
import { Mountain, Scissors } from 'lucide-react';
import { FOOTPRINT_PREVIEW_ADAPTER_ID, streetscapeCredits } from '@ifc-lite/site-context';
import { DatumNotice, isRefusedDatumCode, useDatumNoticeCode } from '../properties/DatumNotice';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useViewerStore } from '@/store';
import { crsLabel, useEpsgIndex } from '@/hooks/useEpsgIndex';
import { SITE_CONTEXT_RADII, siteContextCategoryFor, type SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { CONTEXT_VISUAL_STYLES, type ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import {
  getWorldwideContextPlanSnapshot,
  getWorldwideContextPlanStatus,
  isBlocks,
  isOfficialFirst,
  retryWorldwideContextPlan,
  subscribeWorldwideContextPlan,
  worldwideContextPlanKey,
} from '@/lib/site-context/worldwide-context-plan';
import { PLAN_SOURCE_EPSG } from '@/lib/site-context/streetscape-plan';
import { datumGridCredits } from '@/lib/geo/datum-grid-credits';
import { loadWorldwideContext } from '@/lib/site-context/worldwide-context-load';
import {
  FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
  OVERTURE_BUILDINGS_EMPTY,
  OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
} from '@/lib/site-context/site-context-snapshot';
import { shownIssue } from '@/lib/site-context/shown-issue';
import { isKeptLayer, worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { modelFrameCrs } from '@/lib/site-context/site-context-anchor';
import { IssueList } from './IssueList';
import { UnloadSurroundings } from './UnloadSurroundings';
import { LabeledChoice } from './LabeledChoice';
import { PadCutFailure, usePadCut } from './PadCutFailure';
import { RegionalCoverageSummary } from './RegionalCoverageSummary';
import { RestoreContextBuildings } from './ContextBuildingVisibility';
import { StreetscapeCredit, StreetscapeError, StreetscapeSources } from './StreetscapeCredit';
import { StreetscapePlanView } from './StreetscapePlanView';
import { useHeightLabel } from './useHeightLabel';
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
/** What a reader must know before trusting a layer, said beside it and not only in the list of issues. */
const NOTICES = [
  ['ahn-ground-interpolated', 'siteContext.worldwide.groundInterpolated'],
  ['ahn-ground-missing', 'siteContext.worldwide.groundMissing'],
  ['bev-ground-missing', 'siteContext.worldwide.groundMissing'],
  ['vienna-blocks', 'siteContext.worldwide.blocksOnly'],
] as const;
/** How many heights were measured and how many estimated, and how finely the ground was read: the source's own sentence. */
const HEIGHT_NOTICES = { 'england-terrain-2m': 'text-muted-foreground', 'building-heights-measured': 'text-muted-foreground', 'building-heights-surface-gaps': 'text-warn', 'building-heights-not-measured': 'text-warn' } as const;
const isHeightNotice = (code: string): code is keyof typeof HEIGHT_NOTICES => code in HEIGHT_NOTICES;
const KINDS = ['terrain', 'buildings'] as const;
const SOURCE_KEY = {
  terrain: { measured: 'siteContext.source.terrainMeasured', approximate: 'siteContext.source.terrainWorldwide', official: 'siteContext.source.terrainOfficial' },
  buildings: { measured: 'siteContext.source.buildingsMeasured', approximate: 'siteContext.source.buildingsWorldwide', official: 'siteContext.source.buildingsOfficial' },
} as const;
const sourceKey = (kind: typeof KINDS[number], approximate: boolean | undefined, attribution: Parameters<typeof isBlocks>[0]) =>
  isBlocks(attribution) ? 'siteContext.source.buildingsBlocks' : SOURCE_KEY[kind][approximate ? 'approximate' : 'measured'];
/** Until a layer is loaded its plan names the worldwide source, which may still have to stand in. */
const loadedSourceKey = (kind: typeof KINDS[number], approximate: boolean | undefined, attribution: Parameters<typeof isBlocks>[0]) =>
  approximate && isOfficialFirst(kind, attribution) ? SOURCE_KEY[kind].official : sourceKey(kind, approximate, attribution);

export function WorldwideContextSection({ modelId, addModel, removeModel, onConfirmVerticalDatum }: {
  modelId: string;
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>;
  removeModel: (modelId: string) => void;
  /** Declares a matching height reference on the model; heights are not converted. */
  onConfirmVerticalDatum?: (verticalCrs: string) => void;
}) {
  const { t } = useTranslation();
  const heightLabel = useHeightLabel();
  const epsg = useEpsgIndex();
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
  const key = useViewerStore(() => worldwideContextPlanKey(modelId, radius));
  const modelCrs = useViewerStore(s => modelFrameCrs(s, modelId).name);
  const modelCrsWkt = useViewerStore(s => modelFrameCrs(s, modelId).wkt);
  const modelProjectedCrs = useMemo(() => (modelCrs || modelCrsWkt ? { name: modelCrs ?? '', ...(modelCrsWkt ? { wellKnownText: modelCrsWkt } : {}) } : undefined), [modelCrs, modelCrsWkt]);
  const modelDatumRefused = isRefusedDatumCode(useDatumNoticeCode(modelProjectedCrs));
  const { cutting, cutBuildingPad, cutFailure } = usePadCut(modelId, key, running);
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
    return (plan && isKeptLayer(source, modelId, worldwideAnchorDeclaration(modelId), plan.area)) || (source?.approximate && choice?.approximatePreview) ? undefined : choice;
  };
  const planSources = plan ? [...plan.streetscape.queries, { provider: 'osm' as const, ...plan.streetscapeFallback }] : [];
  /** Placing the site, and what is loaded around it, relies on the grids of all these systems. */
  const grids = plan ? datumGridCredits([
    plan.crs, ...choices.flatMap(layer => [layer.dataset.frame.crs, layer.fallback?.dataset.frame.crs]),
    ...plan.streetscape.queries.map(({ provider }) => `EPSG:${PLAN_SOURCE_EPSG[provider]}`),
  ]) : [];
  const busy = running || cutting;
  const terrain = categories.terrain?.modelId;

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
          {!modelDatumRefused && (
            <p role="alert" className="text-xs text-error">{t('siteContext.worldwide.locationFailed')}</p>
          )}
          {modelProjectedCrs && <DatumNotice crs={modelProjectedCrs} className="" />}
          {!modelDatumRefused && retry}
        </div>
      )}
      {!plan && <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={busy} />}
      {plan && (
        <>
          <p className="text-xs text-muted-foreground">
            {plan.lat.toFixed(4)}°, {plan.lon.toFixed(4)}° · {plan.crs}{plan.verticalCrs && ` / ${crsLabel(epsg, heightLabel(plan.verticalCrs))}`}
          </p>
          <DatumNotice crs={{ name: plan.crs }} className="" />
          {!plan.verticalCrs && <p className="text-xs text-warn">{t('siteContext.worldwide.heightRequired')}</p>}
          {onConfirmVerticalDatum && !!plan.heightReferences?.length && (
            <div className="space-y-1" data-testid="worldwide-confirm-height">
              <div className="flex flex-wrap gap-1">
                {plan.heightReferences.map(crs => (
                  <Button key={crs} type="button" size="sm" variant="outline" className="h-auto min-h-6 whitespace-normal px-2 py-0.5 text-left text-2xs" disabled={busy} onClick={() => onConfirmVerticalDatum(crs)}>
                    {t('siteContext.worldwide.confirmHeight', { crs: crsLabel(epsg, heightLabel(crs)) })}
                  </Button>
                ))}
              </div>
              <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.confirmHeightHint')}</p>
            </div>
          )}
          <LabeledChoice
            label={t('siteContext.section.radius')}
            value={String(radius)}
            disabled={busy}
            options={SITE_CONTEXT_RADII.map(r => ({ value: String(r), label: t('siteContext.section.radiusValue', { radius: r }) }))}
            onValueChange={value => choose({ radius: Number(value) as SiteContextRadius })}
          />
          <fieldset className="min-w-0 space-y-3" disabled={busy}>
            <legend className="text-xs text-muted-foreground">{t('siteContext.section.categories')}</legend>
            {KINDS.map(kind => {
              const choice = choices.find(layer => layer.kind === kind);
              const record = categories[kind];
              const result = siteContextCategoryFor(record, modelId);
              const loaded = record?.modelId ? models.get(record.modelId) : undefined;
              const source = loadedFrom(kind);
              const unavailable = plan.unavailable.includes(kind);
              const planned = plannedFrom(kind);
              const within = source && !source.approximate && !planned ? undefined : plan.detailedWithin[kind];
              const standIn = source?.approximate ? undefined : planned?.fallback;
              // The category forgets its credits when a load starts, while its layer is still in the scene.
              const shown = inScene(kind)?.attribution ?? [];
              // A loaded credit can carry its date after the text the plan already names.
              const next = [...planned?.dataset.attribution ?? [], ...standIn?.dataset.attribution ?? []]
                .filter(credit => !shown.some(other => other.datasetId === credit.datasetId && other.text.startsWith(credit.text)));
              const credits = new Map([...shown, ...next]
                .map(credit => [`${credit.datasetId}:${credit.text}`, credit]));
              const unconfirmed = planned && planned.dataset.coverage.confidence !== 'verified' && ` · ${t('siteContext.worldwide.coverageUnconfirmed')}`;
              // The footprints are the planned source, or stand in for a detailed one that failed.
              const footprints = [choice, choice?.fallback].find(layer => layer?.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID);
              const unplacedIssue = kind === 'buildings' && footprints && result?.status !== 'error'
                ? result?.issues.find(issue => issue.code === FOOTPRINT_SOURCE_HEIGHTS_EMPTY)
                : undefined;
              const emptyAreaIssue = kind === 'buildings' && footprints && result?.status !== 'error'
                ? result?.issues.find(issue => issue.code === OVERTURE_BUILDINGS_EMPTY || issue.code === OVERTURE_BUILDINGS_UNDERGROUND_ONLY)
                : undefined;
              const loadFootprintsAs = (mode: FootprintMassingMode) => {
                if (!footprints) return;
                choose({ massing: mode });
                void loadWorldwideContext(modelId, plan, radius, [footprints], mode, addModel, removeModel, false);
              };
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
                      {t(source ? loadedSourceKey(kind, source.approximate, inScene(kind)?.attribution) : sourceKey(kind, choice?.approximatePreview, choice?.dataset.attribution))}{!source && unconfirmed}
                    </p>
                  ) : !unavailable && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.noCompatibleSource')}</p>}
                  {source && planned && (
                    <p className="text-2xs text-muted-foreground break-words">
                      {t('siteContext.worldwide.next', { source: t(sourceKey(kind, planned.approximatePreview, planned.dataset.attribution)) })}{unconfirmed}
                    </p>
                  )}
                  {within && (
                    <p className="text-2xs text-foreground break-words" data-testid={`worldwide-detailed-within-${kind}`}>
                      {t('siteContext.worldwide.detailedWithin', { source: t(SOURCE_KEY[kind].measured), radius: within })}
                    </p>
                  )}
                  {unavailable && (
                    <div className="space-y-1">
                      <p className="text-2xs text-warn">{t('siteContext.worldwide.sourceUnavailable')}</p>
                      {retry}
                    </div>
                  )}
                  {source?.standsIn && <p className="text-2xs text-warn">{t(source.standsIn === 'whole-area' ? 'siteContext.worldwide.standsInWholeArea' : 'siteContext.worldwide.standsIn')}</p>}
                  {NOTICES.map(([code, key]) => inScene(kind)?.issues.some(issue => issue.code === code)
                    && <p key={code} className="text-2xs text-warn">{t(key)}</p>)}
                  {inScene(kind)?.issues.some(issue => issue.code === 'bev-heights-converted') && plan.verticalCrs
                    && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.heightsConverted', { crs: crsLabel(epsg, heightLabel(plan.verticalCrs)) })}</p>}
                  {inScene(kind)?.issues.map(issue => isHeightNotice(issue.code)
                    && <p key={issue.code} className={`text-2xs ${HEIGHT_NOTICES[issue.code]} break-words`} data-testid={issue.code}>{shownIssue(issue, t)}</p>)}
                  {inScene(kind)?.issues.some(issue => issue.code === 'vienna-heights-converted')
                    && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.heightsRaised')}</p>}
                  {result && !(result.status === 'idle' && (unplacedIssue || emptyAreaIssue)) && (
                    <output className="block text-2xs text-muted-foreground">{t(`siteContext.status.${result.status}`)}</output>
                  )}
                  {result?.status === 'error' && <p role="alert" className="text-2xs text-error">{t('siteContext.worldwide.loadFailed')}</p>}
                  {emptyAreaIssue && (
                    <div
                      data-testid="worldwide-footprints-empty-area-notice"
                      className="rounded border border-border p-1.5 text-2xs text-muted-foreground break-words"
                    >
                      <output className="block text-foreground">
                        {emptyAreaIssue.code === OVERTURE_BUILDINGS_EMPTY
                          ? t('siteContext.worldwide.noBuildingsInArea')
                          : typeof emptyAreaIssue.count === 'number' && emptyAreaIssue.count > 0
                            ? t('siteContext.worldwide.undergroundBuildingsOnly', { count: emptyAreaIssue.count })
                            : emptyAreaIssue.message}
                      </output>
                    </div>
                  )}
                  {unplacedIssue && (
                    <div
                      data-testid="worldwide-footprints-unplaced-notice"
                      className="rounded border border-border p-1.5 space-y-1 text-2xs text-muted-foreground break-words"
                    >
                      <output className="block text-foreground">{shownIssue(unplacedIssue, t)}</output>
                      <p>{t(loaded ? 'siteContext.worldwide.sourceHeightsKeptPreviousHint' : 'siteContext.worldwide.sourceHeightsEmptyHint')}</p>
                      <div className="flex flex-wrap gap-1">
                        <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-2xs" data-testid="worldwide-try-estimated-3d" disabled={busy} onClick={() => loadFootprintsAs('estimated')}>
                          {t('siteContext.worldwide.tryEstimated3d')}
                        </Button>
                        <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-2xs" data-testid="worldwide-try-flat-2d" disabled={busy} onClick={() => loadFootprintsAs('planar')}>
                          {t('siteContext.worldwide.tryFlat2d')}
                        </Button>
                      </div>
                    </div>
                  )}
                  <IssueList summary={t('siteContext.card.issues')} messages={result?.issues.filter(issue => issue !== unplacedIssue && issue !== emptyAreaIssue).map(issue => shownIssue(issue, t)) ?? []} />
                  {credits.size > 0 && (
                    <details className="text-2xs text-muted-foreground break-words">
                      <summary>{t('siteContext.card.attribution')}</summary>
                      {[...credits].map(([id, credit]) => (
                        <p key={id}>
                          {credit.text} · {credit.licence}{' '}
                          <a href={credit.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{t('siteContext.card.terms')}</a>
                        </p>
                      ))}
                      {standIn && (
                        <p>{t('siteContext.worldwide.fallback', { source: t(sourceKey(kind, standIn.approximatePreview, standIn.dataset.attribution)) })}</p>
                      )}
                    </details>
                  )}
                  {loaded && (
                    <>
                      <Checkbox
                        containerClassName="ml-6 text-xs"
                        label={t('siteContext.worldwide.showLayer', { layer: t(`siteContext.category.${kind}`) })}
                        checked={loaded.visible}
                        onCheckedChange={checked => useViewerStore.getState().setModelVisibility(loaded.id, checked)}
                      />
                      {kind === 'buildings' && (
                        <>
                          <RestoreContextBuildings modelId={loaded.id} />
                          <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.hideContextBuildingHint')}</p>
                        </>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            <div className="min-w-0 space-y-1">
              <Checkbox
                containerClassName="text-xs" label={t('siteContext.plan.load')}
                checked={sitePlan} onCheckedChange={checked => choose({ sitePlan: checked })}
              />
              {sitePlan && (
                <div className="space-y-1 text-2xs text-muted-foreground break-words" data-testid="site-plan-sources">
                  {plan.streetscape.unplaced.map(provider => (
                    <p key={provider} className="text-warn">{streetscapeCredits(provider, plan.bounds)[0].text} · {t('siteContext.worldwide.sourceUnavailable')}</p>
                  ))}
                  {plan.streetscape.unplaced.length > 0 && retry}
                  <StreetscapeSources sources={planSources} open={!layers.length} />
                </div>
              )}
            </div>
          </fieldset>
          {layers.some(layer => layer.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID) && (
            <LabeledChoice
              label={t('siteContext.massing.label')}
              value={massing}
              disabled={busy}
              options={MASSING_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey) }))}
              onValueChange={value => choose({ massing: value as FootprintMassingMode })}
            />
          )}
          {(layers.length > 0 || Boolean(terrain)) && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.privacy')}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={busy || (!layers.length && !sitePlan)} onClick={() => {
              void loadWorldwideContext(modelId, plan, radius, layers, massing, addModel, removeModel, sitePlan);
            }}>
              <Mountain className="h-3 w-3" />{t('siteContext.section.load')}
            </Button>
            <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={busy} />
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
          {running && progress && <output className="block text-2xs text-muted-foreground">{t(progress.stage === 'terrain-grid' ? 'siteContext.worldwide.loadingTerrain'
              : progress.stage === 'buildings' ? 'siteContext.worldwide.loadingBuildings' : 'siteContext.worldwide.loadingPlan')}</output>}
          {planError?.modelId === modelId && <StreetscapeError message={planError.message} />}
          {cutFailure !== null && <PadCutFailure failure={cutFailure} />}
          {streetPlan?.modelId === modelId && streetPlan.radius === radius
            && streetPlan.declaration === worldwideAnchorDeclaration(modelId) && <StreetscapePlanView plan={streetPlan} />}
          {KINDS.some(kind => loadedFrom(kind)?.approximate || (kinds.includes(kind) && plannedFrom(kind)?.approximatePreview)) && <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.caveat')}</p>}
          {grids.length > 0 && (
            <p className="text-2xs text-muted-foreground break-words">
              {grids.map((credit, index) => <Fragment key={credit.text}>{index > 0 && ' · '}<StreetscapeCredit credit={credit} /></Fragment>)}
            </p>
          )}
          <LabeledChoice
            label={t('siteContext.style.label')}
            value={visualStyle}
            disabled={busy}
            options={CONTEXT_VISUAL_STYLES.map(style => ({ value: style, label: t(STYLE_LABEL_KEY[style]) }))}
            onValueChange={value => applySiteContextVisualStyle(value as ContextVisualStyle)}
          />
          <RegionalCoverageSummary defaultOpen={false} />
        </>
      )}
    </div>
  );
}
