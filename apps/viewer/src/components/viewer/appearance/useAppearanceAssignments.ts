/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { trackExportCompleted } from '@/lib/analytics';
import { canResumeAssignmentReview, rememberAssignmentReview, forgetAssignmentReview } from '@/lib/appearance/assignments/session-review.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useViewerStore } from '@/store';
import { downloadBlob, sanitizeFilename } from '@/lib/export/download.js';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { appearanceAssets } from '@/lib/appearance/model-assets.js';
import { createAppearancePlanner } from '@/lib/appearance/planner-worker-client.js';
import { captureAppearanceAssignment, type CapturedAssignment } from '@/lib/appearance/assignments/capture.js';
import { prepareAppearanceAssignments } from '@/lib/appearance/assignments/prepare.js';
import { stageAppearanceAssignments } from '@/lib/appearance/assignments/preview.js';
import { resolveAppearanceAssignments } from '@/lib/appearance/assignments/resolve.js';
import { reviewRestoredAssignment } from '@/lib/appearance/assignments/restore.js';
import { parseAppearanceAssignments, serializeAppearanceAssignments } from '@/lib/appearance/assignments/persistence.js';
import type { AppearanceAssignment } from '@/lib/appearance/assignments/types.js';
import { commitAppearanceAssignments } from '@/lib/appearance/coordinated-command.js';
import { compareNativeAppearancePreview } from '@/lib/appearance/appearance-native-preview';
import type { AppearanceAssetOwner } from '@/lib/appearance/assets.js';
import type { AppearancePanelViewProps } from './types.js';
import { rawMessage, translatedMessage, type LocalizedMessage } from './localized-message.js';
import type { TranslationKey, TranslationParameters } from '@/i18n';

type Prepared = Awaited<ReturnType<typeof prepareAppearanceAssignments>>;
type Staged = ReturnType<typeof stageAppearanceAssignments>;
type Preview = Omit<Staged, 'session'> & { session: Staged['session'] | null };
type Review = Awaited<ReturnType<typeof reviewRestoredAssignment>>;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
class AssignmentValidationError extends Error {
  constructor(readonly key: TranslationKey, readonly params?: TranslationParameters) { super(key); }
}
const localizedError = (error: unknown): LocalizedMessage => error instanceof AssignmentValidationError
  ? translatedMessage(error.key, error.params) : rawMessage(error);

/** Stored recipes are inert. Only this mounted controller holds guarded live
 * snapshots, and restored rows require explicit membership review. */
export function useAppearanceAssignments(base: AppearancePanelViewProps, enabled: boolean) {
  const recipe = useViewerStore(state => state.appearanceAssignments);
  const models = useViewerStore(state => state.models), revision = useViewerStore(state => state.mutationVersion);
  const sources = useViewerStore(state => state.appearanceSources), room = useViewerStore(state => state.collabRoomId);
  const rows = useMemo(() => recipe?.assignments ?? [], [recipe]);
  const live = useRef(new Map<string, CapturedAssignment>());
  const worker = useRef<ReturnType<typeof createAppearancePlanner> | null>(null);
  const applyRun = useAsyncRun();
  const roomBlocked = useRef(false);
  const draft = useRef<{ preparation: Prepared; preview: Preview; owner: AppearanceAssetOwner } | null>(null);
  const [status, setStatus] = useState<AppearancePanelViewProps['status']>('idle');
  const [notice, setNotice] = useState<LocalizedMessage>(() => translatedMessage('appearance.assignments.status.addScopes'));
  const [original, setOriginal] = useState(false);
  const [review, setReview] = useState<Review[] | null>(null);
  const [bindings, setBindings] = useState(new Map<string, { modelId: string; sourceId: string }>());
  const [version, setVersion] = useState(0);
  const { busy, reset: resetApplyRun } = applyRun;
  const releasePreviewResources = useCallback(() => {
    const current = draft.current; draft.current = null;
    if (current) try { current.preview.session?.cancel(); } finally { appearanceAssets.releaseOwner(current.owner); }
  }, []);
  const releasePreview = useCallback(() => { releasePreviewResources(); setOriginal(false); }, [releasePreviewResources]);
  function cancel() {
    applyRun.reset(); releasePreview();
    setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.cancelled'));
  }
  const outcome = applyRun.state;
  const [seenOutcome, setSeenOutcome] = useState(outcome);
  if (seenOutcome !== outcome) {
    setSeenOutcome(outcome);
    if (outcome.kind === 'failed') {
      releasePreviewResources();
      setOriginal(false); setStatus('error'); setNotice(localizedError(outcome.error));
    } else if (outcome.kind === 'cancelled') {
      releasePreviewResources();
      setOriginal(false); setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.cancelled'));
    }
  }
  useEffect(() => {
    if (applyRun.state.kind === 'failed' || applyRun.state.kind === 'cancelled') releasePreviewResources();
  }, [applyRun.state, releasePreviewResources]);
  useEffect(() => {
    worker.current = createAppearancePlanner();
    return () => { worker.current?.dispose(); worker.current = null;
      const current = draft.current; draft.current = null;
      if (current) try { current.preview.session?.cancel(); } finally { appearanceAssets.releaseOwner(current.owner); }
    };
  }, []);
  useEffect(() => {
    const resumable = rows.filter(row => !live.current.has(row.id) && canResumeAssignmentReview(row));
    if (!enabled || !resumable.length) return;
    void run(async signal => {
      if (!worker.current) return;
      for (const row of resumable) {
        const result = await reviewRestoredAssignment({ saved: row, modelId: row.model.modelId,
          sourceId: row.source.id, planner: worker.current, signal });
        signal.throwIfAborted();
        if (!canResumeAssignmentReview(row) || result.sourceModelChanged || result.changes.added.length
          || result.changes.removed.length || result.changes.renumbered.length || result.removedExclusions.length) continue;
        live.current.set(row.id, result.proposed); rememberAssignmentReview(result.proposed);
      }
      signal.throwIfAborted(); setVersion(v => v + 1); setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.reviewedRestored'));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- opening the workspace resumes remembered reviews once; `rows` changes on every edit, and `run` would then abort the preview in flight
  }, [enabled]);
  const [seenEnabled, setSeenEnabled] = useState<boolean | null>(null);
  if (seenEnabled !== enabled) {
    setSeenEnabled(enabled);
    if (!enabled) {
      setOriginal(false); setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.cancelled'));
    }
  }
  useEffect(() => { if (!enabled) { resetApplyRun(); releasePreviewResources(); } }, [enabled, resetApplyRun, releasePreviewResources]);
  const assignmentWatch = [models, revision, sources, room, applyRun.busy] as const;
  const [seenAssignmentWatch, setSeenAssignmentWatch] = useState<typeof assignmentWatch | null>(null);
  const assignmentWatchChanged = seenAssignmentWatch === null
    || assignmentWatch.some((value, index) => !Object.is(value, seenAssignmentWatch[index]));
  const pendingRelease = useRef<'room' | 'stale' | null>(null);
  if (assignmentWatchChanged) {
    setSeenAssignmentWatch(assignmentWatch);
    pendingRelease.current = null;
    if (rows.length && status !== 'applying') {
      if (room) {
        roomBlocked.current = true;
        pendingRelease.current = 'room';
        releasePreviewResources();
        setOriginal(false); setStatus('stale'); setNotice(translatedMessage('appearance.assignments.status.leaveRoom'));
      } else {
        try {
          const stale: string[] = [];
          for (const row of rows) {
            try { live.current.get(row.id)?.validate(); }
            catch (error) { live.current.delete(row.id); stale.push(message(error)); }
          }
          if (stale.length) { setVersion(v => v + 1); throw new Error(stale[0]); }
          draft.current?.preparation.validate();
          if (roomBlocked.current) {
            roomBlocked.current = false; setStatus('idle');
            setNotice(translatedMessage('appearance.assignments.status.changed'));
          }
        } catch (error) {
          roomBlocked.current = false;
          pendingRelease.current = 'stale';
          releasePreviewResources();
          setOriginal(false); setStatus('stale');
          setNotice(translatedMessage('appearance.assignments.status.stale', { reason: message(error) }));
        }
      }
    }
  }
  useEffect(() => {
    const kind = pendingRelease.current;
    if (!kind) return;
    pendingRelease.current = null;
    if (kind === 'room') resetApplyRun();
    releasePreviewResources();
  }, [models, revision, sources, room, busy, resetApplyRun, releasePreviewResources]);

  function save(next: AppearanceAssignment[]) {
    if (next.length) resolveAppearanceAssignments(next);
    releasePreview(); setReview(null);
    useViewerStore.getState().saveAppearanceAssignments(next.length ? { version: 1, assignments: next } : null);
    setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.changed'));
  }
  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    await applyRun.restart(async ({ signal }) => {
      setStatus('preparing');
      await operation(signal);
    });
  }

  function add() {
    base.onDiscard(); releasePreview();
    void run(async signal => {
      if (!base.modelId || !base.sourceId || !worker.current) throw new AssignmentValidationError('appearance.assignments.validation.chooseScope');
      const previous = rows.find(row => row.model.modelId === base.modelId);
      const captured = await captureAppearanceAssignment({ modelId: base.modelId, sourceId: base.sourceId,
        slotId: previous?.model.slotId ?? crypto.randomUUID(), scope: base.scope, settings: base.settings,
        planner: worker.current, signal, previousSnapshot: previous ? live.current.get(previous.id)?.snapshot : undefined });
      signal.throwIfAborted();
      save([...rows, captured.assignment]); live.current.set(captured.assignment.id, captured); rememberAssignmentReview(captured); setVersion(v => v + 1);
    });
  }
  function change(id: string, edit: (row: AppearanceAssignment) => AppearanceAssignment) {
    if (busy) return;
    const next = rows.map(row => row.id === id ? edit(structuredClone(row)) : row);
    const previous = live.current.get(id), changed = next.find(row => row.id === id);
    save(next); if (previous && changed) { const updated = { ...previous, assignment: changed }; live.current.set(id, updated); rememberAssignmentReview(updated); }
  }
  function previewAll() {
    releasePreview();
    void run(async signal => {
      const planner = worker.current, renderer = getGlobalRenderer();
      if (!planner || !renderer) throw new AssignmentValidationError('appearance.assignments.validation.rendererNotReady');
      const captured = rows.map(row => {
        const bound = live.current.get(row.id);
        if (!bound) throw new AssignmentValidationError('appearance.assignments.validation.reviewBeforePreview', {
          modelName: row.model.name, sourceName: row.source.name,
        });
        bound.validate(); return { ...bound, assignment: row };
      });
      const owner: AppearanceAssetOwner = { kind: 'draft', id: crypto.randomUUID() };
      let adopted = false;
      try {
        const preparation = await prepareAppearanceAssignments({ captured, planner, owner, signal,
          onProgress: (done, total) => { if (!signal.aborted) setNotice(translatedMessage('appearance.assignments.status.preparing', { done, total })); } });
        signal.throwIfAborted();
        const preview = stageAppearanceAssignments(preparation, captured, renderer);
        draft.current = { preparation, preview, owner }; adopted = true;
        const converted = preparation.steps.reduce((sum, step) => sum + (step.plan.conversions?.length ?? 0), 0);
        setStatus('ready'); setNotice(translatedMessage(converted
          ? 'appearance.assignments.status.previewReadyConverted' : 'appearance.assignments.status.previewReady',
        { count: preparation.snapshots.size, converted }));
      } finally { if (!adopted) appearanceAssets.releaseOwner(owner); }
    });
  }
  function compare(showOriginal: boolean) {
    const current = draft.current, renderer = getGlobalRenderer(); if (!current || !renderer) return;
    try {
      current.preparation.validate();
      current.preview.session = compareNativeAppearancePreview(
        renderer, [...current.preview.groups.values()].flat(), current.preview.session, showOriginal,
      );
      setOriginal(showOriginal);
    } catch (error) { releasePreview(); setStatus('stale'); setNotice(rawMessage(error)); }
  }
  async function apply() {
    const current = draft.current, renderer = getGlobalRenderer();
    const session = current?.preview.session;
    if (!current || !renderer || !session || status !== 'ready') return;
    await applyRun.start(async ({ signal, isCurrent }) => {
      setStatus('applying');
      const result = await commitAppearanceAssignments(current.preparation, renderer, session, current.preview.groups,
        { signal, onProgress: phase => { if (isCurrent()) setNotice(translatedMessage(phase === 'preparing'
          ? 'appearance.assignments.status.preparingChanges' : 'appearance.assignments.status.saving')); } });
      if (!isCurrent()) return;
      draft.current = null; appearanceAssets.releaseOwner(current.owner); live.current.clear(); rows.forEach(forgetAssignmentReview);
      setStatus('idle'); setVersion(v => v + 1); setNotice(translatedMessage(result.observerFailed
        ? 'appearance.assignments.status.appliedObserverFailed' : 'appearance.assignments.status.applied'));
    });
  }

  function binding(row: AppearanceAssignment) { return bindings.get(row.id) ?? { modelId: row.model.modelId, sourceId: row.source.id }; }
  function setBinding(id: string, patch: { modelId?: string; sourceId?: string }) {
    if (busy) return;
    const row = rows.find(item => item.id === id); if (!row) return;
    setReview(null);
    setBindings(current => {
      const next = new Map(current);
      for (const item of rows) {
        const previous = current.get(item.id) ?? { modelId: item.model.modelId, sourceId: item.source.id };
        if (patch.modelId !== undefined && item.model.slotId === row.model.slotId) next.set(item.id, { ...previous, modelId: patch.modelId });
      }
      if (patch.sourceId !== undefined) next.set(id, { ...(next.get(id) ?? binding(row)), sourceId: patch.sourceId });
      return next;
    });
  }
  function canReview(id: string) {
    const row = rows.find(item => item.id === id); if (!row) return false;
    return rows.filter(item => item.model.slotId === row.model.slotId).every(item => {
      const chosen = binding(item); return models.has(chosen.modelId) && sources.some(source => source.id === chosen.sourceId);
    });
  }
  function reviewRow(id: string) {
    releasePreview(); setReview(null);
    void run(async signal => {
      const saved = rows.find(row => row.id === id); if (!saved || !worker.current) return;
      const modelId = binding(saved).modelId;
      const proposed: Review[] = [];
      // A model revision is one binding: refresh all its rows together, while
      // preserving every original source and presenting each membership delta.
      for (const row of rows.filter(item => item.model.slotId === saved.model.slotId)) {
        proposed.push(await reviewRestoredAssignment({ saved: row, modelId,
          sourceId: binding(row).sourceId, planner: worker.current, signal }));
      }
      signal.throwIfAborted();
      setReview(proposed); setStatus('idle'); setNotice(translatedMessage('appearance.assignments.status.reviewMembership'));
    });
  }
  function acceptReview() {
    if (!review) return;
    try {
      for (const item of review) item.proposed.validate();
      const reviewed = new Map(review.map(item => [item.proposed.assignment.id, item.proposed]));
      save(rows.map(row => reviewed.get(row.id)?.assignment ?? row));
      for (const [id, proposed] of reviewed) { live.current.set(id, proposed); rememberAssignmentReview(proposed); }
      setVersion(v => v + 1);
    } catch (error) { setStatus('error'); setNotice(rawMessage(error)); }
  }
  function restore(file: File) {
    if (file.size > 4 * 1024 * 1024) { setStatus('error'); setNotice(translatedMessage('appearance.assignments.status.recipeTooLarge')); return; }
    void run(async signal => {
      const restored = parseAppearanceAssignments(await file.text()); signal.throwIfAborted();
      rows.forEach(forgetAssignmentReview); restored.assignments.forEach(forgetAssignmentReview);
      save(restored.assignments); setBindings(new Map()); live.current.clear(); setVersion(v => v + 1);
      setNotice(translatedMessage('appearance.assignments.status.recipeRestored'));
    });
  }
  function download() {
    try {
      downloadBlob(new Blob([serializeAppearanceAssignments(rows)], { type: 'application/json' }),
        `${sanitizeFilename('appearance-assignments')}.json`);
      trackExportCompleted({ format: 'json', surface: 'appearance_panel' });
    } catch (error) { setStatus('error'); setNotice(rawMessage(error)); }
  }
  const resolved = useMemo(() => rows.length ? resolveAppearanceAssignments(rows) : [], [rows]);
  return { rows, busy, status, notice, original, review, version, resolved, add, change, previewAll, compare, apply, cancel,
    reviewRow, acceptReview, restore, download, binding, setBinding, canReview,
    bound(id: string) { return live.current.has(id); },
    remove(id: string) { const row = rows.find(row => row.id === id); if (row) forgetAssignmentReview(row); save(rows.filter(row => row.id !== id)); live.current.delete(id); },
    move(id: string, direction: -1 | 1) { const next = [...rows], index = next.findIndex(row => row.id === id), target = index + direction;
      if (index >= 0 && target >= 0 && target < next.length) { [next[index], next[target]] = [next[target], next[index]]; save(next); } },
    hasPreview: !!draft.current,
    targetModelIds: [...(draft.current?.preparation.snapshots.keys() ?? [])],
    blockedReason: room ? translatedMessage('appearance.assignments.status.leaveRoom') : undefined,
    affectedCount: resolved.reduce((sum, row) => sum + row.productIds.length, 0),
  };
}
