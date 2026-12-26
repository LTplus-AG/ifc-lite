/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Sun, X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { isAnalysisStale } from '@/hooks/useAnalysisStaleness';
import { useViewerStore } from '@/store';
import { useAnalysisHost } from '@/lib/solar-analysis/host';
import { clearStudy, isSolarStampStale, patch, useAnalysis } from '@/lib/solar-analysis/session';
import { Library } from './Library';
import { Setup } from './Setup';
import { Results } from './Results';
import { PanelEditor } from './PanelEditor';

function activate(node: HTMLDivElement|null) {
  if(node) useAnalysisHost.setState({requested:true});
}
export function useStaleStudy() {
  const stamp = useAnalysis(s=>s.stamp);
  const site = useAnalysisHost(s=>s.site);
  const stored = useAnalysis(s=>s.study?.options.site);
  const mutationVersion = useViewerStore(s => s.mutationVersion);
  const geometryContentVersion = useViewerStore(s => s.geometryContentVersion);
  const modelPlacement = useViewerStore(s => stamp?.placement ? s.modelPlacement : null);
  const models = useViewerStore(s => stamp?.placement ? s.models : null);
  const siteContextModels = useViewerStore(s => stamp?.placement ? s.siteContextModels : null);
  const stale = stamp !== null && (
    modelPlacement !== null && models !== null && siteContextModels !== null
      ? isSolarStampStale(stamp, { mutationVersion, geometryContentVersion, modelPlacement, models, siteContextModels })
      : isAnalysisStale(stamp, { mutationVersion, geometryContentVersion, modelPlacement, models })
  );
  return !!stored && (!stamp || stale || !site || stored.latitude!==site.latitude || stored.longitude!==site.longitude
    || stored.zone!==site.zone || stored.north.some((n,i)=>Math.abs(n-site.north[i])>1e-7));
}

export default function SolarAnalysisPanel({onClose}:{onClose?:()=>void}) {
  const {t} = useTranslation();
  const tab = useAnalysis(s=>s.tab);
  const busy = useAnalysis(s=>s.busy);
  const study = useAnalysis(s=>s.study);
  const error = useAnalysis(s=>s.error);
  const stale = useStaleStudy();
  return <div ref={activate} className="flex h-full min-h-0 flex-col text-xs">
    <div className="flex items-center gap-2 border-b p-3 @max-3xs/panel:gap-1 @max-3xs/panel:px-2">
      <Sun className="h-4 w-4 shrink-0 @max-3xs/panel:hidden"/><h2 className="min-w-0 flex-1 break-words text-sm font-medium @max-3xs/panel:text-xs">{t('solarAnalysis.title')}</h2>
      {onClose && <IconButton label={t('solarAnalysis.close')} className="h-6 w-6" onClick={onClose}><X className="h-4 w-4"/></IconButton>}
    </div>
    <nav className="flex flex-wrap gap-1 border-b p-2">
      {(['setup','results','panels'] as const).map(id=><Button key={id} size="segment" className="flex-1"
        variant={tab===id?'default':'ghost'} aria-pressed={tab===id} disabled={busy || (id!=='setup'&&!study)}
        onClick={()=>patch({tab:id,panels:id==='panels',error:''})}>{t(`solarAnalysis.${id}`)}</Button>)}
    </nav>
    <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 @max-3xs/panel:px-2">
      {error && <div role="alert" className="break-words rounded border border-destructive p-2">
        <p>{error}</p><Button variant="ghost" size="segment" onClick={()=>patch({error:''})}>{t('solarAnalysis.dismiss')}</Button>
      </div>}
      {stale && <p className="rounded border p-2">{t('solarAnalysis.stale')}</p>}
      <div hidden={tab!=='setup'}><Setup/></div>
      {study && tab!=='setup' && <>
        <Results study={study} stale={stale}/>
        {tab==='panels' && <PanelEditor study={study}/>}
      </>}
      <Library stale={stale}/>
      {study && !busy && <Button size="segment" variant="ghost" onClick={clearStudy}>{t('solarAnalysis.clear')}</Button>}
    </div>
  </div>;
}
