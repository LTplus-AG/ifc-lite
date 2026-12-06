/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reconcile two captured runs of one analysis across the current comparison
 * (#6921). The user captures completed native runs (a run over both
 * revisions can serve as base and head), picks a base and a head run, and
 * gets either new / resolved / persisting / changed / not-evaluated findings
 * or an explicit refusal listing every incompatibility. Nothing is re-run.
 * An outcome is shown only for the base/head pair it was computed from, and
 * is withdrawn once a model edit postdates one of its runs. A captured run
 * can be saved and reopened in a later session (#7370).
 */

import { Suspense, useMemo, useRef, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatLocaleDate } from '@/i18n/intlFormat';
import { useViewerStore } from '@/store';
import type { CompareResult } from '@/store/slices/compareSlice';
import { captureClashRun, captureValidationRun, currentReconciliationOf } from '@/lib/compare/compare-analysis-state';
import { savedReconciliationOf } from '@/lib/compare/compare-reconcile-state';
import type { CapturedRun, RunKind } from '@/lib/compare/run-reconcile-types';
import { ReconcileOutcomeView } from './ReconcileOutcomeView';
import { useReconciliationFocus } from '@/lib/panels/evidence-focus';
import { saveAnalysisRun } from '@/lib/compare/saved-analysis-runs';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';

// Lazy (#7370): the saved-run list and the save/reopen binding load only once this section is shown,
// keeping them out of the first-paint bundle.
const CompareSavedRuns = lazyChunk(() => import('./CompareSavedRuns').then(m => ({ default: m.CompareSavedRuns })));
const loadBinding = () => import('@/lib/compare/saved-analysis-run-binding');

const SAVE_MESSAGES = {
  saved: 'compareAnalysis.reconcile.saved', saveFailed: 'compareAnalysis.reconcile.saveFailed',
  saveModelClosed: 'compareAnalysis.reconcile.saveModelClosed', saveEmpty: 'compareAnalysis.reconcile.saveEmpty',
  saveSourceUnknown: 'compareAnalysis.reconcile.saveSourceUnknown',
} as const satisfies Record<string, TranslationKey>;
type SaveMessage = keyof typeof SAVE_MESSAGES;

function RunSelect({ label, runs, value, onChange, describe }: {
  label: string; runs: CapturedRun[]; value: string; onChange: (id: string) => void; describe: (run: CapturedRun) => string;
}) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}
        className="w-full rounded border border-border bg-transparent px-2 py-1 text-foreground min-w-0">
        {runs.map(run => <option key={run.id} value={run.id}>{describe(run)}</option>)}
      </select>
    </>
  );
}

export function CompareReconcileSection({ result }: { result: CompareResult }) {
  const { t, locale } = useTranslation();
  const models = useViewerStore(s => s.models);
  const captures = useViewerStore(s => s.compareRunCaptures);
  const hasClash = useViewerStore(s => !!(s.clashRawResult ?? s.clashResult));
  const hasValidation = useViewerStore(s => !!s.idsValidationReport);
  const stored = useViewerStore(s => s.compareReconciliation);
  const stale = useViewerStore(s => currentReconciliationOf(s)?.stale ?? false);
  const focus = useReconciliationFocus(s => s.record);
  const [kind, setKind] = useState<RunKind>('clash');
  const [picked, setPicked] = useState<{ base?: string; head?: string }>({});
  const [saveMessage, setSaveMessage] = useState<{ key: SaveMessage; model?: string } | null>(null);
  // Bumped when the analysis kind changes: a save still running reports only to the view it started in.
  const saveView = useRef(0);

  const focusInputs = { focus, stored, result };
  const [seenFocus, setSeenFocus] = useState<typeof focusInputs>();
  if (seenFocus?.focus !== focus || seenFocus?.stored !== stored || seenFocus?.result !== result) {
    setSeenFocus(focusInputs);
    const outcome = stored?.comparison === result ? stored.outcome : null;
    if (focus && outcome?.ok && outcome.baseRunId === focus.baseRunId && outcome.headRunId === focus.headRunId
      && outcome.findings.some(row => row.identity === focus.identity)) {
      setKind(outcome.kind);
      setPicked({ base: focus.baseRunId, head: focus.headRunId });
    }
  }

  const runs = useMemo(() => captures.filter(run => run.kind === kind), [captures, kind]);
  // Newest first: the head defaults to the latest capture, the base to the one before it (or the same run).
  const headId = runs.some(r => r.id === picked.head) ? picked.head! : runs[0]?.id ?? '';
  const baseId = runs.some(r => r.id === picked.base) ? picked.base! : runs[1]?.id ?? runs[0]?.id ?? '';
  const outcome = stored && stored.comparison === result && stored.outcome.kind === kind
    && stored.outcome.baseRunId === baseId && stored.outcome.headRunId === headId ? stored.outcome : null;
  const canCapture = kind === 'clash' ? hasClash : hasValidation;

  const describe = (run: CapturedRun) => t('compareAnalysis.reconcile.runLabel', {
    time: formatLocaleDate(locale, new Date(run.capturedAt), { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    models: run.modelIds ? run.modelIds.map(id => models.get(id)?.name ?? id).join(', ') : t('compareAnalysis.reconcile.modelsUnknown'),
  });

  const capture = () => {
    const state = useViewerStore.getState();
    const run = kind === 'clash' ? captureClashRun(state) : captureValidationRun(state);
    if (!run) return;
    const id = state.addCompareRunCapture(run);
    // The new run becomes the head; the base stays the run shown as base before it (or the new run when none was).
    setPicked(p => ({ base: p.base ?? (baseId || id), head: id }));
  };

  const save = async () => {
    const head = runs.find(r => r.id === headId);
    if (!head) return;
    const view = saveView.current;
    const report = (message: { key: SaveMessage; model?: string } | null) => { if (saveView.current === view) setSaveMessage(message); };
    let binding: Awaited<ReturnType<typeof loadBinding>>;
    try { binding = await loadBinding(); }
    catch (error) { console.warn('[Compare] Saved-run code could not be loaded', error); report({ key: 'saveFailed' }); return; }
    // Read the models only once the code is here: they may have changed while it loaded.
    const portable = binding.portableAnalysisRun(head, useViewerStore.getState());
    if (!portable.ok) {
      report(portable.reason === 'sourceUnknown'
        ? { key: 'saveSourceUnknown', model: portable.model || t('compareAnalysis.reconcile.unnamedModel') }
        : { key: portable.reason === 'modelClosed' ? 'saveModelClosed' : 'saveEmpty' });
      return;
    }
    report(null);
    void saveAnalysisRun(portable.saved).then(saved => report({ key: saved ? 'saved' : 'saveFailed' }));
  };

  const reconcile = () => {
    const state = useViewerStore.getState();
    const base = runs.find(r => r.id === baseId), head = runs.find(r => r.id === headId);
    if (!base || !head) return;
    state.setCompareReconciliation(savedReconciliationOf(state, base, head));
  };

  return (
    <div className="space-y-2 text-xs">
      <SegmentedControl size="sm" label={t('compareAnalysis.reconcile.kindLabel')} value={kind}
        onValueChange={value => { setKind(value); setPicked({}); saveView.current++; setSaveMessage(null); }}
        options={[{ value: 'clash', label: t('compareAnalysis.reconcile.kind.clash') },
          { value: 'validation', label: t('compareAnalysis.reconcile.kind.validation') }]} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!canCapture} onClick={capture}>
          {t('compareAnalysis.reconcile.capture')}
        </Button>
        {!canCapture && (
          <span className="text-muted-foreground">
            {t(kind === 'clash' ? 'compareAnalysis.reconcile.captureNoClash' : 'compareAnalysis.reconcile.captureNoValidation')}
          </span>
        )}
      </div>
      {runs.length === 0 ? (
        <p className="text-muted-foreground">{t('compareAnalysis.reconcile.none')}</p>
      ) : (
        <>
          <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5">
            <RunSelect label={t('compareAnalysis.reconcile.baseRun')} runs={runs} value={baseId}
              onChange={id => setPicked(p => ({ ...p, base: id }))} describe={describe} />
            <RunSelect label={t('compareAnalysis.reconcile.headRun')} runs={runs} value={headId}
              onChange={id => setPicked(p => ({ ...p, head: id }))} describe={describe} />
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={reconcile}>{t('compareAnalysis.reconcile.run')}</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void save()}>{t('compareAnalysis.reconcile.save')}</Button>
            <IconButton size="icon-sm" label={t('compareAnalysis.reconcile.remove')}
              onClick={() => useViewerStore.getState().removeCompareRunCapture(headId)}>
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </div>
          {saveMessage && <p aria-live="polite" className="text-muted-foreground">{t(SAVE_MESSAGES[saveMessage.key], { model: saveMessage.model ?? '' })}</p>}
        </>
      )}
      {/* A reopened run is an earlier run, so it becomes the base; the head stays the run shown as head, if any. */}
      <ChunkErrorBoundary label="Saved runs">
        <Suspense fallback={null}>
          <CompareSavedRuns kind={kind} onReopen={id => setPicked({ base: id, head: headId && headId !== id ? headId : undefined })} />
        </Suspense>
      </ChunkErrorBoundary>
      {outcome && (stale
        ? <p aria-live="polite" className="text-warn">{t('compareAnalysis.reconcile.stale')}</p>
        : <ReconcileOutcomeView outcome={outcome} />)}
    </div>
  );
}
