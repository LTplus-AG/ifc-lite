/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel (#13356): impacts of every loaded model's materials from the
 * bundled KBOB edition, with the edition shown, what-if overrides with undo
 * and redo, colour by impact, and every share that could not be calculated
 * listed by reason, so a partial total never reads as complete.
 */

import { useMemo } from 'react';
import { Eraser, Leaf, Palette, Redo2, Undo2 } from 'lucide-react';
import type { IndicatorKey, LcaResult, RowIssue } from '@ifc-lite/lca';
import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/components/ui/panel-header';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useTranslation } from '@/i18n/useTranslation';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { CREDIT_COLOUR, IMPACT_RAMP, UNQUANTIFIED_COLOUR } from '@/lib/lca/impact-colours';
import type { RGBA } from '@/store/slices/overlaySlice';
import { LcaMaterialTable } from './LcaMaterialTable';
import type { ReadElementVolumes } from '@/lib/lca/volumes-reader';
import { useLcaAssessment } from './useLcaAssessment';
import { useLcaImpactColours } from './useLcaImpactColours';

const INDICATORS = ['gwp', 'ubp21', 'pe'] as const satisfies readonly IndicatorKey[];
const UNITS: Record<IndicatorKey, string> = { gwp: 'kg CO2-eq', ubp21: 'UBP', pe: 'kWh oil-eq', peRenewable: 'kWh oil-eq', peNonRenewable: 'kWh oil-eq' };
const GAP_KEYS: Record<RowIssue, TranslationKey> = {
  unresolved: 'lcaPanel.gap.unresolved', incomplete: 'lcaPanel.gap.incomplete', 'no-quantity': 'lcaPanel.gap.noQuantity',
  unassigned: 'lcaPanel.gap.unassigned', 'unknown-code': 'lcaPanel.gap.unknownCode', 'unit-mismatch': 'lcaPanel.gap.unitMismatch',
  'mass-range': 'lcaPanel.gap.massRange', 'invalid-quantity': 'lcaPanel.gap.invalidQuantity', overflow: 'lcaPanel.gap.overflow',
};

const css = ([r, g, b]: RGBA) => `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;

function gapCounts(result: LcaResult): [RowIssue, number][] {
  const counts = new Map<RowIssue, number>();
  for (const row of result.rows) if (row.issue) counts.set(row.issue, (counts.get(row.issue) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function Swatch({ colour }: { colour: RGBA }) {
  return <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-border" style={{ background: css(colour) }} />;
}

/** `readVolumes` is the volumes seam; the viewer leaves it to the parser's reader. */
export function LcaPanel({ onClose, readVolumes }: { onClose?: () => void; readVolumes?: ReadElementVolumes }) {
  const { t, locale } = useTranslation();
  const assessment = useLcaAssessment(readVolumes);
  const indicator = useViewerStore((s) => s.lcaIndicator);
  const setIndicator = useViewerStore((s) => s.setLcaIndicator);
  const shown = useViewerStore((s) => s.lcaColoursShown);
  const setShown = useViewerStore((s) => s.setLcaColoursShown);
  const history = useViewerStore((s) => s.lcaOverrides);
  const undo = useViewerStore((s) => s.undoLcaOverride);
  const redo = useViewerStore((s) => s.redoLcaOverride);
  const clear = useViewerStore((s) => s.clearLcaOverrides);
  const result = assessment.status === 'ready' ? assessment.result : null;
  const thresholds = useLcaImpactColours(result, indicator, shown);
  const format = (value: number) => formatLocaleNumber(locale, value, { maximumSignificantDigits: 3 });
  const gaps = useMemo(() => (result ? gapCounts(result) : []), [result]);

  return (
    <section aria-label={t('lcaPanel.title')} className="flex h-full flex-col text-sm">
      <PanelHeader
        icon={<Leaf />}
        title={t('lcaPanel.title')}
        onClose={onClose}
        actions={[
          { id: 'lca-colour', label: t('lcaPanel.colourBy'), icon: <Palette />, pressed: shown, onSelect: () => setShown(!shown), disabled: !result },
          { id: 'lca-undo', label: t('lcaPanel.undo'), icon: <Undo2 />, onSelect: undo, disabled: history.past.length === 0 },
          { id: 'lca-redo', label: t('lcaPanel.redo'), icon: <Redo2 />, onSelect: redo, disabled: history.future.length === 0 },
          { id: 'lca-clear', label: t('lcaPanel.clearOverrides'), icon: <Eraser />, onSelect: clear, disabled: history.present.length === 0 },
        ]}
      />
      <div className="flex-1 space-y-3 overflow-auto p-3">
        {assessment.status === 'loading' && <p className="text-muted-foreground">{t('lcaPanel.loading')}</p>}
        {assessment.status === 'error' && (
          <div role="alert" className="space-y-2">
            <p className="text-destructive">{t('lcaPanel.error', { message: assessment.message })}</p>
            <Button size="sm" variant="outline" onClick={assessment.retry}>{t('lcaPanel.retry')}</Button>
          </div>
        )}
        {assessment.status === 'ready' && (
          <>
            <p className="text-xs text-muted-foreground" title={assessment.dataset.attribution}>
              {t('lcaPanel.edition', { source: assessment.dataset.source.toUpperCase(), version: assessment.result.datasetVersion })}
            </p>
            <SegmentedControl label={t('lcaPanel.indicator.label')} size="sm" value={indicator} onValueChange={setIndicator}
              options={INDICATORS.map((key) => ({ value: key, label: t(`lcaPanel.indicator.${key}`) }))} />
            {assessment.result.rows.length === 0 ? <p className="text-muted-foreground">{t('lcaPanel.empty')}</p> : (
              <>
                <div>
                  <div className="flex items-baseline justify-between">
                    <span className="font-semibold">{t('lcaPanel.total')}</span>
                    <span className="tabular-nums" data-testid="lca-total">{`${format(assessment.result.totals[indicator].total)} ${UNITS[indicator]}`}</span>
                  </div>
                  {assessment.result.incompleteRows > 0 && (
                    <p className="text-xs text-warn">{t('lcaPanel.partial', { count: assessment.result.incompleteRows })}</p>
                  )}
                </div>
                {gaps.length > 0 && (
                  <div data-testid="lca-gaps">
                    <h3 className="text-xs font-semibold">{t('lcaPanel.gaps.title')}</h3>
                    <ul className="text-xs">
                      {gaps.map(([issue, count]) => (
                        <li key={issue} className="flex justify-between"><span>{t(GAP_KEYS[issue])}</span><span className="tabular-nums">{count}</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {shown && (
                  <ul className="space-y-0.5 text-xs" aria-label={t('lcaPanel.colourBy')}>
                    {/* With few elements several bins share a bound; only the first of them colours anything. */}
                    {thresholds.map((value, i) => (i > 0 && value === thresholds[i - 1] ? null : (
                      <li key={i} className="flex items-center gap-2"><Swatch colour={IMPACT_RAMP[i]} />{t('lcaPanel.legend.upTo', { value: `${format(value)} ${UNITS[indicator]}` })}</li>
                    )))}
                    <li className="flex items-center gap-2"><Swatch colour={CREDIT_COLOUR} />{t('lcaPanel.legend.credit')}</li>
                    <li className="flex items-center gap-2"><Swatch colour={UNQUANTIFIED_COLOUR} />{t('lcaPanel.legend.unquantified')}</li>
                  </ul>
                )}
                <LcaMaterialTable result={assessment.result} dataset={assessment.dataset} indicator={indicator} overrides={history.present} format={format} />
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
