/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GanttTaskTree — left pane showing the hierarchical task list with
 * expand/collapse chevrons, milestone diamond markers, and duration.
 */

import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, ChevronDown, Diamond, CircleDot, Flag, GripVertical, CalendarDays } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { FlattenedTask } from './schedule-utils';
import { formatDurationShort } from './schedule-utils';
import { taskDurationIso } from '@/store/slices/schedule-task-dates';

export const GANTT_ROW_HEIGHT = 28;
/** Keep the focusable clear control visible without desynchronizing the panes. */
export const GANTT_BOTTOM_GUTTER_HEIGHT = 24;
/**
 * Height of the sticky column-header row. MUST match the timeline's tick
 * header so scroll-sync between the two panes lands on the same row —
 * otherwise the highlight band / task bars drift by one row.
 */
export const GANTT_HEADER_HEIGHT = 28;

interface GanttTaskTreeProps {
  rows: FlattenedTask[];
  selectedGlobalIds: Set<string>;
  hoveredGlobalId: string | null;
  onToggleExpand: (globalId: string) => void;
  onSelect: (globalId: string, multi: boolean) => void;
  /** Activate the empty-space control below the rows to clear the selection. */
  onBackgroundClick: () => void;
  /** User finished a drag — move the source row to the index of the target row. */
  onReorder?: (sourceGlobalId: string, targetIndex: number) => void;
  onHover: (globalId: string | null) => void;
  /**
   * IfcWorkCalendar globalId -> display name, for the read-only calendar
   * badge on a task row. Read-only on purpose: ifc-lite round-trips
   * calendars but deliberately does not yet use them to compute
   * working-day-aware dates — see `formatDurationShort`'s call site below.
   */
  calendarNamesByGlobalId?: ReadonlyMap<string, string>;
  scrollTop: number;
  onScroll: (scrollTop: number) => void;
}

export const GanttTaskTree = memo(function GanttTaskTree({
  rows,
  selectedGlobalIds,
  hoveredGlobalId,
  onToggleExpand,
  onSelect,
  onBackgroundClick,
  onReorder,
  onHover,
  calendarNamesByGlobalId,
  scrollTop,
  onScroll,
}: GanttTaskTreeProps) {
  const { t } = useTranslation();
  // Drag-to-reorder state. Uses native HTML5 drag-and-drop for
  // accessibility (screen-readers can speak the cursor transitions)
  // and cross-browser reliability. `dropIndex` drives the horizontal
  // drop-indicator line between rows.
  const dragSourceRef = useRef<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    onScroll(e.currentTarget.scrollTop);
  }, [onScroll]);

  // Sync externally-controlled scrollTop (e.g. timeline → task tree alignment).
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollTop !== scrollTop) {
      el.scrollTop = scrollTop;
    }
  }, [scrollTop]);

  return (
    <div
      ref={containerRef}
      className="flex h-full flex-col overflow-y-auto overflow-x-hidden border-r bg-background"
      onScroll={handleScroll}
      data-testid="gantt-task-tree"
    >
      {/*
        Sticky column header — mirrors the timeline's tick header so both
        scroll containers have identical content layouts and `scrollTop` sync
        lands on the same row.
      */}
      <div
        className="sticky top-0 z-10 shrink-0 bg-card/90 backdrop-blur-sm border-b flex items-center justify-between px-2 text-2xs uppercase tracking-wide text-muted-foreground font-medium"
        style={{ height: GANTT_HEADER_HEIGHT }}
      >
        <span>{t('schedule.taskTree.columnTask')}</span>
        <span>{t('schedule.taskTree.columnDuration')}</span>
      </div>
      <div className="shrink-0" style={{ height: rows.length * GANTT_ROW_HEIGHT }}>
        {/*
          ARIA grid semantics: the table is a grid, each <tr> keeps its
          native/`row` role (so `aria-selected` is valid), and the focusable
          primary cell carries `tabIndex` + keyboard handlers. This keeps the
          chevron <button> as a real button (not nested inside a `button`).
        */}
        {/* The native table keeps cell semantics; grid exposes row selection to assistive tech. */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role */}
        <table role="grid"
          className="w-full text-xs border-collapse"
          aria-multiselectable="true"
        >
          <tbody>
            {rows.map((row, rowIdx) => {
              const { task, depth, hasChildren, expanded } = row;
              const isSelected = selectedGlobalIds.has(task.globalId);
              const isHovered = hoveredGlobalId === task.globalId;
              const label = task.name || task.identification || task.globalId.slice(0, 8);
              // First assigned calendar that actually resolves to a named
              // IfcWorkCalendar in this extraction. A task may carry more
              // than one; the badge is an at-a-glance marker, not a list.
              const calendarName = task.calendarGlobalIds
                ?.map(gid => calendarNamesByGlobalId?.get(gid))
                .find((name): name is string => !!name);
              const showDropAbove = onReorder && dropIndex === rowIdx;
              return (
                <tr
                  key={task.globalId}
                  aria-selected={isSelected}
                  style={{ height: GANTT_ROW_HEIGHT }}
                  className={cn(
                    'border-b border-border/40 transition-colors select-none',
                    isSelected && 'bg-primary/15',
                    !isSelected && isHovered && 'bg-muted/60',
                    !isSelected && !isHovered && 'hover:bg-muted/40',
                    showDropAbove && 'border-t-2 border-t-primary',
                  )}
                  onMouseEnter={() => onHover(task.globalId)}
                  onMouseLeave={() => onHover(null)}
                  draggable={onReorder ? true : undefined}
                  onDragStart={onReorder ? (e) => {
                    dragSourceRef.current = task.globalId;
                    // dataTransfer must be set on Firefox for drag to fire.
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', task.globalId);
                  } : undefined}
                  onDragOver={onReorder ? (e) => {
                    if (!dragSourceRef.current || dragSourceRef.current === task.globalId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setDropIndex(rowIdx);
                  } : undefined}
                  onDragLeave={onReorder ? () => {
                    if (dropIndex === rowIdx) setDropIndex(null);
                  } : undefined}
                  onDrop={onReorder ? (e) => {
                    e.preventDefault();
                    const src = dragSourceRef.current;
                    if (src && src !== task.globalId) onReorder(src, rowIdx);
                    dragSourceRef.current = null;
                    setDropIndex(null);
                  } : undefined}
                  onDragEnd={onReorder ? () => {
                    dragSourceRef.current = null;
                    setDropIndex(null);
                  } : undefined}
                >
                  <td
                    tabIndex={0}
                    aria-label={label}
                    className={cn(
                      'px-1 whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer',
                      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
                    )}
                    style={{ paddingLeft: 4 + depth * 14 }}
                    onClick={(e) => onSelect(task.globalId, e.shiftKey || e.ctrlKey || e.metaKey)}
                    onKeyDown={(e) => {
                      // The cell handles its own key events; the nested
                      // chevron <button> retains native activation via
                      // `stopPropagation` inside its own handlers.
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      onSelect(task.globalId, e.shiftKey || e.ctrlKey || e.metaKey);
                    }}
                  >
                    <span className="inline-flex items-center gap-1 group">
                      {onReorder && (
                        <GripVertical
                          className="w-3 h-3 text-muted-foreground/30 group-hover:text-muted-foreground/70 transition-colors shrink-0"
                          aria-hidden
                        />
                      )}
                      {hasChildren ? (
                        <Button
                          variant="ghost"
                          type="button"
                          aria-expanded={expanded}
                          aria-label={t(expanded
                            ? 'schedule.taskTree.collapseAriaLabel'
                            : 'schedule.taskTree.expandAriaLabel', { label })}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleExpand(task.globalId);
                          }}
                          onKeyDown={(e) => {
                            // Let the browser activate the button natively;
                            // don't let Enter/Space bubble and also trigger
                            // row selection in the parent cell.
                            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
                          }}
                          className="h-4 w-4 rounded-none p-0 text-muted-foreground hover:bg-transparent hover:text-foreground [&_svg]:size-3"
                        >
                          {expanded ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                        </Button>
                      ) : (
                        <span className="w-4 h-4 inline-block" />
                      )}

                      {task.isMilestone ? (
                        <Diamond className="w-3 h-3 text-status-warn fill-status-warn" />
                      ) : task.taskTime?.isCritical ? (
                        <Flag className="w-3 h-3 text-status-danger fill-status-danger" />
                      ) : (
                        <CircleDot className="w-3 h-3 text-primary/70" />
                      )}

                      <span
                        className={cn(
                          'truncate',
                          task.isMilestone && 'font-semibold',
                          task.taskTime?.isCritical && 'font-medium text-danger',
                        )}
                        title={task.name || task.globalId}
                      >
                        {label}
                      </span>

                      {calendarName && (
                        <span
                          className="inline-flex items-center shrink-0"
                          title={t('schedule.taskTree.workCalendar', { name: calendarName })}
                          data-testid="gantt-task-calendar-badge"
                        >
                          <CalendarDays className="w-3 h-3 text-muted-foreground" aria-hidden />
                          <span className="sr-only">{t('schedule.taskTree.workCalendar', { name: calendarName })}</span>
                        </span>
                      )}
                    </span>
                  </td>
                  <td
                    className="px-2 text-muted-foreground font-mono text-right whitespace-nowrap"
                  >
                    {/*
                      Duration is shown exactly as IfcTaskTime states it. An
                      assigned IfcWorkCalendar is NOT applied here: deriving
                      working-day-aware dates from IfcRecurrencePattern is
                      deliberately out of scope (#4830) — calendars currently
                      round-trip and surface, nothing more.
                    */}
                    {formatDurationShort(taskDurationIso(task))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Button
        variant="ghost"
        type="button"
        className="h-auto w-full flex-1 cursor-default rounded-none p-0 hover:bg-transparent focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-primary focus-visible:ring-0"
        style={{ minHeight: GANTT_BOTTOM_GUTTER_HEIGHT }}
        aria-label={t('schedule.taskTree.clearSelectionAriaLabel')}
        onClick={onBackgroundClick}
      />
    </div>
  );
});
