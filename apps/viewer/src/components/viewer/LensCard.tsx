/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only display card for a saved lens preset inside `LensPanel`,
 * including active legend sorting and per-rule/value isolation triggers.
 */

import { useCallback, useMemo, useState } from 'react';
import { Palette, Check, Trash2, Pencil, Copy, ArrowUpDown, SwatchBook } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { PlainButton } from '@/components/ui/plain-button';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
import { cn } from '@/lib/utils';
import { tourAnchor, TOUR_ANCHORS, lensCardAnchor } from '@/lib/tours/anchors';
import { TYPE_LABEL_KEYS } from './lens-editor-labels';
import type { Lens, AutoColorLegendEntry } from '@/store/slices/lensSlice';
import { useTranslation } from '@/i18n';
import { shownLensName, shownRuleName } from '@/lib/lens/preset-names';
import { RuleRow, AutoColorRow } from './LensLegendRows';
import { useLegendByShape } from './useLegendByShape';

interface LensCardProps {
  lens: Lens;
  isActive: boolean;
  onToggle: (id: string) => void;
  onEdit?: (lens: Lens) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void;
  isolatedRuleId?: string | null;
  onIsolateRule?: (ruleId: string) => void;
  ruleCounts?: Map<string, number>;
  autoColorLegend?: AutoColorLegendEntry[];
}

export function LensCard({
  lens,
  isActive,
  onToggle,
  onEdit,
  onDuplicate,
  onDelete,
  isolatedRuleId,
  onIsolateRule,
  ruleCounts,
  autoColorLegend,
}: LensCardProps) {
  const { t } = useTranslation();
  const isAutoColor = !!lens.autoColor;
  const enabledRuleCount = lens.rules.filter(r => r.enabled).length;
  const [legendSort, setLegendSort] = useState<'count' | 'name-asc' | 'name-desc'>('count');

  const legendToShow = useMemo(() => {
    if (!isAutoColor || !autoColorLegend) return undefined;
    if (legendSort === 'count') return autoColorLegend;
    const sorted = [...autoColorLegend];
    if (legendSort === 'name-asc') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else sorted.sort((a, b) => b.name.localeCompare(a.name));
    return sorted;
  }, [isAutoColor, autoColorLegend, legendSort]);

  const { shaped, shapeless } = useLegendByShape(legendToShow);

  const cycleLegendSort = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setLegendSort(prev => prev === 'count' ? 'name-asc' : prev === 'name-asc' ? 'name-desc' : 'count');
  }, []);

  const sortLabel = legendSort === 'count'
    ? t('lensPanel.card.sortCount')
    : legendSort === 'name-asc' ? t('lensPanel.card.sortNameAsc') : t('lensPanel.card.sortNameDesc');

  const legendRow = (entry: AutoColorLegendEntry) => (
    <AutoColorRow
      key={entry.id}
      entry={entry}
      isIsolated={isolatedRuleId === entry.id}
      onClick={onIsolateRule ? () => onIsolateRule(entry.id) : undefined}
    />
  );

  return (
    /* Nested legend and action buttons prevent a native wrapper button; the header button supplies keyboard activation. */
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
    <div
      className={cn(
        'border-2 transition-colors group rounded-sm bg-card',
        isActive ? 'border-primary' : 'border-border hover:border-line-strong',
      )}
      onClick={(event) => {
        if (!(event.target as Element).closest('button')) onToggle(lens.id);
      }}
      {...tourAnchor(lensCardAnchor(lens.id))}
    >
      <div className="relative flex flex-wrap items-center justify-between gap-x-1 gap-y-1 px-3 py-2 @max-3xs/panel:px-2">
        <PlainButton
          aria-pressed={isActive}
          onClick={() => onToggle(lens.id)}
          className="flex grow shrink basis-28 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 min-w-0 self-stretch cursor-pointer text-left focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-primary focus-visible:ring-0"
        >
          <span className="flex grow shrink basis-24 min-w-0 items-center gap-2 @max-3xs/panel:basis-full @max-3xs/panel:flex-wrap @max-3xs/panel:gap-1.5">
            {isActive ? (
              <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />
            ) : isAutoColor ? (
              <SwatchBook className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
            ) : (
              <Palette className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
            )}
            <span className="min-w-0 text-xs font-semibold truncate @max-3xs/panel:whitespace-normal @max-3xs/panel:overflow-visible @max-3xs/panel:text-clip @max-3xs/panel:break-words @max-3xs/panel:wrap-anywhere text-foreground @max-3xs/panel:basis-full @max-3xs/panel:text-2xs">
              {shownLensName(lens, t)}
            </span>
          </span>
          <span className="text-2xs text-muted-foreground font-mono ml-auto @max-3xs/panel:ml-0 max-w-full truncate">
            {isAutoColor ? t(TYPE_LABEL_KEYS[lens.autoColor!.source]) : t('lensPanel.card.ruleCount', { count: enabledRuleCount })}
          </span>
        </PlainButton>
        {/* In a narrow panel the icon, the name and the rule count each take a line. The one action of a built-in lens
            fits beside the icon; the three of a lens of one's own get a line, and always show so that it is not blank. */}
        <div className={cn('ml-auto flex items-center gap-1 @max-3xs/panel:gap-0', lens.builtin
          ? '@max-3xs/panel:absolute @max-3xs/panel:right-0.5 @max-3xs/panel:top-0.5'
          : '@max-3xs/panel:basis-full @max-3xs/panel:flex-wrap @max-3xs/panel:justify-end')}>
          {onDuplicate && (
            <IconButton
              label={lens.builtin ? t('lensPanel.card.duplicateBuiltinTooltip') : t('lensPanel.card.duplicateTooltip')}
              size="icon-xs"
              onClick={(e) => { e.stopPropagation(); onDuplicate(lens.id); }}
              className={cn('h-6 w-6 p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-muted-foreground hover:text-foreground', !lens.builtin && '@max-3xs/panel:opacity-100')}
            >
              <Copy className="h-3 w-3" />
            </IconButton>
          )}
          {onEdit && !lens.builtin && (
            <IconButton
              label={t('lensPanel.card.editTooltip')}
              size="icon-xs"
              onClick={(e) => { e.stopPropagation(); onEdit(lens); }}
              className="h-6 w-6 p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 @max-3xs/panel:opacity-100 text-muted-foreground hover:text-foreground"
            >
              <Pencil className="h-3 w-3" />
            </IconButton>
          )}
          {!lens.builtin && onDelete && (
            <IconButton
              label={t('lensPanel.card.deleteTooltip')}
              size="icon-xs"
              onClick={(e) => { e.stopPropagation(); onDelete(lens.id); }}
              className="h-6 w-6 p-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 @max-3xs/panel:opacity-100 text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="h-3 w-3" />
            </IconButton>
          )}
        </div>
      </div>

      {isActive && legendToShow && legendToShow.length > 0 && (
        <div className="border-t border-border bg-muted/60" {...tourAnchor(TOUR_ANCHORS.lensLegend)}>
          <div className="flex flex-wrap items-center justify-between gap-1 px-3 py-1 border-b border-border/60">
            <span className="text-2xs uppercase tracking-wider text-muted-foreground font-medium">
              {t('lensPanel.card.legendValuesCount', { count: shaped.length })}
            </span>
            <PlainButton
              onClick={cycleLegendSort}
              className="flex items-center gap-0.5 text-2xs uppercase tracking-wider text-muted-foreground hover:text-foreground"
              title={t('lensPanel.card.sortLegendTooltip')}
            >
              <ArrowUpDown className="h-2.5 w-2.5" />
              {sortLabel}
            </PlainButton>
          </div>
          <div className="max-h-56 overflow-y-auto py-0.5">
            {shaped.map(legendRow)}
            {shapeless.length > 0 && (
              <details className={DISCLOSURE_GROUP}>
                {/* A click on the card turns the coloring off; this row only folds. */}
                <DisclosureSummary onClick={(e) => e.stopPropagation()} className="px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                  {t('lensPanel.card.legendWithoutShape', { count: shapeless.length })}
                </DisclosureSummary>
                {shapeless.map(legendRow)}
              </details>
            )}
          </div>
        </div>
      )}

      {isActive && !isAutoColor && (
        <div className="border-t border-border py-0.5 bg-muted/60" {...tourAnchor(TOUR_ANCHORS.lensLegend)}>
          {lens.rules.map(rule => (
            <RuleRow
              key={rule.id}
              rule={{ ...rule, name: shownRuleName(lens.id, rule, t) }}
              count={ruleCounts?.get(rule.id) ?? 0}
              isIsolated={isolatedRuleId === rule.id}
              onClick={onIsolateRule ? () => onIsolateRule(rule.id) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}
