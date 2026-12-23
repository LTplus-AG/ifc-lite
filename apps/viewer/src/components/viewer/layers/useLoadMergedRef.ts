/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { useIfc } from '@/hooks/useIfc';
import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { collectChangedModels, totalChangeCount } from '@/lib/export/model-changes';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { refStackFiles, type MergeTarget } from '@/lib/layers/merge';

/** What the user can lose with the open models, and the state it was counted in. */
function unexportedEdits() {
  const state = useViewerStore.getState();
  return {
    count: totalChangeCount(collectChangedModels(state)),
    version: [state.mutationVersion, state.georefMutations, state.scheduleData, state.scheduleIsEdited, state.scheduleSourceModelId] as const,
  };
}

/**
 * Load merged ref: composes a local ref's stack, which closes the open models. Edits that were not
 * exported go with them, so the user is asked first. The answer covers the edits that were there:
 * one made while the layers load stops the load right before the scene is replaced. A model that is
 * still loading is not open yet and would be dropped without a word, so nothing is loaded then.
 */
export function useLoadMergedRef(target: MergeTarget | null, setBusy: (busy: boolean) => void): () => Promise<void> {
  const { t } = useTranslation();
  const { loadFederatedIfcx } = useIfc();
  const { confirmDialog } = useDialogs();
  return useCallback(async () => {
    if (!target || target.kind !== 'local') return;
    const ref = target.refName;
    if (useViewerStore.getState().loading) {
      toast.error(t('layersPanel.merge.modelLoading'));
      return;
    }
    setBusy(true);
    try {
      const agreed = unexportedEdits();
      if (agreed.count > 0 && !await confirmDialog({
        title: t('layersPanel.merge.discardEditsTitle'),
        description: t('layersPanel.merge.discardEditsDescription', { ref, count: agreed.count }),
        confirmLabel: t('layersPanel.merge.discardEditsConfirm'),
        destructive: true,
      })) return;
      const keepNewEdits = () => {
        const now = unexportedEdits();
        if (now.count > 0 && now.version.some((part, i) => part !== agreed.version[i])) throw new Error(t('layersPanel.merge.editedWhileLoading', { ref }));
      };
      const store = await getBrowserLayerStore();
      const files = refStackFiles(store, ref).map(
        (file, i) => new File([JSON.stringify(file)], `${ref}-${i}.ifcx`, { type: 'application/json' }),
      );
      // A failed or cancelled composition resolves too; a failure's error card says why (#12335).
      if (await loadFederatedIfcx(files, keepNewEdits, undefined, true, { requireIdle: true }) === 'loaded') toast.success(t('layersPanel.merge.toastLoadedRef', { ref, count: files.length }));
    } catch (err) {
      toast.error(err instanceof CompositionBusy ? t('layersPanel.merge.modelLoading') : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [target, setBusy, loadFederatedIfcx, confirmDialog, t]);
}
