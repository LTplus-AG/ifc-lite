/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/i18n';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useViewerStore } from '@/store';
import { captureShot, restoreShotCamera, shotStatus, type Shot } from '@/lib/ifcrender/capture';
import { takeOpeningAction, useRenderDialog } from '@/lib/ifcrender/launch';
import { compose, initialBrief, type Source } from '@/lib/ifcrender/brief';
import { prepareImage, type PreparedImage } from '@/lib/ifcrender/images';
import { isIfcRenderApiEnabled } from '@/lib/ifcrender/availability';
import { renderBatch, type Request } from '@/lib/ifcrender/job';
import { afterRemoval, type RenderRecord } from '@/lib/ifcrender/library';
import { Choice, KeyField, ManualHandoff, Review } from './Controls';
import { Compose, type Options } from './Compose';
import { Gallery } from './Gallery';

const standard: Options = { trace: false, selection: false, framing: 'current' };
type Step = 'compose' | 'review' | 'gallery';
type Parent = { id: string; image: PreparedImage };
type Task = 'prepare' | 'send';

async function prepareShot(shot: Shot): Promise<Source> {
  const frame = await prepareImage(shot.image, 'source');
  const guide = shot.guide && await prepareImage(shot.guide, 'guide');
  // Persist the exact reviewed inputs so the gallery compares against the pixels Google received.
  return { frame, guide, shot: { ...shot, image: frame.blob, width: frame.width, height: frame.height, guide: guide?.blob } };
}

export default function Studio() {
  const [results, setResults] = useState<RenderRecord[]>([]);
  const project = useViewerStore(s => JSON.stringify([...s.models.keys()]));
  // Keep the tab gallery available, but discard all inputs and credentials on a model swap.
  return <Session key={project} results={results} setResults={setResults} />;
}

function Session({ results, setResults }: {
  results: RenderRecord[];
  setResults: React.Dispatch<React.SetStateAction<RenderRecord[]>>;
}) {
  const { t } = useTranslation();
  const open = useRenderDialog(s => s.open);
  const [step, setStep] = useState<Step>('compose');
  const [source, setSource] = useState<Source>();
  const [options, setOptions] = useState(standard);
  const [parent, setParent] = useState<Parent>();
  const [brief, setBrief] = useState(initialBrief);
  const [key, setKey] = useState('');
  const [model, setModel] = useState<Request['input']['model']>('flash');
  const [resolution, setResolution] = useState<Request['input']['resolution']>('1K');
  const [count, setCount] = useState('1');
  const [save, setSave] = useState(false);
  const apiEnabled = isIfcRenderApiEnabled();
  const [manual, setManual] = useState(true);
  const [busy, setBusy] = useState<Task>();
  const [notice, setNotice] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [state, setState] = useState<ReturnType<typeof shotStatus>>('ready');
  const [keep, setKeep] = useState(false);
  const world = useViewerStore(s => s.cesiumEnabled);
  const [returnWorld, setReturnWorld] = useState(false);
  const runner = useRef<AbortController | null>(null);
  const opened = useRef(false);

  const run = useCallback(async (kind: Task, work: (controller: AbortController) => Promise<void>) => {
    if (runner.current) return;
    const controller = new AbortController();
    runner.current = controller;
    setNotice('');
    setSaveFailed(false);
    setBusy(kind);
    try { await work(controller); }
    catch (err) {
      if (controller.signal.aborted) {
        setNotice(kind === 'send' ? t('ifcrender.cancelledGoogleMayStillBill') : '');
      } else {
        setNotice(err instanceof Error ? err.message : t('ifcrender.cannotCompleteThisAction'));
      }
    } finally {
      runner.current = null;
      setBusy(undefined);
    }
  }, [t]);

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

  // Capture once on the first open, or explicitly from the local Render panel.
  // Reopening an active batch must never replace its results with a new shot.
  function onOpen() {
    const action = takeOpeningAction(opened.current);
    if (action === 'resume') {
      if (step === 'review' && source) {
        setState(shotStatus(source.shot));
        setKeep(false);
      }
      return;
    }
    opened.current = true;
    queueMicrotask(() => {
      if (useRenderDialog.getState().open && !runner.current) {
        capture({ ...standard, trace: action === 'trace' });
      }
    });
  }

  useEffect(() => {
    const leavePage = () => {
      // A cached page can resume with a pending batch that captured the old key.
      runner.current?.abort();
      setKey('');
    };
    window.addEventListener('pagehide', leavePage);
    return () => {
      window.removeEventListener('pagehide', leavePage);
      runner.current?.abort();
    };
  }, []);

  function close() {
    if (busy === 'prepare') runner.current?.abort();
    useRenderDialog.setState({ open: false });
  }

  const prepared = source && compose(source, brief, parent?.image);
  function review() {
    if (!source) return;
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
      setStep('gallery');
    });
  }
  function generate() {
    if (!prepared || !source || manual || !apiEnabled || !key.trim()) return;
    const current = shotStatus(source.shot);
    if (current === 'blocked' || (current === 'changed' && !keep)) {
      setState(current);
      return;
    }
    void run('send', async controller => {
      await renderBatch({
        count: Number(count), allowChanged: keep, input: { ...prepared, model, resolution }, shot: source.shot, parentId: parent?.id, save,
      }, key, controller, (result, storageFailed) => {
        if (storageFailed) setSaveFailed(true);
        setResults(old => [result, ...old]);
        setStep('gallery');
      });
    });
  }
  function reuse(record: RenderRecord, refine: boolean) {
    void run('prepare', async ({ signal }) => {
      const { shot } = record;
      const frame = await prepareImage(shot.image, 'source');
      const guide = shot.guide && await prepareImage(shot.guide, 'guide');
      const previous = refine ? { id: record.id, image: await prepareImage(record.image, 'refinement') } : undefined;
      signal.throwIfAborted();
      setParent(previous);
      setOptions({ ...standard, trace: shot.trace, selection: !!guide });
      setSource({ shot, frame: { ...frame, blob: shot.image }, guide: guide && { ...guide, blob: shot.guide ?? guide.blob } });
      setBrief(initialBrief());
      setCount('1');
      setManual(true);
      setStep('compose');
    });
  }

  const hasRefinement = !!brief.instructions.trim() || !!brief.finish.trim() || !!brief.reference
    || brief.light !== 'viewer' || brief.site !== 'existing' || !brief.useMaterials;
  const status = busy === 'send' ? t('ifcrender.generatingWithGoogle') : t('ifcrender.preparingImage');
  return <Dialog open={open} onOpenChange={value => { if (!value) close(); }}>
    <DialogContent onOpenAutoFocus={onOpen} scrollBody className="max-w-5xl gap-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2 pr-8">
        <DialogTitle className="mr-auto">{t('ribbon.view.ifcrender')}</DialogTitle>
        <Button size="sm" variant={step === 'compose' ? 'secondary' : 'ghost'} disabled={!!busy} onClick={() => setStep('compose')}>
          {t('ifcrender.compose')}
        </Button>
        <Button size="sm" variant={step === 'gallery' ? 'secondary' : 'ghost'} disabled={!!busy} onClick={() => setStep('gallery')}>
          {t('ifcrender.gallery')}
        </Button>
      </div>
      <DialogDescription>{t('ifcrender.aiConceptImagesCanChange')}</DialogDescription>
      {(notice || saveFailed) && <div role="alert" className="text-sm font-medium text-destructive">
        {saveFailed && <p>{t('ifcrender.localSaveFailedDownloadThe')}</p>}
        {notice && <p>{notice}</p>}
      </div>}
      {busy && <output className="flex items-center gap-3">{status}
        <Button size="sm" variant="outline" onClick={() => runner.current?.abort()}>{t('ifcrender.cancel')}</Button>
      </output>}
      <DialogBody>
        <fieldset className="min-w-0 space-y-4" disabled={!!busy}>
          {step === 'compose' && <>
            {(world || returnWorld) && <div className="flex flex-wrap items-center gap-3 text-sm">
              {t('ifcrender.worldImageryStaysOutOf')}
              <Button variant="outline" onClick={() => {
                useViewerStore.getState().setCesiumEnabled(!world);
                setReturnWorld(world);
                setNotice('');
                close();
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
              <Button variant="ghost" onClick={close}>{t('ifcrender.backToModel')}</Button>
              <Button disabled={!source || (!!parent && !hasRefinement)} onClick={review}>
                {t('ifcrender.reviewInputs')}
              </Button>
            </div>
          </>}
          {step === 'review' && prepared && <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button size="sm" variant="outline" onClick={() => setStep('compose')}>{t('ifcrender.editShot')}</Button>
              {apiEnabled && <Choice label={t('ifcrender.generationMethod')} value={manual ? 'app' : 'api'}
                choices={[['api', 'Gemini API'], ['app', t('ifcrender.geminiAppManual')]]} change={v => setManual(v === 'app')} />}
            </div>
            {state === 'blocked' && <p role="alert">{source?.guide ? t('ifcrender.theSelectionOrViewChanged') : t('ifcrender.retakeRequired')}</p>}
            {state !== 'blocked' && <Review images={prepared.images} prompt={prepared.prompt} />}
            {state === 'changed' && <Checkbox checked={keep} onCheckedChange={setKeep}
              label={t('ifcrender.theViewChangedUseThe')} />}
            {(state === 'ready' || (state === 'changed' && keep)) && <>
            {manual || !apiEnabled ? <ManualHandoff prompt={prepared.prompt} onImport={importResult} /> : <>
              <div className="grid gap-4 md:grid-cols-2">
                <KeyField value={key} change={setKey} />
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <Choice label={t('ifcrender.model')} value={model} choices={[['flash','Flash'],['pro','Pro']]} change={setModel} />
                    <Choice label={t('ifcrender.resolution')} value={resolution} choices={[['1K','1K'],['2K','2K'],['4K','4K']]} change={setResolution} />
                    <Choice label={t('ifcrender.images')} value={count} choices={[['1','1'],['2','2'],['3','3']]} change={setCount} />
                  </div>
                  <label className="block text-xs"><Checkbox checked={save} onCheckedChange={setSave} />{' '}
                    {t('ifcrender.saveInputsAndResultsIn')}</label>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                <p className="max-w-lg text-xs">{t('ifcrender.sendTheImagesAndBrief')}</p>
                <Button disabled={!key.trim()} onClick={generate}>
                  {t('ifcrender.generate')} · {count} {count === '1' ? t('ifcrender.paidRequest') : t('ifcrender.paidRequests')}
                </Button>
              </div>
            </>}
            </>}
          </>}
          {step === 'gallery' && <Gallery results={results} onRefine={record => reuse(record, true)} onReuse={record => reuse(record, false)}
            onDiscard={removal => {
              if (parent && removal.ids.includes(parent.id)) setParent(undefined);
              setResults(old => afterRemoval(old, removal));
            }}
            onRestore={record => {
              if (restoreShotCamera(record.shot)) close();
              else setNotice(t('ifcrender.reopenTheOriginalModelSession'));
            }} />}
        </fieldset>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
