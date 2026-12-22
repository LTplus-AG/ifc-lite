/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Site context" in the Georeference panel: shown for a model whose
 * georeference resolves inside Switzerland. The user picks a radius, the
 * categories and whether to drape aerial imagery, and clicks "Load site
 * context"; nothing is fetched before that click. Each category then loads
 * as its own federated model, toggled from the hierarchy like any model.
 */

import { useEffect, useRef, useState } from 'react';
import { Mountain, X } from 'lucide-react';
import type { SiteContextLayerKind } from '@ifc-lite/site-context';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import { useIfc } from '@/hooks/useIfc';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { formatFileSize } from '@/lib/recent-files';
import { SITE_CONTEXT_CATEGORIES, SITE_CONTEXT_RADII, type SiteContextCategoryStatus, type SiteContextRadius } from '@/store/slices/siteContextSlice';
import { GEOREF_FOCUS_CLASS, useGeorefSectionFocus } from '@/lib/site-context/georef-section-focus';
import { runForCurrentSiteContextAnchor, resolveSiteContextAnchor, captureSiteContextAnchorInputs, siteContextAnchorInputsCurrent, type SiteContextAnchor } from '@/lib/site-context/site-context-anchor';
import { CONTEXT_VISUAL_STYLES, type ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import { WorldwideContextSection } from './WorldwideContextSection';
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

const STATUS_KEY = {
  idle: 'siteContext.status.idle',
  fetching: 'siteContext.status.fetching',
  partial: 'siteContext.status.partial',
  done: 'siteContext.status.done',
  error: 'siteContext.status.error',
} as const satisfies Record<SiteContextCategoryStatus, string>;

/**
 * Resolve the anchor whenever the model or its georeference changes. A result
 * is returned only while the inputs that produced it are still the current
 * ones: after a switch of model or a georeference edit the section has no
 * anchor (and so no Load) until the new one resolves, never the old centre
 * paired with the new model (#10481 review).
 */
export function useSiteContextAnchor(modelId: string): SiteContextAnchor | null {
  const models = useViewerStore((s) => s.models);
  const mutations = useViewerStore((s) => s.georefMutations);
  const override = useViewerStore((s) => s.anchorModelIdOverride);
  const inputs = captureSiteContextAnchorInputs(modelId);
  const [result, setResult] = useState<{ inputs: typeof inputs; anchor: SiteContextAnchor | null } | null>(null);
  useEffect(() => {
    let live = true;
    const captured = captureSiteContextAnchorInputs(modelId);
    void resolveSiteContextAnchor(modelId).then(
      (anchor) => { if (live) setResult({ inputs: captured, anchor: !anchor.ok && anchor.reason === 'stale' ? null : anchor }); },
      (error: unknown) => { console.warn('[site-context] anchor resolution failed:', error); if (live) setResult({ inputs: captured, anchor: null }); },
    );
    return () => { live = false; };
  }, [modelId, models, mutations, override, inputs.placement]);
  return result && result.inputs.modelId === modelId && siteContextAnchorInputsCurrent(result.inputs) ? result.anchor : null;
}

const importContextLoader = () => import('@/lib/site-context/site-context-fetch');

export function SiteContextSection({ modelId, editable = false, loadContext = importContextLoader }: {
  modelId: string;
  /** The Georeference panel above can add or change this model's georeferencing: refusals then point at it. */
  editable?: boolean;
  loadContext?: () => Promise<Pick<Awaited<ReturnType<typeof importContextLoader>>, 'loadSiteContext'>>;
}) {
  const { t, locale } = useTranslation();
  const anchor = useSiteContextAnchor(modelId);
  const sectionRef = useRef<HTMLElement>(null);
  const isContextModel = useViewerStore((s) => s.siteContextModels.has(modelId));
  const categories = useViewerStore((s) => s.siteContextCategories);
  const progress = useViewerStore((s) => s.siteContextProgress);
  const running = useViewerStore((s) => s.siteContextAbort !== null);
  const stats = useViewerStore((s) => s.siteContextStats);
  const error = useViewerStore((s) => s.siteContextError);
  const visualStyle = useViewerStore((s) => s.siteContextVisualStyle);
  // One site context per scene: when it was loaded around another model, say so here.
  const otherAnchorName = useViewerStore((s) => {
    const other = Object.values(s.siteContextCategories).find((c) => c?.anchorModelId && c.anchorModelId !== modelId && s.models.has(c.anchorModelId) && c.modelId);
    return other ? s.models.get(other.anchorModelId!)?.name : null;
  });
  const { addModel, removeModel } = useIfc();
  // The last request's choices survive the panel closing and reopening (it remounts).
  const last = useViewerStore.getState().siteContextLastChoice;
  const [radius, setRadius] = useState<SiteContextRadius>(last?.radius ?? 200);
  const [selected, setSelected] = useState<ReadonlySet<SiteContextLayerKind>>(new Set(last?.categories ?? ['terrain', 'parcel', 'buildings']));
  const [loadError, setLoadError] = useState<{ modelId: string; message: string } | null>(null);
  const [imagery, setImagery] = useState(last?.imagery ?? true);

  useGeorefSectionFocus(modelId, 'siteContext', sectionRef, anchor !== null && !isContextModel);

  // A site-context model is the context, not a site to fetch around. Every
  // other refusal, outside Switzerland included, says why and what fixes it:
  // a section that silently vanished read as "adding georeferencing did
  // nothing" (#10603).
  if (isContextModel || !anchor) return null;
  // Both fetch from geo.admin.ch: a host that switched third-party services off gets neither (as for the 3D world).
  if (!isFeatureEnabled('privacy.third-party')) return null;

  const start = () => {
    if (!anchor.ok) return;
    const captured = anchor;
    setLoadError(null);
    void runForCurrentSiteContextAnchor(modelId, captured, Promise.resolve().then(loadContext).then(({ loadSiteContext }) => (fresh) => loadSiteContext({
      anchorModelId: modelId, centre: fresh.centre, radius, ...(fresh.subject ? { subject: fresh.subject } : {}), categories: SITE_CONTEXT_CATEGORIES.filter((kind) => selected.has(kind)),
      imagery: imagery && selected.has('terrain'), addModel, removeModel,
    }))).catch((failure: unknown) => {
      console.warn('[site-context] load failed:', failure);
      setLoadError({ modelId, message: failure instanceof Error ? failure.message : String(failure) });
    });
  };
  const toggle = (kind: SiteContextLayerKind, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(kind); else next.delete(kind);
    setSelected(next);
  };

  return (
    <section ref={sectionRef} aria-labelledby={`site-context-${modelId}`} data-testid="site-context-section" className={`border-t border-border px-3 py-2 space-y-2 ${GEOREF_FOCUS_CLASS}`}>
      <div className="flex items-center gap-2">
        <Mountain className="h-3 w-3 text-muted-foreground shrink-0" />
        <h3 id={`site-context-${modelId}`} className="text-xs font-semibold text-foreground">{t('siteContext.section.title')}</h3>
      </div>
      {!anchor.ok ? (
        <div className="space-y-1" data-testid="site-context-refusal" data-reason={anchor.reason}>
          <p className={`text-xs ${anchor.reason === 'outside-switzerland' ? 'text-muted-foreground' : 'text-warn'}`}>
            {anchor.reason === 'height-datum'
              ? t('siteContext.refusal.heightDatum', { datum: anchor.detail ?? '' })
              : anchor.reason === 'height-unknown' ? t('siteContext.refusal.heightUnknown')
              : anchor.reason === 'unknown-crs'
                ? t('siteContext.refusal.unknownCrs', { crs: anchor.detail ?? '' })
                : anchor.reason === 'outside-switzerland' ? t('siteContext.refusal.outsideSwitzerland')
                : t('siteContext.refusal.notGeoreferenced')}
          </p>
          {editable && anchor.reason === 'not-georeferenced' && <p className="text-xs text-muted-foreground">{t('siteContext.refusal.addHint')}</p>}
          {editable && anchor.reason === 'outside-switzerland' && <p className="text-xs text-muted-foreground">{t('siteContext.refusal.outsideHint')}</p>}
          {editable && (anchor.reason === 'unknown-crs' || anchor.reason === 'height-unknown' || anchor.reason === 'height-datum') && <p className="text-xs text-muted-foreground">{t('siteContext.refusal.crsHint')}</p>}
          {anchor.reason === 'outside-switzerland' && (
            <WorldwideContextSection modelId={modelId} addModel={(file) => addModel(file).then(() => undefined)} />
          )}
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t('siteContext.section.intro')}</p>
          <WorldContextToggle />
          <SegmentedControl
            label={t('siteContext.section.radius')} size="sm" value={String(radius)} disabled={running}
            options={SITE_CONTEXT_RADII.map((value) => ({ value: String(value), label: t('siteContext.section.radiusValue', { radius: value }) }))}
            onValueChange={(value) => setRadius(Number(value) as SiteContextRadius)}
          />
          <SegmentedControl
            label={t('siteContext.style.label')} size="sm" value={visualStyle} disabled={running}
            options={CONTEXT_VISUAL_STYLES.map((s) => ({ value: s, label: t(STYLE_LABEL_KEY[s]) }))}
            onValueChange={(value) => applySiteContextVisualStyle(value as ContextVisualStyle)}
          />
          <fieldset className="space-y-1" disabled={running}>
            <legend className="text-xs text-muted-foreground">{t('siteContext.section.categories')}</legend>
            {SITE_CONTEXT_CATEGORIES.map((kind) => (
              <div key={kind} className="flex items-center gap-2">
                <Checkbox checked={selected.has(kind)} onCheckedChange={(on) => toggle(kind, on)} label={t(CATEGORY_KEY[kind])} />
                {categories[kind] && (
                  <span className="ml-auto text-xs text-muted-foreground" data-status={categories[kind]!.status}>{t(STATUS_KEY[categories[kind]!.status])}</span>
                )}
              </div>
            ))}
            <Checkbox checked={imagery && selected.has('terrain')} disabled={!selected.has('terrain')} onCheckedChange={setImagery} label={t('siteContext.section.imagery')} />
          </fieldset>
          {otherAnchorName && <p className="text-xs text-muted-foreground" data-testid="site-context-other-anchor">{t('siteContext.section.otherAnchor', { model: otherAnchorName })}</p>}
          {anchor.crsAssumedFromName && <p className="text-xs text-muted-foreground">{t('siteContext.section.crsAssumed', { crs: anchor.crsAssumedFromName })}</p>}
          {anchor.heightAssumed && <p className="text-xs text-warn">{t('siteContext.section.heightAssumed')}</p>}
          {anchor.mapUnitAssumed && <p className="text-xs text-warn">{t('siteContext.section.mapUnitAssumed')}</p>}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" className="h-7 px-2 text-xs" disabled={running || selected.size === 0} onClick={start}>
              <Mountain className="h-3 w-3" />{t('siteContext.section.load')}
            </Button>
            {running && (
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => useViewerStore.getState().abortSiteContextRequest()}>
                <X className="h-3 w-3" />{t('siteContext.section.cancel')}
              </Button>
            )}
          </div>
          {progress && <output className="block text-xs text-muted-foreground">{progress.message}</output>}
          {(loadError?.modelId === modelId || error) && <p role="alert" className="text-xs text-error">{loadError?.modelId === modelId ? loadError.message : error}</p>}
          {stats && (
            <p className="text-xs text-muted-foreground">
              {t('siteContext.section.stats', {
                requests: formatLocaleNumber(locale, stats.requests), size: formatFileSize(stats.bytes),
                seconds: formatLocaleNumber(locale, stats.elapsedMs / 1000, { maximumFractionDigits: 1 }),
                cacheHits: formatLocaleNumber(locale, stats.cacheHits),
              })}
            </p>
          )}
          <p className="text-2xs text-muted-foreground">{t('siteContext.section.privacy')}</p>
        </>
      )}
    </section>
  );
}
