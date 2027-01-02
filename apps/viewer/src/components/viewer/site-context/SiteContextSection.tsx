/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Site context" section: the layers that can be loaded around a georeferenced
 * model. Swiss sites get the swisstopo controls, all others the worldwide ones.
 * A model that cannot host context yet is told why, and sees which regions have
 * data. Nothing is fetched before the user chooses to load.
 */

import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Mountain } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { isFeatureEnabled } from '@/lib/features';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { useIfc } from '@/hooks/useIfc';
import { crsLabel, useEpsgIndex } from '@/hooks/useEpsgIndex';
import { crsNetworkStarts, subscribeCrsNetworkStarts } from '@/lib/geo/crs-network';
import { GEOREF_FOCUS_CLASS, useGeorefSectionFocus } from '@/lib/site-context/georef-section-focus';
import {
  captureSiteContextAnchorInputs,
  modelFrameCrs,
  resolveSiteContextAnchor,
  siteContextAnchorInputsCurrent,
  siteContextPlacementKey,
  type SiteContextAnchor,
} from '@/lib/site-context/site-context-anchor';
import { openGeorefSection } from '@/lib/site-context/site-context-command';
import { DatumNotice, isRefusedDatumCode, useDatumNoticeCode } from '../properties/DatumNotice';
import { UnknownPosition } from './UnknownPosition';
import { RegionalCoverageSummary } from './RegionalCoverageSummary';
import { UnloadSurroundings } from './UnloadSurroundings';
import type { SwissContextLoader } from './SwissLayersPanel';

const SwissLayersPanel = lazyChunk(() => import('./SwissLayersPanel').then((m) => ({ default: m.SwissLayersPanel })));
const WorldwideContextSection = lazyChunk(() => import('./WorldwideContextSection').then((m) => ({ default: m.WorldwideContextSection })));
const TerrainRoadsNote = lazyChunk(() => import('./TerrainRoadsNote').then((m) => ({ default: m.TerrainRoadsNote })));

const importContextLoader: SwissContextLoader = () => import('@/lib/site-context/site-context-fetch');

/**
 * Resolve the anchor whenever the model or its georeference changes. A result
 * is returned only while the inputs that produced it are still the current
 * ones: after a switch of model or a georeference edit the surface has no
 * anchor (and so no Load) until the new one resolves, never the old centre
 * paired with the new model (#10481 review). A position that could not be worked
 * out is tried again whenever the projection engine starts over.
 */
export function useSiteContextAnchor(modelId: string): SiteContextAnchor | null {
  // Subscribe to potential changes, but restart only for effective inputs.
  // An unrelated edit may also create the model's first mutation view.
  useViewerStore((s) => s.models);
  useViewerStore((s) => s.georefMutations);
  const placementKey = useViewerStore((s) => siteContextPlacementKey(s, modelId));
  const view = useViewerStore((s) => s.getMutationView(modelId));
  const subscribe = useCallback((notify: () => void) => view?.subscribeOverlayChanges(notify) ?? (() => {}), [view]);
  useSyncExternalStore(subscribe, () => view?.getMutationRevision() ?? 0);
  useViewerStore((s) => s.anchorModelIdOverride);
  const inputs = captureSiteContextAnchorInputs(modelId);
  const starts = useSyncExternalStore(subscribeCrsNetworkStarts, crsNetworkStarts);
  const [result, setResult] = useState<{ inputs: typeof inputs; starts: number; anchor: SiteContextAnchor | null } | null>(null);
  useEffect(() => {
    let live = true;
    const captured = captureSiteContextAnchorInputs(modelId);
    void resolveSiteContextAnchor(modelId).then(
      (anchor) => { if (live) setResult({ inputs: captured, starts, anchor: !anchor.ok && anchor.reason === 'stale' ? null : anchor }); },
      (error: unknown) => { console.warn('[site-context] anchor resolution failed:', error); if (live) setResult({ inputs: captured, starts, anchor: null }); },
    );
    return () => { live = false; };
  }, [modelId, placementKey, inputs.placement, inputs.hasModel, inputs.geometry, inputs.data,
    inputs.shapeView, inputs.shapeRevision, inputs.egid, starts]);
  if (!result || result.inputs.modelId !== modelId || !siteContextAnchorInputsCurrent(result.inputs)) return null;
  const retrying = result.starts !== starts && result.anchor?.ok === false && result.anchor.reason === 'position-unknown';
  return retrying ? { ok: false, reason: 'loading' } : result.anchor;
}

export function SiteContextSection({ modelId, editable = false, onConfirmVerticalDatum, loadContext = importContextLoader }: {
  modelId: string;
  /** The model's georeferencing can be added or changed: refusals then say how. */
  editable?: boolean;
  /** Declares a matching height reference on the model; heights are not converted. */
  onConfirmVerticalDatum?: (verticalCrs: string) => void;
  loadContext?: SwissContextLoader;
}) {
  const { t } = useTranslation();
  const epsg = useEpsgIndex();
  const anchor = useSiteContextAnchor(modelId);
  const sectionRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const isContextModel = useViewerStore((s) => s.siteContextModels.has(modelId));
  const running = useViewerStore((s) => s.siteContextAbort !== null);
  const crsName = useViewerStore((s) => modelFrameCrs(s, modelId).name);
  const crsWkt = useViewerStore((s) => modelFrameCrs(s, modelId).wkt);
  const projectedCRS = useMemo(
    () => (crsName || crsWkt ? { name: crsName ?? '', ...(crsWkt ? { wellKnownText: crsWkt } : {}) } : undefined),
    [crsName, crsWkt],
  );
  const datumNoticeCode = useDatumNoticeCode(projectedCRS);
  const { addModel, removeModel } = useIfc();

  useGeorefSectionFocus(modelId, 'siteContext', sectionRef, anchor !== null && !isContextModel);

  // A site-context model is the context, not a site to fetch around.
  if (isContextModel || !anchor) return null;
  if (!isFeatureEnabled('privacy.third-party')) return null;

  return (
    <section
      ref={sectionRef}
      aria-labelledby={titleId}
      data-testid="site-context-section"
      className={`border-t border-border px-3 py-2 space-y-2 ${GEOREF_FOCUS_CLASS}`}
    >
      <div className="flex items-center gap-2">
        <Mountain className="h-3 w-3 text-muted-foreground shrink-0" />
        <h3 id={titleId} className="text-xs font-semibold text-foreground">
          {t('siteContext.section.title')}
        </h3>
      </div>
      {anchor.ok ? (
        <Suspense fallback={null}>
          <SwissLayersPanel modelId={modelId} anchor={anchor} addModel={addModel} removeModel={removeModel} loadContext={loadContext} />
          <TerrainRoadsNote modelId={modelId} />
        </Suspense>
      ) : anchor.reason === 'outside-switzerland' ? (
        <Suspense fallback={null}>
          <WorldwideContextSection modelId={modelId} addModel={addModel} removeModel={removeModel} onConfirmVerticalDatum={onConfirmVerticalDatum} />
          <TerrainRoadsNote modelId={modelId} />
        </Suspense>
      ) : anchor.reason === 'loading' || anchor.reason === 'streaming' ? (
        <p className="text-xs text-muted-foreground" data-testid="site-context-waiting" data-reason={anchor.reason}>
          {t(anchor.reason === 'loading' ? 'siteContext.worldwide.planning' : 'unboundedStreaming.readOnlyReason')}
        </p>
      ) : isRefusedDatumCode(datumNoticeCode) && (anchor.reason === 'position-unknown' || anchor.reason === 'unknown-crs') ? (
        <>
          <div className="space-y-1" data-testid="site-context-refusal" data-reason="position-unknown">
            {projectedCRS && <DatumNotice crs={projectedCRS} className="" />}
          </div>
          <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={running} />
        </>
      ) : anchor.reason === 'position-unknown' ? (
        <>
          <UnknownPosition modelId={modelId} crs={anchor.detail ?? ''} />
          <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={running} />
        </>
      ) : (
        <>
          <div className="space-y-1" data-testid="site-context-refusal" data-reason={anchor.reason}>
            <p className="text-xs text-warn">
              {anchor.reason === 'shapes-unreadable'
                ? (anchor.detail ?? '')
                : anchor.reason === 'height-datum'
                ? t('siteContext.refusal.heightDatum', { datum: crsLabel(epsg, anchor.detail ?? '') })
                : anchor.reason === 'height-unknown' ? t('siteContext.refusal.heightUnknown')
                : anchor.reason === 'unknown-crs'
                  ? t('siteContext.refusal.unknownCrs', { crs: anchor.detail ?? '' })
                  : t('siteContext.refusal.notGeoreferenced')}
            </p>
            {editable && anchor.reason === 'not-georeferenced' && (
              <>
                <p className="text-xs text-muted-foreground">{t('siteContext.refusal.addHint')}</p>
                <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs"
                  onClick={() => openGeorefSection(modelId, 'addGeoref')}>
                  {t('siteContext.worldwide.openLocation')}
                </Button>
              </>
            )}
            {editable && anchor.reason === 'height-unknown' && onConfirmVerticalDatum && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-2xs"
                onClick={() => onConfirmVerticalDatum('EPSG:5728')}
              >
                {t('siteContext.refusal.declareLn02')}
              </Button>
            )}
            {editable && (anchor.reason === 'unknown-crs' || anchor.reason === 'height-unknown' || anchor.reason === 'height-datum') && (
              <p className="text-xs text-muted-foreground">{t('siteContext.refusal.crsHint')}</p>
            )}
            <UnloadSurroundings modelId={modelId} removeModel={removeModel} disabled={running} />
          </div>
          <RegionalCoverageSummary defaultOpen />
        </>
      )}
    </section>
  );
}
