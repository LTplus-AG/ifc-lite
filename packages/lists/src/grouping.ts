/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type {
  ListDefinition,
  ListRow,
  ListGroup,
  ListGrouping,
  ListSummary,
  ListScheduleRow,
} from './types.js';

// ============================================================================
// Grouping & Aggregation
// ============================================================================

/**
 * Effective ordered group-by column ids for a grouping config — `columnIds`
 * (multi-criteria, issue #1790) when present, else the legacy single
 * `columnId`. `[]` when the config only carries sum columns (or is absent).
 */
export function groupingColumnIds(grouping: ListGrouping | undefined): string[] {
  if (!grouping) return [];
  const ids = grouping.columnIds && grouping.columnIds.length > 0
    ? grouping.columnIds
    : (grouping.columnId ? [grouping.columnId] : []);
  return [...new Set(ids.filter(id => id !== ''))];
}

/**
 * Build the grouped breakdown + whole-result summary for a definition over a
 * row set. Returns `{}` when no grouping is configured, so the result shape is
 * unchanged for plain flat lists. Exported so federated callers can re-derive
 * groups/summary after merging rows from several models.
 *
 * Multi-criteria grouping (issue #1790): with several group columns the
 * returned `groups` is a FLAT pre-order list — each parent group followed by
 * its subgroups, `level`/`path` carrying the nesting. Every group carries its
 * own `count` (the Count aggregate) and per-column sums.
 */
export function summariseListRows(
  definition: ListDefinition,
  rows: ListRow[],
): { groups?: ListGroup[]; summary?: ListSummary } {
  const grouping = definition.grouping;
  if (!grouping) return {};

  const columns = definition.columns;
  const colIndexById = new Map<string, number>();
  for (let i = 0; i < columns.length; i++) {
    if (!colIndexById.has(columns[i].id)) colIndexById.set(columns[i].id, i);
  }
  // Drop group ids that no longer resolve to a column (e.g. the column was
  // removed after the grouping was persisted) so the hierarchy matches the
  // viewer/export exactly instead of inserting synthetic "(none)" levels.
  const levelIndices: number[] = [];
  for (const id of groupingColumnIds(grouping)) {
    const idx = colIndexById.get(id);
    if (idx !== undefined) levelIndices.push(idx);
  }
  // No resolvable group column (sums only, or every group column gone) keeps
  // the legacy single-bucket behaviour: every row lands in one "(none)" group.
  if (levelIndices.length === 0) levelIndices.push(-1);

  const sumIndices: Array<{ id: string; idx: number }> = [];
  for (const id of new Set(grouping.sumColumnIds)) {
    const idx = colIndexById.get(id);
    if (idx !== undefined && !columns[idx].mixedDimensions) sumIndices.push({ id, idx });
  }

  const zeroSums = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (let i = 0; i < sumIndices.length; i++) out[sumIndices[i].id] = 0;
    return out;
  };

  // Whole-result summary (accumulated once, independent of nesting depth).
  const summary: ListSummary = { count: rows.length, sums: zeroSums() };
  if (sumIndices.length > 0) {
    for (let r = 0; r < rows.length; r++) {
      const values = rows[r].values;
      for (let i = 0; i < sumIndices.length; i++) {
        const s = sumIndices[i];
        const v = values[s.idx];
        if (typeof v === 'number' && Number.isFinite(v)) summary.sums[s.id] += v;
      }
    }
  }

  // Recursive per-level bucketing, preserving first-seen order within a level,
  // then ordered largest-group-first (stable default) before flattening.
  const groups: ListGroup[] = [];
  const walk = (subRows: ListRow[], level: number, parentPath: string[]) => {
    const colIdx = levelIndices[level];
    const hasSubLevels = level + 1 < levelIndices.length;
    const byKey = new Map<string, { group: ListGroup; rows?: ListRow[] }>();
    for (let r = 0; r < subRows.length; r++) {
      const row = subRows[r];
      const raw = colIdx >= 0 ? row.values[colIdx] : null;
      const label = raw === null || raw === undefined || raw === '' ? '(none)' : String(raw);

      let bucket = byKey.get(label);
      if (!bucket) {
        const path = [...parentPath, label];
        bucket = {
          group: { key: groupPathKey(path), label, count: 0, sums: zeroSums(), level, path },
          ...(hasSubLevels ? { rows: [] } : {}),
        };
        byKey.set(label, bucket);
      }
      bucket.group.count++;
      if (bucket.rows) bucket.rows.push(row);

      if (sumIndices.length > 0) {
        const values = row.values;
        for (let i = 0; i < sumIndices.length; i++) {
          const s = sumIndices[i];
          const v = values[s.idx];
          if (typeof v === 'number' && Number.isFinite(v)) bucket.group.sums[s.id] += v;
        }
      }
    }

    const ordered = Array.from(byKey.values())
      .sort((a, b) => b.group.count - a.group.count || a.group.label.localeCompare(b.group.label));
    for (let i = 0; i < ordered.length; i++) {
      const bucket = ordered[i];
      groups.push(bucket.group);
      if (bucket.rows) {
        walk(bucket.rows, level + 1, bucket.group.path!);
      }
    }
  };
  walk(rows, 0, []);

  return { groups, summary };
}

/**
 * Collision-free unique key for a group path: the JSON encoding of the label
 * array. A plain label join would be ambiguous whenever a model-derived label
 * contains the join separator, silently merging distinct groups' expansion /
 * render identity downstream.
 */
export function groupPathKey(path: string[]): string {
  return JSON.stringify(path);
}

/**
 * Project a flat pre-order `ListGroup[]` (as returned by `summariseListRows`)
 * down to a `schedule` / pivot presentation (issue #1790 round 2): ONE row
 * per group-value tuple — the LEAF groups only, in the same order they
 * appear in `groups`. Because `groups` is a pre-order flattening of the
 * group tree, every parent's leaf descendants stay contiguous, so the result
 * is already in the right order for a Bonsai-style schedule table (rows for
 * one outer group value sit together) without re-sorting here.
 *
 * `levelCount` is the number of active grouping columns — typically
 * `groupingColumnIds(grouping).filter(id => columns still has id).length`.
 * With 0 levels (nothing to pivot on) or no `groups` at all, this returns
 * `[]` rather than inventing a single all-rows row.
 */
export function toScheduleRows(groups: ListGroup[] | undefined, levelCount: number): ListScheduleRow[] {
  if (!groups || levelCount <= 0) return [];
  const leafLevel = levelCount - 1;
  return groups
    // `level` is optional on ListGroup. Defaulting a missing one to 0 would
    // put EVERY group at level 0, so a hand-built multi-level set (the public
    // API allows one — `summariseListRows` always fills `level` in) would
    // match no leaf at all and pivot to nothing. Fall back to the depth its
    // own `path` implies before assuming the outermost level.
    .filter((g) => (g.level ?? (g.path ? g.path.length - 1 : 0)) === leafLevel)
    .map((g) => ({ key: g.key, path: g.path ?? [g.label], count: g.count, sums: g.sums }));
}
