/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Impacts by material, largest first for the chosen indicator. A row selects
 * its elements; its pencil opens the what-if editor.
 */

import { useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { hasIndicator, isUnreinforcedForReinforcedConcrete, isValidityExpired, type IndicatorKey, type LcaDataset, type LcaResult, type Override } from '@ifc-lite/lca';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n/useTranslation';
import { useViewerStore } from '@/store';
import { selectCostTargets } from '@/lib/cost/select-targets';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { entryDisplayLabel } from '@/lib/lca/labels';
import { findOverride } from '@/lib/lca/override-history';
import { LcaWhatIfEditor } from './LcaWhatIfEditor';

interface Props {
  result: LcaResult;
  dataset: LcaDataset;
  indicator: IndicatorKey;
  overrides: readonly Override[];
  format: (value: number) => string;
}

export function LcaMaterialTable({ result, dataset, indicator, overrides, format }: Props) {
  const { t, locale } = useTranslation();
  const setOverride = useViewerStore((s) => s.setLcaOverride);
  const removeOverride = useViewerStore((s) => s.removeLcaOverride);
  const [editing, setEditing] = useState<string | null>(null);
  const activeIndicator: IndicatorKey = hasIndicator(dataset, indicator) ? indicator : 'gwp';
  const byCode = useMemo(() => new Map(dataset.materials.map((m) => [m.code, m])), [dataset]);
  const rows = useMemo(
    () => [...result.byMaterial].sort((a, b) => {
      const av = a.impacts[activeIndicator].total;
      const bv = b.impacts[activeIndicator].total;
      return (Number.isFinite(bv) ? Math.abs(bv) : -1) - (Number.isFinite(av) ? Math.abs(av) : -1);
    }),
    [result, activeIndicator],
  );
  return (
    <table className="w-full table-fixed text-xs">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th className="w-2/5 py-1 font-normal">{t('lcaPanel.col.material')}</th>
          <th className="w-2/5 py-1 font-normal">{t('lcaPanel.col.entry')}</th>
          <th className="py-1 text-right font-normal">{t('lcaPanel.col.impact')}</th>
          <th className="w-7"><span className="sr-only">{t('lcaPanel.whatIf.badge')}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const key = row.materialName ?? '';
          const label = row.materialName ?? t('lcaPanel.unnamed');
          const entry = row.code ? byCode.get(row.code) : undefined;
          const entryLabel = entry ? entryDisplayLabel(entry, locale) : undefined;
          const entryExpired = isValidityExpired(entry?.validUntil);
          const entryTitle = entry
            ? [
              entryLabel,
              entry.standard,
              entry.publisher ?? entry.owner,
              entry.validUntil ? t('lcaPanel.openepd.validUntil', { date: entry.validUntil }) : undefined,
            ].filter(Boolean).join(' · ')
            : undefined;
          const override = row.materialName ? findOverride(overrides, row.materialName) : undefined;
          const missingRebar = Boolean(row.materialName && entry && isUnreinforcedForReinforcedConcrete(row.materialName, entry));
          const impactValue = row.impacts[activeIndicator].total;
          return [
            <tr key={`row:${key}`} className="border-t border-border align-top">
              <td className="py-1 pr-1">
                <Button type="button" variant="link" className="h-auto w-full justify-start truncate p-0 text-left text-xs font-normal text-foreground" title={t('lcaPanel.select', { material: label })} onClick={() => selectCostTargets(row.elementIds.map(resolveEntityRef))}>
                  <span className="truncate">{label}</span>
                </Button>
                {/* The quantity sits with the element count, so the impact column holds one number. */}
                <span className="block text-muted-foreground">
                  {t('lcaPanel.elements', { count: row.elementIds.length })}
                  {row.quantity && ` · ${format(row.quantity.value)} ${row.quantity.unit}`}
                </span>
                {row.quantity && row.issueCount > 0 && <span className="block text-warn">{t('lcaPanel.rowPartial', { count: row.issueCount })}</span>}
              </td>
              <td className="py-1 pr-1" title={entryTitle}>
                {/* The badge keeps its place; only the entry name truncates. */}
                <div className="flex min-w-0 items-center gap-1">
                  <span className={entryLabel ? 'truncate' : 'truncate text-muted-foreground'}>{entryLabel ?? t('lcaPanel.unmatched')}</span>
                  {override && <Badge variant="secondary" className="shrink-0">{t('lcaPanel.whatIf.badge')}</Badge>}
                </div>
                {entry?.standard && (
                  <span className="block truncate text-xs text-muted-foreground">{entry.standard}</span>
                )}
                {missingRebar && (
                  <span className="block text-xs text-warn" data-testid="lca-no-reinforcement">
                    {t('lcaPanel.reinforcementNotIncluded')}
                  </span>
                )}
                {dataset.source === 'openepd' && entry && (
                  <span className={`block truncate text-xs ${entryExpired ? 'text-warn' : 'text-muted-foreground'}`}>
                    {[
                      entry.publisher ?? t('lcaPanel.openepd.unknownPublisher'),
                      entry.validUntil
                        ? (entryExpired
                          ? `${t('lcaPanel.openepd.expiredBadge')} (${entry.validUntil})`
                          : t('lcaPanel.openepd.validUntil', { date: entry.validUntil }))
                        : undefined,
                    ].filter(Boolean).join(' · ')}
                  </span>
                )}
              </td>
              {/* A quantity means at least one row was calculated; otherwise the sum is no impact, not zero. */}
              <td className="whitespace-nowrap py-1 text-right tabular-nums">
                {row.quantity && Number.isFinite(impactValue) ? format(impactValue) : '–'}
              </td>
              <td className="py-1 text-right">
                {row.materialName && (
                  <IconButton label={t('lcaPanel.whatIf.edit', { material: label })} size="icon-sm" variant="ghost" onClick={() => setEditing(editing === key ? null : key)}>
                    <Pencil />
                  </IconButton>
                )}
              </td>
            </tr>,
            editing === key && row.materialName ? (
              <tr key={`edit:${key}`}>
                <td colSpan={4} className="pb-2">
                  <LcaWhatIfEditor
                    // Undo, redo, source switch, or language switch while open resets the form from the current what-if.
                    key={`${dataset.source}:${locale}:${JSON.stringify(override ?? null)}`}
                    materialName={row.materialName}
                    dataset={dataset}
                    current={override}
                    initialCode={row.code}
                    onApply={setOverride}
                    onRemove={removeOverride}
                    onDone={() => setEditing(null)}
                  />
                </td>
              </tr>
            ) : null,
          ];
        })}
      </tbody>
    </table>
  );
}
