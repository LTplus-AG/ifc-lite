/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo, Redo and Share: in the strip above the tabs, so every tab has them. */

import { Redo, Share, Undo } from '@/icons';
import { useTransientMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { useTranslation } from '@/i18n';
import { isCollabEnabled } from '@/lib/collab/config';
import { hasWorkspaceHistory } from '@/lib/model-placement/history';
import { mutationDenialKey } from '@/store/mutation-permission';
import { useViewerStore } from '@/store';
import { RibbonCommandSmallButton } from './command-button';

function HistoryButton({ direction }: { direction: 'undo' | 'redo' }) {
  const { t } = useTranslation();
  const available = useViewerStore((s) => hasWorkspaceHistory(s, direction)
    && (s.collabRole === null || s.collabRole === 'editor' || s.collabRole === 'admin'));
  const denial = useTransientMutationDenialReason();
  return (
    <RibbonCommandSmallButton
      commandId={direction === 'undo' ? 'author:undo' : 'author:redo'}
      icon={direction === 'undo' ? Undo : Redo}
      iconOnly
      disabled={!available}
      aria-disabled={denial ? true : undefined}
      tooltip={denial ? t(mutationDenialKey(denial)) : undefined}
      className="h-7 w-7 shrink-0 justify-center px-0"
    />
  );
}

export function TitleActions({ canShare, openShareDialog }: { canShare: boolean; openShareDialog: () => void }) {
  const peers = useViewerStore((s) => s.collabPeers.length);
  return (
    <>
      <HistoryButton direction="undo" />
      <HistoryButton direction="redo" />
      {isCollabEnabled() && (
        <RibbonCommandSmallButton
          commandId="file:share"
          icon={Share}
          disabled={!canShare}
          commandContext={{ openShareDialog }}
          className="h-7 w-auto shrink-0 whitespace-nowrap px-2 text-xs"
          badge={peers > 0 ? (
            <span className="flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-2xs font-medium text-primary-foreground">
              {peers + 1}
            </span>
          ) : undefined}
        />
      )}
    </>
  );
}
