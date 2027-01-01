/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * State, Tier-0/Tier-1 scan, selection/framing, vim-cycle, and keyboard
 * controller hook for `SearchInline`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { toGlobalIdForRef } from '@/store/globalId';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { runTier0Scan, type SearchResult, type ScanModel } from '@/lib/search/tier0-scan';
import { orderSearchResults } from '@/lib/search/search-match';
import { withSessionEdits } from '@/lib/search/session-edits';
import { queryTier1Indexes, type Tier1Index } from '@/lib/search/tier1-index';
import {
  loadRecentSearches,
  pushRecentSearch,
  clearRecentSearches,
} from '@/lib/search/recent-searches';
import { useInlineSearchFocus } from './inline-search-focus';
import { useFunctionSearch } from './useFunctionSearch';

const DEBOUNCE_MS = 80;
const RESULT_LIMIT = 50;

export function useInlineSearchController(inputRef: RefObject<HTMLInputElement | null>) {
  // Tracks the latest scheduled `frameSelection` timer so back-to-back
  // selection changes (or unmount) don't leak orphaned timeouts.
  const frameTimerRef = useRef<number | null>(null);

  const {
    searchQuery,
    searchOpen,
    searchHighlightIndex,
    searchIndexes,
    searchVimCycle,
    setSearchQuery,
    setSearchOpen,
    setSearchHighlightIndex,
    closeSearch,
    enterVimCycle,
    exitVimCycle,
    stepVimCycle,
    setSearchModalOpen,
    setSearchModalTab,
    activeRuleCount,
    clearAllFilterGroups,
    models,
    mutationVersion,
    setSelectedEntity,
    setSelectedEntityId,
    setSelectedEntityIds,
    toggleEntitySelection,
    cameraCallbacks,
  } = useViewerStore(
    useShallow((s) => ({
      searchQuery: s.searchQuery,
      searchOpen: s.searchOpen,
      searchHighlightIndex: s.searchHighlightIndex,
      searchIndexes: s.searchIndexes,
      searchVimCycle: s.searchVimCycle,
      setSearchQuery: s.setSearchQuery,
      setSearchOpen: s.setSearchOpen,
      setSearchHighlightIndex: s.setSearchHighlightIndex,
      closeSearch: s.closeSearch,
      enterVimCycle: s.enterVimCycle,
      exitVimCycle: s.exitVimCycle,
      stepVimCycle: s.stepVimCycle,
      setSearchModalOpen: s.setSearchModalOpen,
      setSearchModalTab: s.setSearchModalTab,
      activeRuleCount: s.searchFilter.groups.reduce((n, g) => n + g.rules.length, 0),
      clearAllFilterGroups: s.clearAllFilterGroups,
      models: s.models,
      mutationVersion: s.mutationVersion,
      setSelectedEntity: s.setSelectedEntity,
      setSelectedEntityId: s.setSelectedEntityId,
      setSelectedEntityIds: s.setSelectedEntityIds,
      toggleEntitySelection: s.toggleEntitySelection,
      cameraCallbacks: s.cameraCallbacks,
    })),
  );

  // Recents list — loaded on mount, refreshed after each Enter commit.
  const [recents, setRecents] = useState<string[]>(() => loadRecentSearches());

  // Debounce the query so each keystroke doesn't trigger a 4M-entity scan.
  const debouncedQuery = useDebouncedValue(searchQuery, DEBOUNCE_MS);

  // Clear any pending frame timer on unmount so a fire-and-forget
  // callback can't outlive the component.
  useEffect(() => () => {
    if (frameTimerRef.current !== null) {
      window.clearTimeout(frameTimerRef.current);
      frameTimerRef.current = null;
    }
  }, []);

  // Split models into two pools: those with a ready Tier-1 index, and
  // those still relying on the Tier-0 linear scan.
  const { tier0Models, tier1Indexes, indexingCount } = useMemo(() => {
    const t0: ScanModel[] = [];
    const t1: Tier1Index[] = [];
    let building = 0;
    for (const m of models.values()) {
      if (!m.ifcDataStore) {
        // Its parts are not read yet: an empty answer must say so rather than "no such part".
        if (m.loadState !== undefined && m.loadState !== 'complete' && m.loadState !== 'error') building += 1;
        continue;
      }
      const record = searchIndexes.get(m.id);
      if (record?.status === 'ready' && record.index) {
        t1.push(record.index);
      } else {
        t0.push({ id: m.id, ifcDataStore: m.ifcDataStore });
        if (record?.status !== 'error' && record?.status !== 'ready') building += 1;
      }
    }
    return { tier0Models: t0, tier1Indexes: t1, indexingCount: building };
  }, [models, searchIndexes]);

  /**
   * Run the Tier-0/Tier-1 scan synchronously for an arbitrary query so the
   * Enter-commit path can flush against the LIVE `searchQuery` rather than
   * the debounced snapshot.
   */
  const runScan = useCallback((q: string): SearchResult[] => {
    if (!q.trim()) return [];
    if (tier0Models.length === 0 && tier1Indexes.length === 0) return [];

    const t1Results =
      tier1Indexes.length > 0
        ? queryTier1Indexes(tier1Indexes, q, { limit: RESULT_LIMIT })
        : [];
    const t0Results =
      tier0Models.length > 0
        ? runTier0Scan(tier0Models, q, { limit: RESULT_LIMIT })
        : [];

    const views = useViewerStore.getState().mutationViews;
    return withSessionEdits(orderSearchResults([...t1Results, ...t0Results], RESULT_LIMIT),
      [...models.values()].map(({ id, ifcDataStore }) => ({ id, store: ifcDataStore, view: views.get(id) })), q, RESULT_LIMIT);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutationVersion is the change key of the edits behind mutationViews.
  }, [tier0Models, tier1Indexes, models, mutationVersion]);

  const results = useMemo<SearchResult[]>(
    () => runScan(debouncedQuery),
    [runScan, debouncedQuery],
  );

  // Keep the highlight index in range as results change.
  useEffect(() => {
    if (results.length === 0) {
      if (searchHighlightIndex !== 0) setSearchHighlightIndex(0);
      return;
    }
    if (searchHighlightIndex >= results.length) {
      setSearchHighlightIndex(Math.max(0, results.length - 1));
    }
  }, [results, searchHighlightIndex, setSearchHighlightIndex]);

  /** Apply selection + frame for a search result. Does NOT touch cycle state. */
  const applySelection = useCallback(
    (r: SearchResult, addToSelection: boolean) => {
      const ref = { modelId: r.modelId, expressId: r.expressId };
      const globalId = toGlobalIdForRef(models, ref);

      if (addToSelection) {
        toggleEntitySelection(ref);
        const after = useViewerStore.getState();
        // Keep the renderer-space multi-selection in step with the toggle, so
        // the viewport highlights exactly what the entity selection holds.
        const nowSelected = after.isEntitySelected(ref);
        if (nowSelected && !after.selectedEntityIds.has(globalId)) {
          after.addToSelection(globalId);
        } else if (!nowSelected && after.selectedEntityIds.has(globalId)) {
          after.removeFromSelection(globalId);
        }
        const primary = after.selectedEntity;
        setSelectedEntityId(primary ? toGlobalIdForRef(models, primary) : null);
        return;
      }

      // Clear multi-selection first (setSelectedEntityIds([]) resets selectedEntityId)
      setSelectedEntityIds([]);
      setSelectedEntityId(globalId);
      setSelectedEntity(ref);
      if (cameraCallbacks.frameSelection) {
        if (frameTimerRef.current !== null) window.clearTimeout(frameTimerRef.current);
        frameTimerRef.current = window.setTimeout(() => {
          cameraCallbacks.frameSelection?.();
          frameTimerRef.current = null;
        }, 50);
      }
    },
    [
      cameraCallbacks,
      models,
      setSelectedEntity,
      setSelectedEntityId,
      setSelectedEntityIds,
      toggleEntitySelection,
    ],
  );

  /** Commit: select + frame + enter vim cycle + record recent. */
  const commitResult = useCallback(
    (
      r: SearchResult,
      index: number,
      addToSelection: boolean,
      overrideResults?: SearchResult[],
      overrideQuery?: string,
    ) => {
      const cycleResults = overrideResults ?? results;
      const cycleQuery = overrideQuery ?? debouncedQuery;
      applySelection(r, addToSelection);
      if (!addToSelection && cycleResults.length > 0) {
        enterVimCycle(cycleQuery, cycleResults, index);
      }
      const trimmed = cycleQuery.trim();
      if (trimmed) setRecents(pushRecentSearch(trimmed));
      closeSearch();
    },
    [applySelection, closeSearch, debouncedQuery, enterVimCycle, results],
  );

  // Re-select + reframe when the vim cycle steps.
  const handledCycleRef = useRef<typeof searchVimCycle>(null);
  useEffect(() => {
    const last = handledCycleRef.current;
    handledCycleRef.current = searchVimCycle;
    // Every step stores a new cycle. The same one means only models or camera changed: keep the user's selection.
    if (!searchVimCycle || last === searchVimCycle) return;
    if (!last || last.results !== searchVimCycle.results) return; // selection was performed by commitResult.
    const current = searchVimCycle.results[searchVimCycle.index];
    if (current) applySelection(current, false);
  }, [searchVimCycle, applySelection]);

  useInlineSearchFocus(inputRef);

  const openAdvancedSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchModalTab('search');
    setSearchModalOpen(true);
  }, [setSearchOpen, setSearchModalTab, setSearchModalOpen]);

  const openFunctionSearch = useFunctionSearch(inputRef, openAdvancedSearch);

  /** Cycle-context n / N / Esc commands — active only while cycling. */
  useEffect(() => {
    if (!searchVimCycle) return;
    const removeNext = registerKeyboardCommand('search.nextMatch', () => { stepVimCycle(1); });
    const removePrevious = registerKeyboardCommand('search.previousMatch', () => { stepVimCycle(-1); });
    const removeExit = registerKeyboardCommand('search.exitCycle', () => { exitVimCycle(); });
    return () => { removeNext(); removePrevious(); removeExit(); };
  }, [searchVimCycle, stepVimCycle, exitVimCycle]);

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (searchOpen) {
          e.preventDefault();
          setSearchOpen(false);
        } else {
          inputRef.current?.blur();
        }
        return;
      }

      if (!searchOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
        if (results.length > 0) setSearchOpen(true);
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (results.length === 0) return;
        const next = (searchHighlightIndex + 1) % results.length;
        setSearchHighlightIndex(next);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (results.length === 0) return;
        const next = (searchHighlightIndex - 1 + results.length) % results.length;
        setSearchHighlightIndex(next);
        return;
      }
      if (e.key === 'Enter') {
        // The shared field-context command owns Ctrl/⌘+Enter.
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        const live = searchQuery;
        const useLive = live.trim() !== debouncedQuery.trim();
        const liveResults = useLive ? runScan(live) : results;
        if (liveResults.length === 0) {
          if (live.trim()) openFunctionSearch();
          return;
        }
        const idx = useLive
          ? Math.min(searchHighlightIndex, liveResults.length - 1)
          : searchHighlightIndex;
        const target = liveResults[idx];
        if (target) commitResult(target, idx, e.shiftKey, liveResults, live);
      }
    },
    [
      commitResult,
      debouncedQuery,
      inputRef,
      openFunctionSearch,
      results,
      runScan,
      searchHighlightIndex,
      searchOpen,
      searchQuery,
      setSearchHighlightIndex,
      setSearchOpen,
    ],
  );

  const openAdvancedFilter = useCallback(() => {
    setSearchOpen(false);
    setSearchModalTab('filter');
    setSearchModalOpen(true);
  }, [setSearchOpen, setSearchModalTab, setSearchModalOpen]);

  const handleClearRecents = useCallback(() => {
    clearRecentSearches();
    setRecents([]);
  }, []);

  const handlePickRecent = useCallback((q: string) => {
    setSearchQuery(q);
    inputRef.current?.focus();
  }, [inputRef, setSearchQuery]);

  const queryTrimmedLen = searchQuery.trim().length;
  const showRecents = searchOpen && queryTrimmedLen === 0 && recents.length > 0;

  return {
    searchQuery,
    searchOpen,
    searchHighlightIndex,
    searchVimCycle,
    activeRuleCount,
    hasFilters: activeRuleCount > 0,
    modelsCount: models.size,
    indexingCount,
    results,
    recents,
    showPopover: searchOpen,
    showResults: searchOpen && queryTrimmedLen > 0,
    showRecents,
    setSearchQuery,
    setSearchOpen,
    setSearchHighlightIndex,
    exitVimCycle,
    clearAllFilterGroups,
    commitResult,
    handleInputKeyDown,
    openAdvancedFilter,
    openAdvancedSearch,
    openFunctionSearch,
    handleClearRecents,
    handlePickRecent,
  };
}
