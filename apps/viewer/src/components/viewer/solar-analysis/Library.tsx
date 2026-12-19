/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ready } from '@/lib/solar-analysis/engine';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { captureAnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { Button } from '@/components/ui/button';
import { deleteStudy, listStudies, loadStudy, rebindStudy, saveStudy } from '@/lib/solar-analysis/library';
import { clearRevision, current, display, fail, patch, updateStudy, useAnalysis } from '@/lib/solar-analysis/session';
import type { Study } from '@/lib/solar-analysis/types';

export function Library({stale}:{stale:boolean}) {
  const canExport = useSyncExternalStore(subscribeFeatureSelection, () => isFeatureEnabled('export.files'));
  const {t} = useTranslation();
  const study = useAnalysis(s=>s.study);
  const busy = useAnalysis(s=>s.busy);
  const comparison = useAnalysis(s=>s.compare);
  const [names,setNames] = useState<string[]>([]);
  const [remove,setRemove] = useState('');
  const [identifiers,include] = useState(false);
  const [pending,setPending] = useState(false);
  const refresh = useCallback(()=>{ void listStudies().then(setNames).catch(fail); },[]);
  function perform(fn: ()=>Promise<void>) {
    setPending(true);
    patch({error:''});
    void fn().catch(fail).finally(()=>setPending(false));
  }
  async function open(name:string, compare:boolean) {
    const started = clearRevision();
    // Clear withdraws the request to open, so its failure is no longer news. Failed saves and deletes still are.
    const saved = await loadStudy(name).catch(error => { if (started === clearRevision()) throw error; });
    if (!saved || started !== clearRevision()) return;
    if (compare) {
      patch({compare:saved,tab:'results'});
      return;
    }
    if (saved.weather) await ready().catch(error => { if (started === clearRevision()) throw error; });
    if (started !== clearRevision()) return;
    const attached = rebindStudy(saved);
    display(attached ?? saved,attached ? captureAnalysisStamp(true) : null);
    if (attached?.viewpoint) useViewerStore.getState().cameraCallbacks.applyViewpoint?.(attached.viewpoint);
  }
  async function save(study: Study, name:string) {
    const viewpoint = stale ? study.viewpoint : useViewerStore.getState().cameraCallbacks.getViewpoint?.() ?? null;
    await saveStudy({...study,name,viewpoint});
    if (current().study===study) updateStudy({name,viewpoint});
    refresh();
  }
  return <fieldset disabled={busy||pending} className="min-w-0 space-y-2 border-t pt-2">
    <details onToggle={e=>{if(e.currentTarget.open)refresh()}}>
      <summary className="cursor-pointer py-1 font-medium">{t('solarAnalysis.library')}</summary>
      {study && <SaveForm key={study.name} study={study} names={names} save={name=>perform(()=>save(study,name))}/>}
      {names.map(name=><div key={name} className="my-1 rounded border p-2">
        <p className="truncate" title={name}>{name}</p>
        <div className="flex flex-wrap gap-1">
          <Button size="segment" variant="outline" onClick={()=>perform(()=>open(name,false))}>{t('solarAnalysis.open')}</Button>
          {study && <Button size="segment" variant="outline" onClick={()=>perform(()=>open(name,true))}>{t('solarAnalysis.compare')}</Button>}
          <Button size="segment" variant="ghost" onClick={()=>remove!==name ? setRemove(name) : perform(async()=>{
            await deleteStudy(name); setRemove(''); refresh();
          })}>{t(remove===name?'solarAnalysis.confirmDelete':'solarAnalysis.delete')}</Button>
        </div>
      </div>)}
    </details>
    {study && canExport && <details>
      <summary className="cursor-pointer py-1 font-medium">{t('solarAnalysis.export')}</summary>
      <label><input type="checkbox" checked={identifiers} onChange={e=>include(e.target.checked)}/> {t('solarAnalysis.identifiers')}</label>
      <div className="mt-2 flex flex-wrap gap-1">
        {(['pdf','html','csv','json'] as const).map(format=><Button key={format} variant="outline" size="segment"
          onClick={()=>perform(async()=>{
            if (!isFeatureEnabled('export.files')) return;
            const {exportStudy}=await import('@/lib/solar-analysis/export');
            if (!isFeatureEnabled('export.files')) return;
            await exportStudy(study,format,stale,identifiers,comparison??undefined);
          })}>{format.toUpperCase()}</Button>)}
      </div>
    </details>}
  </fieldset>;
}

function SaveForm({study,names,save}:{study:Study;names:string[];save:(name:string)=>void}) {
  const {t} = useTranslation();
  const [name,setName] = useState(study.name);
  return <div className="space-y-1 py-2">
    <input className="w-full rounded border bg-background p-1" value={name} maxLength={180} aria-label={t('solarAnalysis.name')} onChange={e=>setName(e.target.value)}/>
    <Button size="sm" disabled={!name.trim()} onClick={()=>save(name.trim())}>
      {t(names.includes(name.trim())?'solarAnalysis.replace':'solarAnalysis.save')}
    </Button>
  </div>;
}
