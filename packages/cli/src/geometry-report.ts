/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable renderer for the `GeometryDiagnostics` contract, shared by
 * `diagnose-geometry` and `export --diagnostics` so both surfaces print the
 * identical report.
 */
import type { GeometryDiagnostics } from '@ifc-lite/geometry';
import { formatCount } from './output.js';

/** One-liner used when the geometry pass recorded nothing diagnostic-worthy. */
export const NO_DIAGNOSTICS_LINE =
  'No CSG / opening diagnostics recorded (no openings cut, no failures).';

/** The engine's name for a solid that is drawn, but only up to the end of its line (#16102). */
const DRAWN_TO_LINE_END = 'length in mm of a sectioned solid on its line';

/**
 * Append one right-aligned `count  reason` row per entry. Shared by the
 * failures-by-reason and dropped-items sections so the column width is defined
 * once and the two tables cannot drift apart.
 */
function pushCountRows(lines: string[], rows: ReadonlyArray<{ reason: string; count: number }>): void {
  for (const r of rows) lines.push(`  ${r.count.toString().padStart(6)}  ${r.reason}`);
}

export function formatGeometryReport(d: GeometryDiagnostics): string {
  const lines: string[] = [];
  lines.push('Geometry diagnostics');
  lines.push('====================');
  lines.push(
    `CSG failures:        ${d.totalCsgFailures} across ${d.productsWithFailures} product(s)`,
  );
  lines.push(`Hosts with openings: ${d.hostsWithOpenings}`);
  lines.push(
    `Openings classified: ${d.classification.total} ` +
      `(rectangular ${d.classification.rectangular}, diagonal ${d.classification.diagonal}, ` +
      `non-rectangular ${d.classification.nonRectangular})`,
  );
  lines.push(`Silent rect no-ops:  ${d.silentNoOps}`);

  if (d.failuresByReason.length > 0) {
    lines.push('');
    lines.push('Failures by reason:');
    pushCountRows(lines, d.failuresByReason);
  }

  const rf = d.rectFast;
  lines.push('');
  lines.push(
    `rect_fast: fired ${rf.fired}, openings cut ${rf.openingsCut} ` +
      `(defer: host-not-box ${rf.deferHostNotBox}, not-through ${rf.deferNotThrough}, ` +
      `off-face ${rf.deferOffFace}, near-edge ${rf.deferNearEdge}, no-openings ${rf.deferNoOpenings}, ` +
      `too-many ${rf.deferTooManyOpenings ?? 0})`,
  );

  for (const refusal of (d.budgetRefusals ?? []).slice(0, 16)) {
    const heading = refusal.budget === DRAWN_TO_LINE_END ? 'Drawn to the end of its line' : 'Work budget refusal';
    lines.push(`${heading}: ${refusal.budget} limit=${refusal.limit} reached=${refusal.reached} ` +
      `product=#${refusal.productId ?? 'unknown'} ${refusal.productType ?? 'unknown'} GlobalId=${refusal.GlobalId ?? 'unavailable'} source=#${refusal.sourceId}`);
  }
  const moreRefusals = (d.totalBudgetRefusals ?? d.budgetRefusals?.length ?? 0)
    - Math.min(16, d.budgetRefusals?.length ?? 0);
  if (moreRefusals > 0) {
    lines.push(`And ${moreRefusals} more not listed (work budget refusals or solids drawn to the end of their line)`);
  }
  if ((d.totalUnsupportedItems ?? 0) > 0) {
    lines.push('');
    lines.push(`Dropped representation items: ${d.totalUnsupportedItems} (no processor, or the processor failed)`);
    pushCountRows(lines, d.unsupportedItemsByType ?? []);
  }

  if (d.worstHosts.length > 0) {
    lines.push('');
    lines.push('Worst-failing hosts:');
    for (const h of d.worstHosts) {
      const label = h.firstFailureLabel ? ` [${h.firstFailureLabel}]` : '';
      lines.push(
        `  #${h.productId} ${h.ifcType}: ${h.csgFailures} failure(s), ${h.openings} opening(s)${label}`,
      );
      const detail = formatHostDetail(h);
      if (detail) lines.push(`      ${detail}`);
    }
  }

  return lines.join('\n');
}

/**
 * Render a worst-failing host's optional per-product detail (bbox + triangle
 * count). Both fields are opt-in — only captured when a void cut ran for that
 * host (see `HostBbox`/`triangle_count` in the Rust `WorstHost` contract) — so
 * this returns `undefined` rather than printing "undefined" when neither was
 * recorded.
 */
function formatHostDetail(h: GeometryDiagnostics['worstHosts'][number]): string | undefined {
  const parts: string[] = [];
  if (h.bbox) {
    const fmt = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : String(v));
    parts.push(`bbox=[${h.bbox.min.map(fmt).join(', ')}] – [${h.bbox.max.map(fmt).join(', ')}]`);
  }
  if (h.triangleCount !== undefined) {
    parts.push(`triangles=${formatCount(h.triangleCount)}`);
  }
  return parts.length > 0 ? parts.join('  ') : undefined;
}
