/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';
import { CLASH_REVIEW_STATUSES, type Clash, type ClashReviewStatus } from '@ifc-lite/clash';
import { PlainButton } from '@/components/ui/plain-button';
import { Checkbox } from '@/components/ui/checkbox';
import type { ClashFocusMode } from '@/hooks/useClash';
import type { ClashSlice } from '@/store/slices/clashSlice';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { formatClashSolidVolumeM3 } from '@/lib/clash/clash-solid-volume-format';
import { useTranslation } from '@/i18n';
import { ClashExportActions } from './ClashExportActions';
import { FOCUS_MODE_BUTTONS } from './focus-mode';
import { REVIEW_STATUS, reviewStatusTint } from './ClashResultRows';

export interface ClashFiltersSectionProps {
  /** Group-by and sort-by controls rendered at the top of the View & export section. */
  children: ReactNode;
  hideTouching: boolean;
  touchingCount: number;
  statusFilter: ReadonlySet<ClashReviewStatus>;
  reviewCounts: Record<ClashReviewStatus, number>;
  focusMode: ClashFocusMode;
  selectedId: string | null;
  clashSolidStatus: ClashSlice['clashSolidStatus'];
  clashSolidVolumeM3: number;
  clashSolidReason: ClashSlice['clashSolidReason'];
  clashSolidThicknessM: number;
  clashSolidRequiredM: number;
  creatingTopic: boolean;
  selectedClashes: readonly Clash[];
  visibleClashIds: readonly string[];
  onSetHideTouching: (hide: boolean) => void;
  onToggleStatusFilter: (status: ClashReviewStatus) => void;
  onChangeFocusMode: (mode: ClashFocusMode) => void;
  onHighlightAll: () => void;
  onClearHighlight: () => void;
  onCreateBcfTopic: () => Promise<void>;
}

/** View & export section controls: touching/status filters, on-select focus mode, solid status, and export actions. */
export function ClashFiltersSection({
  children,
  hideTouching,
  touchingCount,
  statusFilter,
  reviewCounts,
  focusMode,
  selectedId,
  clashSolidStatus,
  clashSolidVolumeM3,
  clashSolidReason,
  clashSolidThicknessM,
  clashSolidRequiredM,
  creatingTopic,
  selectedClashes,
  visibleClashIds,
  onSetHideTouching,
  onToggleStatusFilter,
  onChangeFocusMode,
  onHighlightAll,
  onClearHighlight,
  onCreateBcfTopic,
}: ClashFiltersSectionProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-1.5 border-b border-border px-3 py-2 text-xs">
      {children}
      {/* Filters: touching + review status, grouped so "what's shown" reads
          as one control cluster (#1468). */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-muted-foreground">
        <label className="inline-flex items-center gap-1.5 cursor-pointer" title={t('clashPanel.hideTouchingTooltip')}>
          <Checkbox checked={hideTouching} onCheckedChange={onSetHideTouching} className="size-3.5" />
          {t('clashPanel.hideTouchingLabel')}{touchingCount > 0 ? ` (${touchingCount})` : ''}
        </label>
        <span className="h-3.5 w-px bg-border" aria-hidden="true" />
        {CLASH_REVIEW_STATUSES.map((s) => {
          const on = statusFilter.has(s);
          return (
            <PlainButton
              key={s}
              onClick={() => onToggleStatusFilter(s)}
              aria-pressed={on}
              title={t('clashPanel.statusFilterTooltip', { action: t(on ? 'common.hide' : 'common.show'), status: t(REVIEW_STATUS[s].labelKey).toLowerCase() })}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs transition-colors',
                on ? 'border-transparent text-foreground' : 'border-border opacity-60 hover:opacity-100',
              )}
              style={on ? { background: reviewStatusTint(s, 12), borderColor: reviewStatusTint(s, 40) } : undefined}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: REVIEW_STATUS[s].color }} />
              {t(REVIEW_STATUS[s].labelKey)}
              <span className="tabular-nums opacity-70">{reviewCounts[s]}</span>
            </PlainButton>
          );
        })}
      </div>
      {/* View: on-select focus mode + bulk highlight / clear. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        <div className="inline-flex items-center gap-1" title={t('clashPanel.focusModeTooltip')} {...tourAnchor(TOUR_ANCHORS.clashFocusMode)}>
          <span>{t('clashPanel.onSelectLabel')}</span>
          <div className="inline-flex rounded-md border border-border overflow-hidden">
            {FOCUS_MODE_BUTTONS.map(({ mode: m, labelKey, tipKey }) => (
              <Button key={m} type="button" variant="toggle" aria-pressed={focusMode === m} title={t(tipKey)}
                onClick={() => onChangeFocusMode(m)} className="h-auto rounded-none px-1.5 py-0.5 text-xs font-normal">
                {t(labelKey)}
              </Button>
            ))}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1 shrink-0">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" title={t('clashPanel.highlightAllTooltip')} onClick={onHighlightAll}>
            {t('clashPanel.highlightAllButton')}
          </Button>
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" title={t('clashPanel.clearHighlightTooltip')} onClick={onClearHighlight}>
            {t('clashPanel.clearButton')}
          </Button>
        </div>
      </div>
      {selectedId && clashSolidStatus !== 'none' && (
        <div className="text-2xs text-muted-foreground" data-testid="clash-solid-status">
          {clashSolidStatus === 'computing' && t('clashPanel.solid.computing')}
          {clashSolidStatus === 'solid' && t('clashPanel.solid.shown', { volume: formatClashSolidVolumeM3(clashSolidVolumeM3) })}
          {clashSolidStatus === 'unavailable' && (
            <>
              {clashSolidReason === 'below-kernel-resolution'
                ? t('clashPanel.solid.belowResolution', { thickness: (clashSolidThicknessM * 1000).toFixed(2), required: (clashSolidRequiredM * 1000).toFixed(2) })
                : clashSolidReason === 'no-overlap'
                  ? t('clashPanel.solid.noOverlap')
                  : clashSolidReason === 'empty-operand'
                    ? t('clashPanel.solid.emptyOperand')
                    : t('clashPanel.solid.unknown')}
            </>
          )}
        </div>
      )}
      <ClashExportActions selectedId={selectedId} creatingTopic={creatingTopic} createBcfTopic={onCreateBcfTopic} selectedClashes={selectedClashes} filteredIds={visibleClashIds} />
    </div>
  );
}
