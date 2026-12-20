/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { JSONSchemaType } from 'ajv';

interface GeorefFieldEdit {
  field: string;
  value: string | number;
  oldValue: string | number | null;
}

export interface GeorefEditInput {
  entity: 'mapConversion' | 'projectedCRS';
  fields: GeorefFieldEdit[];
}

export const georefEditSchema: JSONSchemaType<GeorefEditInput> = {
  type: 'object',
  properties: {
    entity: { type: 'string', enum: ['mapConversion', 'projectedCRS'] },
    fields: {
      type: 'array', minItems: 1, maxItems: 20,
      items: {
        type: 'object',
        properties: {
          field: { type: 'string', minLength: 1, maxLength: 80 },
          value: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'number' }] },
          oldValue: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'number' }, { type: 'null', nullable: true }] },
        },
        required: ['field', 'value', 'oldValue'],
        additionalProperties: false,
      },
    },
  },
  required: ['entity', 'fields'],
  additionalProperties: false,
};

const mapConversionFields = [
  'eastings', 'northings', 'orthogonalHeight', 'xAxisAbscissa', 'xAxisOrdinate', 'scale', 'factorX', 'factorY', 'factorZ',
] as const satisfies readonly (keyof MapConversion)[];
const projectedCrsFields = [
  'name', 'description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone', 'mapUnit',
] as const satisfies readonly (keyof ProjectedCRS)[];
type FieldRefusal = { kind: 'invalid' | 'stale'; message: string };

const positiveFields = new Set<string>(['scale', 'factorX', 'factorY', 'factorZ']);

function checkFields<T>(
  current: T | undefined,
  fields: readonly GeorefFieldEdit[],
  allowed: readonly (keyof T & string)[],
  type: 'number' | 'string',
): FieldRefusal | null {
  const expectations: { key: keyof T & string; oldValue: GeorefFieldEdit['oldValue'] }[] = [];
  for (const edit of fields) {
    const key = allowed.find(field => field === edit.field);
    if (key === undefined) return { kind: 'invalid', message: 'Unsupported native georeference field.' };
    if (typeof edit.value !== type || (edit.oldValue !== null && typeof edit.oldValue !== type)) {
      return { kind: 'invalid', message: 'Wrong georeference field value type.' };
    }
    if (typeof edit.value === 'number' && (!Number.isFinite(edit.value) || (positiveFields.has(key) && edit.value <= 0))) {
      return { kind: 'invalid', message: 'Invalid georeference numeric value.' };
    }
    expectations.push({ key, oldValue: edit.oldValue });
  }
  // Validate the whole batch before checking freshness.
  for (const { key, oldValue } of expectations) {
    if ((current?.[key] ?? null) !== oldValue) return { kind: 'stale', message: 'The georeference value changed.' };
  }
  return null;
}

export function checkGeorefEditFields(
  input: GeorefEditInput,
  effective: { mapConversion?: MapConversion; projectedCRS?: ProjectedCRS } | null,
): FieldRefusal | null {
  if (input.entity === 'mapConversion') {
    return checkFields(effective?.mapConversion, input.fields, mapConversionFields, 'number');
  }
  return checkFields(effective?.projectedCRS, input.fields, projectedCrsFields, 'string');
}
