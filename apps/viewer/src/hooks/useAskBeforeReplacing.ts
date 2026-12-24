/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import { editedSince, unexportedEdits } from '@/lib/export/unexported-edits';
import { noteReplaceAnswer } from '@/lib/load-request';

export class EditedMeanwhile extends Error {}

/** Runs once the open models may go. `keepNewEdits` throws {@link EditedMeanwhile} if they were edited since the question. */
export type ReplaceModels = (keepNewEdits: () => void) => void;

/**
 * Files that replace the open models take the unexported edits with them, so the user is asked before any file
 * is read (#14927). Without edits `replace` runs at once, in the same turn. Resolves to whether it ran.
 */
export function useAskBeforeReplacing(): (files: readonly File[], replace: ReplaceModels) => Promise<boolean> {
  const { t } = useTranslation();
  const { confirmDialog } = useDialogs();
  return useCallback((files, replace) => {
    const ask = async () => {
      const name = files.map((file) => file.name).join(', ');
      const agreed = unexportedEdits();
      if (agreed.count > 0 && !await confirmDialog({
        title: t('layersPanel.merge.discardEditsTitle'),
        description: t('layersPanel.merge.discardEditsDescription', { ref: name, count: agreed.count }),
        confirmLabel: t('layersPanel.merge.discardEditsConfirm'),
        destructive: true,
      })) return false;
      replace(() => {
        if (editedSince(agreed)) throw new EditedMeanwhile(t('viewerShell.file.openEditedMeanwhile', { name }));
      });
      return true;
    };
    const answer = ask();
    noteReplaceAnswer(answer);
    return answer;
  }, [confirmDialog, t]);
}
