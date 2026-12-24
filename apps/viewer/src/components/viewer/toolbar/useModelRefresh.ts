/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import type { useIfcLoader } from '@/hooks/useIfcLoader';
import { useTranslation } from '@/i18n';
import { collectChangedModels } from '@/lib/export/model-changes';
import { editedSince, unexportedEdits } from '@/lib/export/unexported-edits';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { captureModelTags, restoreModelTags } from '@/lib/model-tags/carry-over';
import { cacheFileBlobs, recordRecentFiles } from '@/lib/recent-files';
import { readFreshFile } from '@/services/file-system-access';
import { useViewerStore, type FederatedModel } from '@/store';
import { modelHasMutationFootprint } from '@/store/slices/modelSlice.lifecycle';
import { hasPendingScheduleEdits } from '@/store/slices/pending-outside-view';

type Target = FederatedModel & { sourceHandle: FileSystemFileHandle };
interface Read { model: Target; fresh: File }

const quoted = (reads: readonly { model: Target }[]) => reads.map(({ model }) => `"${model.name}"`).join(', ');

/** Unsaved changes per model: property edits, georeference edits and the schedule, edited or generated. */
function unsavedChanges(): Map<string, number> {
  const state = useViewerStore.getState();
  const counts = new Map(collectChangedModels(state).models.map(({ id, changeCount }) => [id, changeCount]));
  // Work that no export can write is not counted there, but it is lost all the same.
  for (const id of state.models.keys()) {
    if (!counts.has(id) && (state.mutationViews.get(id)?.hasPendingChanges() || hasPendingScheduleEdits(state, id))) counts.set(id, 1);
  }
  return counts;
}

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
  if (identity) return identity === model.sourceContentHash ? 'same' : 'changed';
  return await readable(fresh) ? 'changed' : 'unreadable';
}

/** Whether a load left a whole model behind: a failed one can leave its row. */
function isLoaded(modelId: string): boolean {
  const model = useViewerStore.getState().models.get(modelId);
  return model !== undefined && (model.loadState ?? 'complete') === 'complete';
}

/** Drop everything that names the model's elements by record number: its edits, their undo history and its schedule. */
function dropEdits(modelId: string): void {
  const state = useViewerStore.getState();
  // As a whole: `clearMutations` drops the generated tasks of a schedule, but not the edits of one from the file.
  if (state.scheduleSourceModelId === modelId || collectChangedModels(state).scheduleTargetModelId === modelId) state.setScheduleData(null);
  state.clearMutations(modelId);
  state.clearMutationView(modelId);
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

    const agreed = unexportedEdits();
    const hasEdits = (modelId: string) => modelHasMutationFootprint(useViewerStore.getState(), modelId);
    const before = unsavedChanges();
    const compared = await Promise.all(ok.filter(({ model }) => before.has(model.id) || hasEdits(model.id))
      .map(async (read) => ({ ...read, contents: await compare(read) })));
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
      return !editedSince(agreed) && models.size === targets.length
        && targets.every(({ id, ifcDataStore }) => models.has(id) && models.get(id)?.ifcDataStore === ifcDataStore
          && (!hasEdits(id) || compared.some(({ model }) => model.id === id)));
    };
    if (refuseWhileWorkflowBusy(t)) return;
    if (!untouched()) { toast.error(t('notices.reload.editedMeanwhile')); return; }

    // Model tags die with the model; an explicit reload must keep them (#4215).
    const carry = captureModelTags(useViewerStore.getState());
    recordRecentFiles(ok.map((r) => ({ name: r.fresh.name, size: r.fresh.size })));
    void cacheFileBlobs(ok.map((r) => r.fresh));

    /** Models that did not come back. */
    const failed: Read[] = [];
    if (targets.length === 1) {
      const [read] = ok, reloadedId = crypto.randomUUID();
      let replaced = false;
      // Await so the success toast only fires once the reload has completed. Opening it resets the session, edits included.
      await loadFile(read.fresh, { kind: 'primary', modelId: reloadedId }, {
        sourceHandle: read.model.sourceHandle,
        // Once the scene is replaced there is nothing left to protect, and Retry on the error card comes through here again.
        beforePrimaryReset: () => { if (!replaced && !untouched()) throw new Error(t('notices.reload.editedMeanwhile')); },
        onPrimaryReset: () => { replaced = true; },
      });
      if (isLoaded(reloadedId)) restoreModelTags(useViewerStore.getState(), carry, read.model.id, reloadedId);
      else {
        // Another model is there: the old one, because the file was refused before anything was replaced and the load's own
        // message says why, or a file that was opened meanwhile (#14904).
        const { models, loading } = useViewerStore.getState();
        if (loading || [...models.keys()].some((id) => id !== reloadedId)) return;
        failed.push(read);
      }
    } else {
      // Rebuild from fresh bytes (id + order + state kept), holding the lease like Re-align so a flow run cannot refuse the remaining adds.
      const lease = startWorkflowRun('refresh');
      try {
        // Also of a model without unsaved edits: a redo would apply by record number too.
        for (const { model } of changed) dropEdits(model.id);
        useViewerStore.getState().clearAllModels();
        for (const read of ok) {
          const { id, name, loadedAt, visible, collapsed, sourceHandle } = read.model;
          const reloadedId = await addModel(read.fresh, { name, modelId: id, loadedAt, visible, collapsed, sourceHandle, workflowOwner: lease.id });
          if (!reloadedId || !isLoaded(reloadedId)) failed.push(read);
          if (reloadedId) restoreModelTags(useViewerStore.getState(), carry, id, reloadedId);
          if (reloadedId && visible === false) useViewerStore.getState().setModelVisibility(id, false);
        }
      } finally { lease.release(); }
    }
    if (failed.length > 0) {
      toast.error(losing.length > 0
        ? t('notices.reload.failedAfterDiscard', { files: quoted(failed), edited: quoted(losing) })
        : t('notices.reload.failed', { files: quoted(failed) }));
    }
    const count = ok.length - failed.length;
    if (count > 0) toast.success(ok.length === 1 ? t('notices.reload.file', { file: ok[0].fresh.name }) : t('notices.reload.models', { count }));
  }, [loadFile, addModel, confirmDialog, t]);
}
