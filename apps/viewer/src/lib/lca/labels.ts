/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { hasIndicator, type IndicatorKey, type LcaDataset, type LcaMaterial, type LcaResult, type MaterialQuantity, type RowIssue } from '@ifc-lite/lca';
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

/** Compact display label: short codes (`01.002`) prefix the name; UUID and openEPD ids omit the raw id prefix. */
export function entryDisplayLabel(material: LcaMaterial, locale: string): string {
  const name = entryName(material, locale);
  return UUID_CODE.test(material.code) || material.uuid === material.code ? name : `${material.code} ${name}`;
}

/** Display name for a dataset source identifier. */
export function sourceDisplayName(source: string): string {
  switch (source.toLowerCase()) {
    case 'kbob': return 'KBOB';
    case 'oekobaudat': return 'ÖKOBAUDAT';
    case 'openepd': return 'openEPD';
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

export interface LcaCoverage {
  assessedElements: number;
  totalElements: number;
  assessedVolumeM3: number;
  totalVolumeM3: number;
  volumePercent: number;
}

/** Element and volume coverage of one assessment, so partial totals are never mistaken for full comparisons. */
export function assessmentCoverage(shares: readonly MaterialQuantity[], result: LcaResult): LcaCoverage {
  const elementComplete = new Map<number, boolean>();
  let assessedVolumeM3 = 0;
  let totalVolumeM3 = 0;
  for (let i = 0; i < result.rows.length; i++) {
    const row = result.rows[i];
    const share = shares[i];
    const prev = elementComplete.get(row.elementId);
    const ok = !row.issue;
    elementComplete.set(row.elementId, prev === undefined ? ok : prev && ok);
    const vol = share?.quantities.m3;
    if (typeof vol === 'number' && Number.isFinite(vol) && vol > 0) {
      totalVolumeM3 += vol;
      if (ok) assessedVolumeM3 += vol;
    }
  }
  let assessedElements = 0;
  for (const ok of elementComplete.values()) if (ok) assessedElements++;
  const volumePercent = totalVolumeM3 > 0 ? Math.round((assessedVolumeM3 / totalVolumeM3) * 100) : 0;
  return {
    assessedElements,
    totalElements: elementComplete.size,
    assessedVolumeM3,
    totalVolumeM3,
    volumePercent,
  };
}
