/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CSV / JSON rendering for `ifc-lite schedule`.
 *
 * A schedule is a list of header names plus one raw value per (row, column).
 * CSV routes every cell through `escapeCsvCell` (RFC 4180 quoting + the
 * spreadsheet-formula-injection guard) shared with the `export` command; a
 * missing value renders as an empty CSV cell and as JSON `null`.
 */

import { escapeCsvCell } from '@ifc-lite/export';
import { columnValueToCsv } from './export.js';
import type { ScheduleColumn } from './schedule-columns.js';
import type { SubtotalPlan, SubtotalRowData, SubtotalValue } from './schedule-aggregate.js';

/** One resolved row: the raw value for each column, in column order. */
export type ScheduleRow = unknown[];

/**
 * Render the schedule as RFC-4180 CSV. Headers and cells both go through the
 * shared escaper so a header or value containing a comma, quote, newline, or a
 * leading formula trigger is correctly quoted/neutralised.
 */
export function renderScheduleCsv(columns: ScheduleColumn[], rows: ScheduleRow[]): string {
  const sep = ',';
  const headerLine = columns.map(c => escapeCsvCell(c.header, { delimiter: sep })).join(sep);
  const dataLines = rows.map(row =>
    row.map(value => escapeCsvCell(columnValueToCsv(value), { delimiter: sep })).join(sep),
  );
  return [headerLine, ...dataLines].join('\n');
}

/**
 * Render the schedule as a JSON array of row objects keyed by header. Raw
 * values keep their type; a missing value is `null`.
 */
export function renderScheduleJson(columns: ScheduleColumn[], rows: ScheduleRow[]): Record<string, unknown>[] {
  return rows.map(row => scheduleRowToJson(columns, row));
}

/** One data row as a header-keyed object; a missing value is `null`. */
function scheduleRowToJson(columns: ScheduleColumn[], row: ScheduleRow): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  columns.forEach((col, i) => {
    const value = row[i];
    obj[col.header] = value == null ? null : value;
  });
  return obj;
}

/**
 * The subtotal/total label for a group: `Subtotal (H1=v1, H2=v2)` or `Total`,
 * suffixed with `: <n>` when a `count` aggregation is present (the row count of
 * the group / whole schedule).
 */
function subtotalLabel(data: SubtotalRowData): string {
  const base = data.kind === 'total'
    ? 'Total'
    : `Subtotal (${data.groupValues.map(g => `${g.header}=${g.value == null ? '' : String(g.value)}`).join(', ')})`;
  const count = data.values.find(v => v.spec === 'count');
  return count ? `${base}: ${count.value}` : base;
}

/** One index per rendered schedule. Keep the first match, like findIndex. */
export function subtotalColumnIndex(columns: ScheduleColumn[]): ReadonlyMap<string, number> {
  const indices = new Map<string, number>();
  columns.forEach(({ header }, index) => {
    if (!indices.has(header)) indices.set(header, index);
  });
  return indices;
}

/**
 * Pick the column that carries the subtotal/total label. A forced choice
 * (the first group column, or column 0 for the grand total) can collide with
 * a `--subtotals` aggregation targeting that same column — `sum:Area` when
 * `Area` is the first declared column, or the first group-by header — and a
 * fixed-width row array has no spare slot to hold both a text label and a
 * numeric value in the same cell. Prefer, in order: the first group column
 * that is not itself an aggregation target (keeps the label meaningfully
 * tied to a group value), then the first column overall that is not a
 * target, and only when every column is a target — no free slot exists at
 * all — fall back to the historical group/0 choice (that one column's
 * aggregation is what the label displaces; every other aggregation still
 * lands in its own column).
 */
function chooseLabelCol(
  columns: ScheduleColumn[],
  data: SubtotalRowData,
  targets: ReadonlyMap<number, SubtotalValue[]>,
): number {
  for (const g of data.groupValues) {
    if (!targets.has(g.index)) return g.index;
  }
  for (let i = 0; i < columns.length; i++) {
    if (!targets.has(i)) return i;
  }
  return data.groupValues.length > 0 ? data.groupValues[0].index : 0;
}

/**
 * A subtotal/total row as a full-width cell array. The label sits in a
 * column none of this row's aggregations target (see `chooseLabelCol`); each
 * numeric aggregation fills its own target column; every other column is
 * blank.
 *
 * `--subtotals` allows more than one aggregation on the same `--columns`
 * header (`sum:Area,avg:Area` is a reasonable request, and the JSON renderer
 * already keys those by `spec` without collision — see `subtotalToJson`).
 * The tabular formats have only one cell per column, so when two or more
 * aggregations target the same column their values are joined into one cell
 * as `"sum: 30, avg: 15"` instead of the second one silently overwriting the
 * first. A single aggregation on a column keeps rendering as its bare value
 * (a number, same as before) so the common case is unaffected.
 *
 * When every declared column is an aggregation target there is no free slot
 * for the label at all (`--columns Area --subtotals sum:Area`), so the label
 * takes a targeted column. Those displaced aggregations are appended to the
 * label cell as `Total (sum: 30, avg: 15)` rather than dropped, which is what
 * used to happen: the tabular formats printed a bare `Total` while JSON still
 * reported the values.
 *
 * Exported so the Markdown/HTML renderers (`schedule-render-md.ts`,
 * `schedule-render-html.ts`) lay out subtotal/total rows identically to CSV —
 * same label, same column placement — instead of re-deriving the shape.
 */
export function subtotalCells(
  columns: ScheduleColumn[],
  data: SubtotalRowData,
  indices = subtotalColumnIndex(columns),
): unknown[] {
  const cells: unknown[] = columns.map(() => '');

  // Group every non-count aggregation by its target column index so a
  // collision can be detected before any cell is written. Aggregations
  // targeting the label's own column are kept too (under `labelCol`), to be
  // folded into the label text rather than dropped.
  const byIdx = new Map<number, SubtotalValue[]>();
  for (const v of data.values) {
    if (v.spec === 'count') continue;
    const header = v.spec.slice(v.spec.indexOf(':') + 1);
    const idx = indices.get(header);
    if (idx === undefined) continue; // header is not a declared column: nowhere to put it
    const bucket = byIdx.get(idx);
    if (bucket) bucket.push(v);
    else byIdx.set(idx, [v]);
  }

  const labelCol = chooseLabelCol(columns, data, byIdx);
  const label = subtotalLabel(data);
  const displaced = byIdx.get(labelCol);
  cells[labelCol] = displaced ? `${label} (${joinAggValues(displaced)})` : label;

  for (const [idx, values] of byIdx) {
    if (idx === labelCol) continue; // already folded into the label cell
    if (values.length === 1) {
      cells[idx] = values[0].value == null ? '' : values[0].value;
      continue;
    }
    // Two-plus aggregations on one column: join as "mode: value" pairs so
    // every value survives instead of the last one winning.
    cells[idx] = joinAggValues(values);
  }
  return cells;
}

/** `sum:Area`/`avg:Area` values as the shared `"sum: 30, avg: 15"` cell text. */
function joinAggValues(values: SubtotalValue[]): string {
  return values
    .map(v => `${v.spec.slice(0, v.spec.indexOf(':'))}: ${v.value == null ? '' : v.value}`)
    .join(', ');
}

/**
 * Render a schedule with `--subtotals`. Grouped output emits each contiguous
 * group's rows followed by its subtotal row; the grand total closes the table.
 * Without `--group-by` only the flat rows and the grand total are emitted.
 */
export function renderScheduleCsvWithSubtotals(columns: ScheduleColumn[], plan: SubtotalPlan): string {
  const indices = subtotalColumnIndex(columns);
  const sep = ',';
  const escapeRow = (row: unknown[]): string =>
    row.map(value => escapeCsvCell(columnValueToCsv(value), { delimiter: sep })).join(sep);

  const lines = [columns.map(c => escapeCsvCell(c.header, { delimiter: sep })).join(sep)];
  if (plan.groups.length > 0) {
    for (const group of plan.groups) {
      for (const row of group.rows) lines.push(escapeRow(row));
      lines.push(escapeRow(subtotalCells(columns, group.subtotal, indices)));
    }
  } else {
    for (const row of plan.rows) lines.push(escapeRow(row));
  }
  lines.push(escapeRow(subtotalCells(columns, plan.total, indices)));
  return lines.join('\n');
}

/** The JSON form of a subtotal/total row: `__row` marker + group + aggregated fields. */
function subtotalToJson(data: SubtotalRowData): Record<string, unknown> {
  const obj: Record<string, unknown> = { __row: data.kind };
  for (const g of data.groupValues) obj[g.header] = g.value == null ? null : g.value;
  for (const v of data.values) obj[v.spec] = v.value;
  return obj;
}

/** Render a schedule with `--subtotals` as flat JSON rows plus `__row`-marked subtotal/total objects. */
export function renderScheduleJsonWithSubtotals(columns: ScheduleColumn[], plan: SubtotalPlan): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (plan.groups.length > 0) {
    for (const group of plan.groups) {
      for (const row of group.rows) out.push(scheduleRowToJson(columns, row));
      out.push(subtotalToJson(group.subtotal));
    }
  } else {
    for (const row of plan.rows) out.push(scheduleRowToJson(columns, row));
  }
  out.push(subtotalToJson(plan.total));
  return out;
}
