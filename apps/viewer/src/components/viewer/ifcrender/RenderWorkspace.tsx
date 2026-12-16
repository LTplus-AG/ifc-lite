/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { useTranslation } from '@/i18n';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { TabsContent } from '@/components/ui/tabs';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useStore } from 'zustand';
import { useViewerStore } from '@/store';
import { captureShot, restoreShotCamera, shotStatus, type Shot } from '@/lib/ifcrender/capture';
import { modelSessionKeys } from '@/lib/ifcrender/frame';
import { compose, initialBrief, type Source } from '@/lib/ifcrender/brief';
import { prepareImage, type PreparedImage } from '@/lib/ifcrender/images';
import { renderBatch, type Request } from '@/lib/ifcrender/job';
import { afterRemoval, type RenderRecord } from '@/lib/ifcrender/library';
import { GoogleError } from '@/lib/ifcrender/google-errors';
import { ManualHandoff } from './ManualHandoff';
import { Choice, KeyField, Review } from './Controls';
import { Compose, type Options } from './Compose';
import { Gallery } from './Gallery';

const standard: Options = { trace: false, selection: false, framing: 'current' };
export type RenderTab = 'local' | 'generate' | 'results';
interface WorkspaceProps { tab: RenderTab; select: (tab: RenderTab) => void }
type Step = 'compose' | 'review';
type Parent = { id: string; image: PreparedImage };
type Task = 'prepare' | 'send';

// Closing the panel must not lose a paid result. Only completed records
// survive the panel, never its key, reference photo or in-flight request.
const gallery = createStore<{ results: RenderRecord[] }>(() => ({ results: [] }));
function setResults(update: (old: RenderRecord[]) => RenderRecord[]) {
  gallery.setState(({ results }) => ({ results: update(results) }));
}

function createRenderSession() {
  const store = createStore<{ key: string; task?: { kind: Task; controller: AbortController } }>(() => ({ key: '' }));
  const cancel = () => store.getState().task?.controller.abort();
  const leavePage = () => {
    cancel();
    store.setState({ key: '' });
  };
  return {
    getSnapshot: store.getState,
    subscribe(notify: () => void) {
      const unsubscribe = store.subscribe(notify);
      window.addEventListener('pagehide', leavePage);
      return () => {
        unsubscribe();
        window.removeEventListener('pagehide', leavePage);
        leavePage();
      };
    },
    setKey: (key: string) => store.setState({ key }),
    start(kind: Task) {
      if (store.getState().task) return;
      const controller = new AbortController();
      store.setState({ task: { kind, controller } });
      return controller;
    },
    finish: () => store.setState({ task: undefined }),
    cancel,
  };
}

async function prepareShot(shot: Shot): Promise<Source> {
  const frame = await prepareImage(shot.image, 'source');
  const guide = shot.guide && await prepareImage(shot.guide, 'guide');
  // Persist the exact reviewed inputs so the gallery compares against the pixels Google received.
  return { frame, guide, shot: { ...shot, image: frame.blob, width: frame.width, height: frame.height, guide: guide?.blob } };
}

export function RenderWorkspace(props: WorkspaceProps) {
  const models = useViewerStore(s => s.models);
  const project = JSON.stringify(modelSessionKeys(models));
  return <Session key={project} {...props} />;
}

function Session({ tab, select }: WorkspaceProps) {
  const { t } = useTranslation();
  const results = useStore(gallery, s => s.results);
  const [step, setStep] = useState<Step>('compose');
  const [source, setSource] = useState<Source>();
  const [options, setOptions] = useState(standard);
  const [parent, setParent] = useState<Parent>();
  const [brief, setBrief] = useState(initialBrief);
  const [session] = useState(createRenderSession);
  const { key, task } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const busy = task?.kind;
  const [model, setModel] = useState<Request['input']['model']>('flash');
  const [resolution, setResolution] = useState<Request['input']['resolution']>('1K');
  const [count, setCount] = useState('1');
  const [save, setSave] = useState(false);
  const [consent, setConsent] = useState(false);
  const [manual, setManual] = useState(true);
  const [notice, setNotice] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [state, setState] = useState<ReturnType<typeof shotStatus>>('ready');
  const [keep, setKeep] = useState(false);
  const world = useViewerStore(s => s.cesiumEnabled);
  const [returnWorld, setReturnWorld] = useState(false);

  const run = useCallback(async (kind: Task, work: (controller: AbortController) => Promise<void>) => {
    const controller = session.start(kind);
    if (!controller) return;
    setNotice('');
    setSaveFailed(false);
    try { await work(controller); }
    catch (err) {
      if (controller.signal.aborted) {
        setNotice(kind === 'send' ? t('ifcrender.cancelledGoogleMayStillBill') : '');
      } else if (err instanceof GoogleError) {
        setNotice([t(err.reason), err.seconds && t('ifcrender.waitSeconds', { seconds: err.seconds }), err.diagnostics]
          .filter(Boolean).join(' '));
      } else {
        setNotice(err instanceof Error ? err.message : t('ifcrender.cannotCompleteThisAction'));
      }
    } finally {
      session.finish();
    }
  }, [session, t]);

  const capture = useCallback((next: Options) => {
    void run('prepare', async ({ signal }) => {
      setSource(undefined);
      setParent(undefined);
      setState('ready');
      setKeep(false);
      setStep('compose');
      setOptions(next);
      const prepared = await prepareShot(await captureShot(signal, next));
      signal.throwIfAborted();
      setSource(prepared);
    });
  }, [run]);

  const prepared = step === 'review' && source ? compose(source, brief, parent?.image) : undefined;
  const containsKey = !!key.trim() && prepared?.prompt.includes(key.trim());
  function review() {
    if (!source) return;
    setConsent(false);
    setKeep(false);
    setState(shotStatus(source.shot));
    setNotice('');
    setStep('review');
  }
  function importResult(file: File) {
    if (!source || !prepared) return;
    void run('prepare', async ({ signal }) => {
      const { blob, width, height } = await prepareImage(file, 'result');
      signal.throwIfAborted();
      const record: RenderRecord = {
        id: crypto.randomUUID(), shot: source.shot, prompt: prepared.prompt, image: blob,
        model: 'import', resolution: width + ' × ' + height, parentId: parent?.id,
        createdAt: Date.now(), favorite: false,
      };
      setResults(old => [record, ...old]);
      select('results');
    });
  }
  function generate() {
    const credential = session.getSnapshot().key;
    if (!prepared || !source || manual || !consent || !credential.trim()) return;
    setConsent(false);
    const current = shotStatus(source.shot);
    if (current === 'blocked' || (current === 'changed' && !keep)) {
      setState(current);
      return;
    }
    void run('send', async controller => {
      // Reopening the review must never repeat the original batch by default.
      setCount('1');
      await renderBatch({
        count: Number(count), allowChanged: keep, input: { ...prepared, model, resolution }, shot: source.shot, parentId: parent?.id, save,
      }, credential, controller, (result, storageFailed) => {
        if (storageFailed) setSaveFailed(true);
        setResults(old => [result, ...old]);
        select('results');
      });
    });
  }
  function reuse(record: RenderRecord, refine: boolean) {
    void run('prepare', async ({ signal }) => {
      const { shot } = record;
      if (shotStatus(shot) === 'blocked') throw new Error(t('ifcrender.retakeRequired'));
      const frame = await prepareImage(shot.image, 'source');
      const guide = shot.guide && await prepareImage(shot.guide, 'guide');
      const previous = refine ? { id: record.id, image: await prepareImage(record.image, 'refinement') } : undefined;
      signal.throwIfAborted();
      setParent(previous);
      setOptions({ ...standard, trace: shot.trace, selection: !!guide });
      setSource({ shot, frame: { ...frame, blob: shot.image }, guide: guide && { ...guide, blob: shot.guide ?? guide.blob } });
      setBrief(initialBrief());
      setCount('1');
      setConsent(false);
      setStep('compose');
      select('generate');
    });
  }

  const hasRefinement = !!brief.instructions.trim() || !!brief.finish.trim() || !!brief.reference
    || brief.light !== 'viewer' || brief.site !== 'existing' || !brief.useMaterials;
  const status = busy === 'send' ? t('ifcrender.generatingWithGoogle') : t('ifcrender.preparingImage');
  if (tab === 'local') return null;
  return <TabsContent key={tab + step} value={tab}
    className="ph-no-capture mt-0 min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs [overflow-wrap:anywhere]">
      <p className="leading-relaxed text-muted-foreground">{t('ifcrender.aiConceptImagesCanChange')}</p>
      {(notice || saveFailed) && <div role="alert" className="sticky top-0 z-10 rounded-md border bg-background p-2 font-medium text-destructive">
        {saveFailed && <p>{t('ifcrender.localSaveFailedDownloadThe')}</p>}
        {notice && <p>{notice}</p>}
      </div>}
      {busy && <output className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-background py-2">{status}
        <Button size="sm" variant="outline" onClick={session.cancel}>{t('ifcrender.cancel')}</Button>
      </output>}
      <fieldset className="min-w-0 space-y-3" disabled={!!busy}>
        {tab === 'generate' && step === 'compose' && <>
          {(world || returnWorld) && <div className="flex flex-wrap items-center gap-3 text-sm">
            {t('ifcrender.worldImageryStaysOutOf')}
            <Button variant="outline" onClick={() => {
              useViewerStore.getState().setCesiumEnabled(!world);
              setReturnWorld(world);
              setNotice('');
              if (!world) select('local');
            }}>{world ? t('ifcrender.exitWorldToCompose') : t('ifcrender.returnToWorld')}</Button>
          </div>}
          {parent && <div className="text-sm">{t('ifcrender.refiningAPreviousResult')} ·{' '}
            <Button variant="link" size="sm" onClick={() => setParent(undefined)}>{t('ifcrender.useSourceOnly')}</Button></div>}
          <Compose {...{ source, options, capture, brief }} patch={update => setBrief(old => ({ ...old, ...update }))} refining={!!parent}
            reference={file => void run('prepare', async ({ signal }) => {
              const reference = await prepareImage(file, 'reference');
              signal.throwIfAborted();
              setBrief(old => ({ ...old, reference }));
            })} />
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button size="sm" className="w-full" disabled={world || !source || (!!parent && !hasRefinement)} onClick={review}>
              {t('ifcrender.reviewInputs')}
            </Button>
          </div>
        </>}
        {tab === 'generate' && step === 'review' && prepared && <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button size="sm" variant="outline" onClick={() => setStep('compose')}>{t('ifcrender.editShot')}</Button>
            <SegmentedControl<'app' | 'api'> label={t('ifcrender.generationMethod')} size="sm"
              className="w-full flex-wrap" value={manual ? 'app' : 'api'}
              options={[{ value: 'app', label: t('ifcrender.geminiAppManual') }, { value: 'api', label: 'Gemini API' }]}
              onValueChange={v => { setConsent(false); setNotice(''); setManual(v === 'app'); }} />
          </div>
          {state === 'blocked' && <p role="alert">{source?.guide ? t('ifcrender.theSelectionOrViewChanged') : t('ifcrender.retakeRequired')}</p>}
          {state !== 'blocked' && (!manual || (state === 'changed' && !keep)) && <Review images={prepared.images} prompt={prepared.prompt} />}
          {state === 'changed' && <Checkbox checked={keep} onCheckedChange={value => { setConsent(false); setKeep(value); }}
            label={t('ifcrender.theViewChangedUseThe')} />}
          {(state === 'ready' || (state === 'changed' && keep)) && <>
          {manual && containsKey ? <p role="alert">{t('ifcrender.googleErrorSecret')}</p> : manual ? <ManualHandoff images={prepared.images} prompt={prepared.prompt} onImport={importResult} /> : <>
            <div className="grid gap-3">
              <KeyField value={key} change={v => { setConsent(false); session.setKey(v); }} />
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-1">
                  <Choice label={t('ifcrender.model')} value={model} choices={[['flash','Flash'],['pro','Pro']]} change={v => { setConsent(false); setModel(v); }} />
                  <Choice label={t('ifcrender.resolution')} value={resolution} choices={[['1K','1K'],['2K','2K'],['4K','4K']]} change={v => { setConsent(false); setResolution(v); }} />
                  <Choice label={t('ifcrender.images')} value={count} choices={[['1','1'],['2','2'],['3','3']]} change={v => { setConsent(false); setCount(v); }} />
                </div>
                <Checkbox checked={save} onCheckedChange={value => { setConsent(false); setSave(value); }} label={t('ifcrender.saveInputsAndResultsIn')} />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
              <p className="max-w-lg text-xs">{t('ifcrender.sendTheImagesAndBrief')}</p>
              <Checkbox checked={consent} onCheckedChange={setConsent} label={t('ifcrender.consent')} />
              <Button className="w-full" size="sm" disabled={!key.trim() || !consent} onClick={generate}>
                {t('ifcrender.generate')} · {count} {count === '1' ? t('ifcrender.paidRequest') : t('ifcrender.paidRequests')}
              </Button>
            </div>
          </>}
          </>}
        </>}
        {tab === 'results' && <Gallery results={results} onRefine={record => reuse(record, true)} onReuse={record => reuse(record, false)}
          onDiscard={removal => {
            if (parent && removal.ids.includes(parent.id)) setParent(undefined);
            setResults(old => afterRemoval(old, removal));
          }}
          onRestore={record => {
            if (restoreShotCamera(record.shot)) select('local');
            else setNotice(t('ifcrender.reopenTheOriginalModelSession'));
          }} />}
      </fieldset>
  </TabsContent>;
}
