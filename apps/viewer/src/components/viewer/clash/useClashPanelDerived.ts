/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useMemo, useState } from 'react';
import {
  CLASH_REVIEW_STATUSES,
  classifyRuleCoverage,
  describeEmptyRuleSides,
  isTouching,
  ruleHadNoMatch,
  sortClashes,
  type Clash,
  type ClashGroup,
  type ClashProgress,
  type ClashResult,
  type ClashReviewStatus,
  type ClashSeverity,
  type ClashSortBy,
} from '@ifc-lite/clash';
import type { ClashFocusMode, useClash } from '@/hooks/useClash';
import type { ClashSettingsGroupBy } from '@/lib/clash/persistence';
import type { AsyncRun } from '@/hooks/useAsyncRun';
import { getPresortedClashes } from '@/store/slices/clash-result-projection';
import { duplicateSetSections } from '@/lib/clash/duplicate-set-sections';
import { clashDisplayRows, type ClashDisplaySection } from '@/lib/clash/display-rows';
import type { ClashResultView } from '../ClashResultSummary';
import { useManualClashGroups } from '../useManualClashGroups';
import { SEVERITY, SEVERITY_ORDER } from './severity';
import { REVIEW_STATUS } from './ClashResultRows';
import type { TranslationKey, TranslationParameters } from '@/i18n';

export interface UseClashPanelDerivedArgs {
  result: ClashResult | null;
  groups: ClashGroup[] | null;
  running: boolean;
  progress: ClashProgress | null;
  hasReviews: boolean;
  hideTouching: boolean;
  statusFilter: ReadonlySet<ClashReviewStatus>;
  sortBy: ClashSortBy;
  groupBy: ClashSettingsGroupBy;
  focusMode: ClashFocusMode;
  suppressedCount: number;
  reviewOf: (clash: Clash) => ClashReviewStatus;
  focusClashes: ReturnType<typeof useClash>['focusClashes'];
  runTopic: AsyncRun['start'];
  t: (key: TranslationKey, params?: TranslationParameters) => string;
  revision: string;
}

/** Derived filtering, grouping, virtualization rows, coverage state, and manual-group state for ClashPanel. */
export function useClashPanelDerived({
  result,
  groups,
  running,
  progress,
  hasReviews,
  hideTouching,
  statusFilter,
  sortBy,
  groupBy,
  focusMode,
  suppressedCount,
  reviewOf,
  focusClashes,
  runTopic,
  t,
  revision,
}: UseClashPanelDerivedArgs) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Flat pairs vs. the existing spatial-cluster grouping (`groupClashes({ by:
   *  'cluster' })`, already computed into `groups` on every run for BCF export). */
  const [resultView, setResultView] = useState<ClashResultView>('pairs');

  const toggleSection = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** Touching (≈0 m contact) count — surfaced so the user can choose to hide them. */
  const touchingCount = useMemo(
    () => (result ? result.clashes.filter((c) => isTouching(c)).length : 0),
    [result],
  );

  const reviewCounts = useMemo(() => {
    const counts: Record<ClashReviewStatus, number> = { open: 0, resolved: 0, accepted: 0 };
    if (!result) return counts;
    if (!hasReviews) { counts.open = result.clashes.length; return counts; }
    for (const c of result.clashes) counts[reviewOf(c)] += 1;
    return counts;
  }, [result, hasReviews, reviewOf]);

  /** The clashes actually shown: touching + status filters applied, then ordered by `sortBy`. */
  const visibleClashes = useMemo(() => {
    if (!result) return [] as Clash[];
    let list = hideTouching ? result.clashes.filter((c) => !isTouching(c)) : result.clashes;
    // Status filter: skip the per-clash lookup entirely when all statuses show (default).
    if (statusFilter.size < CLASH_REVIEW_STATUSES.length) {
      list = list.filter((c) => statusFilter.has(reviewOf(c)));
    }
    return getPresortedClashes(list, sortBy) ?? sortClashes(list, sortBy);
  }, [result, hideTouching, sortBy, statusFilter, reviewOf]);

  // A duplicate scan renders one section per coincident SET instead of generic buckets (#2530).
  const setSections = useMemo(
    () => duplicateSetSections(result, groups, visibleClashes),
    [result, groups, visibleClashes],
  );
  const isDuplicateSetView = setSections !== null;
  const effectiveResultView = isDuplicateSetView && resultView === 'issues' ? 'pairs' : resultView;

  // Group the (filtered, sorted) clash list for display along the selected dimension.
  const sections = useMemo<ClashDisplaySection[]>(() => {
    void revision;
    if (!result) return [] as ClashDisplaySection[];
    if (setSections) {
      return setSections.map((s) => ({
        key: s.key,
        label: s.label,
        color: SEVERITY[s.severity].color,
        items: s.items,
      }));
    }
    const buckets = new Map<string, Clash[]>();
    for (const c of visibleClashes) {
      const key =
        groupBy === 'severity'
          ? c.severity
          : groupBy === 'rule'
            ? c.rule
            : c.a.tag <= c.b.tag ? `${c.a.tag} × ${c.b.tag}` : `${c.b.tag} × ${c.a.tag}`;
      const list = buckets.get(key);
      if (list) list.push(c);
      else buckets.set(key, [c]);
    }
    const entries = [...buckets.entries()];
    if (groupBy === 'severity') {
      entries.sort((a, b) => SEVERITY_ORDER.indexOf(a[0] as ClashSeverity) - SEVERITY_ORDER.indexOf(b[0] as ClashSeverity));
    } else {
      entries.sort((a, b) => b[1].length - a[1].length);
    }
    const ruleNames = new Map(result.rulesRun.map((r) => [r.id, r.name]));
    return entries.map(([key, items]) => ({
      key,
      label:
        groupBy === 'severity'
          ? t(SEVERITY[key as ClashSeverity].labelKey)
          : groupBy === 'rule'
            ? ruleNames.get(key) ?? key
            : key,
      color: groupBy === 'severity' ? SEVERITY[key as ClashSeverity].color : undefined,
      items,
    }));
  }, [result, setSections, visibleClashes, groupBy, t, revision]);

  const visibleIds = useMemo(
    () => new Set(groups?.length && !isDuplicateSetView ? visibleClashes.map((c) => c.id) : []),
    [groups, isDuplicateSetView, visibleClashes],
  );
  const issueSections = useMemo<ClashDisplaySection[]>(() => {
    if (!groups || effectiveResultView !== 'issues') return [];
    return groups
      .map((g) => ({
        key: g.id,
        label: g.title,
        color: SEVERITY[g.severity].color,
        items: sortClashes(
          g.members.filter((m) => visibleIds.has(m.id)),
          sortBy,
        ),
      }))
      .filter((s) => s.items.length > 0);
  }, [groups, effectiveResultView, visibleIds, sortBy]);

  const showManualGroups = useCallback(() => setResultView('groups'), []);
  const manual = useManualClashGroups({
    clashes: result?.clashes,
    visibleClashes,
    sortBy,
    focusMode,
    focusClashes,
    runTopic,
    showGroups: showManualGroups,
  });

  const activeSections = effectiveResultView === 'issues'
    ? issueSections
    : effectiveResultView === 'groups'
      ? manual.sections
      : sections;

  const total = result?.summary.total ?? 0;
  const shown = visibleClashes.length;
  const issueCount = useMemo(() => groups && visibleIds.size && effectiveResultView !== 'issues'
    ? groups.reduce((count, g) => g.members.some((m) => visibleIds.has(m.id)) ? count + 1 : count, 0)
    : issueSections.length, [effectiveResultView, issueSections, groups, visibleIds]);
  const bySeverity = result?.summary.bySeverity;

  const coverageOutcome = useMemo(
    () => (result ? classifyRuleCoverage(result) : 'unknown'),
    [result],
  );
  const emptyRuleNames = useMemo(() => {
    if (!result?.ruleCoverage) return [] as string[];
    const names = new Map(result.rulesRun.map((r) => [r.id, r.name]));
    return result.ruleCoverage.filter(ruleHadNoMatch).map((c) => names.get(c.rule) ?? c.rule);
  }, [result]);
  const emptySelectorDescriptions = useMemo(() => {
    if (!result?.ruleCoverage) return [] as string[];
    const rules = new Map(result.rulesRun.map((r) => [r.id, r]));
    return result.ruleCoverage
      .filter(ruleHadNoMatch)
      .map((c) => describeEmptyRuleSides(rules.get(c.rule), c));
  }, [result]);
  const isMultiRuleRun = (result?.rulesRun.length ?? 0) > 1;

  const displayRows = useMemo(
    () => clashDisplayRows(activeSections, collapsed, expanded),
    [activeSections, collapsed, expanded],
  );

  const hasExpanded = expanded.size > 0;
  const typeAnyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!hasExpanded) return counts;
    for (const c of result?.clashes ?? []) {
      counts.set(c.a.tag, (counts.get(c.a.tag) ?? 0) + 1);
      if (c.b.tag !== c.a.tag) counts.set(c.b.tag, (counts.get(c.b.tag) ?? 0) + 1);
    }
    return counts;
  }, [result, hasExpanded]);

  const progressState = running && progress
    ? progress.total > 0
      ? {
          label: t('clashPanel.progress.checking', { done: progress.done.toLocaleString(), total: progress.total.toLocaleString() }),
          percent: Math.min(100, Math.round((progress.done / progress.total) * 100)),
        }
      : { label: t('clashPanel.progress.preparing'), percent: null }
    : null;

  const listOnlyWithIssues = groups != null && !isDuplicateSetView;
  const listOnlyCounts = effectiveResultView === 'groups'
    ? t('clashGroups.groupCount', { count: manual.groupCount })
    : t(shown < total
      ? (listOnlyWithIssues ? 'clashGroups.clashSummaryShownIssues' : 'clashGroups.clashSummaryShown')
      : (listOnlyWithIssues ? 'clashGroups.clashSummaryIssues' : 'clashGroups.clashSummary'),
    { clashes: t('clashGroups.clashCount', { count: total }), shown, issues: t('clashGroups.issueCount', { count: issueCount }) });
  const listOnlyFilters = [
    ...(hideTouching ? [t('clashPanel.hideTouchingLabel')] : []),
    ...(statusFilter.size === 0
      ? [t('clashPanel.listOnly.noStatuses')]
      : statusFilter.size < CLASH_REVIEW_STATUSES.length
        ? [CLASH_REVIEW_STATUSES.filter((st) => statusFilter.has(st)).map((st) => t(REVIEW_STATUS[st].labelKey)).join('/')]
        : []),
  ];
  const listOnlyExcluded = suppressedCount > 0 ? t('clashPanel.listOnly.excluded', { count: suppressedCount }) : undefined;

  return {
    collapsed,
    expanded,
    resultView,
    setResultView,
    toggleSection,
    toggleExpand,
    showManualGroups,
    touchingCount,
    reviewCounts,
    isDuplicateSetView,
    effectiveResultView,
    total,
    shown,
    issueCount,
    bySeverity,
    coverageOutcome,
    emptyRuleNames,
    emptySelectorDescriptions,
    isMultiRuleRun,
    displayRows,
    typeAnyCounts,
    progressState,
    listOnlyCounts,
    listOnlyFilters,
    listOnlyExcluded,
    manual,
  };
}
