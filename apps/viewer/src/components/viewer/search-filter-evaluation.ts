/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import type { SearchFilterStateValue } from '@/store/slices/searchSlice';
import { evaluateViewerFilter } from '@/lib/search/evaluate-viewer-filter';

export interface FilterEvaluationCallbacks {
  onProgress: (scanned: number, total: number) => void;
  onLimitHit: (limit: number) => void;
  onSettled: (controller: AbortController) => void;
}

/**
 * Shared async filter evaluation task for both the manual Run button and
 * external auto-run handoffs (`searchFilterAutoRunPending`). State updates
 * happen only from async callbacks/continuations, never synchronously during
 * an effect body.
 */
export async function executeFilterEvaluation(
  controller: AbortController,
  searchFilter: SearchFilterStateValue,
  searchQuery: string,
  callbacks: FilterEvaluationCallbacks,
): Promise<void> {
  const store = useViewerStore.getState();
  store.setSearchFilterRunning(true);
  store.setSearchFilterError(null);
  try {
    const evaluated = await evaluateViewerFilter(useViewerStore.getState(), searchFilter, searchQuery, {
      signal: controller.signal,
      onProgress: (scanned, total) => {
        if (!controller.signal.aborted) callbacks.onProgress(scanned, total);
      },
    });
    if (controller.signal.aborted) return;
    useViewerStore.getState().setSearchFilterResult(evaluated.result);
    if (evaluated.limitHit !== null) callbacks.onLimitHit(evaluated.limitHit);
  } catch (err) {
    if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
    useViewerStore.getState().setSearchFilterError(err instanceof Error ? err.message : String(err));
  } finally {
    callbacks.onSettled(controller);
  }
}
