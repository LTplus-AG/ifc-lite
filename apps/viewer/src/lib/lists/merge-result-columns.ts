/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Merge the per-column `quantityType`/`dataType` that `executeList` resolves
 * (execution-time only, see `ColumnDefinition` in `@ifc-lite/lists`) across a
 * federation's per-model results (P0 fix, issue #1573 follow-up).
 *
 * `ListPanel` executes a list once per loaded model and flattens the rows,
 * but was passing the *authoring* `definition.columns` - which never carry
 * `quantityType`/`dataType` - to `setListResult`, silently discarding the
 * annotation each `executeList` call had just resolved. That left the list
 * export's unit-conversion filter (`ColumnDefinition.quantityType !==
 * undefined || dataType`) matching nothing, so #1580's conversion never ran
 * in the live app despite passing tests (the tests fed the annotation in by
 * hand instead of going through `executeList`).
 */

import type { ColumnDefinition, ListResult } from '@ifc-lite/lists';
import { measureUnit } from '@ifc-lite/parser';

function propertyDimensionKey(dataType: string): string | undefined {
  const unit = measureUnit(dataType);
  if (!unit || unit.kind === 'dimensionless') return undefined;
  return unit.kind === 'typed' ? unit.unitType : 'MONETARY';
}

function hasFiniteNumberInColumn(part: ListResult, colIndex: number): boolean {
  return part.rows.some((row) => {
    const value = row.values[colIndex];
    return typeof value === 'number' && Number.isFinite(value);
  });
}

/**
 * Merge per-column `quantityType`, `dataType`, and `mixedDimensions` across
 * federated model results. When all contributing parts agree on a physical
 * dimension, that annotation is carried forward; when parts disagree (e.g.
 * length in one model and area in another), or any part already flagged
 * `mixedDimensions`, the merged column is marked `mixedDimensions: true` with
 * `quantityType` and `dataType` cleared regardless of part order. Never mutates
 * `base` or any part.
 */
export function mergeResultColumns(parts: ListResult[], base: ColumnDefinition[]): ColumnDefinition[] {
  if (parts.length === 0) return base;

  let changed = false;
  const merged = base.map((col, i) => {
    let quantityType: number | undefined;
    let dataType: string | undefined;
    let dataDim: string | undefined;
    let sawNonMeasureNumber = false;
    let mixedDimensions = Boolean(col.mixedDimensions);

    if (!mixedDimensions) {
      for (const part of parts) {
        const partCol = part.columns[i];
        if (!partCol) continue;
        if (partCol.mixedDimensions) {
          mixedDimensions = true;
          break;
        }
        if (partCol.quantityType !== undefined) {
          if (quantityType === undefined) quantityType = partCol.quantityType;
          else if (quantityType !== partCol.quantityType) {
            mixedDimensions = true;
            break;
          }
        }
        if (partCol.dataType !== undefined) {
          const nextDim = propertyDimensionKey(partCol.dataType);
          if (nextDim) {
            if ((dataDim && dataDim !== nextDim) || sawNonMeasureNumber) {
              mixedDimensions = true;
              break;
            }
            if (!dataDim) {
              dataDim = nextDim;
              dataType = partCol.dataType;
            }
          } else {
            if (hasFiniteNumberInColumn(part, i)) {
              if (dataDim) {
                mixedDimensions = true;
                break;
              }
              sawNonMeasureNumber = true;
            }
            if (dataType === undefined) dataType = partCol.dataType;
          }
        } else if (col.source === 'property' && hasFiniteNumberInColumn(part, i)) {
          if (dataDim) {
            mixedDimensions = true;
            break;
          }
          sawNonMeasureNumber = true;
        }
      }
    }

    if (mixedDimensions) {
      if (col.mixedDimensions && col.quantityType === undefined && col.dataType === undefined) return col;
      changed = true;
      const next: ColumnDefinition = { ...col, mixedDimensions: true };
      delete next.quantityType;
      delete next.dataType;
      return next;
    }

    if (quantityType !== undefined || dataType !== undefined) {
      if (quantityType === col.quantityType && dataType === col.dataType && !col.mixedDimensions) return col;
      changed = true;
      return { ...col, quantityType, dataType };
    }

    return col;
  });

  return changed ? merged : base;
}
