/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import { editedSince, unexportedEdits } from '@/lib/export/unexported-edits';
import { noteReplaceAnswer } from '@/lib/load-request';

export class EditedMeanwhile extends Error {}

/** What a load has to call around its reset; both are options of a primary `loadFile`. */
export interface ReplaceGuard {
  /** Throws {@link EditedMeanwhile} if the open models were edited since the question. */
  beforePrimaryReset: () => void;
  onPrimaryReset: () => void;
}
/** Loads the files once the open models may go. */
export type ReplaceModels = (guard: ReplaceGuard) => Promise<unknown>;

/**
 * Files that replace the open models take the unexported edits with them, so the user is asked before any file
 * is read (#14927). Without edits `replace` runs at once, in the same turn. Resolves to true as soon as the open
 * models are gone, and to false when they stay: the user declined, or the load ended before it replaced them.
 */
export function useAskBeforeReplacing(): (files: readonly Pick<File, 'name'>[], replace: ReplaceModels) => Promise<boolean> {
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
      let replaced = false;
      return new Promise<boolean>((resolve, reject) => {
        replace({
          beforePrimaryReset: () => {
            if (editedSince(agreed)) throw new EditedMeanwhile(t('viewerShell.file.openEditedMeanwhile', { name }));
          },
          onPrimaryReset: () => { replaced = true; resolve(true); },
        }).then(() => resolve(false), (error: unknown) => {
          if (replaced) console.error('[useAskBeforeReplacing] The load that replaced the open models failed', error);
          else reject(error);
        });
      });
    };
    const answer = ask();
    noteReplaceAnswer(answer);
    return answer;
  }, [confirmDialog, t]);
}
