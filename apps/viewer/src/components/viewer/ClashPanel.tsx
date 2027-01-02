/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { reviewOfChoice } from '@/lib/clash/review-choice';
import { useState } from 'react';
import {
  Crosshair,
  Info,
  Settings2,
  GitCompare,
  ArrowUpDown,
  Layers,
  Rows3,
} from 'lucide-react';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { cn } from '@/lib/utils';
import { useClash } from '@/hooks/useClash';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { rerunTooltip } from '@/lib/clash/run-request';
import { useViewerStore } from '@/store';
import { hasRetainedShapeOnlyModel, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { ClashSettingsDialog } from '@/components/viewer/ClashSettingsDialog';
import { ClashRevisionCompareDialog } from '@/components/viewer/ClashRevisionCompareDialog';
import { useClashSavedReportsAction } from '@/components/viewer/ClashSavedReportsDialog';
import { ClashManualGroupDialog } from '@/components/viewer/ClashManualGroupDialog';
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
  clashRowEstimateSize,
  clashRowKey,
} from '@/components/viewer/clash/ClashResultRows';
import { ClashSelectionBar } from '@/components/viewer/clash/ClashSelectionBar';
import { useClashPanelDerived } from '@/components/viewer/clash/useClashPanelDerived';
import { useClashPanelActions } from '@/components/viewer/clash/useClashPanelActions';
import { ClashResultSummary } from '@/components/viewer/ClashResultSummary';
import { ClashResultState } from '@/components/viewer/clash/ClashResultState';
import type { ClashSortBy } from '@ifc-lite/clash';
import { ClashModelTagNotice } from './ClashModelTagNotice';
import { ClashHelp } from './ClashHelp';
import { useDeferredAssistantAction } from './assistant/DeferredAssistantAction';
import { AnalysisPanel, AnalysisStaleRegion } from './analysis/AnalysisPanel';
import { AnalysisEmptyState } from './analysis/AnalysisEmptyState';
import { AnalysisResultList } from './analysis/AnalysisResultList';
import { loadDemoClashModel } from '@/lib/tours/demo-kit';
import { useTranslation, type TranslationKey } from '@/i18n';

interface ClashPanelProps {
  onClose?: () => void;
}

const SORT_LABEL_KEY: Record<ClashSortBy, TranslationKey> = {
  severity: 'clashPanel.sort.severity', depth: 'clashPanel.sort.depth', distance: 'clashPanel.sort.distance',
};

export function ClashPanel({ onClose }: ClashPanelProps) {
  const assistant = useDeferredAssistantAction();
  const { t, revision } = useTranslation();
  const {
    result, groups, running, error, progress, mode, tolerance, clearance, groupBy, selectedId,
    presets, modelCount, statusFilter, reviewOf, displayReviewOf, reviewCommentOf, setReview,
    toggleStatusFilter, setMode, setTolerance, setClearance, setGroupBy,
    runAll, runMatrix, runHostRules, runPreset, runDuplicates, cancelRun,
    focusClash, focusClashes, selectElement, highlightAll, clearHighlight, clearAll,
    exclusions, suppressedCount, exclusionCountOf,
    excludeTypePair, excludeTypeAny, excludeElementPair, removeExclusion, setExclusionEnabled, clearExclusions,
    invalidateSolidCompute,
  } = useClash();
  const rawResult = useViewerStore((s) => s.clashRawResult);
  const hasReviews = useViewerStore((s) => s.clashReviews.size > 0);
  // Clash runs on meshes; a retained model's are shape-only (#7955 M2), so no run control starts one.
  const unboundedStreaming = useViewerStore((s) => hasUnboundedStreamingModel(s.models));
  const shapeOnly = useViewerStore((s) => hasRetainedShapeOnlyModel(s.models)) || unboundedStreaming;
  const shapeOnlyReason = unboundedStreaming ? t(UNBOUNDED_READ_ONLY_REASON) : shapeOnly ? t(RETAINED_SHAPE_ONLY_REASON) : undefined;
  const setBcfPanelVisible = useViewerStore((s) => s.setBcfPanelVisible);
  const clusterEpsilon = useViewerStore((s) => s.clashClusterEpsilon);
  const sortBy = useViewerStore((s) => s.clashSortBy);
  const setSortBy = useViewerStore((s) => s.setClashSortBy);
  const hideTouching = useViewerStore((s) => s.clashHideTouching);
  const setHideTouching = useViewerStore((s) => s.setClashHideTouching);
  const focusMode = useViewerStore((s) => s.clashFocusMode);
  const setFocusMode = useViewerStore((s) => s.setClashFocusMode);
  const clashSolidStatus = useViewerStore((s) => s.clashSolidStatus);
  const clashSolidVolumeM3 = useViewerStore((s) => s.clashSolidVolumeM3);
  const clashSolidReason = useViewerStore((s) => s.clashSolidReason);
  const clashSolidThicknessM = useViewerStore((s) => s.clashSolidThicknessM);
  const clashSolidRequiredM = useViewerStore((s) => s.clashSolidRequiredM);
  const [showHelp, setShowHelp] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const savedReports = useClashSavedReportsAction();
  const topicFlight = useAsyncRun();
  const creatingTopic = topicFlight.busy;
  const runTopic = topicFlight.start;
  const openSection = useViewerStore((s) => s.clashOpenSection);
  const setOpenSection = useViewerStore((s) => s.setClashOpenSection);
  const [listOnly, setListOnly] = useClashListOnly();

  const {
    collapsed, expanded, resultView, setResultView, toggleSection, toggleExpand, showManualGroups,
    touchingCount, reviewCounts, isDuplicateSetView, effectiveResultView,
    total, shown, issueCount, bySeverity,
    coverageOutcome, emptyRuleNames, emptySelectorDescriptions, isMultiRuleRun,
    displayRows, typeAnyCounts, progressState,
    listOnlyCounts, listOnlyFilters, listOnlyExcluded,
    manual: {
      groupCount: manualGroupCount, membersById: manualMembersById,
      selected: selectedClashes, checkedIds: checkedClashIds, selection: clashSelection, visibleIds: visibleClashIds,
      dialog: groupDialog, setDialog: setGroupDialog, openCreate: openCreateGroupDialog, openAddToGroup,
      submitDialog: submitGroupDialog, removeGroup: removeManualGroup, dialogProps,
      removeMember: removeManualGroupMember, createBcfTopic: createBcfTopicForGroup,
    },
  } = useClashPanelDerived({
    result, groups, running, progress, hasReviews, hideTouching, statusFilter,
    sortBy, groupBy, focusMode, suppressedCount, reviewOf, focusClashes, runTopic, t, revision,
  });

  const {
    createBcfTopic, changeFocusMode, applyReview, applyExclusion, typePairCount, lastRun, rerunLast,
  } = useClashPanelActions({
    result, selectedId, total, focusMode, setFocusMode, focusClash, focusClashes, setReview,
    runAll, runMatrix, runHostRules, runPreset, runDuplicates, invalidateSolidCompute, runTopic, setBcfPanelVisible, t,
  });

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
            title={isDuplicateSetView ? t('clashPanel.duplicateScanGroupTooltip') : undefined}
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
      assistant={assistant}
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
      {/* One scroller for everything below the header: in a low window or a split sidebar the
          setup and an open section are taller than the panel (#14517). */}
      <div data-clash-body className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {showHelp && <ClashHelp />}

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

        {result && !listOnly && (
          <AnalysisStaleRegion className="px-3 py-1.5 border-b border-border" {...tourAnchor(TOUR_ANCHORS.clashSummary)}>
            <ClashResultSummary
              total={total} shown={shown} issueCount={issueCount} manualGroupCount={manualGroupCount}
              resultView={resultView} effectiveView={effectiveResultView} setResultView={setResultView}
              clusterEpsilon={clusterEpsilon} groupsAvailable={groups != null} duplicateSetView={isDuplicateSetView}
              bySeverity={bySeverity}
            />
          </AnalysisStaleRegion>
        )}

        {result && !listOnly && total > 0 && (
          <ClashSelectionBar
            selection={clashSelection} visibleIds={visibleClashIds} highlighted={selectedId !== null}
            checkedCount={checkedClashIds.size} groupableCount={selectedClashes.length} onGroupSelected={openCreateGroupDialog}
          />
        )}

        {/* With results the list scrolls on its own and keeps room for a few rows. */}
        <AnalysisStaleRegion className={cn('flex flex-1 flex-col', result ? 'min-h-32' : 'shrink-0')}>
          <AnalysisResultList
            className={result ? 'min-h-0 flex-1' : 'overflow-visible'}
            {...tourAnchor(TOUR_ANCHORS.clashResults)}
            items={displayRows}
            getKey={clashRowKey}
            estimateSize={clashRowEstimateSize}
            overscan={16}
            renderRow={(row) => (
              row.kind === 'group' ? (
                <ClashGroupHeaderWithActions
                  section={row} collapsed={collapsed.has(row.key)} creatingTopic={creatingTopic}
                  focusMode={focusMode} membersById={manualMembersById}
                  onToggle={toggleSection} onFocus={focusClashes} onAddToGroup={openAddToGroup}
                  onCreateBcf={(groupId) => { void createBcfTopicForGroup(groupId); }}
                  onRename={(groupId, label) => setGroupDialog({ mode: 'rename', groupId, initialName: label })}
                  onRemove={removeManualGroup} showGroups={showManualGroups}
                />
              ) : row.kind === 'detail' ? (
                <ClashDetailRow
                  clash={row.clash} modelCount={modelCount} focusMode={focusMode}
                  typeAnyCountOf={(tag) => typeAnyCounts.get(tag) ?? 0} typePairCount={typePairCount(row.clash)}
                  status={displayReviewOf(row.clash)} comment={reviewCommentOf(row.clash)}
                  onSelectElement={selectElement}
                  onExcludeTypeAny={(tag) => applyExclusion(() => excludeTypeAny(tag))}
                  onExcludeTypePair={() => applyExclusion(() => excludeTypePair(row.clash))}
                  onExcludeElementPair={() => applyExclusion(() => excludeElementPair(row.clash))}
                  onStatus={(s) => applyReview(row.clash, reviewOfChoice(s))}
                  onComment={(text) => applyReview(row.clash, { comment: text })}
                />
              ) : (
                <ClashPairRow
                  clash={row.clash} manualGroupId={row.manualGroupId} selected={selectedId === row.clash.id}
                  checked={checkedClashIds.has(row.clash.id)} expanded={expanded.has(row.clash.id)}
                  focusMode={focusMode} reviewStatus={displayReviewOf(row.clash)}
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
                total={total} shown={shown} coverage={coverageOutcome} multiRule={isMultiRuleRun}
                ruleCount={result.rulesRun.length} emptyRuleNames={emptyRuleNames}
                emptySelectorDescriptions={emptySelectorDescriptions}
                touchingHidden={hideTouching && touchingCount > 0}
                notEvaluated={result.notEvaluated}
              />
            )}
          </AnalysisResultList>
        </AnalysisStaleRegion>
      </div>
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
