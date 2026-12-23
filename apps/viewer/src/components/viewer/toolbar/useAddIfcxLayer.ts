/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import { useTranslation } from '@/i18n';
import { editedSince, unexportedEdits } from '@/lib/export/unexported-edits';
import { useViewerStore } from '@/store';

type Federation = ReturnType<typeof useIfcFederation>;

/** A refused composition already showed its error card; its rejection is for awaiting callers (#12217). */
export const logRefusedComposition = (error: unknown) => console.warn('[toolbar] IFCX composition refused:', error);

class OpenBesideOthers extends Error {}
class EditedMeanwhile extends Error {}

/**
 * "Add model" with IFCX files while an IFCX model is open alone: they are laid on it as layers. The new
 * stack is loaded as the only model, so one that is still loading, or that was opened while the files were
 * read, would be dropped (#14632). Then nothing is replaced, and the files become models of their own.
 *
 * The model under the layers is loaded again without its unexported edits, so the user is asked first
 * (#14705). The answer covers the edits that were there: one made later stops the load, and a Retry too.
 */
export function useAddIfcxLayer(
  addIfcxOverlays: Federation['addIfcxOverlays'],
  loadFilesSequentially: Federation['loadFilesSequentially'],
): (files: File[], handles?: (FileSystemFileHandle | undefined)[]) => Promise<void> {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  return useCallback(async (files, handles) => {
    const name = files.map((file) => file.name).join(', ');
    // By id, not by count: Open replaces the model the layer is for, and one model is open again.
    const base = useViewerStore.getState().models.keys().next().value;
    const agreed = unexportedEdits();
    const beforePrimaryReset = () => {
      // A row whose load failed holds nothing to lose; on a Retry it is the failed composition's own.
      if ([...useViewerStore.getState().models.values()].some(({ id, loadState }) => id !== base && loadState !== 'error')) {
        throw new OpenBesideOthers('Another model was opened in the meantime. Add the file again to open it beside the others.');
      }
      if (editedSince(agreed)) throw new EditedMeanwhile(t('viewerShell.file.ifcxLayerEditedMeanwhile', { name }));
    };
    try {
      if (agreed.count > 0) {
        // With a load running the file becomes a model of its own, so there is nothing to ask.
        if (useViewerStore.getState().loading) throw new CompositionBusy('Another load in progress');
        if (!await confirmDialog({
          title: t('layersPanel.merge.discardEditsTitle'),
          description: t('viewerShell.file.ifcxLayerDiscardDescription', { name, count: agreed.count }),
          confirmLabel: t('viewerShell.file.ifcxLayerDiscardConfirm'),
          destructive: true,
        })) return;
        beforePrimaryReset(); // while the question was open
      }
      await addIfcxOverlays(files, { requireIdle: true, beforePrimaryReset, offerRetry: true });
    } catch (error) {
      if (error instanceof EditedMeanwhile) toast.error(error.message);
      else if (error instanceof CompositionBusy || error instanceof OpenBesideOthers) {
        toast.info(t('viewerShell.file.ifcxAddedAsModel'));
        await loadFilesSequentially(files, handles);
      } else logRefusedComposition(error);
    }
  }, [addIfcxOverlays, loadFilesSequentially, confirmDialog, t]);
}
