/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IndicatorKey, LcaMaterial, LcaResult, RowIssue } from '@ifc-lite/lca';
import { formatLocaleNumber, parseLocaleNumber } from '@/i18n/intlFormat';

/** The factor as the locale writes it, so `parseLocaleNumber` reads it back unchanged. */
export function factorText(locale: string, factor: number): string {
  const text = formatLocaleNumber(locale, factor, { useGrouping: false, maximumFractionDigits: 20 });
  // Below 20 fraction digits a factor would print as 0: fall back to scientific notation.
  return parseLocaleNumber(locale, text) === factor ? text : formatLocaleNumber(locale, factor, { notation: 'scientific', maximumFractionDigits: 20 });
}

/** A material's name in the dataset's French label for French, its German one otherwise. */
export function entryName(material: LcaMaterial, locale: string): string {
  return locale.toLowerCase().startsWith('fr') ? material.name.fr : material.name.de;
}

/** The indicators the panel offers: total primary energy stands for its renewable and non-renewable parts. */
export const PANEL_INDICATORS = ['gwp', 'ubp21', 'pe'] as const satisfies readonly IndicatorKey[];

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
