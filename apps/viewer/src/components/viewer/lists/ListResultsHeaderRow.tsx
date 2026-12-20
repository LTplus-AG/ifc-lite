/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The nested-view column header of `ListResultsTable`: one cell per column
 * with the sort toggle, grouping level / sum markers, the column menu (sort ·
 * group · sum · colour) and the resize handle.
 */

import type { Dispatch, SetStateAction } from 'react';
import { ArrowUp, ArrowDown, ChevronDown } from 'lucide-react';
import type { ColumnDefinition } from '@ifc-lite/lists';
import { cn } from '@/lib/utils';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n/useTranslation';
import { ColumnHeaderMenu } from './ColumnHeaderMenu';
import { ColumnResizeHandle } from './ColumnResizeHandle';

export interface ListResultsHeaderRowProps {
  columns: ColumnDefinition[];
  columnWidths: number[];
  numericCols: boolean[];
  /** Ordered group-by column ids, outermost first. */
  groupColumnIds: string[];
  sumColumnIds: string[];
  sortCol: number | null;
  sortDir: 'asc' | 'desc';
  /** Column currently driving the auto-colour lens, or null when that lens is not active. */
  coloredColIdx: number | null;
  /** The list ran with material layers, so material columns cannot drive the colour lens. */
  materialLayers: boolean;
  unitSymbol: (colIdx: number) => string | null;
  onHeaderClick: (colIdx: number) => void;
  onSort: (colIdx: number, dir: 'asc' | 'desc') => void;
  /** Absent when the table cannot write grouping back to the definition: no column menu. */
  onToggleGroup?: (colId: string) => void;
  onToggleSum: (colId: string) => void;
  onColorBy: (col: ColumnDefinition, colIdx: number) => void;
  setWidthOverrides: Dispatch<SetStateAction<Record<string, number>>>;
}

export function ListResultsHeaderRow({
  columns, columnWidths, numericCols, groupColumnIds, sumColumnIds, sortCol, sortDir, coloredColIdx, materialLayers,
  unitSymbol, onHeaderClick, onSort, onToggleGroup, onToggleSum, onColorBy, setWidthOverrides,
}: ListResultsHeaderRowProps) {
  const { t } = useTranslation();
  const isGrouped = groupColumnIds.length > 0;
  return (
    <div className="flex sticky top-0 z-10 bg-muted/80 backdrop-blur-sm border-b">
      {columns.map((col, colIdx) => {
        const colored = coloredColIdx === colIdx;
        const groupLevel = groupColumnIds.indexOf(col.id);
        const groupedBy = groupLevel >= 0;
        const summed = sumColumnIds.includes(col.id);
        const unit = unitSymbol(colIdx);
        return (
          <div
            key={col.id}
            className={cn(
              'group/col relative flex items-center gap-0.5 border-r border-border/50 px-2 py-1.5 text-xs font-medium text-muted-foreground shrink-0',
              colored && 'bg-primary/10',
              (groupedBy || summed) && 'text-foreground',
            )}
            style={{ width: columnWidths[colIdx] }}
          >
            <PlainButton className="flex min-w-0 flex-1 items-center gap-1 hover:text-foreground" onClick={() => onHeaderClick(colIdx)}>
              {groupedBy && <ChevronDown className="h-3 w-3 shrink-0 text-primary" aria-label={t('lists.resultsTable.groupedAriaLabel')} />}
              {groupedBy && groupColumnIds.length > 1 && (
                <span className="shrink-0 text-2xs font-semibold tabular-nums text-primary" aria-label={t('lists.resultsTable.groupingLevelAriaLabel', { level: groupLevel + 1 })}>
                  {groupLevel + 1}
                </span>
              )}
              <span className="truncate">{col.label ?? col.propertyName}{unit ? ` (${unit})` : ''}</span>
              {summed && <span className="text-primary">{t('lists.resultsTable.sumIcon')}</span>}
              {sortCol === colIdx && (sortDir === 'asc' ? <ArrowUp className="h-3 w-3 shrink-0" /> : <ArrowDown className="h-3 w-3 shrink-0" />)}
            </PlainButton>
            {onToggleGroup && (
              <ColumnHeaderMenu
                isNumeric={numericCols[colIdx]}
                isGroupedBy={groupedBy}
                groupedElsewhere={isGrouped && !groupedBy}
                isSummed={summed}
                active={groupedBy || summed || colored}
                onSort={(dir) => onSort(colIdx, dir)}
                onToggleGroup={() => onToggleGroup(col.id)}
                onToggleSum={() => onToggleSum(col.id)}
                onColorBy={col.source === 'material' && materialLayers
                  ? undefined : () => onColorBy(col, colIdx)}
              />
            )}
            <ColumnResizeHandle
              columnId={col.id}
              width={columnWidths[colIdx]}
              title={`${col.label ?? col.propertyName}: ${t('lists.resultsTable.dragToResizeTitle')}`}
              setWidthOverrides={setWidthOverrides}
            />
          </div>
        );
      })}
    </div>
  );
}
