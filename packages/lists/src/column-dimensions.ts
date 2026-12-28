/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CellValue } from './types.js';

/** Per-column derived unit metadata, keyed by column index (see `executeList`). */
export interface ColumnMeta {
  quantityType?: number;
  dataType?: string;
  mixedDimensions?: boolean;
  nonMeasureNumber?: boolean;
}

const DIMENSIONLESS_MEASURES = new Set([
  'RATIOMEASURE', 'NORMALISEDRATIOMEASURE', 'POSITIVERATIOMEASURE',
  'COUNTMEASURE', 'NUMERICMEASURE', 'DESCRIPTIVEMEASURE',
  'CONTEXTDEPENDENTMEASURE', 'PHMEASURE', 'CURVEMEASURE',
  'COMPOUNDPLANEANGLEMEASURE', 'DERIVEDMEASURE', 'MEASURE',
]);

const MEASURE_DIMENSION_ALIASES: Record<string, string> = {
  POSITIVELENGTHMEASURE: 'LENGTHMEASURE',
  NONNEGATIVELENGTHMEASURE: 'LENGTHMEASURE',
  POSITIVEPLANEANGLEMEASURE: 'PLANEANGLEMEASURE',
};

function canonicalMeasureDimension(dataType: string | undefined): string | undefined {
  if (!dataType) return undefined;
  const upper = dataType.trim().toUpperCase();
  const bare = upper.startsWith('IFC') ? upper.slice(3) : upper;
  if (!bare.endsWith('MEASURE') || DIMENSIONLESS_MEASURES.has(bare)) return undefined;
  return MEASURE_DIMENSION_ALIASES[bare] ?? bare;
}

export function recordQuantityType(meta: ColumnMeta, quantityType: number): void {
  if (meta.mixedDimensions) return;
  if (meta.quantityType === undefined) meta.quantityType = quantityType;
  else if (meta.quantityType !== quantityType) {
    meta.quantityType = undefined;
    meta.mixedDimensions = true;
  }
}

export function recordPropertyDimension(meta: ColumnMeta, dataType: string | undefined, value: CellValue): void {
  if (meta.mixedDimensions) return;
  const nextDim = canonicalMeasureDimension(dataType);
  const prevDim = canonicalMeasureDimension(meta.dataType);
  if (nextDim) {
    if ((prevDim && prevDim !== nextDim) || meta.nonMeasureNumber) {
      meta.dataType = undefined;
      meta.mixedDimensions = true;
      return;
    }
    if (!prevDim) meta.dataType = dataType;
    return;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (prevDim) {
      meta.dataType = undefined;
      meta.mixedDimensions = true;
      return;
    }
    meta.nonMeasureNumber = true;
  }
  if (dataType && meta.dataType === undefined) meta.dataType = dataType;
}
