/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run lifecycle hook for `SearchModalFilter`: manages AbortController,
 * progress / limitHit state, auto-run triggering, and unmount abort.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { useViewerStore } from '@/store';
import { totalRuleCount } from '@ifc-lite/rules';
import { executeFilterEvaluation } from './search-filter-evaluation';

type StoreState = ReturnType<typeof useViewerStore.getState>;

export interface UseSearchFilterRunnerParams {
  searchFilter: StoreState['searchFilter'];
  searchFilterRunning: boolean;
  searchQuery: string;
  filterRuleCount: number;
  autoRunPending: boolean;
  setAutoRunPending: StoreState['setSearchFilterAutoRunPending'];
  setSearchFilterResult: StoreState['setSearchFilterResult'];
  setSearchFilterError: StoreState['setSearchFilterError'];
  noRulesErrorMessage: string;
}

export function useSearchFilterRunner({
  searchFilter,
  searchFilterRunning,
  searchQuery,
  filterRuleCount,
  autoRunPending,
  setAutoRunPending,
  setSearchFilterResult,
  setSearchFilterError,
  noRulesErrorMessage,
}: UseSearchFilterRunnerParams) {
  const runController = useRef<AbortController | null>(null);
  const willAutoRun = autoRunPending && filterRuleCount > 0;
  const [progress, setProgress] = useState<{ scanned: number; total: number } | null>(
    () => (willAutoRun ? { scanned: 0, total: 0 } : null),
  );
  const [limitHit, setLimitHit] = useState<number | null>(null);

  if (useChanged([autoRunPending]) && willAutoRun) {
    setLimitHit(null);
    setProgress({ scanned: 0, total: 0 });
  }

  const handleFilterSettled = useCallback((controller: AbortController) => {
    if (runController.current === controller) {
      runController.current = null;
      useViewerStore.getState().setSearchFilterRunning(false);
      setProgress(null);
    }
  }, []);

  const runFilter = useCallback(async () => {
    if (searchFilterRunning) return;
    if (totalRuleCount(searchFilter.groups) === 0) {
      setSearchFilterError(noRulesErrorMessage);
      return;
    }

    runController.current?.abort();
    const controller = new AbortController();
    runController.current = controller;

    setLimitHit(null);
    setProgress({ scanned: 0, total: 0 });

    await executeFilterEvaluation(controller, searchFilter, searchQuery, {
      onProgress: (scanned, total) => setProgress({ scanned, total }),
      onLimitHit: (limit) => setLimitHit(limit),
      onSettled: handleFilterSettled,
    });
  }, [
    handleFilterSettled,
    noRulesErrorMessage,
    searchFilter,
    searchFilterRunning,
    searchQuery,
    setSearchFilterError,
  ]);

  const cancelFilter = useCallback(() => {
    runController.current?.abort();
  }, []);

  // Auto-run when the Filter was populated from outside the modal.
  useEffect(() => {
    if (!autoRunPending) return;
    setAutoRunPending(false);
    if (totalRuleCount(searchFilter.groups) === 0) {
      runController.current?.abort();
      setSearchFilterResult(null);
    } else {
      // A handoff replaces the running filter; its rows would belong to the old rules.
      runController.current?.abort();
      const controller = new AbortController();
      runController.current = controller;
      void executeFilterEvaluation(controller, searchFilter, searchQuery, {
        onProgress: (scanned, total) => setProgress({ scanned, total }),
        onLimitHit: (limit) => setLimitHit(limit),
        onSettled: handleFilterSettled,
      });
    }
  }, [
    autoRunPending,
    handleFilterSettled,
    searchFilter,
    searchQuery,
    setAutoRunPending,
    setSearchFilterResult,
  ]);

  // Cancel any in-flight run when the modal unmounts.
  useEffect(() => () => {
    runController.current?.abort();
  }, []);

  return { progress, limitHit, runFilter, cancelFilter };
}
