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
  RowType: 'material' | 'total' | 'uncalculated';
  Material: string;
  Code: string | null;
  KBOBName: string | null;
  Elements: number | null;
  Quantity: number | null;
  Unit: string | null;
  GWP_kgCO2eq: number | null;
  UBP: number | null;
  PE_kWhOilEq: number | null;
  UncalculatedShares: number;
  UncalculatedReasons: string | null;
}

const CSV_COLUMNS: readonly TableColumn<LcaCsvRow>[] = [
  'RowType',
  'Material',
  'Code',
  'KBOBName',
  'Elements',
  'Quantity',
  'Unit',
  'GWP_kgCO2eq',
  'UBP',
  'PE_kWhOilEq',
  'UncalculatedShares',
  'UncalculatedReasons',
];

function formatMetric(value: number): string {
  if (Object.is(value, -0) || value === 0) return '0';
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
      ['Material', 'KBOB', 'Elements', 'Quantity', 'GWP (kg CO2-eq)', 'UBP', 'PE (kWh oil-eq)', 'Uncalculated'],
      report.materials.map((m) => [
        m.materialName ?? '(no material)',
        m.code ? (m.kbobName ? `${m.code} ${m.kbobName}` : m.code) : 'No match',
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
  lines.push(
    `    GWP:            ${formatMetric(report.totals.gwp.total)} ${report.units.gwp} ` +
      `(production ${formatMetric(report.totals.gwp.production)}, disposal ${formatMetric(report.totals.gwp.disposal)})`,
  );
  lines.push(
    `    UBP:            ${formatMetric(report.totals.ubp21.total)} ${report.units.ubp21} ` +
      `(production ${formatMetric(report.totals.ubp21.production)}, disposal ${formatMetric(report.totals.ubp21.disposal)})`,
  );
  lines.push(
    `    Primary energy: ${formatMetric(report.totals.pe.total)} ${report.units.pe} ` +
      `(production ${formatMetric(report.totals.pe.production)}, disposal ${formatMetric(report.totals.pe.disposal)})`,
  );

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

export function formatLcaCsv(report: LcaReport, delimiter = ','): string {
  const rows: LcaCsvRow[] = report.materials.map((m) => ({
    RowType: 'material',
    Material: m.materialName ?? '(no material)',
    Code: m.code,
    KBOBName: m.kbobName,
    Elements: m.elementCount,
    Quantity: m.quantity?.value ?? null,
    Unit: m.quantity?.unit ?? null,
    GWP_kgCO2eq: m.impacts?.gwp.total ?? null,
    UBP: m.impacts?.ubp21.total ?? null,
    PE_kWhOilEq: m.impacts?.pe.total ?? null,
    UncalculatedShares: m.issueCount,
    UncalculatedReasons: m.issues.length > 0 ? m.issues.map((i) => `${i.reason}:${i.count}`).join('; ') : null,
  }));

  rows.push({
    RowType: 'total',
    Material: 'Total',
    Code: null,
    KBOBName: null,
    Elements: report.summary.physicalElements,
    Quantity: null,
    Unit: null,
    GWP_kgCO2eq: report.totals.gwp.total,
    UBP: report.totals.ubp21.total,
    PE_kWhOilEq: report.totals.pe.total,
    UncalculatedShares: report.summary.uncalculatedShares,
    UncalculatedReasons: report.summary.partial ? 'partial' : 'complete',
  });

  for (const gap of report.uncalculatedByReason) {
    rows.push({
      RowType: 'uncalculated',
      Material: gap.label,
      Code: gap.reason,
      KBOBName: null,
      Elements: null,
      Quantity: null,
      Unit: null,
      GWP_kgCO2eq: null,
      UBP: null,
      PE_kWhOilEq: null,
      UncalculatedShares: gap.count,
      UncalculatedReasons: gap.reason,
    });
  }

  return tableToCsv(CSV_COLUMNS, rows, { delimiter });
}
