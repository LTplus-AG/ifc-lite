/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasIndicator, type IndicatorKey, type LcaDataset, type LcaMaterial, type LcaResult, type RowIssue } from '@ifc-lite/lca';
import { formatLocaleNumber, parseLocaleNumber } from '@/i18n/intlFormat';

const UUID_CODE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The factor as the locale writes it, so `parseLocaleNumber` reads it back unchanged. */
export function factorText(locale: string, factor: number): string {
  const text = formatLocaleNumber(locale, factor, { useGrouping: false, maximumFractionDigits: 20 });
  // Below 20 fraction digits a factor would print as 0: fall back to scientific notation.
  return parseLocaleNumber(locale, text) === factor ? text : formatLocaleNumber(locale, factor, { notation: 'scientific', maximumFractionDigits: 20 });
}

/** A material's name in the active locale when available, falling back to German. */
export function entryName(material: LcaMaterial, locale: string): string {
  const lang = locale.toLowerCase();
  if (lang.startsWith('fr')) return material.name.fr;
  if (lang.startsWith('en') && material.name.en) return material.name.en;
  return material.name.de;
}

/** Compact display label: short codes (`01.002`) prefix the name; UUID codes omit the raw UUID prefix. */
export function entryDisplayLabel(material: LcaMaterial, locale: string): string {
  const name = entryName(material, locale);
  return UUID_CODE.test(material.code) ? name : `${material.code} ${name}`;
}

/** Display name for a dataset source identifier. */
export function sourceDisplayName(source: string): string {
  switch (source.toLowerCase()) {
    case 'kbob': return 'KBOB';
    case 'oekobaudat': return 'ÖKOBAUDAT';
    default: return source.toUpperCase();
  }
}

/** The indicators the panel offers: total primary energy stands for its renewable and non-renewable parts. */
export const PANEL_INDICATORS = ['gwp', 'ubp21', 'pe'] as const satisfies readonly IndicatorKey[];
export type PanelIndicator = (typeof PANEL_INDICATORS)[number];

/** Subset of {@link PANEL_INDICATORS} published by `dataset`. */
export function availablePanelIndicators(dataset: Pick<LcaDataset, 'capabilities'>): PanelIndicator[] {
  return PANEL_INDICATORS.filter((key) => hasIndicator(dataset, key));
}

/** Uncalculated rows per reason, most frequent first. */
export function issueCounts(result: LcaResult): [RowIssue, number][] {
  const counts = new Map<RowIssue, number>();
  for (const row of result.rows) if (row.issue) counts.set(row.issue, (counts.get(row.issue) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** Equal allocations that actually contributed to the reported impacts. */
export function assumedEqualShares(result: LcaResult): number {
  return result.rows.reduce((n, row) => n + Number(row.quantity !== null && row.fractionSource === 'equal'), 0);
}
