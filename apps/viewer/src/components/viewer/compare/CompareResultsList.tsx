/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compare results list + count badges (issue #924), extracted from ComparePanel
 * to keep it under the module-size house rule (AGENTS.md).
 */

import type { ReactNode } from 'react';
import { Plus, Minus, PencilLine, MousePointerClick } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { useTranslation, type TranslationKey } from '@/i18n';
import { COMPARE_COLORS, rgbaCss, type RGBA } from '@/lib/compare/overlay';
import { groupHeaderCount, type ProductTypeSplit } from '@/lib/compare/productTypeCounts';
import type { DiffState } from '@ifc-lite/diff';
import type { CompareResult } from '@/store/slices/compareSlice';
import { hasReportableChanges, type CompareMatchRow, type CompareRow } from './changeRow';
import { CompareMatchGroups } from './CompareMatchGroups';
import { CompareSuggestions, type SuggestionDecision } from './CompareSuggestions';
import { AnalysisResultList } from '../analysis/AnalysisResultList';
import type { SuggestionDecisions, SuggestionRow } from '@/lib/compare/suggestions';

/** Every changed entry of one state, listed in full through the virtualised
 *  analysis result list (#5834) - no display cap. */
export interface CompareBucket {
  rows: CompareRow[];
}

/** States listed in the panel (unchanged only affects 3D ghosting). */
export const LISTED_STATES: { state: Exclude<DiffState, 'unchanged'>; labelKey: TranslationKey; color: RGBA; Icon: typeof Plus }[] = [
  { state: 'modified', labelKey: 'comparePanel.resultsList.stateChanged', color: COMPARE_COLORS.modified, Icon: PencilLine },
  { state: 'added', labelKey: 'comparePanel.resultsList.stateAdded', color: COMPARE_COLORS.added, Icon: Plus },
  { state: 'deleted', labelKey: 'comparePanel.resultsList.stateDeleted', color: COMPARE_COLORS.deleted, Icon: Minus },
];

/**
 * `hint`, when given, is a secondary line under the label — e.g. "+4 type
 * objects" — for the count's non-product remainder (issue: the headline
 * counts grid totals products AND type objects together, and a certification
 * exercise's expected answer is products-only; see `productTypeCounts.ts`).
 * Omit it (don't pass `''`) rather than pass an empty string when there is
 * nothing to add — a badge with no type-object changes must render exactly as
 * it did before this distinction existed.
 */
export function CountBadge({
  label,
  value,
  color,
  hint,
  pressed,
  onClick,
}: {
  label: string;
  value: number;
  color: RGBA;
  hint?: string;
  pressed?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className="text-sm font-semibold tabular-nums" style={{ color: rgbaCss([color[0], color[1], color[2], 1]) }}>
        {value.toLocaleString()}
      </span>
      <span className="text-2xs text-muted-foreground">{label}</span>
      {hint && <span className="text-2xs text-muted-foreground">{hint}</span>}
    </>
  );
  const className = 'flex flex-col items-center gap-0.5 rounded px-1 py-1 min-w-0';
  return onClick ? (
    <Button variant="ghost" type="button" aria-label={label} aria-pressed={pressed} onClick={onClick}
      className={cn(className, 'h-auto font-normal whitespace-normal hover:bg-muted hover:text-foreground focus-visible:outline-solid focus-visible:outline-1 focus-visible:outline-primary focus-visible:ring-0', pressed && 'bg-muted ring-1 ring-primary')}>
      {content}
    </Button>
  ) : <div className={className}>{content}</div>;
}

interface CompareResultsListProps {
  result: CompareResult | null;
  filtering?: boolean;
  groups: Map<DiffState, CompareBucket>;
  counts: CompareResult['diff']['counts'] | undefined;
  /** Products / type-objects split of the FULL entry list. The section
   *  headers render from this rather than from `rows + truncated`, so they
   *  can never disagree with the products-only count badges above them. */
  split: ProductTypeSplit | null;
  /** Content-match rows (#1891) - these live OUTSIDE `diff.entries`. */
  matchRows: CompareMatchRow[];
  selectedKey: string | null;
  onFocus: (row: CompareRow) => void;
  /** Select every element in a state bucket at once (section-header click). */
  onFocusGroup: (state: DiffState) => void;
  onFocusMatch: (row: CompareMatchRow) => void;
  onFocusMatchGroup: (rows: CompareMatchRow[]) => void;
  /** Suggestions (#4955): successor / split-merge claims and unresolved groups. */
  suggestions: SuggestionRow[];
  suggestionDecisions: SuggestionDecisions;
  onFocusSuggestion: (row: SuggestionRow) => void;
  onFocusSuggestionGroup: (rows: SuggestionRow[]) => void;
  onAcceptSuggestion: (decision: SuggestionDecision) => void;
  onRejectSuggestion: (decision: SuggestionDecision) => void;
  /** Rendered above the change groups, inside the scroll pane (#6921 impact and reconciliation). */
  header?: ReactNode;
}

export function CompareResultsList({
  result,
  filtering = false,
  groups,
  counts,
  split,
  matchRows,
  selectedKey,
  onFocus,
  onFocusGroup,
  onFocusMatch,
  onFocusMatchGroup,
  suggestions,
  suggestionDecisions,
  onFocusSuggestion,
  onFocusSuggestionGroup,
  onAcceptSuggestion,
  onRejectSuggestion,
  header,
}: CompareResultsListProps) {
  const { t } = useTranslation();
  return (
    <div {...tourAnchor(TOUR_ANCHORS.compareResults)}>
      {!result ? (
        <div className="p-4 text-sm text-muted-foreground">
          {t('comparePanel.resultsList.emptyPrompt')}
        </div>
      ) : (
        <>
        {header}
        <div className="p-2 space-y-3">
          {LISTED_STATES.map(({ state, labelKey, color, Icon }) => {
            const bucket = groups.get(state);
            if (!bucket || bucket.rows.length === 0) return null;
            const label = t(labelKey);
            return (
              <div key={state}>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => onFocusGroup(state)}
                  title={t('comparePanel.resultsList.selectAllInDTitle', { label: label.toLowerCase() })}
                  className="group flex h-auto w-full justify-start gap-1.5 rounded px-1 py-1 text-left text-xs font-medium whitespace-normal hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
                >
                  <Icon style={{ color: rgbaCss(color) }} />
                  <span>{label}</span>
                  {/* Products-first, matching the count badges above: the raw
                      bucket length conflates products and type
                      objects, and two totals for one quantity in one panel is
                      the confusion the split exists to remove. */}
                  <span className="text-muted-foreground">
                    ({split ? groupHeaderCount(split, state) : bucket.rows.length})
                  </span>
                  <MousePointerClick className="size-3! ml-auto opacity-0 group-hover:opacity-60 transition-opacity" />
                </Button>
                <AnalysisResultList
                  className="max-h-80"
                  items={bucket.rows}
                  getKey={(row) => row.key}
                  estimateSize={() => 26}
                  renderRow={(row) => (
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => onFocus(row)}
                      className={cn(
                        'flex h-auto w-full min-w-0 justify-start gap-2 rounded px-2 py-1 text-left text-xs font-normal hover:bg-muted hover:text-foreground',
                        selectedKey === row.key && 'bg-muted',
                      )}
                    >
                      <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ backgroundColor: rgbaCss(color) }} />
                      <span className="min-w-0 flex-1 truncate text-xs">{row.name || row.ifcType}</span>
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        {state === 'modified' && row.changeKinds.length > 0
                          ? row.changeKinds.join(' · ')
                          : row.ifcType.replace(/^Ifc/, '')}
                      </span>
                    </Button>
                  )}
                />
              </div>
            );
          })}
          <CompareMatchGroups
            rows={matchRows}
            selectedKey={selectedKey}
            onFocus={onFocusMatch}
            onFocusGroup={onFocusMatchGroup}
          />
          <CompareSuggestions
            rows={suggestions}
            selectedKey={selectedKey}
            decisions={suggestionDecisions}
            onFocus={onFocusSuggestion}
            onFocusGroup={onFocusSuggestionGroup}
            onAccept={onAcceptSuggestion}
            onReject={onRejectSuggestion}
          />
          {/* Exact negation of the panel's "Download report" bar, through the
              same predicate - offering a report over "the models match" (or the
              reverse) is precisely what two independent derivations produced. */}
          {filtering && ![...groups.values()].some((bucket) => bucket.rows.length) && !matchRows.length && (
            <output className="block p-3 text-sm text-muted-foreground">{t('comparePanel.filters.empty')}</output>
          )}
          {!filtering && counts && !hasReportableChanges(counts, matchRows) && (
            <div className="p-3 text-sm text-muted-foreground">
              {t('comparePanel.resultsList.noDifferences', { scope: result.scope })}
            </div>
          )}
        </div>
        </>
      )}
    </div>
  );
}
