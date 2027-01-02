/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serialization helpers for MCP entity inspection tools and resources so
 * omitted STEP (`$`) quantity measurements serialize as `null` instead of `0`,
 * while explicit `0.` measurements remain `0`.
 */

import type { QuantitySetData, TypePropertiesData } from '@ifc-lite/sdk';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** Map tagged missing-measurement quantities to `value: null` for JSON responses. */
export function sanitizeQuantitySetsForJson(qsets: readonly QuantitySetData[]): unknown[] {
  return qsets.map((qset) => ({
    ...qset,
    quantities: qset.quantities.map((q) =>
      Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true ? { ...q, value: null } : q,
    ),
  }));
}

/** Sanitize optional type-level quantity sets inside `typeProperties` payloads. */
export function sanitizeTypePropertiesForJson(typeProps: TypePropertiesData | null): unknown {
  if (!typeProps?.quantities) return typeProps;
  return {
    ...typeProps,
    quantities: sanitizeQuantitySetsForJson(typeProps.quantities),
  };
}
