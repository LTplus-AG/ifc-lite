/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The toolbar's Refresh: reads the open files from disk again and loads them in place of the old models. */

import { useCallback } from 'react';
import { useViewerStore, type FederatedModel } from '@/store';
import type { useIfcLoader } from '@/hooks/useIfcLoader';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import { recordRecentFiles, cacheFileBlobs } from '@/lib/recent-files';
import { readFreshFile } from '@/services/file-system-access';
import { toast } from '@/components/ui/toast';
import { refuseWhileWorkflowBusy } from '@/lib/flow/workflow-busy-refusal';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { useTranslation } from '@/i18n';
import { captureModelTags, restoreModelTags } from '@/lib/model-tags/carry-over';
import { carryEllipsoidalMark } from '@/lib/geo/ellipsoidal-mark';

export function useModelRefresh(
  loadFile: ReturnType<typeof useIfcLoader>['loadFile'],
  addModel: ReturnType<typeof useIfcFederation>['addModel'],
): () => Promise<void> {
  const { t } = useTranslation();
  const clearAllModels = useViewerStore((s) => s.clearAllModels);

  return useCallback(async () => {
    const targets = (Array.from(useViewerStore.getState().models.values()) as FederatedModel[])
      .filter((m): m is FederatedModel & { sourceHandle: FileSystemFileHandle } => Boolean(m.sourceHandle))
      .sort((a, b) => (a.loadedAt ?? 0) - (b.loadedAt ?? 0));
    if (targets.length === 0) return;
    if (refuseWhileWorkflowBusy(t)) return;

    // Re-read every handle BEFORE clearing anything, so a failed read never
    // leaves the viewer empty.
    const reads = await Promise.all(
      targets.map(async (m) => ({ model: m, fresh: await readFreshFile(m.sourceHandle) })),
    );
    const ok = reads.filter((r) => r.fresh) as { model: typeof targets[number]; fresh: File }[];
    const failedNames = reads.filter((r) => !r.fresh).map((r) => `"${r.model.name}"`);

    if (ok.length === 0) {
      toast.error(t('notices.reload.unreadable', { files: failedNames.join(', ') }));
      return;
    }

    // A federation rebuild starts with clearAllModels(), so a partial read
    // would silently drop every failed model from the scene. Refuse instead:
    // the user keeps the loaded (stale) federation and gets told why.
    if (targets.length > 1 && failedNames.length > 0) {
      toast.error(t('notices.reload.cancelled', { files: failedNames.join(', ') }));
      return;
    }

    // A workflow may have started while the reads (and any permission prompt) were pending.
    if (refuseWhileWorkflowBusy(t)) return;

    // Model tags and the ellipsoidal mark die with the model; an explicit reload must keep them (#4215, #14679).
    const tags = captureModelTags(useViewerStore.getState()), ellipsoidal = useViewerStore.getState().cesiumEllipsoidalModelIds;
    const carryOver = (previousId: string, reloadedId: string) => {
      // A refused file leaves the old model open, and another file may have taken the scene over meanwhile.
      if (!useViewerStore.getState().models.has(reloadedId)) return;
      restoreModelTags(useViewerStore.getState(), tags, previousId, reloadedId);
      carryEllipsoidalMark(ellipsoidal, reloadedId, previousId);
    };
    recordRecentFiles(ok.map((r) => ({ name: r.fresh.name, size: r.fresh.size })));
    void cacheFileBlobs(ok.map((r) => r.fresh));

    if (targets.length === 1) {
      // Await so the success toast only fires once the reload has completed.
      const { fresh, model } = ok[0], reloadedId = crypto.randomUUID();
      await loadFile(fresh, { kind: 'primary', modelId: reloadedId }, { sourceHandle: model.sourceHandle });
      carryOver(model.id, reloadedId);
    } else {
      // Rebuild from fresh bytes (id + order + state kept), holding the lease like Re-align so a flow run cannot refuse the remaining adds.
      const lease = startWorkflowRun('refresh');
      try {
        clearAllModels();
        for (const { fresh, model } of ok) {
          const { id, name, loadedAt, visible, collapsed, sourceHandle } = model;
          const reloadedId = await addModel(fresh, { name, modelId: id, loadedAt, visible, collapsed, sourceHandle, workflowOwner: lease.id });
          if (reloadedId) carryOver(id, reloadedId);
          if (reloadedId && visible === false) useViewerStore.getState().setModelVisibility(id, false);
        }
      } finally { lease.release(); }
    }

    // Any failed read returned early above, so reaching here means every
    // targeted model was re-read and reloaded.
    toast.success(ok.length === 1
      ? t('notices.reload.file', { file: ok[0].fresh.name })
      : t('notices.reload.models', { count: ok.length }));
  }, [loadFile, addModel, clearAllModels, t]);
}
