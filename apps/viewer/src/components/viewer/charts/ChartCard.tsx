/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One chart on the dashboard: title bar, the ECharts host, and the three
 * things a card can do — select buckets in 3D, frame them, be edited /
 * duplicated / removed. The aggregation is the card's, computed over the dashboard's
 * dataset and the cross-chart slice (a chart never filters itself).
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Copy, Crosshair, Pencil, X } from 'lucide-react';
import type { Aggregation, ChartDataset, ChartSource, ChartSpec, PaletteAssignment } from '@ifc-lite/charts';
import { buildEChartsOption } from '@ifc-lite/charts/render';
import { Button } from '@/components/ui/button';
import { PlainButton } from '@/components/ui/plain-button';
import { formatLocaleNumber, localeCount, useTranslation, type UseTranslationResult } from '@/i18n';
import { useViewerStore } from '@/store';
import { chartCardAggregation, chartCardDataset, chartCardSlice, chartClashRule, chartFilterSelector } from '@/lib/charts/card-aggregation';
import '@/lib/panel-hints';
import { panelTitleKey, type WorkspacePanelId } from '@/lib/panels/registry';
import { isRecordedChart, resolveChartSource } from '@/lib/charts/chart-source';
import { chartSourceMessage, chartSourceUnavailable } from '@/lib/charts/chart-source-message';
import { withoutBuckets } from '@/lib/charts/unavailable-aggregation';
import { useChartSourceContext } from './useChartSourceContext';
import { readChartTheme, useEChart, type ChartRenderer, type ChartSize, type ChartSelectEvent } from './useEChart';
import { GRID_DRAG_HANDLE_CLASS } from './DashboardGrid';
import { chartBucketIdentity, chartSelectionIsLive, sameChartBucketIdentity, type Chart3DLink } from './useChart3DLink';
import type { ChartSourceFilterState } from './useChartSourceFilters';
import { featureRefusal } from '@/lib/feature-refusals';
import { shownRefusal } from '@/lib/refusal';

export interface ChartCardProps {
  spec: ChartSpec;
  dataset: ChartDataset;
  /** Resolution of `spec.filter`, from `useChartSourceFilters`; `undefined`
   *  when the chart has no filter, or a lookup hasn't landed yet. */
  filterState?: ChartSourceFilterState;
  link: Chart3DLink;
  renderer?: ChartRenderer;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  /** The card's aggregation, so the panel can drive the colour overlay from it. */
  onAggregation?: (spec: ChartSpec, aggregation: Aggregation | null) => void;
}

type Translate = UseTranslationResult['t'];

/** "6 buckets · 15 elements · 2 without a value": the card's subtitle. The row
 *  noun follows the source ("4 clashes"); a printed report has its own English
 *  words for it (`lib/charts/row-noun.ts`, #5218). */
export function describeAggregation(aggregation: Aggregation, t: Translate, locale: string): string {
  const { categories, spec, total, unbucketed, unit, unmeasured = 0, unsupported = 0 } = aggregation;
  if (categories.length === 0 && unbucketed === 0) return t('panelHint.chart.noData');
  return [
    t('panelHint.chart.buckets', localeCount(locale, categories.length)),
    spec.measure.agg === 'count' ? t(`panelHint.chart.rows.${spec.source}`, localeCount(locale, total)) : `${formatLocaleNumber(locale, total)} ${unit ?? ''}`.trim(),
    ...(unbucketed > 0 ? [t('panelHint.chart.withoutValue', { count: unbucketed })] : []),
    ...(unmeasured > 0 ? [t('panelHint.chart.withoutMeasure', { count: unmeasured })] : []),
    ...(unsupported > 0 ? [t('panelHint.chart.unsupported', { count: unsupported })] : []),
  ].join(' · ');
}

/**
 * The card's subtitle: the aggregation summary, with the filter's own state
 * folded in. A resolving or erred filter REPLACES the summary — the row
 * count underneath is of the empty placeholder dataset, not a real answer,
 * so showing it next to "Resolving filter…" would read as a contradiction.
 * An applied filter only APPENDS its selector text, since the summary above
 * it already reflects the narrowed rows. A `clashRule` filter (#5156)
 * appends the same way, by the rule's name when it is still known (the
 * clash result that named it may since have been cleared or re-run).
 */
function subtitleFor(spec: ChartSpec, aggregation: Aggregation | null, filterSelector: string | undefined, filterState: ChartSourceFilterState | undefined, clashRuleLabel: string | undefined, t: Translate, locale: string): string {
  if (filterSelector) {
    if (filterState?.status === 'error') return shownRefusal(filterState.refusal, t);
    if (filterState === undefined || filterState.status === 'resolving') return shownRefusal(featureRefusal('chart.resolving'), t);
  }
  if (!aggregation) return t('panelHint.chart.cannotAggregate');
  const summary = describeAggregation(aggregation, t, locale);
  const parts = [filterSelector ? t('panelHint.chart.filter', { selector: filterSelector }) : null, clashRuleLabel ? t('panelHint.chart.rule', { rule: clashRuleLabel }) : null].filter((p): p is string => p !== null);
  return parts.length > 0 ? `${summary} · ${parts.join(' · ')}` : summary;
}

/** The panel an empty chart gets its data from; the hint names it as the Analyze tab does. */
const SOURCE_PANEL = { clash: 'clash', bcf: 'bcf', schedule: 'gantt', ids: 'validation', compare: 'compare' } as const satisfies Record<Exclude<ChartSource, 'elements'>, WorkspacePanelId>;

export function emptyHint(source: ChartSource, t: Translate): string {
  if (source === 'elements') return t('panelHint.chart.empty.elements');
  return t(`panelHint.chart.empty.${source}`, { menu: t('ribbon.tab.analyze'), command: t(panelTitleKey(SOURCE_PANEL[source])) });
}

export function ChartCard({ spec, dataset, filterState, link, renderer, onEdit, onDuplicate, onRemove, onAggregation }: ChartCardProps) {
  const { t, locale } = useTranslation();
  const chartSlice = useViewerStore((s) => s.chartSlice);
  const chartSliceSource = useViewerStore((s) => s.chartSliceSource);
  const chartSliceBuckets = useViewerStore((s) => s.chartSliceBuckets);
  const theme = useViewerStore((s) => s.theme);
  const savedContent = useChartSourceContext();
  const source = useMemo(() => resolveChartSource(spec, dataset, savedContent), [spec, dataset, savedContent]);
  const recorded = isRecordedChart(spec);
  // Colours are kept by label across re-aggregations; the previous palette lives here.
  const paletteRef = useRef<PaletteAssignment | undefined>(undefined);

  // Filter, slice and aggregation are the pure `card-aggregation` functions the
  // assistant's charts evidence also calls (#6833), so both read one engine.
  const filterSelector = chartFilterSelector(spec);
  const clashRule = chartClashRule(spec);
  // A saved report names its own rules; the current result's rules belong to a different run.
  const liveRuleLabel = useViewerStore((s) => (clashRule ? s.clashResult?.rulesRun.find((r) => r.id === clashRule)?.name : undefined));
  const clashRuleLabel = source.saved !== 'clashReport' ? liveRuleLabel
    : source.status === 'saved' ? source.report.run.rules.find((r) => r.id === clashRule)?.name : undefined;
  const filteredDataset = useMemo<ChartDataset>(() => chartCardDataset(spec, source.dataset, filterState), [spec, source.dataset, filterState]);

  const aggregation = useMemo<Aggregation | null>(() => {
    const result = chartCardAggregation(spec, filteredDataset, chartCardSlice(spec, recorded, chartSlice, chartSliceSource), paletteRef.current);
    if (result) paletteRef.current = result.palette;
    return result && source.status === 'missing' ? withoutBuckets(result) : result;
  }, [spec, filteredDataset, chartSlice, chartSliceSource, recorded, source.status]);

  useEffect(() => { onAggregation?.(spec, aggregation); }, [onAggregation, spec, aggregation]);

  useEffect(() => {
    if (
      aggregation
      && chartSliceSource === spec.id
      && chartSlice
      && chartSliceBuckets
      && (recorded || !chartSelectionIsLive(aggregation, chartSliceBuckets, chartSlice))
    ) link.clearSelectionIfOwned(spec.id, chartSlice, chartSliceBuckets);
  }, [aggregation, chartSlice, chartSliceBuckets, chartSliceSource, link, spec.id, recorded]);

  const selection = useMemo(() => (aggregation && !recorded ? link.selectionFor(aggregation) : { full: [], partial: [] }), [aggregation, link, recorded]);

  const option = useCallback(({ width, height }: ChartSize) => {
    if (!aggregation) return null;
    // An empty option clears the host: a missing source draws nothing, not the chart that was on screen.
    if (source.status === 'missing') return {};
    // `theme` in the deps re-reads the stylesheet tokens on a light/dark switch.
    void theme;
    return buildEChartsOption({ aggregation, theme: readChartTheme(), selected: selection.full, width: width || undefined, height: height || undefined });
  }, [aggregation, selection.full, theme, source.status]);

  const onSelect = useCallback((event: ChartSelectEvent) => {
    if (!aggregation || recorded) return;
    if (event.items.length === 0) link.clearSelection();
    else link.selectItems(aggregation, event.items);
  }, [aggregation, link, recorded]);

  const canClearSelection = useCallback((item: { seriesIndex: number; dataIndex: number }) => {
    if (!aggregation || recorded || chartSliceSource !== spec.id) return false;
    const clicked = chartBucketIdentity(aggregation, item);
    return clicked !== null && (chartSliceBuckets ?? []).some((active) => sameChartBucketIdentity(active, clicked));
  }, [aggregation, chartSliceBuckets, chartSliceSource, spec.id, recorded]);

  const { ref } = useEChart({
    option,
    selected: selection.full,
    partial: selection.partial,
    onSelect,
    canClearSelection,
    renderer,
  });

  const frame = useCallback(() => {
    if (!aggregation || recorded) return;
    const items = selection.full.length > 0 ? selection.full : aggregation.categories.map((_, i) => ({ seriesIndex: 0, dataIndex: i }));
    link.frameItems(aggregation, items);
  }, [aggregation, selection.full, link, recorded]);

  const sourceMessage = chartSourceMessage(source, t);
  const savedReport = source.saved === 'clashReport' && source.status === 'saved';
  const summary = subtitleFor(spec, aggregation, filterSelector, filterState, clashRuleLabel || clashRule, t, locale);
  // A saved clash report leads with its own statement (what limits it, then which report it
  // is), so a narrow card cannot truncate the warning away behind the bucket count.
  const subtitle = source.status === 'missing' ? chartSourceUnavailable(source, t)
    : savedReport ? `${sourceMessage} · ${summary}`
    : sourceMessage && aggregation && aggregation.categories.length > 0 ? `${summary} · ${sourceMessage}` : summary;

  return (
    <div className="flex h-full flex-col min-h-0 rounded-md border border-border bg-card" data-chart-id={spec.id}>
      <div className="flex items-center gap-1 px-2 py-1 border-b border-border/60 text-xs">
        <div className={`min-w-0 flex-1 cursor-grab active:cursor-grabbing select-none ${GRID_DRAG_HANDLE_CLASS}`} title={t('chartCard.dragToMoveTitle')}>
          <div className="font-medium truncate" title={spec.title}>{spec.title}</div>
          <div className="text-2xs text-muted-foreground truncate" data-chart-subtitle title={savedReport ? subtitle : undefined}>{subtitle}</div>
        </div>
        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" disabled={recorded} title={t('chartCard.frameTitle')} onClick={frame} aria-label={t('chartCard.frameAriaLabel', { title: spec.title })}>
          <Crosshair className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" title={t('chartCard.editChartTitle')} onClick={onEdit} aria-label={t('chartCard.editAriaLabel', { title: spec.title })}>
          <Pencil className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" title={t('chartCard.duplicateChartTitle')} onClick={onDuplicate} aria-label={t('chartCard.duplicateAriaLabel', { title: spec.title })}>
          <Copy className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" title={t('chartCard.removeChartTitle')} onClick={onRemove} aria-label={t('chartCard.removeAriaLabel', { title: spec.title })}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="relative flex-1 min-h-30">
        <div ref={ref} className="absolute inset-0" data-chart-host />
        {aggregation && aggregation.categories.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-muted-foreground" data-chart-empty>
            {sourceMessage ?? (filterSelector && filterState?.status !== 'ok'
              ? subtitle
              : filteredDataset.rows.length === 0
                ? filterSelector || clashRule
                  ? t('chartCard.noSourceFilterMatches')
                  : emptyHint(spec.source, t)
                : t('chartCard.nothingToBucket'))}
            {source.saved === 'clashReport' && source.status === 'missing' && (
              <Button variant="outline" size="sm" className="ml-2 h-6 shrink-0 px-2 text-xs" onClick={onEdit}>{t('clashChart.chooseSource')}</Button>
            )}
          </div>
        )}
      </div>
      {aggregation && (
        // A screen-reader / test-visible legend: one row per bucket, clickable like the bars.
        <ul className="sr-only" data-chart-legend>
          {aggregation.categories.map((bucket, index) => (
            <li key={`${bucket.key}:${'isOther' in bucket && bucket.isOther === true ? 'other' : 'value'}`}>
              <PlainButton disabled={recorded} onClick={() => { if (!recorded) link.selectItems(aggregation, [{ seriesIndex: 0, dataIndex: index }]); }}>
                {bucket.label}: {bucket.value}
              </PlainButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
