/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { dismiss, getToasts, toast } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { discardUnreadablePlacements, placementFrameKey } from '@/lib/model-placement/persistence';
import { UnreadablePlacements } from '@/lib/model-placement/saved-placements';
import { useViewerStore, type ViewerState } from '@/store';

const key = 'placement-recovery';

export function clearPlacementRecovery() {
  const open = getToasts().find(item => item.key === key);
  if (open) dismiss(open.id);
}

type Save = (state: ViewerState, discarded?: UnreadablePlacements) => void;

function unavailable() {
  toast.error(translate('notices.placement.noLock'), key);
}

/** All tabs share one exclusive lock, including saves migrating a legacy key to the current key.
 * Never wait for a lock with a snapshot of the records we intend to merge or replace. */
export function writePlacements(save: Save, problem?: UnreadablePlacements) {
  const frame = placementFrameKey(useViewerStore.getState());
  try {
    if (!navigator.locks) return unavailable();
    void navigator.locks.request('ifc-lite:placements', () => {
      const state = useViewerStore.getState();
      if (!state.models.size || placementFrameKey(state) !== frame) return;
      try {
        if (problem) {
          if (!discardUnreadablePlacements(localStorage, state, problem)) {
            toast.error(translate('notices.placement.changed'), key);
            return;
          }
          clearPlacementRecovery();
        }
        // Retry inside the same lock so no tab can write between Discard and the pending moves.
        save(state, problem);
      } catch (error) {
        if (error instanceof UnreadablePlacements) return showPlacementRecovery(error, save);
        console.warn('[Reposition] Position save failed', error);
        toast.error(translate('notices.placement.notSaved'));
      }
    }).catch(unavailable);
  } catch { unavailable(); }
}

export function showPlacementRecovery(problem: UnreadablePlacements, save: Save) {
  if (!navigator.locks) return unavailable();
  const reason = {
    newer: 'notices.placement.newer',
    damaged: 'notices.placement.damaged',
    partial: 'notices.placement.partial',
  } as const;
  const count = problem.count === undefined ? '' : translate('notices.placement.affected', { count: problem.count }) + ' ';
  toast.error(count + translate(reason[problem.reason]), key, {
    label: translate('common.discard'),
    dismiss: false,
    onClick: () => writePlacements(save, problem),
  });
}
