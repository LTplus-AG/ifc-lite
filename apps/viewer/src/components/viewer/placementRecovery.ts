/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { dismiss, getToasts, toast } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { discardUnreadablePlacements } from '@/lib/model-placement/persistence';
import type { UnreadablePlacements } from '@/lib/model-placement/saved-placements';
import { useViewerStore, type ViewerState } from '@/store';

const key = 'placement-recovery';

export function clearPlacementRecovery() {
  const open = getToasts().find(item => item.key === key);
  if (open) dismiss(open.id);
}

export function showPlacementRecovery(problem: UnreadablePlacements, save: (state: ViewerState) => void) {
  const reason = {
    newer: 'notices.placement.newer',
    damaged: 'notices.placement.damaged',
    partial: 'notices.placement.partial',
  } as const;
  const count = problem.count === undefined ? '' : translate('notices.placement.affected', { count: problem.count }) + ' ';
  toast.error(count + translate(reason[problem.reason]), key, {
    label: translate('common.discard'),
    dismiss: false,
    onClick: () => {
      const state = useViewerStore.getState();
      try {
        if (!discardUnreadablePlacements(localStorage, state, problem)) {
          toast.error(translate('notices.placement.changed'), key);
          return;
        }
        clearPlacementRecovery();
        save(state);
      } catch (error) {
        console.warn('[Reposition] Position recovery failed', error);
        toast.error(translate('notices.placement.notSaved'));
      }
    },
  });
}
