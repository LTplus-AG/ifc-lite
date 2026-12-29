/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useSyncExternalStore } from 'react';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { CompactSelect } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { PlainButton } from '@/components/ui/plain-button';
import { useAnalysisHost } from '@/lib/solar-analysis/host';
import { activeFace, area, domain, equivalent, mean, units, yieldAc } from '@/lib/solar-analysis/metrics';
import { patch, showMap, updateStudy, useAnalysis } from '@/lib/solar-analysis/session';
import type { Metric, Study } from '@/lib/solar-analysis/types';
import { ResultView } from '../result/ResultView';
import { RoofPlan } from './RoofPlan';

export function Legend({study,range}:{study:Study;range:[number,number]}) {
  const {t,locale}=useTranslation();
  return <div className="flex items-center gap-2 text-xs tabular-nums">
    <span>{range[0].toLocaleString(locale)}</span>
    <span className="h-2 min-w-16 flex-1 rounded" style={{background:'linear-gradient(90deg,#283663,#287a98,#54bda0,#f3d867,#e27a32)'}}/>
    <span>{range[1].toLocaleString(locale)} {units[study.metric]}</span>
    <span className="sr-only">{t(`solarAnalysis.${study.metric}`)}</span>
  </div>;
}

export function Results({study,stale}:{study:Study;stale:boolean}) {
  const {t,locale}=useTranslation();
  const canInspect = useSyncExternalStore(subscribeFeatureSelection, () => isFeatureEnabled('view.environment'));
  const fmt=(x:number)=>x.toLocaleString(locale,{maximumFractionDigits:1});
  const compare=useAnalysis(s=>s.compare);
  const cell=useAnalysis(s=>s.cell);
  const panels=useAnalysis(s=>s.panels);
  const showing=useAnalysisHost(s=>s.showing);
  const range=useMemo(()=>domain(study,compare),[study,compare]);
  const face=activeFace(study);
  const {metric,options}=study;
  const other=compare && equivalent(face,compare);
  const aligned=other && other.values[metric] && compare?.options.year===options.year && compare.options.month===options.month &&
    (other.cellSize ?? compare.options.step)===(face.cellSize ?? options.step) && compare.options.minutes===options.minutes;
  const value=cell===null ? mean(face,metric) : face.values[metric]?.[cell]??NaN;
  const previous=other && (cell===null ? mean(other,metric) : other.values[metric]?.[cell]);
  const controls=<div className="space-y-2 py-2">
    <div className="flex flex-wrap items-center gap-1">
      <CompactSelect<Metric> className="w-auto flex-1" aria-label={t('solarAnalysis.results')}
        value={metric} onValueChange={next => updateStudy({ metric: next })}
        options={(Object.keys(units) as Metric[]).filter(m => face.values[m]).map(m => ({
          value: m, label: t(`solarAnalysis.${m}`),
        }))}
      />
      <Button size="segment" variant="outline" disabled={stale} onClick={()=>showMap(!showing)}>
        {t(showing?'solarAnalysis.hide':'solarAnalysis.map')}
      </Button>
    </div>
    {!study.context && <p role="alert">{t('solarAnalysis.oldContext')}</p>}
    {study.context && <div className="space-y-1">
      <p>{t('solarAnalysis.reviewBuildings')} · {study.context.count} ({study.context.estimated} {t('solarAnalysis.reviewEstimated')})</p>
      <a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t('solarAnalysis.osmCredit')}</a>
      {compare && (compare.context?.snapshot.hash!==study.context.snapshot.hash ||
        JSON.stringify(compare.context?.snapshot.settings)!==JSON.stringify(study.context.snapshot.settings)) &&
        <p role="alert">{t('solarAnalysis.contextMismatch')}</p>}
    </div>}
    <Legend study={study} range={range}/>
    <div className="flex items-center gap-2">
      {compare && aligned && other && <RoofPlan caption={compare.name} face={other} study={compare} range={range} metric={metric}/>}
      <RoofPlan caption={face.name} face={face} study={study} range={range} metric={metric}/>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <span>{cell===null?face.name:t('solarAnalysis.cell')+' '+(cell+1)}</span>
      <strong className="text-sm">{fmt(value)} {units[metric]}</strong>
      {cell!==null && <Button size="segment" variant="ghost" onClick={()=>patch({cell:null})}>{t('solarAnalysis.dismiss')}</Button>}
    </div>
    {compare && <>
      {aligned && previous!=null ? <>
        <p>{t('solarAnalysis.difference')} · {fmt(previous)} → {fmt(value)} ({fmt(value-previous)} {units[metric]})</p>
        <p className="text-muted-foreground">{t('solarAnalysis.locked')}</p>
      </> : <p>{t('solarAnalysis.compareHint')}</p>}
      <Button variant="outline" size="segment" onClick={()=>patch({compare:null})}>{t('solarAnalysis.stopCompare')}</Button>
    </>}
    {study.weather && <div className="flex flex-wrap justify-between gap-1">
      <label><Checkbox checked={panels} onCheckedChange={on=>patch({panels:on})}/> {t('solarAnalysis.panels')} ({study.placements.length})</label>
      <strong>{aligned && compare?.weather && fmt(yieldAc(compare))+' → '}{fmt(yieldAc(study))} {t('solarAnalysis.acUnit')}</strong>
    </div>}
    <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="segment" disabled={stale} onClick={()=>useViewerStore.getState().cameraCallbacks.frameEntities?.([face.id])}>{t('solarAnalysis.frame')}</Button>
      {canInspect && <Button variant="outline" size="segment" disabled={stale} onClick={()=>{
        if (!isFeatureEnabled('view.environment')) return;
        showMap(false);
        const state=useViewerStore.getState();
        state.cameraCallbacks.frameEntities?.([face.id]);
        state.setSolarShowShadows(true);
        state.setSolarEnabled(true);
        state.openWorkspacePanel('environment');
      }}>{t('solarAnalysis.inspect')}</Button>}
    </div>
  </div>;
  return <ResultView source={t('solarAnalysis.title')}
    header={<div className="break-words font-medium">{study.name} · {options.year} · {options.month ?
      new Intl.DateTimeFormat(locale,{month:'long',timeZone:'UTC'}).format(Date.UTC(options.year,options.month-1,1)):t('solarAnalysis.annual')}</div>}
    coverage={<p className="break-words text-muted-foreground">{study.models.join(', ')} · {options.site.zone} · {fmt(options.step)} {t('solarAnalysis.metreUnit')} · {options.minutes} {t('solarAnalysis.minuteUnit')} {study.weather?.station}</p>}
    filters={controls}
    rows={<div className="max-h-56 overflow-auto">
      <table className="w-full text-right tabular-nums">
        <thead><tr><th className="text-left">{t('solarAnalysis.roof')}</th><th>m²</th><th>{t('solarAnalysis.hours')}</th><th>{t('solarAnalysis.shadow')}</th></tr></thead>
        <tbody>{study.faces.map(f=><tr key={f.key} className={face===f?'bg-accent text-accent-foreground':'border-b'}>
          <td className="text-left"><PlainButton className="max-w-28 truncate px-1 py-2 underline" title={f.name} onClick={()=>{
            updateStudy({active:f.key});
            if(!stale) useViewerStore.getState().setSelectedEntityId(f.id);
          }}>{f.name}</PlainButton></td>
          <td>{fmt(area(f))}</td><td>{fmt(mean(f,'hours'))}</td><td>{fmt(mean(f,'shadow'))}</td></tr>)}</tbody>
      </table>
    </div>}
    evidence={<details className="mt-2 text-muted-foreground">
      <summary className="cursor-pointer">{t('solarAnalysis.summary')}</summary>
      <p>{t('solarAnalysis.context')}</p><p>{t('solarAnalysis.partial')}</p>
      {study.weather && <p>{t('solarAnalysis.assumptions')}</p>}
    </details>}/>;
}
