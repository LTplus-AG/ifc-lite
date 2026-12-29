/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { CompactSelect } from '@/components/ui/select';
import { useViewerStore } from '@/store';
import { modelPointToWorkspacePoint } from '@/lib/model-placement/rotation';
import { fromRenderTranslation, toRenderTranslation } from '@/lib/model-placement/translation';
import { viewerFrameCenter } from '@/lib/geo/map-absolute';
import { findClampAnchorY } from '@/lib/geo/clamp-anchor';
import { acquire, sameLocation } from '@/lib/solar-analysis/surroundings';
import { fail, patch, useAnalysis } from '@/lib/solar-analysis/session';
import type { ResolvedSite } from '@/lib/solar-analysis/host';
import type { ContextSettings } from '@/lib/solar-analysis/surroundings-types';

interface SurroundingsProps {
  site: ResolvedSite;
  onLoadingChange?: (loading: boolean) => void;
}

export function Surroundings({site, onLoadingChange}: SurroundingsProps) {
  const model = useViewerStore(({ models, anchorModelIdOverride, siteContextModels }) =>
    (site.sourceModelId && !siteContextModels.has(site.sourceModelId) && models.get(site.sourceModelId)) ||
    (anchorModelIdOverride && !siteContextModels.has(anchorModelIdOverride) && models.get(anchorModelIdOverride)) ||
    [...models].find(([id]) => !siteContextModels.has(id))?.[1]);
  const placement = useViewerStore(s => model && s.modelPlacement.placements.get(model.id));
  const info = model?.geometryResult?.coordinateInfo;
  const center = viewerFrameCenter(info);
  const ground = findClampAnchorY(info?.originalBounds,model?.ifcDataStore?.spatialHierarchy?.storeyElevations);
  const shift = info?.originShift;
  const point = {
    x: site.projected ? center.x : -(shift?.x ?? 0),
    y: ground - (shift?.y ?? 0),
    z: site.projected ? center.z : -(shift?.z ?? 0),
  };
  const defaults: ContextSettings = {radius:1000,terrainRadius:2000,horizonRadius:50000,excluded:[],overrides:{},
    origin: placement
      ? toRenderTranslation(modelPointToWorkspacePoint(fromRenderTranslation(point), placement))
      : [point.x, point.y, point.z]};
  // A change of viewer frame also cancels acquisitions started in the old frame.
  const frame = JSON.stringify([model?.id, site.projected, defaults.origin, placement?.rotation.angle ?? 0]);
  return <FrameControls key={frame} site={site} onLoadingChange={onLoadingChange} frame={frame} defaults={defaults}/>;
}

function FrameControls({site,frame,defaults,onLoadingChange}: SurroundingsProps & {frame:string;defaults:ContextSettings}) {
  const {t,locale}=useTranslation();
  const draft=useAnalysis(s=>s.snapshot);
  const snapshotFrame = useAnalysis(s => s.snapshotFrame);
  const stale = snapshotFrame !== null && snapshotFrame !== frame;
  const snapshot = draft && !stale && sameLocation(site,draft) ? draft : null;
  useLayoutEffect(() => {
    if (stale) patch({ snapshot: null, snapshotFrame: null });
  }, [stale]);
  const stored=useAnalysis(s=>s.study?.context?.snapshot);
  // ContextReview can replace settings while setup stays mounted.
  const [localSettings,set]=useState(()=>snapshot?.settings??defaults);
  const settings = snapshot?.settings ?? localSettings;
  const fileInput = useRef<HTMLInputElement>(null);
  const [loading,load]=useState(false);
  useLayoutEffect(() => {
    if (!loading || !onLoadingChange) return;
    onLoadingChange(true);
    return () => onLoadingChange(false);
  }, [loading, onLoadingChange]);
  const active=useRef<AbortController|null>(null);
  const subscribe = useCallback((notify: () => void) => subscribeFeatureSelection(() => {
    // Cancel immediately, even if React batches revocation and re-enabling.
    if (active.current && !isFeatureEnabled('privacy.third-party')) {
      active.current.abort();
      active.current = null;
      load(false);
    }
    notify();
  }), []);
  const thirdParty = useSyncExternalStore(subscribe, () => isFeatureEnabled('privacy.third-party'));
  const watch=useCallback((node:HTMLFieldSetElement|null)=>{
    if (node) return ()=>{active.current?.abort();active.current=null;};
  },[]);
  const update=(changes:Partial<ContextSettings>)=>{
    set({...settings,...changes});
    patch({snapshot:null});
  };
  async function refresh() {
    if (!isFeatureEnabled('privacy.third-party')) return;
    const controller=new AbortController();
    active.current=controller;
    set(settings);
    patch({ error: '' });
    load(true);
    try {
      const file = fileInput.current?.files?.[0] ?? null;
      const result=await acquire(site,settings,file,controller.signal);
      if (!controller.signal.aborted) patch({snapshot:result,snapshotFrame:frame});
    } catch(error) {
      if (!controller.signal.aborted) fail(error);
    } finally {
      if (active.current===controller) {load(false);active.current=null;}
    }
  }
  return <section className="space-y-2 border-t pt-2">
    <fieldset ref={watch} disabled={loading} className="min-w-0 space-y-2">
      <legend className="font-medium">{t('solarAnalysis.surroundings')}</legend>
      <div className="grid grid-cols-3 items-end gap-1 @max-3xs/panel:grid-cols-1">
        {(['radius','terrainRadius','horizonRadius'] as const).map(key=>
          <Field key={key} label={t(`solarAnalysis.${key}`)} labelClassName="text-xs font-normal">
            <CompactSelect value={settings[key]} disabled={loading}
              onValueChange={value => update(key === 'radius'
                ? { radius: value, terrainRadius: Math.max(value, settings.terrainRadius) }
                : { [key]: value })}
              options={(key === 'radius' ? [100, 250, 500, 1000, 2000]
                : key === 'terrainRadius' ? [500, 1000, 2000, 5000] : [10000, 25000, 50000, 80000])
                .map(value => ({
                  value,
                  label: String(key === 'horizonRadius' ? value / 1000 : value),
                  disabled: key === 'terrainRadius' && value < settings.radius,
                }))}
            />
          </Field>)}
      </div>
      <details>
        <summary className="cursor-pointer">{t('solarAnalysis.manualGround')}</summary>
        <p>{t('solarAnalysis.ground')}</p>
        <div className="grid grid-cols-3 gap-1">{settings.origin.map((n,i)=>
          <label key={i+":"+n}>{'XYZ'[i]}<Input type="number" step="any" className="block h-auto w-full rounded border bg-background p-1 text-xs shadow-none" defaultValue={n}
            onBlur={e=>{
              const v=e.target.valueAsNumber;
              if (!Number.isFinite(v)) {e.target.value=String(n);return;}
              const next:ContextSettings={...settings,origin:[...settings.origin]};
              next.origin[i]=v;
              set(next);
              if (snapshot) patch({snapshot:{...snapshot,settings:next}});
            }}/></label>)}</div>
      </details>
      {thirdParty && <details>
        <summary className="cursor-pointer">{t('solarAnalysis.osmFile')}</summary>
        <Input ref={fileInput} type="file" accept=".json" className="h-auto w-full text-xs shadow-none" aria-label={t('solarAnalysis.osmFile')}
          onChange={()=>update({excluded:[],overrides:{}})}/>
        <p>{t('solarAnalysis.osmWarning')}</p>
      </details>}
      {thirdParty && <p className="text-muted-foreground">{t('solarAnalysis.downloadHint')}</p>}
      <div className="flex flex-wrap gap-1">
        {thirdParty && <Button size="sm" variant="outline" onClick={()=>void refresh()}>{t(snapshot?'solarAnalysis.refresh':'solarAnalysis.download')}</Button>}
        {stored && stored.terrain!==snapshot?.terrain && sameLocation(site,stored) &&
          <Button size="sm" variant="outline" onClick={()=>{
            // Reuse geographic data, keeping the current anchor or manual ground adjustment.
            const next = { ...stored.settings, origin: settings.origin };
            set(next);
            patch({ snapshot: { ...stored, settings: next }, snapshotFrame: frame, error: '' });
          }}>
            {t('solarAnalysis.restoreContext')}</Button>}
      </div>
    </fieldset>
    {loading && <Button size="sm" variant="outline" onClick={()=>active.current?.abort()}>{t('solarAnalysis.cancelLoad')}</Button>}
    {snapshot && <p>{new Date(snapshot.acquired).toLocaleString(locale)} · {t('solarAnalysis.resolution')} {snapshot.terrain.near.step} {t('solarAnalysis.metreUnit')}</p>}
    <div className="flex flex-wrap gap-2 text-muted-foreground underline">
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t('solarAnalysis.osmCredit')}</a>
      <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">{t('solarAnalysis.terrainCredit')}</a>
    </div>
  </section>;
}
