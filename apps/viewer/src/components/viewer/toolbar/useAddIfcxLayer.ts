/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { toast } from '@/components/ui/toast';
import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
import type { useIfcFederation } from '@/hooks/useIfcFederation';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';

type Federation = ReturnType<typeof useIfcFederation>;

/** A refused composition already showed its error card; its rejection is for awaiting callers (#12217). */
export const logRefusedComposition = (error: unknown) => console.warn('[toolbar] IFCX composition refused:', error);

class OpenBesideOthers extends Error {}

/**
 * "Add model" with IFCX files while an IFCX model is open alone: they are laid on it as layers. The new
 * stack is loaded as the only model, so one that is still loading, or that was opened while the files were
 * read, would be dropped (#14632). Then nothing is replaced, and the files become models of their own.
 */
export function useAddIfcxLayer(
  addIfcxOverlays: Federation['addIfcxOverlays'],
  loadFilesSequentially: Federation['loadFilesSequentially'],
): (files: File[], handles?: (FileSystemFileHandle | undefined)[]) => void {
  const { t } = useTranslation();
  return useCallback((files, handles) => {
    // By id, not by count: Open replaces the model the layer is for, and one model is open again.
    const base = useViewerStore.getState().models.keys().next().value;
    const beforePrimaryReset = () => {
      if ([...useViewerStore.getState().models.keys()].some((id) => id !== base)) throw new OpenBesideOthers('Another model was opened in the meantime. Add the file again to open it beside the others.');
    };
    addIfcxOverlays(files, { requireIdle: true, beforePrimaryReset, offerRetry: true }).catch((error: unknown) => {
      if (!(error instanceof CompositionBusy || error instanceof OpenBesideOthers)) return logRefusedComposition(error);
      toast.info(t('viewerShell.file.ifcxAddedAsModel'));
      return loadFilesSequentially(files, handles);
    });
  }, [addIfcxOverlays, loadFilesSequentially, t]);
}
