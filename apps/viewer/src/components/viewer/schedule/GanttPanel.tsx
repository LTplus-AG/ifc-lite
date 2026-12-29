/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GanttPanel — 4D / IfcTask Gantt chart rendered in the viewer's bottom panel.
 *
 * Gantt ↔ 3D: selecting task rows highlights their products in the 3D
 * viewport via the renderer's selection-highlight channel (no isolation,
 * no hiding — highlight only). Clearing the selection removes the
 * highlight. The 4D animator runs completely uninterrupted either way.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { extractScheduleOnDemand } from '@ifc-lite/parser';
import { createEffectiveRecordOverlay } from '@ifc-lite/sdk';
import { getMutationViewForModel } from '@/sdk/adapters/mutation-view';
import { useViewerStore } from '@/store';
import { isSchedulePending, modelWithPendingSchedule } from '@/store/slices/pending-outside-view';
import { resolveScheduleSourceModelId } from '@/store/slices/schedule-edit-helpers';
import { hasUnboundedStreamingModel, isUnboundedStreamingStore, UNBOUNDED_SCHEDULE_IMPORT_REASON, UNBOUNDED_SCHEDULE_REASON } from '@/store/unboundedStreaming';
import { useIfc } from '@/hooks/useIfc';
import { isFederationRebuilding } from '@/lib/flow/run-session';
import { modelsAwaitingRefreshRetry } from '@/lib/refresh-retry';
import { Button } from '@/components/ui/button';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useTranslation } from '@/i18n';
import { GanttToolbar } from './GanttToolbar';
import { GanttTaskTree } from './GanttTaskTree';
import { GanttTimeline } from './GanttTimeline';
import { GanttEmptyState } from './GanttEmptyState';
import { GanttWorkPlanSummary } from './GanttWorkPlanSummary';
import { GenerateScheduleDialog } from './GenerateScheduleDialog';
import { flattenTaskTree, shouldApplyExtractedSchedule } from './schedule-utils';
import { canGenerateScheduleFrom, resolveActiveDataStore } from './generate-schedule';
import { useScheduleGeometryAvailability } from './useScheduleGeometryContext';
import { useConstructionSequence } from './useConstructionSequence';
import { useScheduleFileImport } from './useScheduleFileImport';
import { useGanttSelection3DHighlight } from './useGanttSelection3DHighlight';

const LEFT_PANE_WIDTH = 320;

export function GanttPanel() {
  const { t } = useTranslation();
  const { ifcDataStore, models, loading, activeModelId } = useIfc();
  const mutationVersion = useViewerStore(s => s.mutationVersion);

  // Resolve the active model once; shared by extraction + canGenerate.
  const activeStore = useMemo(
    () => resolveActiveDataStore(ifcDataStore, activeModelId, models),
    [ifcDataStore, activeModelId, models],
  );
  const streamed = isUnboundedStreamingStore(activeStore);
  // IFC export is refused while any streamed model is open, so an import could not be saved (#14809).
  const importBlocked = hasUnboundedStreamingModel(models);

  const {
    scheduleData,
    scheduleRange,
    activeWorkScheduleId,
    expandedTaskGlobalIds,
    hoveredTaskGlobalId,
    selectedTaskGlobalIds,
    ganttTimeScale,
    playbackTime,
    setScheduleData,
    toggleTaskExpanded,
    setHoveredTaskGlobalId,
    setSelectedTaskGlobalIds,
    seekSchedule,
  } = useViewerStore(useShallow(s => ({
    scheduleData: s.scheduleData,
    scheduleRange: s.scheduleRange,
    activeWorkScheduleId: s.activeWorkScheduleId,
    expandedTaskGlobalIds: s.expandedTaskGlobalIds,
    hoveredTaskGlobalId: s.hoveredTaskGlobalId,
    selectedTaskGlobalIds: s.selectedTaskGlobalIds,
    ganttTimeScale: s.ganttTimeScale,
    playbackTime: s.playbackTime,
    setScheduleData: s.setScheduleData,
    toggleTaskExpanded: s.toggleTaskExpanded,
    setHoveredTaskGlobalId: s.setHoveredTaskGlobalId,
    setSelectedTaskGlobalIds: s.setSelectedTaskGlobalIds,
    seekSchedule: s.seekSchedule,
  })));

  // Read the model and effective records once per source revision. Publishing
  // to the workspace happens after commit so other schedule tools share it.
  const extracted = useMemo(() => {
    if (!activeStore) return null;
    const modelId = [...models].find(([, model]) => model.ifcDataStore === activeStore)?.[0]
      ?? resolveScheduleSourceModelId(models, activeModelId, '__legacy__');
    const state = useViewerStore.getState();
    const keepPending = isSchedulePending(state) && state.scheduleSourceModelId === modelId;
    try {
      const view = getMutationViewForModel(useViewerStore, modelId);
      const extraction = extractScheduleOnDemand(activeStore, view
        ? { overlay: createEffectiveRecordOverlay(view, activeStore) } : undefined);
      return { status: 'ready' as const, extraction, keepPending, mutationVersion };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      return { status: 'failed' as const, error, keepPending };
    }
  }, [activeStore, activeModelId, models, mutationVersion]);
  const extractionError = extracted?.status === 'failed' ? extracted.error : null;
  const pendingSourceSchedule = !!extracted?.keepPending
    && (extracted.status === 'failed' || extracted.extraction.hasSchedule);

  useEffect(() => {
    const state = useViewerStore.getState();
    const owner = state.scheduleSourceModelId;
    const ownerOpen = owner !== null && state.models.has(owner);
    // Unsaved work stays while its model is open, also when another one is active (#14946), and waits for a model that is loaded again or waits for Retry (#14860).
    if (isSchedulePending(state) && (ownerOpen || isFederationRebuilding() || modelsAwaitingRefreshRetry().some(id => id === owner))) return;
    // The work of a closed model has gone with it.
    const hasPendingSchedule = isSchedulePending(state) && (owner === null || owner === '__legacy__');
    if (!extracted) {
      if (state.scheduleData) setScheduleData(null);
      return;
    }
    const modelId = [...state.models].find(([, model]) => model.ifcDataStore === activeStore)?.[0]
      ?? resolveScheduleSourceModelId(state.models, activeModelId, '__legacy__');
    const keepPending = hasPendingSchedule && owner === modelId;
    // A commit that landed after this extraction was computed still owns the schedule.
    if (extracted.status === 'failed') {
      console.warn('[GanttPanel] Failed to extract schedule', extracted.error);
      if (!keepPending) setScheduleData(null);
    } else if (!keepPending) {
      if (shouldApplyExtractedSchedule(extracted.extraction, hasPendingSchedule)) {
        // Publishing resets playback, selection and expanded rows: skip it when an unrelated edit left the schedule as is.
        const unchanged = state.scheduleData !== null && !state.scheduleIsEdited
          && (state.scheduleSourceModelId ?? '__legacy__') === modelId
          && JSON.stringify(state.scheduleData) === JSON.stringify(extracted.extraction);
        if (!unchanged) setScheduleData(extracted.extraction);
      } else if (!hasPendingSchedule) {
        setScheduleData(null);
      }
    }
  }, [extracted, setScheduleData, activeStore, activeModelId]);

  // Another model's unsaved schedule keeps the panel until it is discarded.
  const activeId = resolveScheduleSourceModelId(models, activeModelId, '__legacy__');
  const otherOwner = useViewerStore(s => modelWithPendingSchedule(s, activeId));

  // Drive the 3D viewport's hidden-entity set from the playback clock.
  // Registers the 'animation' overlay layer; the single compositor mounted
  // by `ViewerLayout` (`useOverlayCompositor`) does the actual write, so a
  // layer registered by any panel — docked, floating or popped out — is
  // composited by exactly one writer.
  useConstructionSequence();

  // Highlight the current Gantt selection's products in 3D. Selection-only
  // — no visibility changes — so it never interferes with the animator.
  useGanttSelection3DHighlight();

  // Flatten task tree honoring expand/collapse state.
  const rows = useMemo(
    () => flattenTaskTree(scheduleData, expandedTaskGlobalIds, activeWorkScheduleId || undefined),
    [scheduleData, expandedTaskGlobalIds, activeWorkScheduleId],
  );

  // Calendar globalId -> name, for the per-row calendar badge. Only
  // calendars with a name make it in; an unnamed one has nothing to show.
  const calendarNamesByGlobalId = useMemo(() => {
    const map = new Map<string, string>();
    for (const cal of scheduleData?.workCalendars ?? []) {
      if (cal.name) map.set(cal.globalId, cal.name);
    }
    return map;
  }, [scheduleData]);

  // Shared scroll position between task list and timeline (so rows line up).
  const [scrollTop, setScrollTop] = useState(0);
  const leftRef = useRef<HTMLDivElement>(null);

  // Generate-from-storeys dialog state lives in the slice so the command
  // palette / hotkeys can open it without going through this component.
  const generateOpen = useViewerStore(s => s.generateScheduleDialogOpen);
  const setGenerateOpen = useViewerStore(s => s.setGenerateScheduleDialogOpen);

  // Import from an external MSPDI/CSV file — same commit path as "Generate
  // schedule" (`commitGeneratedSchedule`), just fed by a parsed file instead
  // of the spatial hierarchy. Extracted into useScheduleFileImport (AGENTS.md
  // module-size split) — see apps/viewer/src/components/viewer/schedule/import/.
  const { importFileInputRef, pendingImport, handleImportFileChange, confirmPendingImport, cancelPendingImport } =
    useScheduleFileImport();
  const geometryAvailability = useScheduleGeometryAvailability(models, activeModelId);
  const canGenerate = useMemo(
    () => Boolean(activeStore && !streamed && (canGenerateScheduleFrom(activeStore) || geometryAvailability.hasGeometry)),
    [activeStore, streamed, geometryAvailability.hasGeometry],
  );
  const generateBlockedMessage = !canGenerate && !streamed ? geometryAvailability.unavailableReason : undefined;

  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const handleSelect = useCallback((globalId: string, multi: boolean) => {
    const current = new Set(useViewerStore.getState().selectedTaskGlobalIds);
    if (multi) {
      // Ctrl/Shift-click — toggle membership of the clicked row.
      if (current.has(globalId)) current.delete(globalId);
      else current.add(globalId);
    } else {
      // Plain click — toggle if it's the ONLY selected row (click again to
      // deselect), otherwise replace the selection. This is what users
      // expect from file-manager-style rows: one click selects, same click
      // again clears.
      const isSoleSelection = current.size === 1 && current.has(globalId);
      if (isSoleSelection) {
        current.clear();
      } else {
        current.clear();
        current.add(globalId);
      }
    }
    setSelectedTaskGlobalIds(Array.from(current));
  }, [setSelectedTaskGlobalIds]);

  /**
   * Empty-space click (task-tree background, timeline background) clears
   * the current Gantt selection. Matches the deselect ergonomics of every
   * other list widget and gives the user a predictable "out" that doesn't
   * require hunting the same row again.
   */
  const handleBackgroundClick = useCallback(() => {
    if (useViewerStore.getState().selectedTaskGlobalIds.size > 0) setSelectedTaskGlobalIds([]);
  }, [setSelectedTaskGlobalIds]);

  const handleReorder = useCallback((sourceGid: string, targetIdx: number) => {
    // The target index is the flattened-rows position of the
    // drop target. Map to the underlying tasks-array position
    // via the row's globalId. With a single-level tree this
    // is 1:1; nested children align because `rows` is a flat
    // pre-order traversal.
    const targetGid = rowsRef.current[targetIdx]?.task.globalId;
    if (!targetGid) return;
    const store = useViewerStore.getState();
    const allTasks = store.scheduleData?.tasks ?? [];
    const newIdx = allTasks.findIndex(t => t.globalId === targetGid);
    if (newIdx >= 0) store.moveTask(sourceGid, newIdx);
  }, []);

  const showEmpty = !scheduleData || !scheduleRange || rows.length === 0;
  const hasWorkPlans = scheduleData?.workSchedules.some(item => item.kind === 'WorkPlan') ?? false;
  const selectedScheduleEmpty = Boolean(
    scheduleData
    && scheduleData.tasks.length > 0
    && activeWorkScheduleId
    && rows.length === 0,
  );

  // Keyboard shortcuts for schedule undo/redo — active only while the
  // Gantt panel (or a descendant) has focus, so the shortcut doesn't
  // steal Ctrl+Z from the script editor / text inputs elsewhere.
  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    // Ignore when the user is typing into an input/textarea — the
    // browser's own undo history is usually what they want there.
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;

    if (e.key === 'z' || e.key === 'Z') {
      e.preventDefault();
      if (e.shiftKey) useViewerStore.getState().redoScheduleEdit();
      else useViewerStore.getState().undoScheduleEdit();
    } else if (e.key === 'y' || e.key === 'Y') {
      e.preventDefault();
      useViewerStore.getState().redoScheduleEdit();
    }
  };

  return (
    // Panel-scoped keyboard undo/redo shortcut container; interactive children own focus.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      aria-label={t('workspacePanels.bottom.gantt')}
      className="h-full w-full flex flex-col overflow-hidden bg-background outline-none"
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
      data-own-history=""
    >
      <HiddenFileInput
        ref={importFileInputRef}
        accept=".xml,.csv,.txt"
        onChange={handleImportFileChange}
      />

      <GanttToolbar
        onOpenGenerate={() => setGenerateOpen(true)}
        onOpenImport={() => importFileInputRef.current?.click()}
        canGenerate={canGenerate}
        generateBlockedReason={streamed ? UNBOUNDED_SCHEDULE_REASON : undefined}
        generateBlockedMessage={generateBlockedMessage}
        importBlockedReason={importBlocked ? UNBOUNDED_SCHEDULE_IMPORT_REASON : undefined}
      />

      {scheduleData && (
        <GanttWorkPlanSummary workSchedules={scheduleData.workSchedules} />
      )}

      <GenerateScheduleDialog open={generateOpen} onOpenChange={setGenerateOpen} />

      {pendingSourceSchedule && scheduleData && (
        <output className="block px-3 py-2 border-b text-xs text-muted-foreground">
          {t('schedule.panel.pendingSourceSchedule')}
        </output>
      )}

      {otherOwner !== null && (
        <output className="block px-3 py-2 border-b text-xs text-muted-foreground">
          {t('schedule.panel.otherModelEdited', { owner: models.get(otherOwner)?.name ?? '', active: models.get(activeId)?.name ?? '' })}
        </output>
      )}

      {pendingImport && (
        <div
          // The banner appears asynchronously after the file read completes,
          // with focus still on the toolbar button that opened the picker —
          // without this, a screen reader user gets no notice a destructive
          // confirmation is waiting. Same pattern as ChunkErrorBoundary.
          role="alert"
          className="px-3 py-2 bg-destructive/5 border-b flex items-center gap-2 text-xs"
        >
          <span className="text-muted-foreground">
            {t('schedule.panel.importReplaceWarning', { fileName: pendingImport.fileName })}
          </span>
          <Button variant="destructive" size="sm" onClick={confirmPendingImport} className="h-5 px-2 text-xs">
            {t('schedule.panel.replace')}
          </Button>
          <Button variant="ghost" size="sm" onClick={cancelPendingImport} className="h-5 px-2 text-xs">
            {t('common.cancel')}
          </Button>
        </div>
      )}

      {showEmpty ? (
        <GanttEmptyState
          loading={loading}
          hasModel={!!ifcDataStore || models.size > 0}
          streamed={streamed}
          canGenerate={canGenerate}
          generateBlockedMessage={generateBlockedMessage}
          extractionError={extractionError}
          hasWorkPlans={hasWorkPlans}
          selectedScheduleEmpty={selectedScheduleEmpty}
          onGenerate={() => setGenerateOpen(true)}
          onImport={importBlocked ? undefined : () => importFileInputRef.current?.click()}
        />
      ) : (
        <div className="flex-1 min-h-0 flex">
          <div
            ref={leftRef}
            style={{ width: LEFT_PANE_WIDTH, flex: `0 0 ${LEFT_PANE_WIDTH}px` }}
            className="relative"
          >
            <GanttTaskTree
              rows={rows}
              selectedGlobalIds={selectedTaskGlobalIds}
              hoveredGlobalId={hoveredTaskGlobalId}
              onToggleExpand={toggleTaskExpanded}
              onSelect={handleSelect}
              onBackgroundClick={handleBackgroundClick}
              onReorder={handleReorder}
              onHover={setHoveredTaskGlobalId}
              calendarNamesByGlobalId={calendarNamesByGlobalId}
              scrollTop={scrollTop}
              onScroll={setScrollTop}
            />
          </div>
          <div className="flex-1 min-w-0">
            <GanttTimeline
              rows={rows}
              data={scheduleData}
              range={scheduleRange}
              scale={ganttTimeScale}
              playbackTime={playbackTime}
              selectedGlobalIds={selectedTaskGlobalIds}
              hoveredGlobalId={hoveredTaskGlobalId}
              onSelect={handleSelect}
              onHover={setHoveredTaskGlobalId}
              onScrubSeek={seekSchedule}
              scrollTop={scrollTop}
              onScroll={setScrollTop}
            />
          </div>
        </div>
      )}
    </section>
  );
}
