/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/i18n/catalogues/bcf.register';
import '@/i18n/catalogues/validation.register';
import { assistantLibrary, useAssistantLibrary } from '@/lib/assistant/library';
import { clashGroupLibrary, useClashGroupLibrary } from '@/lib/clash/group-workspace';
import { idsStudioDraftLibrary, useIdsStudioDraftLibrary } from '@/lib/ids-studio/draft-library';
import { decodeBcfProject, encodeBcfProject } from '@/lib/bcf-project/project-codec';
import { bcfDraftLibrary, useBcfDraftLibrary } from '@/lib/bcf-drafts/draft-library';
import { bcfOutboxLibrary, initializeBcfOutbox, useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { modelChangeLibrary, useModelChangeReceipts } from '@/lib/actions/receipts';
import { clashGroupApplicationLibrary, useClashGroupApplications } from '@/lib/clash/group-applications';
import { reviewWorkspaceLibrary, useReviewWorkspaces } from '@/lib/review/workspace';
import { semanticReviewLibrary, useSemanticReviews } from '@/lib/semantic/assist/library';
import { assistantRecipeLibrary, useAssistantRecipes } from '@/lib/assistant/reuse/recipe-library';
import { assistantPreferencesLibrary, useAssistantPreferences } from '@/lib/assistant/reuse/preferences';
import { analysisRunLibrary, useSavedAnalysisRuns } from '@/lib/compare/saved-analysis-runs';
import { useRef, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { DisclosureSummary, DISCLOSURE_GROUP } from '@/components/ui/disclosure';
import { toast } from '@/components/ui/toast';
import { downloadFile } from '@/lib/export/download';
import { estimateBrowserStorage, storagePersistence } from '@/lib/storage/browser-storage';
import type { ContentCommitReceipt } from '@/lib/storage/content-library';
import type { ContentStatus } from '@/lib/storage/content-library';
import { cleanupContentLegacy, ContentImportFailure, createContentBackup, importContentBackup, parseContentBackup, readBackupDrafts,
  readContentRecovery, retryContentDrafts, retryContentImports, retryLocalWorkImport, type LocalWorkImportResult } from '@/lib/storage/content-backup';
import { stageContentDrafts } from '@/lib/storage/content-backup-drafts';
import { loadSavedFilters } from '@/lib/search/saved-filters';
import { encodeContentBackup } from '@/lib/storage/content-backup';
import type { StandaloneArtifactLibraries } from '@/lib/storage/artifact-backup';
import { currentLensDefinitions, currentListDefinitions, importArtifactLibraries } from '@/lib/storage/artifact-backup-import';

import { readLocalWorkBackup, type LocalWorkBackup } from '@/lib/storage/local-work-backup';
import { canRestoreLocalWork, hasUnsavedLocalWork, readUnsavedLocalWorkDrafts, refreshRestoredLocalWork } from '@/lib/storage/local-work-refresh';

const messages = {
  quota: 'contentStorage.quota', unavailable: 'contentStorage.unavailable',
  conflict: 'contentStorage.conflict', invalid: 'contentStorage.invalid',
} as const satisfies Record<string, TranslationKey>;
const visibleLibraries = (requireComplete = false) => {
  const state = useViewerStore.getState();
  return { filters: loadSavedFilters(), lists: currentListDefinitions(requireComplete), lenses: currentLensDefinitions(requireComplete),
    validation: state.savedValidationReports, comparison: state.savedComparisons, document: state.documents, clashReports: state.savedClashReports,
    assistant: useAssistantLibrary.getState().entries, clashGroups: useClashGroupLibrary.getState().entries,
    idsStudioDrafts: useIdsStudioDraftLibrary.getState().entries,
    bcfDrafts: useBcfDraftLibrary.getState().entries, bcfOutbox: useBcfOutbox.getState().entries,
    modelChanges: useModelChangeReceipts.getState().entries, clashGroupApplications: useClashGroupApplications.getState().entries, reviewWorkspaces: useReviewWorkspaces.getState().entries,
    semanticReviews: useSemanticReviews.getState().entries, assistantRecipes: useAssistantRecipes.getState().entries, assistantPreferences: useAssistantPreferences.getState().entries,
    analysisRuns: useSavedAnalysisRuns.getState().entries };
};

async function flushOpenIdsDrafts(): Promise<boolean> {
  if (!useViewerStore.getState().idsStudioRuntime) return true;
  return (await import('@/lib/ids-studio/draft-viewer')).flushIdsDrafts();
}

/** Per-library save status; backup includes all user-content libraries and unsaved drafts. */
export function ContentStorageNotice({ status, retry, restore }: {
  status: ContentStatus; retry: () => Promise<boolean>; restore: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [persistence, setPersistence] = useState<Awaited<ReturnType<typeof storagePersistence.read>>>();
  const [requestingPersistence, setRequestingPersistence] = useState(false);
  const [estimate, setEstimate] = useState<StorageEstimate>();
  const mib = (value: number | undefined) => value === undefined ? t('contentStorage.unknown') : (value / 1024 / 1024).toFixed(1);
  const librariesLoading = useViewerStore(state => [state.documentsStorage, state.validationReportsStorage, state.savedComparisonsStorage, state.savedClashReportsStorage]
    .some(library => library.phase === 'loading'));
  const assistantLoading = useAssistantLibrary(s => s.status.phase === 'loading');
  const clashGroupsLoading = useClashGroupLibrary(s => s.status.phase === 'loading');
  const idsDraftsLoading = useIdsStudioDraftLibrary(s => s.status.phase === 'loading');
  const draftsLoading = useBcfDraftLibrary(s => s.status.phase === 'loading');
  const outboxLoading = useBcfOutbox(s => s.status.phase === 'loading');
  const bcfLoading = draftsLoading || outboxLoading;
  // Receipts are exported too: a backup taken while they load would silently omit them.
  const changeReceiptsLoading = useModelChangeReceipts(s => s.status.phase === 'loading');
  const groupReceiptsLoading = useClashGroupApplications(s => s.status.phase === 'loading');
  // Review decisions are exported too; an export while they load would carry an empty review.
  const reviewsLoading = useReviewWorkspaces(s => s.status.phase === 'loading');
  const semanticReviewsLoading = useSemanticReviews(s => s.status.phase === 'loading');
  const recipesLoading = useAssistantRecipes(s => s.status.phase === 'loading');
  const preferencesLoading = useAssistantPreferences(s => s.status.phase === 'loading');
  // Saved analysis runs are exported too; an export while they load would omit them.
  const analysisRunsLoading = useSavedAnalysisRuns(s => s.status.phase === 'loading');
  const receiptsLoading = changeReceiptsLoading || groupReceiptsLoading || reviewsLoading || semanticReviewsLoading || analysisRunsLoading;
  const input = useRef<HTMLInputElement>(null);
  const busy = useViewerStore(state => state.contentStorageActionBusy);
  const busyNow = () => useViewerStore.getState().contentStorageActionBusy;
  const artifactsPending = useViewerStore(state => state.pendingStandaloneArtifactImport !== null);
  const pendingArtifacts = () => useViewerStore.getState().pendingStandaloneArtifactImport;
  const saveArtifacts = (libraries: StandaloneArtifactLibraries, pendingLocal: LocalWorkBackup) => {
    const outcome = importArtifactLibraries(libraries);
    const localPending = Object.keys(pendingLocal).length > 0;
    useViewerStore.setState({ pendingStandaloneArtifactImport: outcome.failed.length || localPending
      ? { ...outcome.pending, ...(localPending ? { localWork: pendingLocal } : {}) } : null });
    return { ...outcome, localPending };
  };
  const states = Object.values(status.items);
  const problem = states.find(state => state in messages) as keyof typeof messages | undefined;
  const key = status.phase === 'loading' ? 'contentStorage.loading'
    : problem ? messages[problem] : status.phase === 'unavailable' ? 'contentStorage.unavailable'
      : states.includes('saving') ? 'contentStorage.saving' : states.length ? 'contentStorage.saved' : null;
  const run = async (work: () => Promise<void>) => {
    if (busyNow()) return;
    useViewerStore.setState({ contentStorageActionBusy: true });
    try { await work(); }
    catch (error) {
      console.warn('[User content] Action failed', error);
      toast.error(t('contentStorage.failed', { message: error instanceof Error ? error.message : String(error) }));
    } finally { useViewerStore.setState({ contentStorageActionBusy: false }); }
  };
  const backup = async () => {
    if (pendingArtifacts()) throw new Error(t('contentStorage.artifactsPending'));
    const state = useViewerStore.getState();
    if (!(await flushOpenIdsDrafts())) {
      toast.info(t('idsStudio.drafts.backupIncomplete'));
    }
    await state.initializeBcfAutosave();
    const preserved = await readBackupDrafts();
    const local = readLocalWorkBackup();
    local.drafts.push(...readUnsavedLocalWorkDrafts());
    const project = useViewerStore.getState().bcfProject;
    const encodedProject = project ? encodeBcfProject(project) : undefined;
    if (encodedProject && !encodedProject.ok) toast.error(t('bcf.autosave.backupOmitted'));
    if (!project && ['unreadable', 'unavailable'].includes(useViewerStore.getState().bcfAutosaveStatus)) {
      toast.error(t('bcf.autosave.backupUnreadable'));
    }
    downloadFile(JSON.stringify(encodeContentBackup(createContentBackup(visibleLibraries(true), {
      validation: state.validationReportsStorage, comparison: state.savedComparisonsStorage, document: state.documentsStorage, assistant: useAssistantLibrary.getState().status,
      clashGroups: useClashGroupLibrary.getState().status, bcfDrafts: useBcfDraftLibrary.getState().status,
      idsStudioDrafts: useIdsStudioDraftLibrary.getState().status,
      bcfOutbox: useBcfOutbox.getState().status,
      modelChanges: useModelChangeReceipts.getState().status,
      clashGroupApplications: useClashGroupApplications.getState().status,
      reviewWorkspaces: useReviewWorkspaces.getState().status,
      clashReports: state.savedClashReportsStorage,
      semanticReviews: useSemanticReviews.getState().status,
      assistantRecipes: useAssistantRecipes.getState().status,
      assistantPreferences: useAssistantPreferences.getState().status,
      analysisRuns: useSavedAnalysisRuns.getState().status,
    }, preserved.drafts, encodedProject?.ok ? encodedProject.data : undefined, local)), null, 2), 'ifc-lite-library-backup.json', 'application/json');
    if (!preserved.complete) toast.info(t('contentStorage.draftReadUnavailable'));
    if (!local.complete) toast.info(t('contentStorage.localWorkReadUnavailable'));
  };
  const importFile = async (file: File) => {
    if (pendingArtifacts()) throw new Error(t('contentStorage.artifactsPending'));
    const state = useViewerStore.getState();
    // Opening the clash report library loads its validator, which parsing a backup needs.
    const clashReportsReady = await state.initializeSavedClashReports();
    const parsed = parseContentBackup(await file.text());
    if (parsed.bcfProject !== undefined) {
      await state.initializeBcfAutosave();
      const project = decodeBcfProject(parsed.bcfProject);
      const live = useViewerStore.getState();
      if (live.bcfProject) toast.info(t('bcf.autosave.importConflict'));
      else if (project) {
        live.setBcfProject(project);
        if (!await live.flushBcfAutosave()) toast.error(t('bcf.autosave.importUnsaved'));
      }
    }
    const drafts = parsed.drafts ?? [];
    stageContentDrafts(drafts);
    const initialized = await Promise.all([assistantLibrary.initialize(), clashGroupLibrary.initialize(), idsStudioDraftLibrary.initialize(), bcfDraftLibrary.initialize(), modelChangeLibrary.initialize(), clashGroupApplicationLibrary.initialize(), reviewWorkspaceLibrary.initialize(), semanticReviewLibrary.initialize(), assistantRecipeLibrary.initialize(), assistantPreferencesLibrary.initialize(), analysisRunLibrary.initialize(),
      initializeBcfOutbox(), state.initializeValidationReports(), state.initializeSavedComparisons(), clashReportsReady, state.initializeDocuments()]);
    let count: number, committed: readonly ContentCommitReceipt[] = [];
    let local: LocalWorkImportResult = { restored: [], pending: {}, preserved: 0 };
    try {
      count = await importContentBackup(parsed, visibleLibraries, initialized.every(Boolean), rows => { committed = rows; }, {
        canWrite: canRestoreLocalWork,
        committed: result => { local = result; },
      });
    } catch (error) {
      if (!(error instanceof ContentImportFailure)) throw error;
      // The canonical import plan owns identities, conflicts, deduplication and bindings.
      console.warn('[User content] Import remains in memory', error);
      for (const entry of error.entries.validation) state.stageValidationReport(entry);
      for (const entry of error.entries.comparison) state.stageComparison(entry);
      for (const entry of error.entries.clashReports ?? []) void state.stageClashReport(entry);
      for (const entry of error.entries.assistant ?? []) assistantLibrary.stage(entry.id, entry);
      for (const entry of error.entries.clashGroups ?? []) clashGroupLibrary.stage(entry.id, entry);
      for (const entry of error.entries.idsStudioDrafts ?? []) idsStudioDraftLibrary.stage(entry.id, entry);
      for (const entry of error.entries.bcfDrafts ?? []) bcfDraftLibrary.stage(entry.id, entry);
      for (const entry of error.entries.modelChanges ?? []) modelChangeLibrary.stage(entry.id, entry);
      for (const entry of error.entries.clashGroupApplications ?? []) clashGroupApplicationLibrary.stage(entry.id, entry);
      for (const entry of error.entries.reviewWorkspaces ?? []) reviewWorkspaceLibrary.stage(entry.id, entry);
      for (const entry of error.entries.semanticReviews ?? []) semanticReviewLibrary.stage(entry.id, entry);
      for (const entry of error.entries.assistantRecipes ?? []) assistantRecipeLibrary.stage(entry.id, entry);
      for (const entry of error.entries.assistantPreferences ?? []) assistantPreferencesLibrary.stage(entry.id, entry);
      for (const entry of error.entries.analysisRuns ?? []) analysisRunLibrary.stage(entry.id, entry);
      // Staged outbox records are visible only; dispatch reads committed rows, and these are already blocked.
      for (const entry of error.entries.bcfOutbox ?? []) bcfOutboxLibrary.stage(entry.id, entry);
      for (const entry of error.entries.document) state.stageDocument(entry);
      toast.error(t('contentStorage.importFailed'));
      const hasArtifacts = Boolean(parsed.libraries.filters?.length || parsed.libraries.lists?.length || parsed.libraries.lenses?.length || Object.keys(parsed.libraries.localWork ?? {}).length);
      useViewerStore.setState({ pendingStandaloneArtifactImport: hasArtifacts ? parsed.libraries : null });
      if (drafts.length) toast.error(t('contentStorage.draftsUnsaved', { count: drafts.length }));
      return;
    }
    const artifacts = saveArtifacts(parsed.libraries, local.pending);
    count += artifacts.saved;
    if (artifacts.localPending) toast.error(t('contentStorage.localWorkPending'));
    else if (artifacts.failed.length) toast.error(t('contentStorage.artifactsPending'));
    else toast.success(t('contentStorage.imported', { count }));
    if (drafts.length) toast.info(t('contentStorage.draftsPreserved', { count: drafts.length }));
    if (local.preserved) toast.info(t('contentStorage.localWorkPreserved'));
    // A committed import is never restaged just because refreshing its UI failed.
    try {
      refreshRestoredLocalWork(local.restored);
      const refreshed = await Promise.all([assistantLibrary.refresh(committed), clashGroupLibrary.refresh(committed),
        idsStudioDraftLibrary.refresh(committed), bcfDraftLibrary.refresh(committed), bcfOutboxLibrary.refresh(committed), modelChangeLibrary.refresh(committed), clashGroupApplicationLibrary.refresh(committed), reviewWorkspaceLibrary.refresh(committed), semanticReviewLibrary.refresh(committed), assistantRecipeLibrary.refresh(committed), assistantPreferencesLibrary.refresh(committed), analysisRunLibrary.refresh(committed), state.refreshValidationReports(committed), state.refreshSavedComparisons(committed), state.refreshSavedClashReports(committed), state.refreshDocuments(committed)]);
      if (!refreshed.every(Boolean)) toast.info(t('contentStorage.refreshFailed'));
    }
    catch (error) {
      console.warn('[User content] Import saved but the visible libraries could not refresh', error);
      toast.info(t('contentStorage.refreshFailed'));
    }
  };
  return <div className="shrink-0 px-2 py-1 text-xs" data-content-storage>
    {artifactsPending && <p role="alert">{t(pendingArtifacts()?.localWork ? 'contentStorage.localWorkPending' : 'contentStorage.artifactsPending')}</p>}
    {key && <p role={problem || status.phase === 'unavailable' ? 'alert' : 'status'}>{t(key)}</p>}
    {status.recovered && <p role="alert">{t('contentStorage.recovered')}</p>}
    {(problem || status.phase === 'unavailable') && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
      const saved = await retry();
      if (!saved || !await retryContentImports()) toast.error(t('contentStorage.someUnsaved'));
    })}>{t('validationPanel.history.retrySave')}</Button>}
    <details className={DISCLOSURE_GROUP} onToggle={event => {
      if (!event.currentTarget.open) return;
      void storagePersistence.read().then(setPersistence);
      void estimateBrowserStorage().then(setEstimate);
    }}>
      <DisclosureSummary className="font-medium">{t('contentStorage.controls')}</DisclosureSummary>
      {persistence && <output className="block">{t(`contentStorage.persistence.${persistence.state}`)}</output>}
      {estimate?.usage !== undefined && <p>{t('contentStorage.originUsage', { usage: mib(estimate.usage) })}</p>}
      {estimate?.quota !== undefined && <p>{t('contentStorage.originQuota', { quota: mib(estimate.quota) })}</p>}
      <div className="flex flex-wrap gap-1 py-1">
        <Button size="sm" variant="outline" disabled={busy || artifactsPending || librariesLoading || assistantLoading || clashGroupsLoading || bcfLoading || idsDraftsLoading || receiptsLoading || recipesLoading || preferencesLoading} onClick={() => void run(backup)}>{t('contentStorage.export')}</Button>
        {artifactsPending && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const unfinished = pendingArtifacts();
          if (unfinished && await confirmDialog({ description: t(unfinished.localWork ? 'contentStorage.cancelLocalWorkImportConfirm' : 'contentStorage.cancelArtifactImportConfirm'),
            confirmLabel: t('contentStorage.cancelArtifactImport'), destructive: true }) && pendingArtifacts() === unfinished) {
            useViewerStore.setState({ pendingStandaloneArtifactImport: null });
          }
        })}>{t('contentStorage.cancelArtifactImport')}</Button>}
        {problem && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          if (await confirmDialog({ description: t('contentStorage.restoreConfirm'), destructive: true })) await restore();
        })}>{t('contentStorage.restore')}</Button>}
        <Button size="sm" variant="outline" disabled={busy || artifactsPending} onClick={() => { if (!busyNow() && !pendingArtifacts()) input.current?.click(); }}>{t('contentStorage.import')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const live = useViewerStore.getState();
          const saved = await Promise.all([assistantLibrary.retry(), clashGroupLibrary.retry(), idsStudioDraftLibrary.retry(), bcfDraftLibrary.retry(), bcfOutboxLibrary.retry(), modelChangeLibrary.retry(), clashGroupApplicationLibrary.retry(), reviewWorkspaceLibrary.retry(), semanticReviewLibrary.retry(), assistantRecipeLibrary.retry(), assistantPreferencesLibrary.retry(), analysisRunLibrary.retry(), live.retryDocumentsSave(), live.retryValidationReportsSave(), live.retrySaveComparisons(), live.retrySaveClashReports(), retryContentDrafts()]);
          const studioSaved = await flushOpenIdsDrafts();
          const identitiesSaved = await retryContentImports();
          const unfinished = pendingArtifacts();
          const local = unfinished?.localWork ? await retryLocalWorkImport(unfinished.localWork, canRestoreLocalWork) : null;
          const artifacts = unfinished ? saveArtifacts(unfinished, local?.pending ?? {}) : null;
          if (local) {
            refreshRestoredLocalWork(local.restored);
            if (local.preserved) toast.info(t('contentStorage.localWorkPreserved'));
          }
          if (saved.every(Boolean) && studioSaved && identitiesSaved && !artifacts?.failed.length && !artifacts?.localPending && !hasUnsavedLocalWork()) toast.success(t('contentStorage.saved'));
          else toast.error(t('contentStorage.someUnsaved'));
        })}>{t('contentStorage.retryAll')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const originals = await readContentRecovery(() => toast.info(t('contentStorage.recoveryReadIncomplete')));
          downloadFile(JSON.stringify(originals, null, 2), 'ifc-lite-preserved-originals.json', 'application/json');
        })}>{t('contentStorage.recovery')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          if (await confirmDialog({ description: t('contentStorage.cleanupConfirm') })) {
            await cleanupContentLegacy(); toast.success(t('contentStorage.cleaned'));
          }
        })}>{t('contentStorage.cleanup')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const estimate = await estimateBrowserStorage();
          setEstimate(estimate);
          const live = useViewerStore.getState();
          const bytes = new Blob([JSON.stringify([live.documents, live.savedComparisons, live.savedValidationReports, live.savedClashReports])]).size;
          toast.info(t('contentStorage.estimate', { library: mib(bytes), usage: mib(estimate?.usage), quota: mib(estimate?.quota) }));
        })}>{t('contentStorage.checkUsage')}</Button>
        {persistence?.canRequest && <Button size="sm" variant="outline" disabled={requestingPersistence} onClick={async () => {
          setRequestingPersistence(true);
          setPersistence(await storagePersistence.request());
          setRequestingPersistence(false);
        }}>{t('contentStorage.protect')}</Button>}
      </div>
    </details>
    <input ref={input} type="file" accept=".json" className="hidden" aria-label={t('contentStorage.import')}
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void run(() => importFile(file)); }} />
  </div>;
}
