/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The site-context card of a context model's metadata panel, modelled on
 * `TerrainImageryCard`: which category this is, whether the core could
 * complete it, the frame it is stated in, every dataset's attribution with
 * its terms link, the aerial imagery once draped, the height assumption when
 * one was made, and every issue the core attached (including the parcel's
 * "terms unverified" caveat), verbatim.
 */

import { worldwideImageryAllowed } from '@/lib/site-context/context-services';
import { useState } from 'react';
import { Mountain } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { isFeatureEnabled } from '@/lib/features';
import { useViewerStore, type FederatedModel } from '@/store';
import type { SiteContextLayerKind } from '@ifc-lite/site-context';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { SnapshotContextDetails } from './SnapshotContextDetails';
import { GeodeticTrustBadge } from './GeodeticTrustBadge';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { equalTranslation, ZERO_TRANSLATION } from '@/lib/model-placement/translation';
import { equalRotation, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds';
import { canFreezeContextModel, downloadFrozenContextPackage } from '@/lib/site-context/site-context-freeze-export';
import { RestoreContextBuildings } from '../site-context/ContextBuildingVisibility';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 px-3 py-2">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span className="text-xs font-mono text-foreground ml-auto text-right break-all">{value}</span>
    </div>
  );
}

const CATEGORY_KEY = {
  terrain: 'siteContext.category.terrain',
  parcel: 'siteContext.category.parcel',
  buildings: 'siteContext.category.buildings',
  vegetation: 'siteContext.category.vegetation',
} as const satisfies Record<SiteContextLayerKind, string>;

/** The model's own building found among the neighbours: hidden at load; show or hide it again. */
function SubjectNotice({ modelId, subject }: { modelId: string; subject: NonNullable<SiteContextModelInfo['hiddenSubject']> }) {
  const { t, locale } = useTranslation();
  const toGlobalId = useViewerStore((s) => s.toGlobalId);
  const ids = subject.expressIds.map((id) => toGlobalId(modelId, id));
  const hidden = useViewerStore((s) => ids.every((id) => s.hiddenEntities.has(id)));
  const method = subject.method === 'footprint' && subject.overlap !== undefined
    ? t('siteContext.card.subjectMatchFootprint', { overlap: formatLocaleNumber(locale, subject.overlap * 100, { maximumFractionDigits: 0 }) })
    : subject.method === 'egid' ? t('siteContext.card.subjectMatchEgid') : subject.method;
  return (
    <div className="px-3 py-2 space-y-1" data-testid="site-context-subject">
      <p className="text-xs">{subject.unnamed ? t('siteContext.card.subjectHiddenUnnamed', { method }) : t('siteContext.card.subjectHidden', { name: subject.name, method })}</p>
      <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs"
        onClick={() => {
          // Routed like every other hide/show channel (#3338), though these ids are the
          // context model's own building features, each carrying its own mesh.
          const s = useViewerStore.getState();
          const targets = resolvePresentationIds(s.cameraCallbacks?.resolveHighlightIds, ids);
          if (hidden) s.showEntities(targets); else s.hideEntities(targets);
        }}>
        {t(hidden ? 'siteContext.card.showSubject' : 'siteContext.card.hideSubject')}
      </Button>
    </div>
  );
}

export function SiteContextCard({ model }: { model: FederatedModel }) {
  const { t, locale } = useTranslation();
  const info = useViewerStore((s) => s.siteContextModels.get(model.id));
  const placementEdited = useViewerStore((s) => (
    !equalTranslation(displayedTranslation(s.modelPlacement, model.id), ZERO_TRANSLATION)
    || !equalRotation(placementFor(s.modelPlacement, model.id).rotation, ZERO_ROTATION)
  ));
  const [draping, setDraping] = useState(false);
  const [freezing, setFreezing] = useState(false);
  if (!info) return null;
  const canFreeze = canFreezeContextModel(info) && model.ifcDataStore?.source && model.ifcDataStore.source.byteLength > 0;
  const freeze = async () => {
    const source = model.ifcDataStore?.source;
    if (!source) return;
    setFreezing(true);
    try {
      await downloadFrozenContextPackage(source.slice(0, source.byteLength), model.name);
      toast.success(t('siteContext.card.freezeDone'));
    } catch (error) {
      console.error('[site-context] freeze export failed:', error);
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setFreezing(false);
    }
  };
  const drape = async () => {
    setDraping(true);
    try {
      await (await import('@/lib/site-context/site-context-imagery')).drapeSiteContextTerrain(model.id, { imagery: true });
    } catch (error) {
      console.error('[site-context] imagery drape failed:', error);
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDraping(false);
    }
  };
  const drapeSatellite = async () => {
    setDraping(true);
    try {
      const [{ drapeWorldwideSatelliteImagery }, { reportDrapeOutcomes }] = await Promise.all([
        import('@/hooks/ingest/terrainImageryTiles'),
        import('@/hooks/ingest/terrainImageryDrape'),
      ]);
      const result = await drapeWorldwideSatelliteImagery(model.id);
      if (result.ok) reportDrapeOutcomes(result.value);
      else toast.error(result.reason);
    } catch (error) {
      console.error('[site-context] satellite drape failed:', error);
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDraping(false);
    }
  };
  const canDrapeWorldwide = info.kind === 'terrain'
    && !info.planBox
    && !info.imagery
    && !model.terrainImagery
    && Boolean(model.spatialReference?.horizontal?.id)
    && worldwideImageryAllowed()
    && isFeatureEnabled('privacy.third-party');
  const number = (value: number) => formatLocaleNumber(locale, value, { maximumFractionDigits: 0, useGrouping: false });
  return (
    <section className="border-b border-border" aria-labelledby={`site-context-card-${model.id}`}>
      <div className="flex items-center gap-2 px-3 py-2">
        <Mountain className="h-3 w-3 text-muted-foreground" />
        <h3 id={`site-context-card-${model.id}`} className="text-xs font-semibold">{t('siteContext.card.title')}</h3>
      </div>
      <div className="divide-y divide-border">
        <GeodeticTrustBadge info={info} receipt={info.placementReceipt} placementEdited={placementEdited} />
        <Row label={t('siteContext.card.category')} value={`${t(CATEGORY_KEY[info.kind])} · ${t(info.complete ? 'siteContext.card.complete' : 'siteContext.card.incomplete')}`} />
        <Row label={info.snapshot ? t('siteContext.snapshot.origin') : t('siteContext.card.origin')} value={info.origin.map(number).join(', ')} />
        {info.snapshot && <SnapshotContextDetails snapshot={info.snapshot} />}
        {info.attribution.map((entry) => (
          <div key={entry.datasetId} className="px-3 py-2 space-y-0.5">
            <div className="flex items-start gap-3">
              <span className="text-xs text-muted-foreground shrink-0">{t('siteContext.card.attribution')}</span>
              <span className="text-xs text-foreground ml-auto text-right">{entry.text}</span>
            </div>
            <p className="text-2xs text-muted-foreground">
              {entry.licence}{' · '}
              <a href={entry.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{t('siteContext.card.terms')}</a>
            </p>
          </div>
        ))}
        {info.imagery && (
          <Row label={t('siteContext.card.imagery')} value={`${info.imagery.attribution.text} · ${t('siteContext.card.imageryGsd', { gsd: formatLocaleNumber(locale, info.imagery.nearGroundSampleDistance ?? info.imagery.groundSampleDistance, { maximumFractionDigits: 2 }) })}${info.imagery.nearGroundSampleDistance ? ` – ${t('siteContext.card.imageryGsd', { gsd: formatLocaleNumber(locale, info.imagery.groundSampleDistance, { maximumFractionDigits: 2 }) })}` : ''}`} />
        )}
        {!info.imagery && model.terrainImagery && (
          <Row label={t('siteContext.card.imagery')} value={`${model.terrainImagery.sourceName} · ${t('siteContext.card.imageryGsd', { gsd: formatLocaleNumber(locale, model.terrainImagery.displayedGsd, { maximumFractionDigits: 2 }) })}`} />
        )}
        {info.kind === 'terrain' && info.planBox && !info.imagery && (
          <div className="px-3 py-2">
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={draping} onClick={() => { void drape(); }}>
              {t('siteContext.card.drape')}
            </Button>
          </div>
        )}
        {canDrapeWorldwide && (
          <div className="px-3 py-2">
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={draping} onClick={() => { void drapeSatellite(); }}>
              {t('siteContext.card.drapeSatellite')}
            </Button>
          </div>
        )}
        {canFreeze && (
          <div className="px-3 py-2">
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={freezing} onClick={() => { void freeze(); }}>
              {t('siteContext.card.freeze')}
            </Button>
          </div>
        )}
        {info.hiddenSubject && <SubjectNotice modelId={model.id} subject={info.hiddenSubject} />}
        {info.kind === 'buildings' && info.worldwideAnchor && <RestoreContextBuildings modelId={model.id} className="mx-3 my-2" />}
        {/* Only the Swiss context is in LN02; a snapshot states its own heights above. */}
        {info.heightAssumed && !info.snapshot && (
          <p className="border-warn-border bg-warn-surface px-3 py-2 text-xs">{t('siteContext.card.heightAssumed')}</p>
        )}
        {info.issues.length > 0 && (
          <div className="px-3 py-2 space-y-1">
            <span className="text-xs text-muted-foreground">{t('siteContext.card.issues')}</span>
            <ul className="space-y-1">
              {info.issues.map((issue, index) => (
                <li key={`${issue.code}:${index}`} data-issue={issue.code}
                  className={`text-xs ${issue.severity === 'error' ? 'text-error' : issue.severity === 'warning' ? 'text-warn' : 'text-muted-foreground'}`}>
                  {issue.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
