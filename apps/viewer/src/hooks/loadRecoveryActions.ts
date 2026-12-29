/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Exact-operation actions shared by error cards and palette rows (#8947). */
import { useViewerStore, type ViewerState } from '@/store';
import { selectLoadCanceller } from '@/store/slices/loadingSlice';
import type { TranslationKey } from '@/i18n';

type LoadErrorSnapshot = Pick<ViewerState, 'error' | 'lastLoadRetry' | 'loadErrorSeq'>;

export function bindLoadErrorRecovery({ error, lastLoadRetry, loadErrorSeq }: LoadErrorSnapshot) {
  const errorIsCurrent = () => {
    const live = useViewerStore.getState();
    return error !== null && live.loadErrorSeq === loadErrorSeq
      && live.error === error && live.lastLoadRetry === lastLoadRetry;
  };
  return {
    unavailable(action: 'retry' | 'dismiss'): TranslationKey | null {
      if (useViewerStore.getState().error === null) return 'commandPalette.availability.noLoadError';
      if (!errorIsCurrent()) return 'commandPalette.availability.loadErrorReplaced';
      if (action === 'retry' && !lastLoadRetry) return 'commandPalette.availability.noLoadRetry';
      return null;
    },
    retry() {
      if (errorIsCurrent() && lastLoadRetry) {
        // Consume this failure for every binding before the loader can yield.
        // The canonical clear also retires its retry and advances loadErrorSeq;
        // a newly reported failure remains independently retryable, even if
        // this callback throws synchronously. Never restore a stale failure.
        useViewerStore.getState().setError(null);
        lastLoadRetry();
      }
    },
    dismiss() {
      if (errorIsCurrent()) useViewerStore.getState().setError(null);
    },
  };
}

export function bindLoadRecovery(s: ViewerState = useViewerStore.getState()) {
  const cancel = selectLoadCanceller(s);
  const recovery = bindLoadErrorRecovery(s);
  const currentCancel = () => cancel && selectLoadCanceller(useViewerStore.getState()) === cancel ? cancel : null;
  return {
    retry: recovery.retry,
    dismiss: recovery.dismiss,
    unavailable(action: 'cancel' | 'retry' | 'dismiss'): TranslationKey | null {
      if (action === 'cancel') return currentCancel() ? null : 'commandPalette.availability.noLoad';
      return recovery.unavailable(action);
    },
    cancel() {
      currentCancel()?.();
    },
  };
}

export type LoadRecoveryBinding = ReturnType<typeof bindLoadRecovery>;
