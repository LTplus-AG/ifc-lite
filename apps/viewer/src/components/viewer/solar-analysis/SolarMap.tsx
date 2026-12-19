/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from '@/i18n';
import { subscribeFeatureSelection } from '@/lib/features';
import { isPanelAvailable } from '@/lib/panels/availability';
import { useViewerStore } from '@/store';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { getGlobalRenderer, getGlobalCanvas, subscribeGlobalRenderer } from '@/lib/renderer-ref';
import { Button } from '@/components/ui/button';
import { useAnalysisHost } from '@/lib/solar-analysis/host';
import { coversPoint } from './roof-coverage';
import { domain } from '@/lib/solar-analysis/metrics';
import { attachOverlay } from '@/lib/solar-analysis/overlay';
import { cancel, current, fail, patch, showMap, useAnalysis } from '@/lib/solar-analysis/session';
import type { Study, Vec3 } from '@/lib/solar-analysis/types';
import { useStaleStudy } from './SolarAnalysisPanel';
import { Legend } from './Results';

function watch(node: HTMLDivElement|null) {
  if(!node)return;
  const off=useViewerStore.subscribe((s,prev)=>{
    if (!s.models.size && prev.models.size) {
      cancel();
      showMap(false);
      patch({ stamp: null, cell: null });
    }
    if(s.solarPlaying && !prev.solarPlaying)showMap(false);
  });
  const stop=useAnalysisHost.subscribe((s,prev)=>{
    if(s.site!==prev.site) {
      showMap(false);
    }
  });
  return ()=>{ off(); stop(); cancel(); };
}

export function pickSolarCell(study: Study,
  result: { expressId: number; modelIndex?: number; worldXYZ?: {x:number;y:number;z:number} },
  indices: ReadonlyMap<string, number>) {
  const point = result.worldXYZ;
  if (!point) return;
  const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  // Compare against the visible IFC surface, including when only one of
  // several roof planes on the same entity was selected for analysis.
  let distance = 0.002;
  let match:{key:string;cell:number;pick:{x:number;y:number}}|undefined;
  for(const f of study.faces) {
    if (result.expressId !== f.id || !indices.has(f.model) ||
        (result.modelIndex === undefined ? indices.size !== 1 : result.modelIndex !== indices.get(f.model))) continue;
    const d:Vec3=[point.x-f.origin[0],point.y-f.origin[1],point.z-f.origin[2]];
    const t=Math.abs(dot(d,f.normal));
    if(t>=distance)continue;
    const x=dot(d,f.u), y=dot(d,f.v);
    if(x<0||x>=f.width||y<0||y>=f.height)continue;
    if (!coversPoint(f.triangles, x, y)) continue;
    const step=f.cellSize ?? study.options.step;
    const cell=Math.floor(y/step)*f.nx+Math.floor(x/step);
    if(!f.areas[cell])continue;
    distance=t;
    match={key:f.key,cell,pick:{x,y}};
  }
  return match;
}

// Each attached overlay owns its pending picks. An earlier click must
// never replace the study while the newest click is still pending.
export function latestPick<T>(apply: (result: T) => void, reject: (error: unknown) => void) {
  let latest = 0;
  return async (pending: Promise<T>) => {
    const request = ++latest;
    const revision = current().selectionRevision;
    const isCurrent = () => request === latest && revision === current().selectionRevision;
    try {
      const result = await pending;
      if (isCurrent()) apply(result);
    } catch (error) {
      if (isCurrent()) reject(error);
    }
  };
}

export default function SolarMap({ toolbar }: { toolbar?: ReactNode }) {
  const {t}=useTranslation();
  const available = useSyncExternalStore(subscribeFeatureSelection, () => isPanelAvailable('solarAnalysis'));
  useLayoutEffect(() => {
    if (!available) {
      showMap(false);
    }
  }, [available]);
  const renderer=useSyncExternalStore(subscribeGlobalRenderer,getGlobalRenderer,getGlobalRenderer);
  const study=useAnalysis(s=>s.study);
  const panels=useAnalysis(s=>s.panels);
  const compare=useAnalysis(s=>s.compare);
  const busy=useAnalysis(s=>s.busy);
  const reviewing=useAnalysis(s=>!!s.preview);
  const progress=useAnalysis(s=>s.progress);
  const stale=useStaleStudy();
  const world=useViewerStore(s=>s.cesiumEnabled && s.cesiumAvailable);
  const showing=useAnalysisHost(s=>s.showing);
  const range=useMemo(()=>study?domain(study,compare):null,[study,compare]);
  const overlayVisible = !!(study && showing && !stale && range);
  const map=useCallback((node:HTMLDivElement|null)=>{
    if(!node||!renderer||!study||!range||world)return;
    const canvas=getGlobalCanvas();
    try{
      const detach=attachOverlay(renderer,study,range,panels);
      let attached = true;
      const select = latestPick<Awaited<ReturnType<typeof renderer.pick>>>(result => {
        if (!result || !attached || current().study !== study || !useAnalysisHost.getState().showing) return;
        const hit = pickSolarCell(study, result, modelIndices(useViewerStore.getState().models));
        if (hit) patch({study:{...study,active:hit.key},cell:hit.cell,pick:hit.pick});
      }, error => { if (attached) fail(error); });
      const inspect = (e:MouseEvent)=>{
        if(!canvas||!renderer||!study||e.button!==0)return;
        const rect=canvas.getBoundingClientRect();
        const x=(e.clientX-rect.left)*canvas.width/rect.width,y=(e.clientY-rect.top)*canvas.height/rect.height;
        void select(renderer.pick(x,y));
      }
      canvas?.addEventListener('click',inspect);
      return ()=>{attached=false;canvas?.removeEventListener('click',inspect);detach();};
    }catch(error){
      console.warn('[Solar analysis]',error);
      showMap(false);
      fail(t('solarAnalysis.incompatible'));
    }
  },[renderer,study,range,panels,world,t]);
  if (!available) return toolbar ?? null;
  return <><div ref={watch} className="pointer-events-none absolute inset-x-2 top-12 z-20 flex justify-center">
    {(busy || overlayVisible) && <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-md border bg-background/95 px-2 py-1 text-xs shadow-sm">
      <Button size="segment" variant="ghost" onClick={()=>useViewerStore.getState().openWorkspacePanel('solarAnalysis')}>
        {reviewing?t('solarAnalysis.reviewTitle'):busy?t('solarAnalysis.running')+' '+progress+'%':study && t(`solarAnalysis.${study.metric}`)}
      </Button>
      {overlayVisible && study && range && <div ref={map}>{world ? t('solarAnalysis.incompatible') : <Legend study={study} range={range}/>}</div>}
      <Button size="segment" variant="outline" onClick={()=>busy?cancel():showMap(false)}>{t(busy?'solarAnalysis.cancel':'solarAnalysis.hide')}</Button>
    </div>}
  </div>{!busy && !overlayVisible && toolbar}</>;
}
