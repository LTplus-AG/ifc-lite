/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ListResultsTable — virtualized results grid with in-table grouping &
 * aggregation. The column header is the control surface (sort · group · sum
 * · colour) and every action writes back to the ListDefinition, so the table
 * and the list settings stay in sync. Columns are drag-resizable.
 *
 * PERF: @tanstack/react-virtual renders only visible items (group headers +
 * rows), so 100K+ rows stay smooth.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useViewerStore } from '@/store';
import { groupingColumnIds, type ListResult, type ListRow, type ColumnDefinition, type ListGrouping } from '@ifc-lite/lists';
import type { ProjectUnits } from '@ifc-lite/parser';
import { exportList, buildExportModel, type ExportFormat } from '@/lib/lists/export';
import { leavesOutNumbers, resolveListColumnUnits } from '@/lib/units/list-column-units';
import { PlainButton } from '@/components/ui/plain-button';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { listRunDefinition } from '@/lib/lists/run-provenance';
import { columnToAutoColor } from '@/lib/lists/columnToAutoColor';
import { AUTO_COLOR_FROM_LIST_ID } from '@/store/slices/lensSlice';
import { useTranslation } from '@/i18n/useTranslation';
import { formatLocaleCount } from './formatLocaleCount';
import { ListResultChrome, ListResultEmptyState } from './ListResultChrome';
import { ListResultsFilters, ListResultsExports } from './ListResultsControls';
import { ListGroupingBar } from './ListGroupingBar';
import { ListScheduleTable } from './ListScheduleTable';
import { ListGroupHeaderRow } from './ListGroupHeaderRow';
import { useListRowSelection } from './useListRowSelection';
import { useListVisibilityActions } from './useListVisibilityActions';
import { useVisibleListRows } from './useVisibleListRows';
import { ListResultsHeaderRow } from './ListResultsHeaderRow';
import { formatCellValue, compareCells, detectNumericColumns, autoColumnWidth,
  buildGroupedView, flatTotals, buildScheduleRows, rebuildGrouping,
  columnIndexOf, type ColumnRef, type DisplayItem, type Totals, type ScheduleRow } from './list-table-utils';
interface ListResultsTableProps {
  result: ListResult;
  /** List name — used as the export title / filename. */
  listName?: string;
  /** Active grouping from the executed definition (table ↔ settings sync). */
  grouping?: ListGrouping;
  /** Persist a grouping change made from the table back to the definition. */
  onGroupingChange?: (grouping: ListGrouping | undefined) => void;
  /** Per-model declared units (issue #1573 follow-up), keyed by the same
   *  `modelId` every `ListRow` carries — lets quantity/measure columns
   *  render (and export) CONVERTED into one resolved target unit via
   *  `resolveListColumnUnits`, the same resolver `buildExportModel` uses, so
   *  the on-screen table and the export can never disagree. */
  modelUnits: Map<string, ProjectUnits>;
}

export function ListResultsTable({ result, listName, grouping, onGroupingChange, modelUnits }: ListResultsTableProps) {
  const { t, locale } = useTranslation(); const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const parentRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sort, setSort] = useState<{ col: ColumnRef; dir: 'asc' | 'desc' } | null>(null);
  const [filterByVisibility, setFilterByVisibility] = useState(true);
  const [colorByCol, setColorByCol] = useState<ColumnRef | null>(null);
  const [widthOverrides, setWidthOverrides] = useState<Record<string, number>>({});
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const activateAutoColorFromColumn = useViewerStore((s) => s.activateAutoColorFromColumn);
  const activeLensId = useViewerStore((s) => s.activeLensId);

  const visibilityActions = useListVisibilityActions();

  const columns = result.columns;
  // Remembered by position and column (#13689): a re-run that reorders columns keeps them on theirs; one that drops it clears them.
  const sortCol = columnIndexOf(columns, sort?.col), sortDir = sort?.dir ?? 'asc';
  const colorByColIdx = columnIndexOf(columns, colorByCol);
  if (sort && sortCol === null) setSort(null);
  if (colorByCol && colorByColIdx === null) setColorByCol(null);
  const numericCols = useMemo(() => detectNumericColumns(columns, result.rows), [columns, result.rows]);

  // Single per-column unit resolution (issue #1573 follow-up), shared with
  // `buildExportModel` so the table and the export can never disagree.
  const unitResolver = useMemo(
    () => resolveListColumnUnits(columns, modelUnits, unitDisplayOverrides),
    [columns, modelUnits, unitDisplayOverrides],
  );

  // "Visible only" — ignoring the list's own isolation (#6368).
  const visibilityFilteredRows = useVisibleListRows(result.rows, filterByVisibility);

  const filteredRows = useMemo(() => {
    if (!searchQuery) return visibilityFilteredRows;
    const q = searchQuery.toLowerCase();
    return visibilityFilteredRows.filter((row) =>
      row.values.some((v) => v !== null && String(v).toLowerCase().includes(q)));
  }, [visibilityFilteredRows, searchQuery]);

  // Sorts on the RAW value (single-model monotonic either way; a federated
  // column mixing declared units sorts by each row's pre-conversion number —
  // pre-existing, units aren't resolved per-row for sorting).
  const sortedRows = useMemo(() => {
    if (sortCol === null) return filteredRows;
    return [...filteredRows].sort((a, b) =>
      compareCells(a.values[sortCol], b.values[sortCol]) * (sortDir === 'asc' ? 1 : -1));
  }, [filteredRows, sortCol, sortDir]);

  // Rows as DISPLAYED (converted via `unitResolver`) — cell rendering, group
  // subtotals, and the grand-totals row all agree with the export (#1573).
  const displayRows = useMemo(
    () => sortedRows.map((r) => ({ ...r, values: r.values.map((v, i) => unitResolver.convertCell(i, v, r.modelId)) })),
    [sortedRows, unitResolver],
  );
  const unknownUnits = useMemo(() => leavesOutNumbers(sortedRows, displayRows, columns), [sortedRows, displayRows, columns]);

  // Keep existing group columns in outermost-first order (#1790).
  const groupColumnIds = useMemo(
    () => groupingColumnIds(grouping).filter((id) => columns.some((c) => c.id === id)),
    [grouping, columns]);
  const sumColumnIds = useMemo(
    () => [...new Set(grouping?.sumColumnIds)].filter((id) => columns.some((c) => c.id === id)),
    [grouping, columns]);
  const isGrouped = groupColumnIds.length > 0;
  const groupChips = useMemo(
    () => groupColumnIds.map((id) => {
      const c = columns.find((c) => c.id === id);
      return { id, label: c ? (c.label ?? c.propertyName) : id };
    }),
    [groupColumnIds, columns]);
  const sumChips = useMemo(
    () => sumColumnIds.map((id) => {
      const c = columns.find((c) => c.id === id);
      return { id, label: c ? (c.label ?? c.propertyName) : id };
    }),
    [sumColumnIds, columns]);
  const showSumRow = sumColumnIds.length > 0;

  // Result presentation (issue #1790 round 2): `schedule` swaps the nested
  // collapsible tree for a Bonsai-style pivot table — one row per group-value
  // tuple, grouping columns first, then a first-class Count column, then any
  // configured sums. Only meaningful once grouped.
  const scheduleMode = isGrouped && grouping?.view === 'schedule';
  const scheduleRows = useMemo<ScheduleRow[]>(() => {
    if (!scheduleMode) return [];
    const sort = sortCol === null ? null : { colIdx: sortCol, dir: sortDir };
    return buildScheduleRows(
      displayRows, columns,
      { columnId: groupColumnIds[0], columnIds: groupColumnIds, sumColumnIds },
      sort,
    );
  }, [scheduleMode, displayRows, columns, groupColumnIds, sumColumnIds, sortCol, sortDir]);
  // The pivot header/body/footer live in `ListScheduleTable` — see the note
  // there on role-qualified column keys.

  const handleViewChange = useCallback((next: 'nested' | 'schedule') => {
    if (!onGroupingChange || !grouping) return;
    onGroupingChange({ ...grouping, view: next });
  }, [onGroupingChange, grouping]);

  const { items, groupCount, totals, groupKeys } = useMemo<{
    items: DisplayItem[]; groupCount: number; totals: Totals; groupKeys: string[];
  }>(() => {
    if (isGrouped) {
      const sort = sortCol === null ? null : { colIdx: sortCol, dir: sortDir };
      const view = buildGroupedView(
        displayRows, columns,
        { columnId: groupColumnIds[0], columnIds: groupColumnIds, sumColumnIds },
        expandedGroups, sort,
      );
      return { items: view.items, groupCount: view.groupCount, totals: view.totals, groupKeys: view.groupKeys };
    }
    return {
      items: displayRows.map((row): DisplayItem => ({ kind: 'row', row })),
      groupCount: 0,
      totals: flatTotals(displayRows, columns, sumColumnIds),
      groupKeys: [],
    };
  }, [isGrouped, displayRows, columns, groupColumnIds, sumColumnIds, expandedGroups, sortCol, sortDir]);

  const columnWidths = useMemo(
    () => columns.map((c, i) => widthOverrides[c.id] ?? autoColumnWidth(c.label ?? c.propertyName, result.rows, i)),
    [columns, widthOverrides, result.rows]);
  const totalWidth = useMemo(() => columnWidths.reduce((a, b) => a + b, 0), [columnWidths]);

  const virtualizer = useVirtualizer({
    count: scheduleMode ? scheduleRows.length : items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (scheduleMode ? 28 : (items[i]?.kind === 'group' ? 30 : 28)),
    overscan: 18,
    getItemKey: (i) => {
      if (scheduleMode) return `s:${scheduleRows[i]?.key ?? i}`;
      const it = items[i];
      if (it?.kind === 'group') return `g:${it.key}`;
      const r = (it as { row: ListRow }).row;
      return `r:${r.modelId}:${r.entityId}:${i}`;
    },
  });

  // ── Handlers ──
  // A header click (no `dir`) toggles; the menu sets. One pure updater: StrictMode runs updaters twice (#13689).
  const handleSort = useCallback((index: number, dir?: 'asc' | 'desc') => {
    const column = columns[index];
    if (column) setSort((prev) => ({ col: { index, column }, dir: dir ?? (columnIndexOf(columns, prev?.col) === index && prev?.dir === 'asc' ? 'desc' : 'asc') }));
  }, [columns]);

  const handleColorByColumn = useCallback((col: ColumnDefinition, index: number) => {
    activateAutoColorFromColumn(columnToAutoColor(col), col.label ?? col.propertyName);
    setColorByCol({ index, column: col });
  }, [activateAutoColorFromColumn]);

  // Toggling a column in/out of the grouping: a second (third, …) column adds
  // a nesting level (multi-criteria grouping, issue #1790). `columnId` is kept
  // in sync with the first level for pre-multi-level consumers. `rebuildGrouping`
  // spreads the previous grouping so fields it doesn't touch — `view`, issue
  // #1790 round 2 — survive instead of silently resetting (bug found in QA:
  // removing a grouping level or toggling a sum column used to drop the
  // active schedule view back to nested).
  const toggleGroupBy = useCallback((colId: string) => {
    if (!onGroupingChange) return;
    const next = groupColumnIds.includes(colId)
      ? groupColumnIds.filter((x) => x !== colId)
      : [...groupColumnIds, colId];
    onGroupingChange(rebuildGrouping(grouping, next, sumColumnIds));
  }, [onGroupingChange, grouping, groupColumnIds, sumColumnIds]);

  const toggleSum = useCallback((colId: string) => {
    if (!onGroupingChange) return;
    const next = sumColumnIds.includes(colId) ? sumColumnIds.filter((x) => x !== colId) : [...sumColumnIds, colId];
    onGroupingChange(rebuildGrouping(grouping, groupColumnIds, next));
  }, [onGroupingChange, grouping, groupColumnIds, sumColumnIds]);

  const toggleGroupExpand = useCallback((key: string) => {
    setExpandedGroups((prev) => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }, []);
  const allExpanded = groupKeys.length > 0 && groupKeys.every((k) => expandedGroups.has(k));
  const toggleExpandAll = useCallback(() => {
    setExpandedGroups(allExpanded ? new Set() : new Set(groupKeys));
  }, [allExpanded, groupKeys]);

  // Export honours the on-screen columns, grouping, sums, and totals.
  const handleExport = useCallback((format: ExportFormat) => {
    const model = buildExportModel({
      incompleteMaterials: result.incompleteMaterials,
      title: listName?.trim() || t('lists.resultsTable.defaultTitle'),
      columns,
      rows: sortedRows,
      grouping,
      sort: sortCol === null ? null : { colIdx: sortCol, dir: sortDir },
      numericCols,
      columnWidths,
      generatedAt: new Date().toLocaleString(),
      modelUnits,
      unitDisplayOverrides,
    });
    void exportList(format, model).then((file) => toast.success(t('lists.resultsTable.saved', { file }))).catch((error) => {
      console.error('[Lists] export failed:', error);
      toast.error(t('lists.resultsTable.exportFailed', { message: error instanceof Error ? error.message : t('bulkPropertyEditor.unknownError') }));
    });
  }, [result.incompleteMaterials, listName, columns, sortedRows, grouping, sortCol, sortDir, numericCols, columnWidths, modelUnits, unitDisplayOverrides, t]);
  // Every rendered line's member rows, in the virtualizer's index space: a
  // group header selects its whole subtree, a schedule row its tuple (#6368).
  const selectionLines = useMemo<ListRow[][]>(
    () => (scheduleMode ? scheduleRows.map((r) => r.rows) : items.map((it) => (it.kind === 'group' ? it.rows : [it.row]))),
    [scheduleMode, scheduleRows, items]);
  const selection = useListRowSelection(selectionLines, scheduleMode ? 'schedule' : 'nested');
  return (
    <ListResultChrome result={result} unknownUnits={unknownUnits} visibleCount={sortedRows.length}
      filters={<ListResultsFilters searchQuery={searchQuery} onSearch={setSearchQuery} visibleOnly={filterByVisibility}
        onToggleVisible={() => setFilterByVisibility(value => !value)} count={sortedRows.length} total={result.rows.length} />}
      actions={<ListResultsExports onExport={handleExport} />}>
      {/* Grouping / totals control strip */}
      {(isGrouped || showSumRow) && onGroupingChange && (
        <ListGroupingBar
          groups={groupChips}
          sums={sumChips}
          groupCount={groupCount}
          count={totals.count}
          allExpanded={allExpanded}
          onRemoveGroup={(id) => toggleGroupBy(id)}
          onRemoveSum={(id) => toggleSum(id)}
          onToggleExpandAll={toggleExpandAll}
          view={isGrouped ? (grouping?.view ?? 'nested') : undefined}
          onViewChange={isGrouped ? handleViewChange : undefined}
        />
      )}

      {/* Table */}
      <div ref={parentRef} className="flex-1 overflow-auto min-h-0">
      {sortedRows.length === 0 && <ListResultEmptyState result={result} />}
      {scheduleMode ? (
        <ListScheduleTable
          scheduleRows={scheduleRows}
          groupChips={groupChips}
          sumChips={sumChips}
          columns={columns}
          sortCol={sortCol}
          sortDir={sortDir}
          totals={totals}
          widthOverrides={widthOverrides}
          setWidthOverrides={setWidthOverrides}
          onHeaderClick={handleSort}
          virtualizer={virtualizer}
          isRowSelected={selection.isSelected}
          onRowActivate={selection.activate}
          rowVisibility={(i) => visibilityActions.activeChannel(scheduleRows[i]?.key ?? '')}
          onRowVisibilityAction={(i, channel) => { const r = scheduleRows[i]; if (r) visibilityActions.run(r.key, r.rows, channel); }}
        />
      ) : (
        <div style={{ minWidth: totalWidth }}>
          <ListResultsHeaderRow
            key={listRunDefinition(result)?.id}
            columns={columns}
            columnWidths={columnWidths}
            numericCols={numericCols}
            groupColumnIds={groupColumnIds}
            sumColumnIds={sumColumnIds}
            sortCol={sortCol}
            sortDir={sortDir}
            coloredColIdx={activeLensId === AUTO_COLOR_FROM_LIST_ID ? colorByColIdx : null}
            materialLayers={!!listRunDefinition(result)?.materialLayers}
            unitSymbol={unitResolver.unitSymbol}
            onHeaderClick={handleSort}
            onSort={handleSort}
            onToggleGroup={onGroupingChange ? toggleGroupBy : undefined}
            onToggleSum={toggleSum}
            onColorBy={handleColorByColumn}
            setWidthOverrides={setWidthOverrides}
          />
          {/* Virtualized rows / group headers */}
          <div style={{ height: `${virtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vRow) => {
              const item = items[vRow.index];
              if (!item) return null;
              const transform = `translateY(${vRow.start}px)`;

              if (item.kind === 'group') {
                return (
                  <ListGroupHeaderRow
                    key={vRow.key}
                    item={item}
                    expanded={expandedGroups.has(item.key)}
                    selected={selection.isSelected(vRow.index)}
                    columns={columns}
                    columnWidths={columnWidths}
                    sumColumnIds={sumColumnIds}
                    transform={transform}
                    onToggleExpand={toggleGroupExpand}
                    onSelect={(modifiers) => selection.activate(vRow.index, modifiers)}
                    visibility={visibilityActions.activeChannel(item.key)}
                    onVisibilityAction={(channel) => visibilityActions.run(item.key, item.rows, channel)}
                  />
                );
              }

              const row = item.row;
              const isSelected = selection.isSelected(vRow.index);
              return (
                <PlainButton row
                  key={vRow.key}
                  aria-pressed={isSelected}
                  className={cn('absolute left-0 top-0 flex cursor-pointer select-none transition-none border-b border-border/30 hover:bg-muted/40', isSelected && 'bg-primary/10')}
                  style={{ transform }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selection.activate(vRow.index, event); }
                  }}
                  onClick={(e) => selection.activate(vRow.index, e)}
                >
                  {row.values.map((value, colIdx) => (
                    <span
                      key={colIdx}
                      className={cn('border-r border-border/20 px-2 py-1 text-xs truncate shrink-0', numericCols[colIdx] && 'text-right font-mono tabular-nums')}
                      // Member rows sit one indent step past the deepest group header.
                      style={{ width: columnWidths[colIdx], ...(isGrouped && colIdx === 0 ? { paddingLeft: 8 + groupColumnIds.length * 16 } : undefined) }}
                      title={value !== null ? String(value) : ''}
                    >
                      {formatCellValue(value)}
                    </span>
                  ))}
                </PlainButton>
              );
            })}
          </div>
          {/* Grand-totals footer (sticky, aligned under columns) */}
          {showSumRow && (
            <div className="flex sticky bottom-0 z-10 border-t-2 border-border bg-muted/90 backdrop-blur-sm">
              {columns.map((col, colIdx) => (
                <div key={col.id} className="flex items-center border-r border-border/30 px-2 py-1 text-xs font-semibold shrink-0" style={{ width: columnWidths[colIdx] }}>
                  {colIdx === 0 && <span className="text-muted-foreground">{t('lists.resultsTable.totalCount', { count: formatLocaleCount(totals.count, locale) })}</span>}
                  {sumColumnIds.includes(col.id) && (
                    <span className="ml-auto font-mono tabular-nums text-foreground">{formatCellValue(totals.sums[col.id])}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </div>
    </ListResultChrome>
  );
}
