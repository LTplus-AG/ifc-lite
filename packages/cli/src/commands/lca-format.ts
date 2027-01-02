/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text and RFC-4180 CSV formatters for `ifc-lite lca` reports.
 */

import { tableToCsv, type TableColumn } from '@ifc-lite/export';
import { formatCount, formatTable } from '../output.js';
import type { LcaReport } from './lca-report.js';

interface LcaCsvRow {
  RowType: 'material' | 'total' | 'uncalculated' | 'dataset';
  Material: string;
  Code: string | null;
  KBOBName: string | null;
  MatchSource: string | null;
  MatchScore: number | null;
  Elements: number | null;
  Quantity: number | null;
  Unit: string | null;
  GWP_kgCO2eq: number | null;
  UBP: number | null;
  PE_kWhOilEq: number | null;
  UncalculatedShares: number | null;
  UncalculatedReasons: string | null;
  AssumedEqualShares: number | null;
}

const CSV_COLUMNS: readonly TableColumn<LcaCsvRow>[] = [
  'RowType',
  'Material',
  'Code',
  'KBOBName',
  'MatchSource',
  'MatchScore',
  'Elements',
  'Quantity',
  'Unit',
  'GWP_kgCO2eq',
  'UBP',
  'PE_kWhOilEq',
  'UncalculatedShares',
  'UncalculatedReasons',
  'AssumedEqualShares',
];

const TOTAL_LINES = [['GWP', 'gwp'], ['UBP', 'ubp21'], ['Primary energy', 'pe']] as const;

const EMPTY_CSV_ROW = {
  Code: null,
  KBOBName: null,
  MatchSource: null,
  MatchScore: null,
  Elements: null,
  Quantity: null,
  Unit: null,
  GWP_kgCO2eq: null,
  UBP: null,
  PE_kWhOilEq: null,
  UncalculatedShares: null,
  UncalculatedReasons: null,
  AssumedEqualShares: null,
} as const satisfies Partial<LcaCsvRow>;

type MaterialRow = LcaReport['materials'][number];

/** `auto 0.60` for an unreviewed match, `assigned` for an `--assign` code. */
function formatMatch(m: MaterialRow): string {
  if (m.matchSource === 'assigned') return 'assigned';
  if (m.matchSource === 'auto') return m.matchScore === null ? 'auto' : `auto ${m.matchScore.toFixed(2)}`;
  return '–';
}

function formatMetric(value: number): string {
  if (value === 0) return '0'; // also -0
  if (!Number.isFinite(value)) return String(value);
  return Math.abs(value) >= 0.01
    ? value.toLocaleString('en-US', { maximumFractionDigits: 2 })
    : value.toLocaleString('en-US', { maximumSignificantDigits: 3 });
}

export function formatLcaText(report: LcaReport): string {
  const lines: string[] = [
    '',
    `  Life Cycle Assessment: ${report.file}`,
    `  Dataset: ${report.dataset.source.toUpperCase()} ${report.dataset.version}`,
    `  Attribution: ${report.dataset.attribution}`,
    `  Elements: ${formatCount(report.summary.physicalElements)} physical | Shares: ${formatCount(report.summary.calculatedShares)}/${formatCount(report.summary.totalShares)} calculated`,
    '',
  ];

  if (report.summary.physicalElements === 0) {
    lines.push('  No physical elements found to assess.', '');
    return lines.join('\n');
  }

  if (report.materials.length > 0) {
    const table = formatTable(
      ['Material', 'KBOB', 'Match', 'Elements', 'Quantity', 'GWP (kg CO2-eq)', 'UBP', 'PE (kWh oil-eq)', 'Uncalculated'],
      report.materials.map((m) => [
        m.materialName ?? '(no material)',
        m.code ? (m.kbobName ? `${m.code} ${m.kbobName}` : m.code) : 'No match',
        formatMatch(m),
        formatCount(m.elementCount),
        m.quantity ? `${formatMetric(m.quantity.value)} ${m.quantity.unit}` : '–',
        m.impacts ? formatMetric(m.impacts.gwp.total) : '–',
        m.impacts ? formatMetric(m.impacts.ubp21.total) : '–',
        m.impacts ? formatMetric(m.impacts.pe.total) : '–',
        formatCount(m.issueCount),
      ]),
    );
    lines.push(...table.split('\n').map((line) => `  ${line}`), '');
  }

  lines.push('  Totals:');
  for (const [label, key] of TOTAL_LINES) {
    const t = report.totals[key];
    lines.push(
      `    ${`${label}:`.padEnd(16)}${formatMetric(t.total)} ${report.units[key]} ` +
        `(production ${formatMetric(t.production)}, disposal ${formatMetric(t.disposal)})`,
    );
  }

  if (report.summary.autoMatchedMaterials > 0) {
    lines.push(
      '',
      `  Note: totals use ${formatCount(report.summary.autoMatchedMaterials)} automatic KBOB match(es) nobody has reviewed ` +
        '(Match "auto"). Check each code; correct one with --assign "MATERIAL=CODE".',
    );
  }

  if (report.summary.assumedEqualShares > 0) {
    const n = report.summary.assumedEqualShares;
    lines.push('', `  Note: ${formatCount(n)} calculated material ${n === 1 ? 'share uses' : 'shares use'} an equal split because proportions were missing.`);
  }

  if (report.summary.partial) {
    lines.push(
      '',
      `  Note: ${formatCount(report.summary.uncalculatedShares)} share(s) not calculated; ` +
        'totals are partial (not a lower bound: factors can be negative).',
    );
  }

  if (report.uncalculatedByReason.length > 0) {
    lines.push('', '  Uncalculated shares by reason:');
    for (const gap of report.uncalculatedByReason) {
      lines.push(`    ${gap.label} (${gap.reason}): ${formatCount(gap.count)}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function formatLcaCsv(report: LcaReport, delimiter: string): string {
  const rows: LcaCsvRow[] = report.materials.map((m) => ({
    RowType: 'material',
    Material: m.materialName ?? '(no material)',
    Code: m.code,
    KBOBName: m.kbobName,
    MatchSource: m.matchSource,
    MatchScore: m.matchScore,
    Elements: m.elementCount,
    Quantity: m.quantity?.value ?? null,
    Unit: m.quantity?.unit ?? null,
    GWP_kgCO2eq: m.impacts?.gwp.total ?? null,
    UBP: m.impacts?.ubp21.total ?? null,
    PE_kWhOilEq: m.impacts?.pe.total ?? null,
    UncalculatedShares: m.issueCount,
    AssumedEqualShares: null,
    UncalculatedReasons: m.issues.length > 0 ? m.issues.map((i) => `${i.reason}:${i.count}`).join('; ') : null,
  }));

  rows.push({
    ...EMPTY_CSV_ROW,
    RowType: 'total',
    Material: 'Total',
    // How many calculated materials rest on unreviewed automatic matches.
    MatchSource: report.summary.autoMatchedMaterials > 0 ? `auto:${report.summary.autoMatchedMaterials}` : null,
    Elements: report.summary.physicalElements,
    GWP_kgCO2eq: report.totals.gwp.total,
    UBP: report.totals.ubp21.total,
    PE_kWhOilEq: report.totals.pe.total,
    UncalculatedShares: report.summary.uncalculatedShares,
    AssumedEqualShares: report.summary.assumedEqualShares,
    UncalculatedReasons: report.summary.partial ? 'partial' : 'complete',
  });

  for (const gap of report.uncalculatedByReason) {
    rows.push({
      ...EMPTY_CSV_ROW,
      RowType: 'uncalculated',
      Material: gap.label,
      UncalculatedShares: gap.count,
      UncalculatedReasons: gap.reason,
    });
  }

  rows.push({
    ...EMPTY_CSV_ROW,
    RowType: 'dataset',
    Material: `${report.dataset.source.toUpperCase()} ${report.dataset.version}`,
    KBOBName: report.dataset.attribution,
  });

  return tableToCsv(CSV_COLUMNS, rows, { delimiter });
}
