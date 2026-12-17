/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { reviewOfChoice } from '@/lib/clash/review-choice';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Crosshair,
  Info,
  Settings2,
  GitCompare,
  ArrowUpDown,
  Layers,
  FolderPlus,
  Rows3,
} from 'lucide-react';
import { toast } from '@/components/ui/toast';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { useClash, type ClashFocusMode } from '@/hooks/useClash';
import type { SaveResult } from '@/lib/clash/persistence';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { rerunClashRequest, rerunTooltip, runRequestOf } from '@/lib/clash/run-request';
import { releaseOwnedClashVisibility } from '@/lib/clash/visibility-ownership';
import { useViewerStore } from '@/store';
import { getPresortedClashes } from '@/store/slices/clash-result-projection';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { ClashSettingsDialog } from '@/components/viewer/ClashSettingsDialog';
import { ClashRevisionCompareDialog } from '@/components/viewer/ClashRevisionCompareDialog';
import { useClashSavedReportsAction } from '@/components/viewer/ClashSavedReportsDialog';
import { ClashManualGroupDialog } from '@/components/viewer/ClashManualGroupDialog';
import { useManualClashGroups } from '@/components/viewer/useManualClashGroups';
import { ClashGroupHeaderWithActions } from '@/components/viewer/ClashGroupHeaderWithActions';
import { ClashQualityGates, useQualityGateSummary } from './ClashQualityGates';
import { ClashSectionStrip, type ClashStripSection } from '@/components/viewer/clash/ClashSectionStrip';
import { ClashListOnlyBar } from '@/components/viewer/clash/ClashListOnlyBar';
import { useClashListOnly } from '@/components/viewer/clash/useClashListOnly';
import { ClashExclusionsList } from '@/components/viewer/clash/ClashExclusionsList';
import { ClashDetectionControls } from '@/components/viewer/clash/ClashDetectionControls';
import { ClashFiltersSection } from '@/components/viewer/clash/ClashFiltersSection';
import {
  ClashDetailRow,
  ClashPairRow,
  REVIEW_STATUS,
  clashRowEstimateSize,
  clashRowKey,
} from '@/components/viewer/clash/ClashResultRows';
import { ClashResultSummary, type ClashResultView } from '@/components/viewer/ClashResultSummary';
import { ClashResultState } from '@/components/viewer/clash/ClashResultState';
import { SEVERITY, SEVERITY_ORDER } from '@/components/viewer/clash/severity';
import { ResultAction, SelectionSummary } from '@/components/viewer/result/ResultAction';
import { SelectAllControl } from '@/components/viewer/result/SelectAllControl';
import { createNativeClashTopic } from '@/lib/clash/clash-native-topic';
import { duplicateSetSections } from '@/lib/clash/duplicate-set-sections';
import { clashDisplayRows, type ClashDisplaySection } from '@/lib/clash/display-rows';
import {
  isTouching,
  sortClashes,
  classifyRuleCoverage,
  describeEmptyRuleSides,
  ruleHadNoMatch,
  CLASH_REVIEW_STATUSES,
  type Clash,
  type ClashReviewStatus,
  type ClashSeverity,
  type ClashSortBy,
} from '@ifc-lite/clash';
import { ClashModelTagNotice } from './ClashModelTagNotice';
import { ClashHelp } from './ClashHelp';
import { AnalysisPanel, AnalysisStaleRegion } from './analysis/AnalysisPanel';
import { AnalysisEmptyState } from './analysis/AnalysisEmptyState';
import { AnalysisResultList } from './analysis/AnalysisResultList';
import { loadDemoClashModel } from '@/lib/tours/demo-kit';
import { useTranslation, type TranslationKey } from '@/i18n';

interface ClashPanelProps {
  onClose?: () => void;
}
type ClashSection = ClashDisplaySection;

const SORT_LABEL_KEY: Record<ClashSortBy, TranslationKey> = {
  severity: 'clashPanel.sort.severity', depth: 'clashPanel.sort.depth', distance: 'clashPanel.sort.distance',
};

export function ClashPanel({ onClose }: ClashPanelProps) {
  const { t, revision } = useTranslation();
  const {
    result,
    groups,
    running,
    error,
    progress,
    mode,
    tolerance,
    clearance,
    groupBy,
    selectedId,
    presets,
    modelCount,
    statusFilter,
    reviewOf, displayReviewOf,
    reviewCommentOf,
    setReview,
    toggleStatusFilter,
    setMode,
    setTolerance,
    setClearance,
    setGroupBy,
    runAll, runMatrix, runHostRules, runPreset, runDuplicates,
    cancelRun,
    focusClash,
    focusClashes,
    selectElement,
    highlightAll,
    clearHighlight,
    clearAll,
    exclusions,
    suppressedCount,
    exclusionCountOf,
    excludeTypePair,
    excludeTypeAny,
    excludeElementPair,
    removeExclusion,
    setExclusionEnabled,
    clearExclusions,
    invalidateSolidCompute,
  } = useClash();
  const rawResult = useViewerStore((s) => s.clashRawResult);
  const hasReviews = useViewerStore((s) => s.clashReviews.size > 0);
  // Clash runs on meshes; a retained model's are shape-only (#7955 M2), so no run control starts one.
  const unboundedStreaming = useViewerStore((s) => hasUnboundedStreamingModel(s.models));
  const shapeOnly = useViewerStore((s) => hasRetainedShapeOnlyModel(s.models)) || unboundedStreaming;
  const shapeOnlyReason = unboundedStreaming ? t(UNBOUNDED_READ_ONLY_REASON) : shapeOnly ? t(RETAINED_SHAPE_ONLY_REASON) : undefined;

  // In-app BCF: create a topic from a clash without leaving the tool (#1279).
  const setBcfPanelVisible = useViewerStore((s) => s.setBcfPanelVisible);

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Flat pairs vs. the existing spatial-cluster grouping (`groupClashes({ by:
   *  'cluster' })`, already computed into `groups` on every run for BCF export —
   *  this is the first time the RESULTS LIST itself surfaces it). View-only
   *  state: it doesn't change what was detected, only how it's displayed. */
  const [resultView, setResultView] = useState<ClashResultView>('pairs');
  const clusterEpsilon = useViewerStore((s) => s.clashClusterEpsilon);
  // View settings live in the store so they survive a panel switch (#1464).
  const sortBy = useViewerStore((s) => s.clashSortBy);
  const setSortBy = useViewerStore((s) => s.setClashSortBy);
  const hideTouching = useViewerStore((s) => s.clashHideTouching);
  const setHideTouching = useViewerStore((s) => s.setClashHideTouching);
  /** How the rest of the model is shown when a clash is focused (#1275). */
  const focusMode = useViewerStore((s) => s.clashFocusMode);
  const setFocusMode = useViewerStore((s) => s.setClashFocusMode);
  /** On-demand intersection-solid state for the focused clash — see `focusClash` in `useClash`. */
  const clashSolidStatus = useViewerStore((s) => s.clashSolidStatus);
  const clashSolidVolumeM3 = useViewerStore((s) => s.clashSolidVolumeM3);
  const clashSolidReason = useViewerStore((s) => s.clashSolidReason);
  const clashSolidThicknessM = useViewerStore((s) => s.clashSolidThicknessM);
  const clashSolidRequiredM = useViewerStore((s) => s.clashSolidRequiredM);
  const [showHelp, setShowHelp] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const savedReports = useClashSavedReportsAction();
  // One BCF topic capture at a time across the clash and group actions (C-2):
  // a same-tick double press is refused, and a capture that settles after the
  // panel closed creates nothing.
  const topicFlight = useAsyncRun();
  const creatingTopic = topicFlight.busy;
  const runTopic = topicFlight.start;
  // The setup, quality gates, filters and exclusions fold into one strip of
  // toggles once a result exists, so the result list gets the vertical room.
  // None is open by default; opening one closes the previous.
  // In the store so a tour step can open the section holding its anchor.
  const openSection = useViewerStore((s) => s.clashOpenSection);
  const setOpenSection = useViewerStore((s) => s.setClashOpenSection);
  // "List only": everything above the list folds into one slim line (per-user preference).
  const [listOnly, setListOnly] = useClashListOnly();

  // Clear the clash colours + overlap box when the panel closes/unmounts so they
  // don't linger on the model after the user leaves clash mode. Restore the
  // colour-override channel to an active lens (if any) rather than blanking it. (#1277)
  useEffect(() => () => {
    const s = useViewerStore.getState();
    // Reparenting a still-open panel into a split, float or pop-out remounts it.
    // The secondary panel can be open without the primary visibility flag.
    // Preserve the pair until every host has released Clash (#5828).
    if (s.clashPanelVisible || s.sidebarSecondaryPanel === 'clash' ||
      s.floatingPanels.some((panel) => panel.id === 'clash') || s.poppedOutIds.includes('clash')) return;
    // Release only the isolation/ghost CLASH installed (#5829): a storey isolation
    // or X-ray set elsewhere survives, as for runs (`discardSolidPresentation`).
    s.clearEntitySelection();
    releaseOwnedClashVisibility(s);
    // One call, not a field list: this cleanup used to clear the selected id,
    // the pair tint, the overlap box and the solid but NOT `clashContactLines`,
    // so a focused clash whose contact interface HAD been built (the preferred
    // marker — `useClash` sets the lines and nulls the box in that case) left
    // its outline drawn after the panel unmounted (#2654 review).
    s.clearClashFocus();
    s.setPendingColorUpdates(s.lensAppliedColors ?? new Map());
    // Drop any in-flight solid compute too — without this, a compute kicked
    // off just before the panel closes can resolve AFTER this cleanup runs
    // and re-apply a solid + full-model ghost onto a view the user already
    // left (the leaked-ghosting bug this whole feature is most at risk of).
    invalidateSolidCompute();
  }, [invalidateSolidCompute]);

  const toggleSection = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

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

  // A duplicate scan renders one section per coincident SET ("3 coincident
  // IfcColumn objects" holding its pair rows) instead of the generic
  // severity/rule/typePair buckets — the pairwise rows alone overstate N
  // copies as N(N−1)/2 sibling findings (#2530). Falls through to the generic
  // sections for every other run (and if the grouping is stale). Computed
  // separately from `sections` so the "Group by" control can tell whether it
  // is actually in effect (review: the select kept re-running this memo and
  // changing `groupBy` without ever affecting the rendered list).
  const setSections = useMemo(
    () => duplicateSetSections(result, groups, visibleClashes),
    [result, groups, visibleClashes],
  );
  const isDuplicateSetView = setSections !== null;
  // A duplicate scan's grouping is coincident SETS, not spatial proximity, so
  // the Pairs/Issues toggle and its epsilon wording do not apply there, and a
  // stale 'issues' choice from an earlier clash scan must not leak in either
  // (`resultView` is component state that survives a result change). (#2535)
  const effectiveResultView = isDuplicateSetView && resultView === 'issues' ? 'pairs' : resultView;

  // Group the (filtered, sorted) clash list for display along the selected dimension.
  // Items keep their sorted order within each bucket.
  const sections = useMemo<ClashSection[]>(() => {
    if (!result) return [] as ClashSection[];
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
    // Map rule id → human name for "By rule" labels. rulesRun covers every rule
    // that actually ran — discipline presets, custom presets, the synthetic
    // "all-clashes" and the duplicate scan — so no hardcoding is needed.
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

  /**
   * The same (filtered, sorted) clashes re-organized along the existing spatial
   * clustering (`groups`, from `groupClashes({ by: 'cluster' })`) instead of
   * severity/rule/type-pair — one section per coordination issue rather than per
   * raw pair. A group can straddle the current filters (touching/status), so
   * only its VISIBLE members are shown and empty groups are dropped; the pairs
   * inside are never removed, only re-organized (issue #groupClashes-ui).
   */
  const visibleIds = useMemo(() => new Set(groups?.length && !isDuplicateSetView ? visibleClashes.map((c) => c.id) : []),
    [groups, isDuplicateSetView, visibleClashes]);
  const issueSections = useMemo<ClashSection[]>(() => {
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
  const {
    sections: manualSections, groupCount: manualGroupCount, membersById: manualMembersById,
    selected: selectedClashes, checkedIds: checkedClashIds, selection: clashSelection, visibleIds: visibleClashIds,
    dialog: groupDialog, setDialog: setGroupDialog, openCreate: openCreateGroupDialog, openAddToGroup,
    submitDialog: submitGroupDialog, removeGroup: removeManualGroup, dialogProps,
    removeMember: removeManualGroupMember, createBcfTopic: createBcfTopicForGroup,
  } = useManualClashGroups({
    clashes: result?.clashes, visibleClashes, sortBy, focusMode, focusClashes, runTopic,
    showGroups: showManualGroups,
  });
  const activeSections = effectiveResultView === 'issues'
    ? issueSections
    : effectiveResultView === 'groups'
      ? manualSections
      : sections;

  const total = result?.summary.total ?? 0;
  const shown = visibleClashes.length;
  // Filter-aware: `groups.length` would count clusters that the touching/status
  // filters have emptied out, so the header would say "2 issues" while the list
  // below (built from the same `issueSections`) renders only 1.
  const issueCount = useMemo(() => groups && visibleIds.size && effectiveResultView !== 'issues'
    ? groups.reduce((count, g) => g.members.some((m) => visibleIds.has(m.id)) ? count + 1 : count, 0)
    : issueSections.length, [effectiveResultView, issueSections, groups, visibleIds]);
  const bySeverity = result?.summary.bySeverity;

  // Case (c) from the clash-matrix design: "0 clashes" because no rule matched
  // any elements in this model reads as "your model is clean" unless we say
  // otherwise. `classifyRuleCoverage` distinguishes that from a genuine
  // zero-clash result; the panel only needs the loud 'no-match' case plus the
  // list of empty rule names for a short explanation.
  const coverageOutcome = useMemo(
    () => (result ? classifyRuleCoverage(result) : 'unknown'),
    [result],
  );
  const emptyRuleNames = useMemo(() => {
    if (!result?.ruleCoverage) return [] as string[];
    const names = new Map(result.rulesRun.map((r) => [r.id, r.name]));
    return result.ruleCoverage.filter(ruleHadNoMatch).map((c) => names.get(c.rule) ?? c.rule);
  }, [result]);
  // Describes WHICH side(s) matched nothing, per empty rule — used when the
  // run was a single ad-hoc rule (`runAll`/`runPreset`, one rule), where "the
  // matrix didn't apply" would be a false claim: there was no matrix, just one
  // rule whose A or B side doesn't describe this model. The wording lives in
  // the clash package because only its coverage says whether a side was a
  // selector or a resolved filter (#3902).
  const emptySelectorDescriptions = useMemo(() => {
    if (!result?.ruleCoverage) return [] as string[];
    const rules = new Map(result.rulesRun.map((r) => [r.id, r]));
    return result.ruleCoverage
      .filter(ruleHadNoMatch)
      .map((c) => describeEmptyRuleSides(rules.get(c.rule), c));
  }, [result]);
  // Only a real multi-rule discipline-matrix run (`runMatrix`) can be
  // truthfully described as "the matrix didn't run" — a single ad-hoc rule
  // (`runAll`'s self-clash, or a one-off `runPreset`) never involved a
  // matrix at all, so that case must name the empty selector instead.
  const isMultiRuleRun = (result?.rulesRun.length ?? 0) > 1;

  // Flatten sections → a single row list (group header, clash row, and an
  // expanded-detail row for opened clashes) so the list virtualizes cleanly and
  // stays smooth at 10k+ clashes. Collapsed sections contribute only their
  // header. (#1277 list handling)
  const displayRows = useMemo(
    () => clashDisplayRows(activeSections, collapsed, expanded),
    [activeSections, collapsed, expanded],
  );

  /**
   * Create a BCF topic from the selected clash (or the whole result) directly in
   * the in-app issue tracker — no download/re-import round-trip (#1279). The
   * clash is framed + selected first so the captured viewpoint shows it.
   */
  const createBcfTopic = useCallback(async (): Promise<void> => {
    if (!result) return;
    const clash = selectedId ? result.clashes.find(c => c.id === selectedId) : undefined;
    await runTopic(async ({isCurrent}) => {
      try {
        const created = await createNativeClashTopic({clashes:clash?[clash]:[],total,mode:focusMode,focusClash,focusClashes,isCurrent});
        if(created) toast.success(t('clashTools.bcfTopic.created'), {label:t('clashTools.bcfTopic.open'),onClick:()=>setBcfPanelVisible(true)});
      } catch(error) { console.error('[clash] BCF topic creation failed',error); if(isCurrent()) toast.error(error instanceof Error?error.message:'Could not create a BCF topic for this clash.'); }
    });
  },[result,selectedId,runTopic,total,focusMode,focusClash,focusClashes,t,setBcfPanelVisible]);

  /** Switch the focus mode and immediately re-apply it to the selected clash so
   *  the change is visible without re-clicking the row (#1275). */
  const changeFocusMode = useCallback(
    (mode: ClashFocusMode): void => {
      setFocusMode(mode);
      const current = selectedId ? result?.clashes.find((c) => c.id === selectedId) : undefined;
      if (current) focusClash(current, mode);
    },
    [selectedId, result, focusClash],
  );

  /** Set a review and surface a quota/serialize failure instead of dropping it
   *  (the edit still shows in-session; the toast says it was not saved). (#1468) */
  const applyReview = useCallback(
    (clash: Clash, patch: { status?: ClashReviewStatus; comment?: string; disposition?: 'ignored' | null }): void => {
      const res = setReview(clash, patch);
      if (!res.ok) toast.error(res.message);
    },
    [setReview],
  );

  /** Add an exclusion, surfacing a refused write instead of dropping it. */
  const applyExclusion = useCallback((add: () => SaveResult): void => {
    const res = add();
    if (!res.ok) toast.error(res.message);
  }, []);

  /**
   * How many clashes of the CURRENT (already exclusion-filtered) result share a
   * type pair — i.e. how many a type-pair rule would remove right now. Read off
   * the result summary, whose bucket key is the sorted `"<tag> vs <tag>"` pair.
   */
  const typePairCount = useCallback(
    (clash: Clash): number => result?.summary.byTypePair[[clash.a.tag, clash.b.tag].sort().join(' vs ')] ?? 0,
    [result],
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

  const lastRun = runRequestOf(result);
  const rerunLast = (): void => { void rerunClashRequest(lastRun, { runAll, runMatrix, runHostRules, runPreset, runDuplicates }); };
  const progressState = running && progress
    ? progress.total > 0
      ? {
          label: t('clashPanel.progress.checking', { done: progress.done.toLocaleString(), total: progress.total.toLocaleString() }),
          percent: Math.min(100, Math.round((progress.done / progress.total) * 100)),
        }
      : { label: t('clashPanel.progress.preparing'), percent: null }
    : null;

  const detectionControls = (
    <ClashDetectionControls
      mode={mode}
      tolerance={tolerance}
      clearance={clearance}
      running={running}
      shapeOnly={shapeOnly}
      shapeOnlyReason={shapeOnlyReason}
      presets={presets}
      onSetMode={setMode}
      onSetTolerance={setTolerance}
      onSetClearance={setClearance}
      onRunAll={runAll}
      onRunDuplicates={runDuplicates}
      onRunMatrix={runMatrix}
      onRunHostRules={runHostRules}
      onRunPreset={runPreset}
      onCancel={cancelRun}
    />
  );

  const filtersContent = (
    <ClashFiltersSection
      hideTouching={hideTouching}
      touchingCount={touchingCount}
      statusFilter={statusFilter}
      reviewCounts={reviewCounts}
      focusMode={focusMode}
      selectedId={selectedId}
      clashSolidStatus={clashSolidStatus}
      clashSolidVolumeM3={clashSolidVolumeM3}
      clashSolidReason={clashSolidReason}
      clashSolidThicknessM={clashSolidThicknessM}
      clashSolidRequiredM={clashSolidRequiredM}
      creatingTopic={creatingTopic}
      selectedClashes={selectedClashes}
      visibleClashIds={visibleClashIds}
      onSetHideTouching={setHideTouching}
      onToggleStatusFilter={toggleStatusFilter}
      onChangeFocusMode={changeFocusMode}
      onHighlightAll={highlightAll}
      onClearHighlight={clearHighlight}
      onCreateBcfTopic={createBcfTopic}
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <Layers className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        {effectiveResultView === 'issues' ? (
          <span className="text-muted-foreground" title={t('clashPanel.clusterRadiusTooltip', { epsilon: clusterEpsilon })}>
            {t('clashPanel.groupedByProximity')}
          </span>
        ) : effectiveResultView === 'groups' ? (
          <span className="text-muted-foreground">{t('clashPanel.userDefinedGroups')}</span>
        ) : (
          <select
            value={groupBy} aria-label={t('clashPanel.groupByLabel')}
            onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
            disabled={isDuplicateSetView}
            title={
              isDuplicateSetView
                ? t('clashPanel.duplicateScanGroupTooltip')
                : undefined
            }
            className="min-w-0 rounded border border-border bg-transparent px-1.5 py-0.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <option value="severity">{t('clashPanel.groupBySeverityOption')}</option>
            <option value="rule">{t('clashPanel.groupByRuleOption')}</option>
            <option value="typePair">{t('clashPanel.groupByTypePairOption')}</option>
          </select>
        )}
        <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <select
          value={sortBy} aria-label={t('clashPanel.sortByLabel')}
          onChange={(e) => setSortBy(e.target.value as ClashSortBy)}
          className="min-w-0 rounded border border-border bg-transparent px-1.5 py-0.5"
        >
          {(['severity', 'depth', 'distance'] as ClashSortBy[]).map((s) => (
            <option key={s} value={s}>{t(SORT_LABEL_KEY[s])}</option>
          ))}
        </select>
      </div>
    </ClashFiltersSection>
  );

  // The same wording as the regular summary, so a filtered list still says how
  // many findings are shown ("100 clashes · 1 shown").
  const listOnlyWithIssues = groups != null && !isDuplicateSetView;
  const listOnlyCounts = effectiveResultView === 'groups'
    ? t('clashGroups.groupCount', { count: manualGroupCount })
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
  // List-only folds the Excluded section away, so an exclusion that hides
  // findings has to be named in the slim line, or a fully excluded run reads as clean.
  const listOnlyExcluded = suppressedCount > 0 ? t('clashPanel.listOnly.excluded', { count: suppressedCount }) : undefined;
  const qualitySummary = useQualityGateSummary();
  const exclusionsList = (
    <ClashExclusionsList
      exclusions={exclusions}
      suppressedCount={suppressedCount}
      countOf={exclusionCountOf}
      onSetEnabled={(id, enabled) => applyExclusion(() => setExclusionEnabled(id, enabled))}
      onRemove={(id) => applyExclusion(() => removeExclusion(id))}
      onClearAll={() => applyExclusion(clearExclusions)}
    />
  );
  const stripSections: ClashStripSection[] = [
    { id: 'detection', label: t('clashPanel.detectionSectionLabel'), content: <div className="space-y-3 border-b border-border p-3">{detectionControls}</div> },
    { id: 'quality', label: t('clashQuality.title'), summary: qualitySummary, content: <ClashQualityGates /> },
    { id: 'filters', label: t('clashPanel.viewSectionLabel'), hidden: total === 0, content: filtersContent },
    {
      id: 'excluded', label: t('clashPanel.excluded.header'), hidden: exclusions.length === 0,
      summary: suppressedCount > 0 ? t('clashPanel.excluded.countHidden', { count: suppressedCount }) : exclusions.length,
      content: exclusionsList,
    },
  ];

  return (
    <AnalysisPanel
      icon={<Crosshair className="text-clash-overlap" />}
      title={t('clashPanel.title')}
      onClose={onClose}
      run={{
        hasResult: result != null,
        running,
        onRerun: rerunLast,
        onCancel: cancelRun,
        rerunLabel: rerunTooltip(t, lastRun),
        cancelLabel: t('clashPanel.cancel'),
      }}
      onClearResults={clearAll}
      actions={[
        result != null && {
          id: 'clash-list-only', label: t('clashPanel.listOnly.enter'), icon: <Rows3 className="h-4 w-4" />,
          pressed: listOnly, onSelect: () => setListOnly(!listOnly),
        },
        { id: 'clash-settings', label: t('clashTools.settings.title'), icon: <Settings2 className="h-4 w-4" />, onSelect: () => setSettingsOpen(true) },
        savedReports.action,
        { id: 'clash-revision-compare', label: t('clashTools.revisionCompare.triggerTooltip'), icon: <GitCompare className="h-4 w-4" />, onSelect: () => setCompareOpen(true) },
        { id: 'clash-help', label: t('clashPanel.helpTooltip'), icon: <Info className="h-4 w-4" />, pressed: showHelp, onSelect: () => setShowHelp((v) => !v) },
      ]}
      dialogs={(
        <>
          <ClashSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
          <ClashRevisionCompareDialog open={compareOpen} onOpenChange={setCompareOpen} />
          {savedReports.dialog}
        </>
      )}
      error={error}
      progress={progressState}
      staleFor={rawResult}
    >
      {showHelp && <ClashHelp />}

      {/* Before the first run there is no list to make room for: the setup sits
          open with the quality gates and any saved exclusions, so a gate can be
          edited and an exclusion disabled before running. Once a result exists all
          three fold into the section strip below, so the list keeps the height. */}
      {result == null && (
        <>
          <div className="p-3 space-y-3 border-b border-border">{detectionControls}</div>
          <ClashQualityGates />
          {exclusions.length > 0 && exclusionsList}
        </>
      )}

      <ClashModelTagNotice />

      {result && !listOnly && <ClashSectionStrip sections={stripSections} openId={openSection} onOpenChange={setOpenSection} />}

      {result && listOnly && (
        <ClashListOnlyBar
          counts={listOnlyCounts}
          view={t(`clashGroups.view.${effectiveResultView}`)}
          filters={listOnlyFilters}
          excluded={listOnlyExcluded}
          onExpand={() => setListOnly(false)}
        />
      )}

      {/* Summary */}
      {result && !listOnly && (
        <AnalysisStaleRegion className="px-3 py-1.5 border-b border-border" {...tourAnchor(TOUR_ANCHORS.clashSummary)}>
          <ClashResultSummary
            total={total}
            shown={shown}
            issueCount={issueCount}
            manualGroupCount={manualGroupCount}
            resultView={resultView}
            effectiveView={effectiveResultView}
            setResultView={setResultView}
            clusterEpsilon={clusterEpsilon}
            groupsAvailable={groups != null}
            duplicateSetView={isDuplicateSetView}
            bySeverity={bySeverity}
          />
        </AnalysisStaleRegion>
      )}

      {/* Toolbar: group-by + sort + actions */}
      {result && !listOnly && total > 0 && (
        <div className="px-3 py-1.5 border-b border-border text-xs space-y-1">
          {/* Selection: which findings the bulk actions above apply to (U02, #6925). */}
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <SelectAllControl selection={clashSelection} pageKeys={visibleClashIds} populationTotal={visibleClashIds.length} />
            {/* A select-all line already states the selected count. */}
            <SelectionSummary highlighted={selectedId !== null} selected={clashSelection.state.selectAll ? 0 : checkedClashIds.size} />
            <ResultAction
              acts="selected"
              selection={clashSelection.state}
              disabled={selectedClashes.length < 2}
              title={t('clashPanel.groupSelectedTooltip')}
              icon={<FolderPlus className="h-3.5 w-3.5" />}
              label={`${t('clashPanel.groupSelectedButton')}${selectedClashes.length > 0 ? ` (${selectedClashes.length})` : ''}`}
              onRun={openCreateGroupDialog}
            />
          </div>
        </div>
      )}


      {/* Results — virtualized so 10k+ clashes stay smooth (#1277). */}
      <AnalysisStaleRegion className="flex-1 min-h-0 flex flex-col">
        <AnalysisResultList
          className="flex-1 min-h-0"
          {...tourAnchor(TOUR_ANCHORS.clashResults)}
          items={displayRows}
          getKey={clashRowKey}
          estimateSize={clashRowEstimateSize}
          overscan={16}
          renderRow={(row) => (
            row.kind === 'group' ? (
            <ClashGroupHeaderWithActions
              section={row}
              collapsed={collapsed.has(row.key)}
              creatingTopic={creatingTopic}
              focusMode={focusMode} membersById={manualMembersById}
              onToggle={toggleSection}
              onFocus={focusClashes}
              onAddToGroup={openAddToGroup}
              onCreateBcf={(groupId) => { void createBcfTopicForGroup(groupId); }}
              onRename={(groupId, label) => setGroupDialog({ mode: 'rename', groupId, initialName: label })}
              onRemove={removeManualGroup}
              showGroups={showManualGroups}
            />
          ) : row.kind === 'detail' ? (
            <ClashDetailRow
              clash={row.clash}
              modelCount={modelCount}
              focusMode={focusMode}
              typeAnyCountOf={(tag) => typeAnyCounts.get(tag) ?? 0}
              typePairCount={typePairCount(row.clash)}
              status={displayReviewOf(row.clash)}
              comment={reviewCommentOf(row.clash)}
              onSelectElement={selectElement}
              onExcludeTypeAny={(tag) => applyExclusion(() => excludeTypeAny(tag))}
              onExcludeTypePair={() => applyExclusion(() => excludeTypePair(row.clash))}
              onExcludeElementPair={() => applyExclusion(() => excludeElementPair(row.clash))}
              onStatus={(s) => applyReview(row.clash, reviewOfChoice(s))}
              onComment={(text) => applyReview(row.clash, { comment: text })}
            />
          ) : (
            <ClashPairRow
              clash={row.clash}
              manualGroupId={row.manualGroupId}
              selected={selectedId === row.clash.id}
              checked={checkedClashIds.has(row.clash.id)}
              expanded={expanded.has(row.clash.id)}
              focusMode={focusMode}
              reviewStatus={displayReviewOf(row.clash)}
              hasComment={reviewCommentOf(row.clash).length > 0}
              onToggleChecked={(checked) => {
                if (checked !== checkedClashIds.has(row.clash.id)) clashSelection.dispatch({ type: 'toggle', key: row.clash.id });
              }}
              onToggleExpand={() => toggleExpand(row.clash.id)}
              onFocus={(m) => focusClash(row.clash, m)}
              onRemoveFromGroup={(groupId) => removeManualGroupMember(groupId, row.clash)}
            />
          )
          )}
        >
          {!result && !running && (
            <AnalysisEmptyState
              align="start"
              icon={<Crosshair />}
              title={t('clashPanel.empty.title')}
              description={modelCount <= 1 ? t('clashPanel.empty.singleModelHint') : t('clashPanel.empty.multiModelHint')}
              loadDemo={loadDemoClashModel}
            />
          )}

          {result && (
            <ClashResultState
              total={total}
              shown={shown}
              coverage={coverageOutcome}
              multiRule={isMultiRuleRun}
              ruleCount={result.rulesRun.length}
              emptyRuleNames={emptyRuleNames}
              emptySelectorDescriptions={emptySelectorDescriptions}
              touchingHidden={hideTouching && touchingCount > 0}
            />
          )}
        </AnalysisResultList>
      </AnalysisStaleRegion>
      <ClashManualGroupDialog
        open={groupDialog !== null}
        initialName={dialogProps.initialName}
        memberCount={dialogProps.memberCount}
        mode={groupDialog?.mode ?? 'create'}
        onOpenChange={(open) => { if (!open) setGroupDialog(null); }}
        onSubmit={submitGroupDialog}
      />
    </AnalysisPanel>
  );
}
