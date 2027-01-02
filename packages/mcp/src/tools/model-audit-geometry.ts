/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared formatting and coverage helpers for `model_diagnose_geometry` and
 * `model_audit`. Kept separate from `model-health.ts` and `validation.ts` so
 * both stay well within the module-size budget.
 */

import type { GeometryDiagnostics } from '@ifc-lite/geometry';

export type GeometryDiagnosticsStatus = 'clean' | 'completed_no_diagnostics' | 'issues_found';

export interface CachedGeometryDiagnosticsSummary {
  readonly status: GeometryDiagnosticsStatus;
  readonly totalCsgFailures: number;
  readonly productsWithFailures: number;
  readonly failuresByReason: Array<{ reason: string; count: number }>;
  readonly totalUnsupportedItems: number;
  readonly unsupportedItemsByType: Array<{ reason: string; count: number }>;
  readonly totalBudgetRefusals: number;
  readonly silentNoOps: number;
}

export type DiagnosticsRun =
  | { readonly kind: 'reported'; readonly diagnostics: GeometryDiagnostics }
  | { readonly kind: 'completed_empty' };

export interface AuditIssueEntry {
  severity: 'error' | 'warning' | 'info';
  category: string;
  rule: string;
  message: string;
  entityCount?: number;
}

export function formatReasonCounts(rows: ReadonlyArray<{ reason: string; count: number }>): string {
  return rows.map((r) => `${r.reason}: ${r.count}`).join(', ');
}

function formatCsgFailureSummary(
  totalCsgFailures: number,
  productsWithFailures: number,
  failuresByReason: ReadonlyArray<{ reason: string; count: number }>,
): string {
  const reasons = failuresByReason.length > 0 ? ` (${formatReasonCounts(failuresByReason)})` : '';
  const failureUnit = totalCsgFailures === 1 ? 'CSG failure' : 'CSG failures';
  if (productsWithFailures <= 0) {
    return `${totalCsgFailures} unattributed ${failureUnit}${reasons}`;
  }
  return (
    `${totalCsgFailures} ${failureUnit} across `
    + `${productsWithFailures} product${productsWithFailures === 1 ? '' : 's'}${reasons}`
  );
}

export function summarizeDiagnosticsRun(run: DiagnosticsRun): CachedGeometryDiagnosticsSummary {
  if (run.kind === 'completed_empty') {
    return {
      status: 'completed_no_diagnostics',
      totalCsgFailures: 0,
      productsWithFailures: 0,
      failuresByReason: [],
      totalUnsupportedItems: 0,
      unsupportedItemsByType: [],
      totalBudgetRefusals: 0,
      silentNoOps: 0,
    };
  }
  const d = run.diagnostics;
  const totalUnsupportedItems = d.totalUnsupportedItems ?? 0;
  const unsupportedItemsByType = structuredClone(d.unsupportedItemsByType ?? []);
  const totalBudgetRefusals = d.totalBudgetRefusals ?? d.budgetRefusals?.length ?? 0;
  const silentNoOps = d.silentNoOps;
  const hasIssues = d.totalCsgFailures > 0 || totalUnsupportedItems > 0 || totalBudgetRefusals > 0 || silentNoOps > 0;
  return {
    status: hasIssues ? 'issues_found' : 'clean',
    totalCsgFailures: d.totalCsgFailures,
    productsWithFailures: d.productsWithFailures,
    failuresByReason: structuredClone(d.failuresByReason),
    totalUnsupportedItems,
    unsupportedItemsByType,
    totalBudgetRefusals,
    silentNoOps,
  };
}

/**
 * Format `model_diagnose_geometry`'s text and structured output. Always leads
 * with aggregate CSG failures and failure reasons BEFORE filtered `worstHosts`
 * counts so an empty bounded host list can never hide real boolean failures.
 */
export function formatGeometryDiagnosticsPayload(
  modelName: string,
  run: DiagnosticsRun,
  worstHosts: GeometryDiagnostics['worstHosts'],
  filtered: boolean,
): { text: string; data: Record<string, unknown> } {
  if (run.kind === 'completed_empty') {
    const listNote = filtered
      ? 'Filtered worst-host list: 0 matching entries.'
      : 'Bounded worst-host list: 0 entries.';
    return {
      text:
        `Geometry diagnostics for ${modelName}: pass completed with 0 CSG failures and no diagnostic events recorded `
        + `(the engine omits the report payload when no openings, failures, dropped items, or budget refusals occur; `
        + `an omitted report alone does not verify non-empty meshes). ${listNote}`,
      data: {
        status: 'completed_no_diagnostics' as const,
        totalCsgFailures: 0,
        productsWithFailures: 0,
        failuresByReason: [],
        worstHostMatches: 0,
        filtered,
        reportOmitted: true,
        diagnostics: null,
      },
    };
  }
  const summary = summarizeDiagnosticsRun(run);
  const lead: string[] = [];
  if (summary.totalCsgFailures > 0) {
    lead.push(formatCsgFailureSummary(summary.totalCsgFailures, summary.productsWithFailures, summary.failuresByReason));
  } else {
    const openingNote = run.diagnostics.hostsWithOpenings > 0
      ? ` (${run.diagnostics.hostsWithOpenings} host${run.diagnostics.hostsWithOpenings === 1 ? '' : 's'} with openings)`
      : '';
    lead.push(`0 CSG failures${openingNote}`);
  }
  if (summary.totalUnsupportedItems > 0) {
    const reasons = summary.unsupportedItemsByType.length > 0 ? ` (${formatReasonCounts(summary.unsupportedItemsByType)})` : '';
    lead.push(`${summary.totalUnsupportedItems} dropped representation item${summary.totalUnsupportedItems === 1 ? '' : 's'}${reasons}`);
  }
  if (summary.totalBudgetRefusals > 0) {
    lead.push(`${summary.totalBudgetRefusals} work-budget refusal${summary.totalBudgetRefusals === 1 ? '' : 's'}`);
  }
  if (summary.silentNoOps > 0) {
    lead.push(`${summary.silentNoOps} silent rectangular no-op${summary.silentNoOps === 1 ? '' : 's'}`);
  }
  const hostLabel = filtered
    ? `Filtered worst-host list: ${worstHosts.length} matching ${worstHosts.length === 1 ? 'entry' : 'entries'} (aggregate totals above are unfiltered).`
    : `Bounded worst-host list: ${worstHosts.length} ${worstHosts.length === 1 ? 'entry' : 'entries'}`
      + (summary.totalCsgFailures > 0 && worstHosts.length === 0
        ? ' (worstHosts only lists hosts with failed openings; aggregate totals above include all boolean/CSG failures).'
        : '.');
  return {
    text: `Geometry diagnostics for ${modelName}: ${lead.join('; ')}. ${hostLabel}`,
    data: {
      status: summary.status,
      totalCsgFailures: summary.totalCsgFailures,
      productsWithFailures: summary.productsWithFailures,
      failuresByReason: summary.failuresByReason,
      ...(summary.totalUnsupportedItems > 0
        ? { totalUnsupportedItems: summary.totalUnsupportedItems, unsupportedItemsByType: summary.unsupportedItemsByType }
        : {}),
      ...(summary.totalBudgetRefusals > 0 ? { totalBudgetRefusals: summary.totalBudgetRefusals } : {}),
      ...(summary.silentNoOps > 0 ? { silentNoOps: summary.silentNoOps } : {}),
      worstHostMatches: worstHosts.length,
      filtered,
      reportOmitted: false,
      diagnostics: structuredClone({ ...run.diagnostics, worstHosts }),
    },
  };
}

/** Build `model_audit`'s geometry coverage block and optional geometry issues. */
export function buildAuditGeometryCoverageFromSummary(
  cached: CachedGeometryDiagnosticsSummary | null,
  hasPendingOverlay: boolean,
  schemaVersion: string,
): { summaryText: string; coverage: Record<string, unknown>; issues: AuditIssueEntry[] } {
  if (!cached) {
    const isIfc5 = schemaVersion === 'IFC5';
    const note = hasPendingOverlay
      ? 'Geometry was not checked (unsaved edits pending). Save and reload the model, then run model_diagnose_geometry.'
      : isIfc5
        ? 'Geometry was not checked (model_diagnose_geometry supports STEP models only).'
        : 'Geometry was not checked. Score covers structure, identity, and data quality only; run model_diagnose_geometry to check CSG and geometry health.';
    const summaryText = hasPendingOverlay
      ? 'geometry unchecked due to unsaved edits; save/reload and run model_diagnose_geometry'
      : isIfc5
        ? 'geometry unchecked (IFC5)'
        : 'geometry unchecked; run model_diagnose_geometry';
    return {
      summaryText,
      coverage: { checked: false, status: 'unchecked', note, recommendedTool: isIfc5 ? null : 'model_diagnose_geometry' },
      issues: [],
    };
  }
  if (cached.status === 'issues_found') {
    const parts: string[] = [];
    const issues: AuditIssueEntry[] = [];
    if (cached.totalCsgFailures > 0) {
      const msg = formatCsgFailureSummary(cached.totalCsgFailures, cached.productsWithFailures, cached.failuresByReason);
      parts.push(msg);
      issues.push({
        severity: 'error',
        category: 'geometry',
        rule: 'geometry-csg-failures',
        ...(cached.productsWithFailures > 0 ? { entityCount: cached.productsWithFailures } : {}),
        message: `Cached geometry diagnostics for this revision reported ${msg}.`,
      });
    }
    if (cached.totalUnsupportedItems > 0) {
      const reasons = cached.unsupportedItemsByType.length > 0 ? ` (${formatReasonCounts(cached.unsupportedItemsByType)})` : '';
      const msg = `${cached.totalUnsupportedItems} dropped representation item${cached.totalUnsupportedItems === 1 ? '' : 's'}${reasons}`;
      parts.push(msg);
      // Omit entityCount: totalUnsupportedItems counts dropped representation items / openings, not distinct products.
      issues.push({
        severity: 'warning',
        category: 'geometry',
        rule: 'geometry-dropped-items',
        message: `Cached geometry diagnostics for this revision reported ${msg}.`,
      });
    }
    if (cached.totalBudgetRefusals > 0) {
      const msg = `${cached.totalBudgetRefusals} work-budget refusal${cached.totalBudgetRefusals === 1 ? '' : 's'}`;
      parts.push(msg);
      // Omit entityCount: totalBudgetRefusals counts refusal events, which may be unattributed or multiple per product.
      issues.push({
        severity: 'warning',
        category: 'geometry',
        rule: 'geometry-budget-refusals',
        message: `Cached geometry diagnostics for this revision reported ${msg}.`,
      });
    }
    if (cached.silentNoOps > 0) {
      const msg = `${cached.silentNoOps} silent rectangular no-op${cached.silentNoOps === 1 ? '' : 's'}`;
      parts.push(msg);
      issues.push({
        severity: 'warning',
        category: 'geometry',
        rule: 'geometry-silent-no-ops',
        entityCount: cached.silentNoOps,
        message: `Cached geometry diagnostics for this revision reported ${msg}.`,
      });
    }
    const joined = parts.join('; ');
    return {
      summaryText: `cached geometry diagnostics reported ${joined}`,
      coverage: {
        checked: true,
        status: 'issues_found',
        source: 'cached_model_diagnose_geometry',
        totalCsgFailures: cached.totalCsgFailures,
        productsWithFailures: cached.productsWithFailures,
        failuresByReason: cached.failuresByReason,
        ...(cached.totalUnsupportedItems > 0
          ? { totalUnsupportedItems: cached.totalUnsupportedItems, unsupportedItemsByType: cached.unsupportedItemsByType }
          : {}),
        ...(cached.totalBudgetRefusals > 0 ? { totalBudgetRefusals: cached.totalBudgetRefusals } : {}),
        ...(cached.silentNoOps > 0 ? { silentNoOps: cached.silentNoOps } : {}),
        note: `Cached geometry diagnostics for this source revision reported ${joined}.`,
      },
      issues,
    };
  }
  const noReport = cached.status === 'completed_no_diagnostics';
  return {
    summaryText: noReport
      ? 'cached geometry diagnostics completed with 0 CSG failures (report omitted by engine)'
      : 'cached geometry diagnostics: 0 CSG failures',
    coverage: {
      checked: true,
      status: cached.status,
      source: 'cached_model_diagnose_geometry',
      totalCsgFailures: 0,
      productsWithFailures: 0,
      failuresByReason: [],
      note: noReport
        ? 'Cached geometry diagnostics pass completed for this source revision with no diagnostic events recorded (engine omitted full report).'
        : 'Cached geometry diagnostics for this source revision reported 0 CSG failures.',
    },
    issues: [],
  };
}
