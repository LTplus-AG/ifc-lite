/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { CompactSelect } from '@/components/ui/select';
import { useAnalysisHost, type ResolvedSite } from '@/lib/solar-analysis/host';
import { patch, current, cancel, prepare, fail, useAnalysis } from '@/lib/solar-analysis/session';
import { compute, ready } from '@/lib/solar-analysis/engine';
import type { Weather } from '@/lib/solar-analysis/types';
import { sameLocation } from '@/lib/solar-analysis/surroundings';
import { Surroundings } from './Surroundings';
import { ContextReview } from './ContextReview';
import { SolarLocationControls } from '../solar/SolarLocationControls';

const inputField = 'h-auto w-full min-w-0 rounded border bg-background px-2 py-1.5 text-xs shadow-none';
const locationKey = (s: ResolvedSite) => [s.latitude,s.longitude].join('/');
async function loadWeather(file: File, site: ResolvedSite) {
  if (file.size > 12_000_000) throw new Error('EPW > 12 MB');
  const bytes = await file.arrayBuffer();
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  await ready();
  const data = compute<Weather>('weather',{text:new TextDecoder().decode(bytes),site});
  const active = useAnalysisHost.getState().site;
  if (active && locationKey(active) === locationKey(site)) patch({ weather: { hash, data, site: locationKey(site) }, error:'' });
}

function Review() {
  const {t,locale} = useTranslation();
  const {view,snapshot,revise} = useAnalysis();
  const site = useAnalysisHost(s=>s.site);
  const preview = useAnalysis(s=>s.preview);
  const progress = useAnalysis(s=>s.progress);
  const [excluded, set] = useState<string[]>([]);
  const included = (preview ?? []).filter(f=>!excluded.includes(f.key));
  const cells = included.reduce((n,f)=>n+f.cells,0);
  return <div className="space-y-2">
    {preview ? <>
      {view && snapshot && site && <fieldset disabled={!revise} className="min-w-0">
        <ContextReview view={view} snapshot={snapshot} site={site} revise={settings=>revise?.(settings)}/>
        {!view.buildings.some(b=>b.triangles.length) && <p role="alert">{t('solarAnalysis.noBuildings')}</p>}
        <p className="text-muted-foreground">{t('solarAnalysis.distant')}</p>
      </fieldset>}
      <strong>{t('solarAnalysis.coverage')} · {included.length}</strong>
      <div className="max-h-64 overflow-auto">
        {preview.map(f=><label key={f.key} className="flex items-center gap-2 py-1">
          <Checkbox checked={!excluded.includes(f.key)} onCheckedChange={on=>set(on ? excluded.filter(k=>k!==f.key) : [...excluded,f.key])}/>
          <span className="flex-1 truncate">{f.name}</span>
          <span>{f.area.toLocaleString(locale,{maximumFractionDigits:2})} m²</span>
        </label>)}
      </div>
      <p>{t('solarAnalysis.cells')} · {cells.toLocaleString(locale)}</p>
      <Button size="sm" disabled={!cells||!revise} onClick={()=>current().begin?.(included.map(f=>f.key))}>{t('solarAnalysis.calculate')}</Button>
    </> : <output>
      {t('solarAnalysis.running')} · {progress}%
      <progress className="block w-full" value={progress || undefined} max={100}/>
    </output>}
    <Button size="sm" variant="outline" onClick={cancel}>{t('solarAnalysis.cancel')}</Button>
  </div>;
}

export function Setup() {
  const {t,locale} = useTranslation();
  const site = useAnalysisHost(s=>s.site);
  const models = useViewerStore(s=>s.models);
  const siteContextModels = useViewerStore(s=>s.siteContextModels);
  const selection = useViewerStore(s=>s.selectedEntityIds);
  const single = useViewerStore(s=>s.selectedEntityId);
  const selected = selection.size ? [...selection] : single == null ? [] : [single];
  const busy = useAnalysis(s=>s.busy);
  const snapshot = useAnalysis(s=>s.snapshot);
  const weather = useAnalysis(s=>s.weather);
  const [loading,setLoading] = useState(false);
  const [loadingSurroundings, setLoadingSurroundings] = useState(false);
  const [manual,setManual] = useState(selected.length>0);
  const [ignored,ignore] = useState<string[]>([]);
  const [confirmed,confirm] = useState<ResolvedSite|null>(null);
  const [year,setYear] = useState(new Date(useViewerStore.getState().solarDateMs).getUTCFullYear());
  const [month,setMonth] = useState(0);
  const [step,setStep] = useState(.5);
  const [minutes,setMinutes] = useState(10);
  const participants = [...models].filter(([id,m])=>m.ifcDataStore && !siteContextModels.has(id));
  const ids = participants.map(([id])=>id).filter(id=>!ignored.includes(id));
  const validWeather = weather && site && weather.site===locationKey(site) ? weather : null;
  const monthName = new Intl.DateTimeFormat(locale,{month:'long', timeZone:'UTC'});
  if (!participants.length) return <p>{t('solarAnalysis.noModel')}</p>;
  return <>
    {busy && <Review/>}
    <div hidden={busy}><div className="flex min-w-0 flex-col gap-3">
    <strong className="break-words wrap-anywhere hyphens-auto">{t('solarAnalysis.site')}</strong>
    <SolarLocationControls resolved={site}/>
    {site && <p className="break-words wrap-anywhere">{site.zone} · {((Math.atan2(site.north[0],-site.north[2])*180/Math.PI+360)%360).toFixed(1)}°</p>}
    {site?.assumed && <label><Checkbox checked={confirmed===site} onCheckedChange={on=>confirm(on ? site : null)}/> {t('solarAnalysis.confirm')}</label>}
    <fieldset className="min-w-0 space-y-2 border-t pt-2">
      <legend>{t('solarAnalysis.models')}</legend>
      {participants.map(([id,m])=><label className="flex gap-2" key={id}><Checkbox checked={ids.includes(id)}
        onCheckedChange={on=>ignore(on ? ignored.filter(k=>k!==id) : [...ignored,id])}/><span className="truncate">{m.name}</span></label>)}
      <p className="text-muted-foreground">{t('solarAnalysis.context')}</p>
      <CompactSelect aria-label={t('solarAnalysis.coverage')} value={manual ? 'selected' : 'auto'}
        onValueChange={value => setManual(value === 'selected')}
        options={[
          { value: 'auto', label: t('solarAnalysis.auto') },
          { value: 'selected', label: `${t('solarAnalysis.selected')} (${selected.length})` },
        ]}
      />
    </fieldset>
    <div className="grid grid-cols-2 gap-2">
      <label>{t('solarAnalysis.year')}<Input className={inputField} type="number" min={1900} max={2100} value={year||''} onChange={e=>setYear(Number(e.target.value))}/></label>
      <Field label={t('solarAnalysis.period')} labelClassName="text-xs font-normal">
        <CompactSelect value={month} onValueChange={setMonth} options={[
          { value: 0, label: t('solarAnalysis.annual') },
          ...Array.from({ length: 12 }, (_, i) => ({
            value: i + 1, label: monthName.format(Date.UTC(2025, i, 1)),
          })),
        ]} />
      </Field>
      <Field label={t('solarAnalysis.step')} labelClassName="text-xs font-normal">
        <CompactSelect value={step} onValueChange={setStep}
          options={[.1, .25, .5, 1, 2, 5].map(value => ({ value, label: value.toLocaleString(locale) }))} />
      </Field>
      <Field label={t('solarAnalysis.minutes')} labelClassName="text-xs font-normal">
        <CompactSelect value={minutes} onValueChange={setMinutes}
          options={[5, 10, 15, 30, 60].map(value => ({ value, label: String(value) }))} />
      </Field>
    </div>
    {site && <Surroundings key={locationKey(site)} site={site} onLoadingChange={setLoadingSurroundings}/>}
    <label className="space-y-2 border-t pt-2">{t('solarAnalysis.weather')}
      <Input type="file" className="block h-auto w-full text-xs shadow-none" accept=".epw" disabled={!site || loading}
        onChange={e=>{
          const file=e.target.files?.[0];
          if (!file || !site) return;
          e.target.value='';
          patch({weather:null});
          setLoading(true);
          void loadWeather(file,site).catch(fail).finally(()=>setLoading(false));
        }}/>
    </label>
    {loading && <p>{t('solarAnalysis.loading')}</p>}
    {validWeather ? <div>
      <span>{validWeather.data.station} · {validWeather.data.distanceKm.toFixed(1)} {t('solarAnalysis.stationUnit')}{validWeather.data.offset>=0?'+':''}{validWeather.data.offset}</span>
      <Button variant="ghost" size="segment" onClick={()=>patch({weather:null})}>{t('solarAnalysis.remove')}</Button>
      {validWeather.data.dni.length===8760 && new Date(Date.UTC(year,1,29)).getUTCDate()===29 && (month===0||month===2) && <p>{t('solarAnalysis.leap')}</p>}
    </div> : <p className="text-muted-foreground">{t('solarAnalysis.optional')}</p>}
    <Button size="sm" disabled={!site||!snapshot||!sameLocation(site,snapshot)||loading||loadingSurroundings||!ids.length||(site.assumed && site!==confirmed)||(manual&&!selected.length)||!Number.isInteger(year)||year<1900||year>2100}
      onClick={()=>site && void prepare({ site,year,month,step,minutes,weather:validWeather?.data },manual?selected:[],ids,validWeather?.hash??'',t('solarAnalysis.empty'))}>
      {t('solarAnalysis.preview')}
    </Button>
    </div></div>
  </>;
}
