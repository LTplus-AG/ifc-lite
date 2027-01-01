/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import type { SearchFilterResult, SearchFilterStateValue } from '@/store/slices/searchSlice';
import { evaluateViewerFilter } from '@/lib/search/evaluate-viewer-filter';

export interface FilterEvaluationCallbacks {
  onProgress: (scanned: number, total: number) => void;
  onLimitHit: (limit: number) => void;
  onSettled: (controller: AbortController) => void;
}

/** What one finished run answered: its rows, and the row limit it hit, if any. */
export interface EvaluatedFilter {
  result: SearchFilterResult;
  limitHit: number | null;
}

/** The rules and query each result was run with. */
const ranWith = new WeakMap<SearchFilterResult, { filter: SearchFilterStateValue; query: string }>();

/** Whether the rules or the query changed after `result` was run. */
export function isOutdatedResult(result: SearchFilterResult | null, filter: SearchFilterStateValue, query: string): boolean {
  const run = result ? ranWith.get(result) : undefined;
  return run !== undefined && (run.filter !== filter || run.query !== query);
}

/**
 * Shared async filter evaluation task for both the manual Run button and
 * external auto-run handoffs (`searchFilterAutoRunPending`). State updates
 * happen only from async callbacks/continuations, never synchronously during
 * an effect body. Resolves to what the run found, or `null` when it failed or
 * was cancelled.
 */
export async function executeFilterEvaluation(
  controller: AbortController,
  searchFilter: SearchFilterStateValue,
  searchQuery: string,
  callbacks: FilterEvaluationCallbacks,
): Promise<EvaluatedFilter | null> {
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
    if (controller.signal.aborted) return null;
    ranWith.set(evaluated.result, { filter: searchFilter, query: searchQuery });
    useViewerStore.getState().setSearchFilterResult(evaluated.result);
    if (evaluated.limitHit !== null) callbacks.onLimitHit(evaluated.limitHit);
    return { result: evaluated.result, limitHit: evaluated.limitHit };
  } catch (err) {
    if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return null;
    useViewerStore.getState().setSearchFilterError(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    callbacks.onSettled(controller);
  }
}
