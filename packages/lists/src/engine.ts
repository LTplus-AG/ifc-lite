/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * List execution engine - resolves source sets and extracts column values.
 * PERF: Uses ListDataProvider.getEntitiesByType() for O(typeRange) entity lookups,
 * and property/quantity accessors for O(1) lookups per entity.
 */

import { isWhollyNumeric } from '@ifc-lite/encoding';
import { expandMaterialLayers } from './material-layers.js';
import { resolveSourceSet } from './source-set.js';
import { summariseListRows } from './grouping.js';
import { columnSetReaders, extractColumnValues, type ColumnMeta } from './column-values.js';
import { createConditionsMatcher } from './conditions.js';
import type { ListDataProvider, ListDefinition, ListResult, ListRow, CellValue } from './types.js';

export { groupingColumnIds, summariseListRows, groupPathKey, toScheduleRows } from './grouping.js';
export { ZONE_MODE_VOLUME, ZONE_MODE_BREAKDOWN, isZoneVolumeMode } from './column-values.js';
export { matchesCondition } from './conditions.js';

/**
 * Execute a list definition against a data provider.
 * Returns a flat table result with matched entities and column values.
 */
export function executeList(
  definition: ListDefinition,
  provider: ListDataProvider,
  modelId = 'default',
  capturedExpressIds?: ReadonlySet<number>,
): ListResult {
  if ((definition.unreadableConditions?.length ?? 0) > 0) {
    throw new Error('This saved list has unreadable conditions and cannot run until they are removed.');
  }
  if (definition.groups.some((group) => group.rules.length > 0))
    throw new Error('executeList requires Rules groups to be evaluated before provider-only execution');
  const startTime = performance.now();

  const matchedIds = resolveSourceSet(definition, provider, modelId, createConditionsMatcher, capturedExpressIds);

  // Step 2: Extract column values for matched entities. `columnMeta` collects,
  // per quantity/property column, the QuantityType / measure dataType of the
  // first matching entry seen — a side artifact of the same lookup used to
  // resolve `values[i]`, so display-unit conversion downstream (issue #1573)
  // knows what unit-KIND a raw numeric cell is in without re-deriving it.
  let rows: ListRow[] = new Array(matchedIds.length);
  const columnMeta: ColumnMeta[] = definition.columns.map((c) => (c.mixedDimensions ? { mixedDimensions: true } : {}));
  const materialLayers = Boolean(definition.materialLayers);
  const setReaders = columnSetReaders(definition.columns, provider, materialLayers);

  for (let i = 0; i < matchedIds.length; i++) {
    const entityId = matchedIds[i];
    const values = extractColumnValues(definition.columns, entityId, provider, columnMeta, setReaders, materialLayers);
    rows[i] = { entityId, modelId, values };
  }

  let incompleteMaterials = false;
  if (definition.materialLayers) ({ rows, incompleteMaterials } = expandMaterialLayers(rows, provider, definition.columns, definition.materialLayers));
  if (definition.sortBy) {
    const colIndex = definition.columns.findIndex(c => c.id === definition.sortBy!.columnId);
    if (colIndex >= 0) {
      const dir = definition.sortBy.direction === 'asc' ? 1 : -1;
      rows.sort((a, b) => compareCellValues(a.values[colIndex], b.values[colIndex]) * dir);
    }
  }

  // Merge the derived unit metadata onto the columns returned to the caller
  // BEFORE summarising so mixed-dimension columns are excluded from totals.
  // `definition.columns` (the persisted authoring schema) is left untouched —
  // only the RESULT's columns carry the execution-time annotation.
  const columns = columnMeta.some((m) => m.quantityType !== undefined || m.dataType !== undefined || m.mixedDimensions)
    ? definition.columns.map((c, i) => {
        const { quantityType, dataType, mixedDimensions } = columnMeta[i];
        if (mixedDimensions) {
          const next = { ...c, mixedDimensions: true };
          delete next.quantityType;
          delete next.dataType;
          return next;
        }
        if (quantityType === undefined && dataType === undefined) return c;
        return {
          ...c,
          ...(quantityType !== undefined ? { quantityType } : {}),
          ...(dataType !== undefined ? { dataType } : {}),
        };
      })
    : definition.columns;

  const { groups, summary } = summariseListRows(
    columns === definition.columns ? definition : { ...definition, columns },
    rows,
  );

  return {
    columns,
    rows,
    totalCount: rows.length,
    ...(incompleteMaterials && { incompleteMaterials }),
    executionTime: performance.now() - startTime,
    groups,
    summary,
  };
}

// ============================================================================
// Sorting
// ============================================================================

function compareCellValues(a: CellValue, b: CellValue): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;

  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }

  return String(a).localeCompare(String(b));
}

// ============================================================================
// CSV Export from List Result
// ============================================================================

export function listResultToCSV(result: ListResult, delimiter = ','): string {
  const csvEscape = (val: CellValue): string => {
    if (val === null || val === undefined) return '';
    let str = String(val);
    // CSV/formula-injection guard (CWE-1236): prefix a leading spreadsheet
    // formula trigger so Excel/Sheets treat the cell as text, not a formula.
    // A genuine numeric cell is exempt — the old guard also matched a leading
    // `-`/`+`, so `-0.35` exported as `'-0.35` and broke Excel SUM(). A cell that
    // is a plain (optionally signed, decimal/exponent) number carries no formula
    // payload, so it is left untouched; anything else with a trigger prefix
    // (including `-cmd` or `-1+cmd`) is still quoted.
    //
    // The trigger is looked for PAST any leading invisible characters, and the
    // invisibles are kept rather than stripped. A BOM, zero-width space,
    // left-to-right mark, no-break space or U+2028/U+2029 in front of `=` does
    // not stop Excel/Sheets reading the cell as a formula, but it does stop an
    // anchored `/^[=+\-@\t\r]/` matching, so `\uFEFF=HYPERLINK(...)` used to
    // sail through this copy of the guard unguarded (#1944 was fixed in
    // `packages/sdk/src/namespaces/export.ts` but not here). IFC text
    // properties are attacker-controllable and can carry any of them.
    //
    // `\p{Cf}` and `\p{Z}`, not `\s`: `\s` would swallow a leading TAB, and TAB
    // is itself a trigger, so "\t=cmd" would stop being guarded. `\p{Z}` rather
    // than `\p{Zs}` because the separator category also covers `Zl`/`Zp`, so
    // U+2028/U+2029 would otherwise remain viable hiding prefixes.
    if (/^[\p{Cf}\p{Z}]*[=+\-@\t\r]/u.test(str) && !isWhollyNumeric(str)) {
      str = `'${str}`;
    }
    if (str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = result.columns.map(c => csvEscape(c.label ?? `${c.psetName ? c.psetName + '.' : ''}${c.propertyName}`));
  const lines = [headers.join(delimiter)];

  for (const row of result.rows) {
    lines.push(row.values.map(csvEscape).join(delimiter));
  }

  // CRLF, not LF: RFC 4180 s2.1 -- "each record is located on a separate line,
  // delimited by a line break (CRLF)" -- and the ABNF admits no other record
  // separator (`file = [header CRLF] record *(CRLF record) [CRLF]`). The
  // viewer's own Lists CSV writer (`apps/viewer/src/lib/lists/export/csv.ts`)
  // already emits CRLF; this copy emitted LF, so the two disagreed on the same
  // export. No trailing terminator is written, which s2.2 explicitly permits.
  return lines.join('\r\n');
}
