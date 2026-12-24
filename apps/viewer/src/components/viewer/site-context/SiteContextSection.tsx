/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Site context" section: the layers that can be loaded around a georeferenced
 * model. Swiss sites get the swisstopo controls, all others the worldwide ones.
 * A model that cannot host context yet is told why, and sees which regions have
 * data. Nothing is fetched before the user chooses to load.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Mountain } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { isFeatureEnabled } from '@/lib/features';
import { useViewerStore } from '@/store';
import { useIfc } from '@/hooks/useIfc';
import { crsNetworkStarts, restartCrsNetwork, subscribeCrsNetworkStarts } from '@/lib/geo/crs-network';
import { GEOREF_FOCUS_CLASS, useGeorefSectionFocus } from '@/lib/site-context/georef-section-focus';
import {
  captureSiteContextAnchorInputs,
  resolveSiteContextAnchor,
  siteContextAnchorInputsCurrent,
  type SiteContextAnchor,
} from '@/lib/site-context/site-context-anchor';
import { RegionalCoverageSummary } from './RegionalCoverageSummary';
import { SwissLayersPanel, type SwissContextLoader } from './SwissLayersPanel';
import { WorldwideContextSection } from './WorldwideContextSection';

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
  const models = useViewerStore((s) => s.models);
  const mutations = useViewerStore((s) => s.georefMutations);
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const override = useViewerStore((s) => s.anchorModelIdOverride);
  const inputs = captureSiteContextAnchorInputs(modelId);
  const starts = useSyncExternalStore(subscribeCrsNetworkStarts, crsNetworkStarts);
  const [result, setResult] = useState<{ inputs: typeof inputs; starts: number; anchor: SiteContextAnchor | null } | null>(null);
  const latestRef = useRef({ modelId, starts });
  latestRef.current = { modelId, starts };
  const inFlightRef = useRef(false);
  const rerunPendingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    const run = (targetModelId: string, targetStarts: number) => {
      const captured = captureSiteContextAnchorInputs(targetModelId);
      inFlightRef.current = true;
      void resolveSiteContextAnchor(targetModelId).then(
        (anchor) => {
          inFlightRef.current = false;
          if (!mountedRef.current) return;
          if (rerunPendingRef.current) {
            rerunPendingRef.current = false;
            run(latestRef.current.modelId, latestRef.current.starts);
            return;
          }
          setResult({ inputs: captured, starts: targetStarts, anchor: !anchor.ok && anchor.reason === 'stale' ? null : anchor });
        },
        (error: unknown) => {
          inFlightRef.current = false;
          console.warn('[site-context] anchor resolution failed:', error);
          if (!mountedRef.current) return;
          if (rerunPendingRef.current) {
            rerunPendingRef.current = false;
            run(latestRef.current.modelId, latestRef.current.starts);
            return;
          }
          setResult({ inputs: captured, starts: targetStarts, anchor: null });
        },
      );
    };
    if (inFlightRef.current) {
      rerunPendingRef.current = true;
      return;
    }
    rerunPendingRef.current = false;
    run(modelId, starts);
  }, [modelId, models, mutations, modelPlacement, override, inputs.placement, starts]);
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
  const anchor = useSiteContextAnchor(modelId);
  const sectionRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const isContextModel = useViewerStore((s) => s.siteContextModels.has(modelId));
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
        <SwissLayersPanel modelId={modelId} anchor={anchor} addModel={addModel} removeModel={removeModel} loadContext={loadContext} />
      ) : anchor.reason === 'outside-switzerland' ? (
        <WorldwideContextSection modelId={modelId} addModel={addModel} removeModel={removeModel} onConfirmVerticalDatum={onConfirmVerticalDatum} />
      ) : anchor.reason === 'loading' || anchor.reason === 'streaming' ? (
        <p className="text-xs text-muted-foreground" data-testid="site-context-waiting" data-reason={anchor.reason}>
          {t(anchor.reason === 'loading' ? 'siteContext.worldwide.planning' : 'unboundedStreaming.readOnlyReason')}
        </p>
      ) : anchor.reason === 'position-unknown' ? (
        <div className="space-y-1" data-testid="site-context-refusal" data-reason={anchor.reason}>
          <p role="alert" className="text-xs text-error">{t('siteContext.worldwide.locationFailed')}</p>
          <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-2xs" onClick={restartCrsNetwork}>
            {t('siteContext.worldwide.retry')}
          </Button>
        </div>
      ) : (
        <>
          <div className="space-y-1" data-testid="site-context-refusal" data-reason={anchor.reason}>
            <p className="text-xs text-warn">
              {anchor.reason === 'shapes-unreadable'
                ? (anchor.detail ?? '')
                : anchor.reason === 'height-datum'
                ? t('siteContext.refusal.heightDatum', { datum: anchor.detail ?? '' })
                : anchor.reason === 'height-unknown' ? t('siteContext.refusal.heightUnknown')
                : anchor.reason === 'unknown-crs'
                  ? t('siteContext.refusal.unknownCrs', { crs: anchor.detail ?? '' })
                  : t('siteContext.refusal.notGeoreferenced')}
            </p>
            {editable && anchor.reason === 'not-georeferenced' && (
              <p className="text-xs text-muted-foreground">{t('siteContext.refusal.addHint')}</p>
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
          </div>
          <RegionalCoverageSummary defaultOpen />
        </>
      )}
    </section>
  );
}
