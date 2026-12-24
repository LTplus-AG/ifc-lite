/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { isUnconfirmedCacheContent } from '@/hooks/ingest/cacheRevalidation';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import type { useIfcLoader } from '@/hooks/useIfcLoader';
import { useTranslation } from '@/i18n';
import { collectChangedModels } from '@/lib/export/model-changes';
import { unexportedEdits } from '@/lib/export/unexported-edits';
import { isFederationRebuilding, isNativeWorkflowBusy, startWorkflowRun } from '@/lib/flow/run-session';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { captureModelTags, restoreModelTags } from '@/lib/model-tags/carry-over';
import { cacheFileBlobs, recordRecentFiles } from '@/lib/recent-files';
import { modelsAwaitingRefreshRetry, offerRefreshRetry, refreshSession, reportRefreshRetried } from '@/lib/refresh-retry';
import { readFreshFile } from '@/services/file-system-access';
import { useViewerStore, type FederatedModel } from '@/store';
import { modelHasMutationFootprint } from '@/store/slices/modelSlice.lifecycle';
import { hasPendingScheduleEdits } from '@/store/slices/pending-outside-view';
import { countGeneratedTasks } from '@/store/slices/schedule-edit-helpers';

type Target = FederatedModel & { sourceHandle: FileSystemFileHandle };
interface Read { model: Target; fresh: File }

const quoted = (reads: readonly { model: Target }[]) => reads.map(({ model }) => `"${model.name}"`).join(', ');

/** Unsaved changes per model: property edits, georeference edits and the schedule, edited or generated. */
function unsavedChanges(): Map<string, number> {
  const state = useViewerStore.getState();
  const { models, scheduleTargetModelId } = collectChangedModels(state);
  const counts = new Map(models.map(({ id, changeCount }) => [id, changeCount]));
  // Work that no export can write is not counted there, but it is lost all the same.
  for (const id of state.models.keys()) {
    if (!counts.has(id) && state.mutationViews.get(id)?.hasPendingChanges()) counts.set(id, 1);
    if (id !== scheduleTargetModelId && hasPendingScheduleEdits(state, id)) counts.set(id, (counts.get(id) ?? 0) + (countGeneratedTasks(state.scheduleData) || 1));
  }
  return counts;
}

/** Whether there is unsaved work of a model that is not open. */
function hasWaitingWork(id: string): boolean {
  const state = useViewerStore.getState();
  return state.mutationViews.get(id)?.hasPendingChanges() || state.georefMutations.has(id)
    || (state.scheduleData !== null && hasPendingScheduleEdits(state, id));
}

/** Whether unsaved work of a model that did not load again can still come back with Retry. */
const workAwaitsRetry = () => modelsAwaitingRefreshRetry().some(hasWaitingWork);

/** Whether a file can be read, up to `end`. The browser refuses one that changed or went away after it was handed out. */
async function readable(file: File, end = file.size): Promise<boolean> {
  try {
    const reader = file.slice(0, end).stream().getReader();
    while (!(await reader.read()).done);
    return true;
  } catch (error) {
    console.warn('[refresh] a file could not be read again', error);
    return false;
  }
}

/** The file on disk against the loaded one, over every byte. What cannot be compared counts as changed. */
async function compare({ model, fresh }: Read): Promise<'same' | 'changed' | 'unreadable'> {
  const identity = await placementSourceIdentity(fresh);
  if (isUnconfirmedCacheContent(useViewerStore.getState().models.get(model.id)?.ifcDataStore)) return 'changed';
  if (identity) return identity === model.sourceContentHash ? 'same' : 'changed';
  return await readable(fresh) ? 'changed' : 'unreadable';
}

/** Whether a load left a whole model behind: a failed one can leave its row. */
function isLoaded(modelId: string): boolean {
  const model = useViewerStore.getState().models.get(modelId);
  return model !== undefined && (model.loadState ?? 'complete') === 'complete';
}

/**
 * Drop what names the elements of these models by record number: their edits, the undo history and their schedule.
 * Only once they are closed: a discarded georeference of an open model would be sent to a shared room.
 */
function dropEdits(modelIds: readonly string[], scheduleOwner: string | null): void {
  const state = useViewerStore.getState();
  // As a whole: `clearMutations` drops the generated tasks of a schedule, but not the edits of one from the file.
  if (modelIds.some((id) => id === scheduleOwner)) state.setScheduleData(null);
  for (const id of modelIds) {
    state.clearMutations(id);
    state.clearMutationView(id);
  }
}

/** Close every model, and drop the edits of these ones. */
function closeModels(withoutEdits: readonly { model: Target }[]): void {
  const state = useViewerStore.getState();
  const owner = state.scheduleSourceModelId ?? collectChangedModels(state).scheduleTargetModelId;
  state.clearAllModels();
  dropEdits(withoutEdits.map(({ model }) => model.id), owner);
}

/** The person closed the message with Retry: the work that waited for it goes, and with it Retry on the error card. */
function giveUp(waiting: readonly string[], retry: () => void): void {
  const { models, scheduleSourceModelId, lastLoadRetry, setLastLoadRetry } = useViewerStore.getState();
  const closed = waiting.filter((id) => !models.get(id)?.ifcDataStore);
  // A retry that runs has the work already, and says itself what became of it.
  if (closed.length === 0 || isFederationRebuilding()) return;
  dropEdits(closed, scheduleSourceModelId);
  if (lastLoadRetry === retry) setLastLoadRetry(null);
}

/**
 * Refresh: read every model's file again and load it in place of the open one.
 *
 * Several models are loaded under the ids they have, so their unsaved edits stay and are applied to the
 * fresh contents. Edits name elements by record number, which can be another element in a file that changed
 * (#14860). So a model keeps its edits only if its file is the same, byte for byte. Otherwise the person is
 * asked, and the edits go. A single model is opened anew, which drops its edits: if its file is the same it
 * is left alone instead.
 */
export function useModelRefresh(
  loadFile: ReturnType<typeof useIfcLoader>['loadFile'],
  addModel: ReturnType<typeof useIfcFederation>['addModel'],
): () => Promise<void> {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  return useCallback(async () => {
    const targets = [...useViewerStore.getState().models.values()]
      .filter((m): m is Target => Boolean(m.sourceHandle))
      .sort((a, b) => (a.loadedAt ?? 0) - (b.loadedAt ?? 0));
    if (targets.length === 0) return;
    if (refuseWhileWorkflowBusy(t)) return;
    // Another refresh would leave these models out, and one of a single model would end the session their edits belong to.
    if (workAwaitsRetry()) { toast.transientError(t('notices.reload.retryFirst'), 8000); return; }

    // Re-read every handle BEFORE clearing anything, so a failed read never leaves the viewer empty.
    const reads = await Promise.all(targets.map(async (model) => ({ model, fresh: await readFreshFile(model.sourceHandle) })));
    const ok = reads.filter((r): r is Read => r.fresh !== null);
    // A rebuild of several models starts with clearAllModels(), so a partial read would silently drop every
    // failed model from the scene. Refuse instead: the loaded (stale) models stay, and the person is told why.
    const refuseUnreadable = (failed: readonly { model: Target }[]): boolean => {
      if (failed.length > 0) toast.error(t(failed.length === targets.length ? 'notices.reload.unreadable' : 'notices.reload.cancelled', { files: quoted(failed) }));
      return failed.length > 0;
    };
    if (refuseUnreadable(reads.filter((r) => !r.fresh))) return;
    // A workflow may have started while the reads (and any permission prompt) were pending.
    if (refuseWhileWorkflowBusy(t)) return;

    const agreed = unexportedEdits().version;
    const hasEdits = (modelId: string) => modelHasMutationFootprint(useViewerStore.getState(), modelId);
    const before = unsavedChanges();
    const compared: (Read & { contents: Awaited<ReturnType<typeof compare>> })[] = [];
    // One after another: each comparison reads a whole file.
    for (const read of ok) if (before.has(read.model.id) || hasEdits(read.model.id)) compared.push({ ...read, contents: await compare(read) });
    if (refuseUnreadable(compared.filter(({ contents }) => contents === 'unreadable'))) return;
    const changed = compared.filter(({ contents }) => contents === 'changed');
    const unsaved = unsavedChanges();
    if (targets.length === 1 && changed.length === 0 && unsaved.has(targets[0].id)) {
      toast.info(t('notices.reload.unchanged', { file: targets[0].name }));
      return;
    }
    const losing = changed.filter(({ model }) => unsaved.has(model.id));
    if (losing.length > 0) {
      if (!await confirmDialog({
        title: t('layersPanel.merge.discardEditsTitle'),
        description: t('notices.reload.discardDescription', {
          files: quoted(losing), count: losing.reduce((sum, { model }) => sum + (unsaved.get(model.id) ?? 0), 0),
        }),
        confirmLabel: t('notices.reload.discardConfirm'),
        destructive: true,
      })) return;
      // The question can stay open for long. The edits go only if every file is still the one that was read.
      const still = await Promise.all(ok.map(async (read) => ({ ...read, there: await readable(read.fresh, 1) })));
      if (refuseUnreadable(still.filter(({ there }) => !there))) return;
    }

    /** The models as they were compared, without an edit nobody was asked about. */
    const untouched = () => {
      const { models } = useViewerStore.getState();
      const edited = unexportedEdits().version.some((part, i) => part !== agreed[i]) && unsavedChanges().size > 0;
      return !edited && models.size === targets.length
        && targets.every(({ id, ifcDataStore }) => models.has(id) && models.get(id)?.ifcDataStore === ifcDataStore
          && (!hasEdits(id) || compared.some(({ model }) => model.id === id)));
    };
    if (refuseWhileWorkflowBusy(t)) return;
    if (!untouched()) { toast.error(t('notices.reload.editedMeanwhile')); return; }

    // Model tags die with the model; an explicit reload must keep them (#4215).
    const carry = captureModelTags(useViewerStore.getState());
    recordRecentFiles(ok.map((r) => ({ name: r.fresh.name, size: r.fresh.size })));
    void cacheFileBlobs(ok.map((r) => r.fresh));

    /** Say which models did not come back, and what that means for their edits. */
    const reportFailed = (failed: readonly Read[], retry?: () => void) => {
      if (failed.length === 0) return;
      const waiting = failed.filter(({ model }) => unsaved.has(model.id) && !losing.some((lost) => lost.model.id === model.id));
      const message = [
        t('notices.reload.failed', { files: quoted(failed) }),
        losing.length > 0 && t('notices.reload.discarded', { edited: quoted(losing) }),
        retry && waiting.length > 0 && t('notices.reload.onlyRetry', { edited: quoted(waiting) }),
      ].filter(Boolean).join(' ');
      const waitingIds = waiting.map(({ model }) => model.id);
      if (retry) offerRefreshRetry(message, t('common.retry'), waitingIds, retry, () => giveUp(waitingIds, retry));
      else toast.error(message);
    };
    if (targets.length === 1) {
      const [read] = ok, reloadedId = crypto.randomUUID();
      let replaced = false;
      // Await so the success toast only fires once the reload has completed. Opening it resets the session, edits included.
      await loadFile(read.fresh, { kind: 'primary', modelId: reloadedId }, {
        sourceHandle: read.model.sourceHandle,
        beforePrimaryReset: () => {
          if (isNativeWorkflowBusy()) throw new Error(t('flowAssistant.preflightRunningWorkflow'));
          // Retry on the error card comes through here again, when the old model can be open and edited again.
          if (replaced ? unsavedChanges().size > 0 : !untouched()) throw new Error(t('notices.reload.editedMeanwhile'));
        },
        onPrimaryReset: () => { replaced = true; },
      });
      if (isLoaded(reloadedId)) {
        restoreModelTags(useViewerStore.getState(), carry, read.model.id, reloadedId);
        toast.success(t('notices.reload.file', { file: read.fresh.name }));
        return;
      }
      // Another model is there: the old one, because the file was refused before anything was replaced and the load's own
      // message says why, or a file that was opened meanwhile (#14904).
      const { models, loading } = useViewerStore.getState();
      if (!loading && [...models.keys()].every((id) => id === reloadedId)) reportFailed([read]);
      return;
    }

    const { activeModelId } = useViewerStore.getState();
    const session = refreshSession();
    /**
     * The file for Retry, read from disk again: the browser refuses the earlier one for good once another program has saved it.
     * Edits that wait belong to the contents they were made in. If those changed, the edits go, and only if the person agrees.
     */
    const readAgain = async ({ model }: Read): Promise<Read | null> => {
      const fresh = await readFreshFile(model.sourceHandle);
      if (!fresh) return null;
      const read = { model, fresh };
      if (hasWaitingWork(model.id) || hasEdits(model.id)) {
        const contents = await compare(read);
        if (contents === 'unreadable') return null;
        if (contents === 'changed') {
          if (hasWaitingWork(model.id)) {
            if (!await confirmDialog({
              title: t('layersPanel.merge.discardEditsTitle'),
              description: t('notices.reload.retryDiscardDescription', { files: quoted([read]), count: unsaved.get(model.id) ?? 1 }),
              confirmLabel: t('notices.reload.discardConfirm'),
              destructive: true,
            })) return null;
            // As above: the question can stay open for long, and the edits go only if the file can still be read.
            if (!await readable(fresh, 1) || refreshSession() !== session) return null;
            losing.push({ ...read, contents });
          }
          if (refreshSession() !== session) return null;
          dropEdits([model.id], useViewerStore.getState().scheduleSourceModelId);
        }
      }
      void cacheFileBlobs([fresh]);
      return read;
    };
    /** Load these files under the ids their models had, so the edits that are left apply to them again. */
    const load = async (list: readonly Read[], close?: () => void): Promise<void> => {
      const failed: Read[] = [];
      // Also of the error card, so that every retry holds the lease and has one outcome.
      const retry = () => {
        if (refreshSession() !== session) return; // another file was opened, and these models do not belong with it
        if (!refuseWhileWorkflowBusy(t)) void load(failed.filter(({ model }) => !isLoaded(model.id)));
      };
      // Rebuild from fresh bytes (id + order + state kept), holding the lease like Re-align so a flow run cannot refuse the remaining adds.
      const lease = startWorkflowRun('refresh');
      try {
        close?.();
        for (const listed of list) {
          // The first time, the files were just read and compared.
          const read = close ? listed : await readAgain(listed);
          if (refreshSession() !== session) break;
          if (!read) { failed.push(listed); continue; }
          const { id, name, loadedAt, visible, collapsed, sourceHandle } = read.model;
          const reloadedId = await addModel(read.fresh, { name, modelId: id, loadedAt, visible, collapsed, sourceHandle, workflowOwner: lease.id, retryOperation: retry });
          if (!reloadedId || !isLoaded(reloadedId)) failed.push(read);
          if (reloadedId) restoreModelTags(useViewerStore.getState(), carry, id, reloadedId);
          if (reloadedId && visible === false) useViewerStore.getState().setModelVisibility(id, false);
          if (id === activeModelId && isLoaded(id)) useViewerStore.getState().setActiveModel(id);
        }
      } finally { lease.release(); }
      reportFailed(failed, refreshSession() === session ? retry : undefined);
      const count = list.filter(({ model }) => isLoaded(model.id)).length;
      if (count === 0) return;
      const message = t('notices.reload.models', { count });
      if (close || failed.length > 0) toast.success(message);
      else reportRefreshRetried(message);
    };
    // Without the edits of every changed file, also of one without unsaved edits: a redo would apply by record number too.
    await load(ok, () => closeModels(changed));
  }, [loadFile, addModel, confirmDialog, t]);
}
