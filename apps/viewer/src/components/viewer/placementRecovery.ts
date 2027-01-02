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

type Save = (state: ViewerState, discarded?: UnreadablePlacements) => (live: ViewerState) => void;

function unavailable() {
  toast.error(translate('notices.placement.noLock'), key);
}

/** Share one exclusive lock across tabs and legacy keys. Without Web Locks, compare and write
 * synchronously. Two tabs can still race in the gap between the last read and the write. */
export function writePlacements(save: Save, problem?: UnreadablePlacements) {
  const initial = useViewerStore.getState();
  const frame = placementFrameKey(initial);
  let flush: ReturnType<Save>;
  try { flush = save(initial, problem); }
  catch (error) {
    console.warn('[Reposition] Position preparation failed', error);
    toast.error(translate('notices.placement.notSaved'));
    return;
  }
  const commit = () => {
    const state = useViewerStore.getState();
    // Discard is tied to the visible warning. Ordinary edits still belong to the
    // frame and sources captured at Apply, even if none of them are open now.
    const active = state.models.size > 0 && placementFrameKey(state) === frame;
    if (problem && !active) return;
    try {
      if (problem) {
        if (!discardUnreadablePlacements(localStorage, state, problem)) {
          toast.error(translate('notices.placement.changed'), key);
          return;
        }
        clearPlacementRecovery();
      }
      // Retry before releasing the lock, when available.
      flush(state);
    } catch (error) {
      if (active && error instanceof UnreadablePlacements) return showPlacementRecovery(error, save);
      console.warn('[Reposition] Position save failed', error);
      toast.error(translate('notices.placement.notSaved'));
    }
  };
  try {
    if (!navigator.locks) return commit();
    void navigator.locks.request('ifc-lite:placements', commit).catch(unavailable);
  } catch { unavailable(); }
}

export function showPlacementRecovery(problem: UnreadablePlacements, save: Save) {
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
