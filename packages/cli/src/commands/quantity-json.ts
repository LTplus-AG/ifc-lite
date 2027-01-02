/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * JSON-serialization helpers that turn hidden missing-measurement placeholders
 * (`Symbol.for('ifc-lite.quantity.missingMeasurement')`) into `null` without
 * altering public TypeScript interfaces or explicit `0.` measurements.
 */

import type { CliQuantityItem } from './cli-bim-types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

interface QuantitySetShape {
  readonly quantities: readonly CliQuantityItem[];
}

function isQuantitySetShape(value: unknown): value is QuantitySetShape {
  return typeof value === 'object' && value !== null && 'quantities' in value && Array.isArray(value.quantities);
}

/** Map tagged missing-measurement quantities to `value: null` for CLI JSON output. */
export function sanitizeQuantitySetsForJson(qsets: readonly QuantitySetShape[]): unknown[] {
  return qsets.map((qset) => ({
    ...qset,
    quantities: qset.quantities.map((q) =>
      typeof q === 'object' && q !== null && Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true
        ? { ...q, value: null }
        : q,
    ),
  }));
}

/** Sanitize optional type-level quantity sets inside `typeProperties` JSON output. */
export function sanitizeTypePropertiesForJson(typeProps: unknown): unknown {
  if (typeof typeProps !== 'object' || typeProps === null || !('quantities' in typeProps)) return typeProps;
  const rawQuantities: unknown = typeProps.quantities;
  if (!Array.isArray(rawQuantities)) return typeProps;
  return {
    ...typeProps,
    quantities: rawQuantities.map((qset) =>
      isQuantitySetShape(qset) ? sanitizeQuantitySetsForJson([qset])[0] : qset,
    ),
  };
}
