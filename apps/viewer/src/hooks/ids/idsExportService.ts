/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS Export Service
 *
 * Pure functions that generate downloadable JSON and HTML reports
 * from IDS validation results. No React dependencies.
 */

import { boundedPassRate, type ValidationReport, type SupportedLocale } from '@ifc-lite/ids';
import { posthog, trackExportCompleted } from '../../lib/analytics';
import { downloadFile } from '../../lib/export/download';
import { idsCheckSummary } from '../../lib/validation/ids-check-summary';
import { IDS_REPORT_SCRIPT, IDS_REPORT_STYLES } from './idsReportAssets';
import {
  ENTITY_ROWS_CAP,
  FIELD_CHAR_BUDGET,
  buildEntityRows,
  buildRequirementGroupHTML,
  buildRequirementGroups,
  escapeHtml,
} from './idsReportSections';

// ============================================================================
// JSON Export
// ============================================================================

/**
 * Generate a JSON export object from a validation report.
 *
 * The report is exported VERBATIM (#5138 §5/§7): `source` and `modelInfo`
 * (now an array) appear exactly as the engine produced them, for IDS and
 * rule-set reports alike, rather than a hand-picked subset of fields.
 */
export function buildReportJSON(report: ValidationReport): Record<string, unknown> {
  return {
    ...report,
    timestamp: report.timestamp.toISOString(),
  };
}

/**
 * Trigger a JSON report download in the browser.
 */
export function downloadReportJSON(report: ValidationReport): void {
  const exportData = buildReportJSON(report);
  downloadFile(JSON.stringify(exportData, null, 2), `ids-report-${new Date().toISOString().split('T')[0]}.json`, 'application/json');
  trackExportCompleted({ format: 'json', surface: 'ids_panel' });
  posthog.capture('ids_report_exported', { format: 'json', total_specifications: report.summary.totalSpecifications });
}

// ============================================================================
// HTML Export
// ============================================================================

/**
 * Generate an interactive HTML report with search, filtering, sorting,
 * and click-to-copy GlobalId support.
 */
export function buildReportHTML(report: ValidationReport, locale: SupportedLocale): string {
  const esc = escapeHtml;
  // A rule-set report (#5138, PR 3 onward) has no `IDSDocument` — its title
  // and description come from `ruleSet` instead. Author is IDS-only (an
  // IDS document's `<info>` carries one; a rule set does not).
  const reportTitle = report.source.kind === 'ids' ? report.source.document.info.title : report.source.ruleSet.name;
  const reportDescription = report.source.kind === 'ids'
    ? report.source.document.info.description
    : report.source.ruleSet.description;
  const reportAuthor = report.source.kind === 'ids' ? report.source.document.info.author : undefined;
  const schemaVersions = report.modelInfo.map((m) => m.schemaVersion).join(', ');
  const totalChecks = report.summary.totalEntitiesChecked;
  const totalPassed = report.specificationResults.reduce((s, sp) => s + sp.passedCount, 0);
  const totalFailed = report.specificationResults.reduce((s, sp) => s + sp.failedCount, 0);

  // Requirement groups per specification, built once and reused for both
  // the requirement blocks and the check-level tally below.
  const requirementGroupsBySpec = report.specificationResults.map(spec => buildRequirementGroups(spec));

  // Share complete IDS totals with the panel, including omitted passing
  // entities. Rules retain their existing requirement-group aggregation.
  // The engine's entity/specification rates keep their existing meanings.
  const idsChecks = idsCheckSummary(report);
  const completeChecks = report.source.kind === 'rules' || idsChecks !== null;
  let checkPassed = idsChecks?.passed ?? 0;
  let checkFailed = idsChecks?.failed ?? 0;
  if (report.source.kind === 'rules') {
    for (const groups of requirementGroupsBySpec) {
      for (const group of groups) {
        checkPassed += group.passed;
        checkFailed += group.failed;
      }
    }
  }
  const totalChecksAtCheckLevel = checkPassed + checkFailed;
  const checkLevelPassRate =
    totalChecksAtCheckLevel > 0 ? boundedPassRate(checkPassed, totalChecksAtCheckLevel) : 100;

  const showCheckRate = report.source.kind === 'rules' || (completeChecks && totalChecksAtCheckLevel > 0);
  const entityLevelPassRate = report.summary.overallPassRate;

  const specLevelPassRate =
    report.summary.totalSpecifications > 0
      ? boundedPassRate(report.summary.passedSpecifications, report.summary.totalSpecifications)
      : 100;

  return `<!DOCTYPE html>
<html lang="${esc(locale)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>IDS Validation Report - ${esc(reportTitle)}</title>
  <style>${IDS_REPORT_STYLES}</style>
</head>
<body>
  <!-- Header -->
  <div class="card">
    <h1>${esc(reportTitle)}</h1>
    ${report.targetScope ? `<p>Filtered population: ${esc(report.targetScope.entityCount.toLocaleString(locale))} candidates. This is not a whole-model validation.</p>` : ''}
    ${reportDescription ? `<p style="color: var(--muted); margin-top: 4px;">${esc(reportDescription)}</p>` : ''}
    <div class="meta">
      ${reportAuthor ? `<span>Author: ${esc(reportAuthor)}</span>` : ''}
      <span>Generated: ${esc(report.timestamp.toLocaleString())}</span>
      <span>Schema: ${esc(schemaVersions)}</span>
    </div>
  </div>

  <!-- Summary -->
  <div class="card">
    <h2>Summary</h2>
    <div class="summary">
      <div class="stat">
        <div class="value">${report.summary.totalSpecifications}</div>
        <div class="label">Specifications</div>
      </div>
      <div class="stat pass">
        <div class="value">${report.summary.passedSpecifications}</div>
        <div class="label">Specs Passed</div>
      </div>
      <div class="stat fail">
        <div class="value">${report.summary.failedSpecifications}</div>
        <div class="label">Specs Failed</div>
      </div>
      <div class="stat">
        <div class="value">${totalChecks}</div>
        <div class="label">Entities Checked</div>
      </div>
      <div class="stat pass">
        <div class="value">${totalPassed}</div>
        <div class="label">Passed</div>
      </div>
      <div class="stat fail">
        <div class="value">${totalFailed}</div>
        <div class="label">Failed</div>
      </div>
    </div>

    <!-- The three rates below measure different things and are EXPECTED to
         disagree; see the explanation text. -->
    <div class="two-rates">
      <div class="rate-block">
        <div class="rate-block-header">
          <span class="rate-value">${showCheckRate ? `${checkLevelPassRate}%` : '&mdash;'}</span>
          <span class="rate-label">Check pass rate</span>
        </div>
        ${showCheckRate ? `<div class="progress"><div class="progress-fill" style="width: ${checkLevelPassRate}%;"></div></div>` : ''}
        <div class="rate-detail">${!completeChecks ? 'Requirement check totals unavailable for this incomplete report'
          : report.source.kind === 'ids' && totalChecksAtCheckLevel === 0 ? 'No requirement checks evaluated'
          : `${checkPassed} of ${totalChecksAtCheckLevel} element&ndash;requirement checks passed`}</div>
      </div>
      <div class="rate-block">
        <div class="rate-block-header">
          <span class="rate-value">${entityLevelPassRate}%</span>
          <span class="rate-label">Entity pass rate</span>
        </div>
        <div class="progress"><div class="progress-fill" style="width: ${entityLevelPassRate}%;"></div></div>
        <div class="rate-detail">${totalPassed} of ${totalChecks} applicable entities passed every requirement</div>
      </div>
      <div class="rate-block">
        <div class="rate-block-header">
          <span class="rate-value">${specLevelPassRate}%</span>
          <span class="rate-label">Specification pass rate</span>
        </div>
        <div class="progress"><div class="progress-fill" style="width: ${specLevelPassRate}%;"></div></div>
        <div class="rate-detail">${report.summary.passedSpecifications} of ${report.summary.totalSpecifications} specifications fully passed</div>
      </div>
    </div>
    <p class="rate-explainer">
      These three numbers can legitimately differ &mdash; each answers a different question. <strong>Check
      pass rate</strong> is how much of the model is compliant, check by check (one element measured against
      one requirement). <strong>Entity pass rate</strong> requires an entity to pass every requirement of its
      specification to count as passing at all. <strong>Specification pass rate</strong> goes one step further:
      a specification passes only if every applicable entity passes it &mdash; one failing element fails the
      whole specification, the way one missing handrail fails a safety inspection. For a compliance
      deliverable, the specification pass rate is the number that matters: &ldquo;we passed
      ${report.summary.passedSpecifications} of ${report.summary.totalSpecifications} specifications&rdquo; is
      the honest statement, not the higher check-level or entity-level percentage.
    </p>
    <p class="export-note">
      This HTML report is a <strong>summary</strong>, not a data source: long failing-element lists are
      truncated below (always with the hidden count stated), and individual long text fields are shortened
      to ${FIELD_CHAR_BUDGET} characters with an ellipsis &mdash; hover such a field to read it in full.
      For complete, untruncated results, use the JSON export.
    </p>
  </div>

  <!-- Filter toolbar -->
  <div class="card">
    <div class="toolbar">
      <input type="text" id="search" placeholder="Search by name, type, or GlobalId..." oninput="filterAll()">
      <button class="filter-btn active" data-filter="all" onclick="setFilter('all')">All</button>
      <button class="filter-btn" data-filter="fail" onclick="setFilter('fail')">Failed Only</button>
      <button class="filter-btn" data-filter="pass" onclick="setFilter('pass')">Passed Only</button>
      <span class="result-count" id="result-count"></span>
    </div>

    <h2>Specifications</h2>

    ${report.specificationResults.map((spec, i) => {
      const reqGroups = requirementGroupsBySpec[i];
      const specCheckPassed = reqGroups.reduce((s, g) => s + g.passed, 0);
      const specCheckTotal = reqGroups.reduce((s, g) => s + g.passed + g.failed, 0);
      const specCheckRate = specCheckTotal > 0 ? boundedPassRate(specCheckPassed, specCheckTotal) : 100;
      return `
    <div class="spec ${spec.status === 'fail' ? 'open' : ''}" id="spec-${i}">
      <div class="spec-header" onclick="toggleSpec(${i})">
        <span class="spec-indicator">&#9654;</span>
        <div class="spec-info">
          <h3>
            <span class="badge badge-spec ${spec.status === 'pass' ? 'badge-pass' : spec.status === 'fail' ? 'badge-fail' : ''}">${spec.status.toUpperCase()}</span>
            ${esc(spec.specification.name)}
          </h3>
          ${spec.specification.description ? `<div class="spec-desc">${esc(spec.specification.description)}</div>` : ''}
          <div class="spec-stats">
            <span>${spec.applicableCount} applicable</span>
            <span style="color: var(--pass);">${spec.passedCount} entities passed</span>
            <span style="color: var(--fail);">${spec.failedCount} entities failed</span>
            <span>${spec.passRate}% of entities passed</span>
            <span>${specCheckPassed}/${specCheckTotal} checks passed (${specCheckRate}%)</span>
          </div>
          <div class="progress" style="margin-top: 6px;">
            <div class="progress-fill" style="width: ${spec.passRate}%;"></div>
          </div>
        </div>
      </div>
      <div class="spec-body">
        <div class="req-groups">
          <h4>Requirements</h4>
          ${reqGroups.map(g => buildRequirementGroupHTML(g, esc)).join('')}
        </div>
        <details class="entity-table-details">
          <summary>Per-entity results (${spec.entityResults.length} ${spec.entityResults.length === 1 ? 'entity' : 'entities'})</summary>
          <table>
            <thead>
              <tr>
                <th class="col-status" onclick="sortTable(${i}, 0)">Status <span class="sort-icon">&#x25B4;&#x25BE;</span></th>
                <th class="col-type" onclick="sortTable(${i}, 1)">IFC Class <span class="sort-icon">&#x25B4;&#x25BE;</span></th>
                <th class="col-name" onclick="sortTable(${i}, 2)">Name <span class="sort-icon">&#x25B4;&#x25BE;</span></th>
                <th class="col-globalid" onclick="sortTable(${i}, 3)">GlobalId <span class="sort-icon">&#x25B4;&#x25BE;</span></th>
                <th class="col-expressid" onclick="sortTable(${i}, 4)">ID <span class="sort-icon">&#x25B4;&#x25BE;</span></th>
                <th class="col-reqs">Reqs</th>
                <th class="col-details">Details</th>
              </tr>
            </thead>
            <tbody id="tbody-${i}">
              ${buildEntityRows(spec, esc)}
            </tbody>
          </table>
          ${spec.entityResults.length > ENTITY_ROWS_CAP ? `<div class="truncation-note truncation-total">Showing ${ENTITY_ROWS_CAP} of ${spec.entityResults.length} entities (${spec.entityResults.length - ENTITY_ROWS_CAP} hidden, failing entities listed first). See the JSON export for complete results.</div>` : ''}
        </details>
      </div>
    </div>
    `;
    }).join('')}
  </div>

  <footer style="text-align: center; color: var(--muted); padding: 20px; font-size: 0.8rem;">
    Generated by <strong>IFClite</strong> IDS Validator &middot; ${esc(new Date().toISOString().split('T')[0])}
  </footer>

  <script>${IDS_REPORT_SCRIPT}</script>
</body>
</html>`;
}

/**
 * Trigger an HTML report download in the browser.
 */
export function downloadReportHTML(report: ValidationReport, locale: SupportedLocale): void {
  const html = buildReportHTML(report, locale);
  downloadFile(html, `ids-report-${new Date().toISOString().split('T')[0]}.html`, 'text/html');
  trackExportCompleted({ format: 'html', surface: 'ids_panel' });
  posthog.capture('ids_report_exported', { format: 'html', locale, total_specifications: report.summary.totalSpecifications });
}
