/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ComposedNode, IfcxSchema } from './types.js';

/** The attribute that carries the placement of the model on a map. */
export const IFCX_GEOREFERENCE = 'ifclite::georeference::v1';

/** Canonical EXPRESS names on the wire; consumers map to their own georef types. */
export interface IfcxGeoreference {
  IfcProjectedCRS: { Name: string; MapUnit: 'METRE' };
  IfcMapConversion: { Eastings: number; Northings: number; OrthogonalHeight: number;
    XAxisAbscissa: number; XAxisOrdinate: number; Scale: number };
}

const COORDINATES = ['Eastings', 'Northings', 'OrthogonalHeight', 'XAxisAbscissa', 'XAxisOrdinate', 'Scale'] as const;
const REAL: IfcxSchema['value'] = { dataType: 'Real' };

/** Inline declaration for a file that carries {@link IFCX_GEOREFERENCE}. */
export const IFCX_GEOREFERENCE_SCHEMAS: Record<string, IfcxSchema> = {
  [IFCX_GEOREFERENCE]: { value: { dataType: 'Object', objectRestrictions: { values: {
    IfcProjectedCRS: { dataType: 'Object', objectRestrictions: { values: {
      Name: { dataType: 'String' }, MapUnit: { dataType: 'Enum', enumRestrictions: { options: ['METRE'] } },
    } } },
    IfcMapConversion: { dataType: 'Object', objectRestrictions: { values: {
      Eastings: REAL, Northings: REAL, OrthogonalHeight: REAL, XAxisAbscissa: REAL, XAxisOrdinate: REAL, Scale: REAL,
    } } },
  } } } },
};

/**
 * The one rule for a value of {@link IFCX_GEOREFERENCE}: the reader refuses a file that breaks it, and a writer asks it
 * before it writes. `invalid` names the first attribute that is wrong.
 */
export function checkIfcxGeoreference(value: unknown): { georeference: IfcxGeoreference } | { invalid: string } {
  const raw = object(value); const crs = object(raw?.IfcProjectedCRS); const map = object(raw?.IfcMapConversion);
  if (!crs) return { invalid: 'IfcProjectedCRS' };
  if (!map) return { invalid: 'IfcMapConversion' };
  if (typeof crs.Name !== 'string' || !/^EPSG:\d+$/.test(crs.Name)) return { invalid: 'Name' };
  if (crs.MapUnit !== 'METRE') return { invalid: 'MapUnit' };
  const conversion = {} as IfcxGeoreference['IfcMapConversion'];
  for (const name of COORDINATES) {
    const coordinate = map[name];
    if (typeof coordinate !== 'number' || !Number.isFinite(coordinate)) return { invalid: name };
    conversion[name] = coordinate;
  }
  if (conversion.Scale <= 0) return { invalid: 'Scale' };
  if (Math.hypot(conversion.XAxisAbscissa, conversion.XAxisOrdinate) < 1e-12) return { invalid: 'XAxisAbscissa' };
  return { georeference: { IfcProjectedCRS: { Name: crs.Name, MapUnit: 'METRE' }, IfcMapConversion: conversion } };
}

/** The model's georeference and the paths of the nodes that carry it. Throws on an invalid value or on two different ones. */
export function extractGeoreference(composed: Map<string, ComposedNode>): { georeference?: IfcxGeoreference; paths: string[] } {
  let result: IfcxGeoreference | undefined;
  const paths: string[] = [];
  for (const node of composed.values()) {
    const value = node.attributes.get(IFCX_GEOREFERENCE);
    if (value === undefined) continue;
    const checked = checkIfcxGeoreference(value);
    if ('invalid' in checked) throw new Error(refusal(checked.invalid));
    const next = checked.georeference; const previous = result;
    if (previous && (previous.IfcProjectedCRS.Name !== next.IfcProjectedCRS.Name ||
        COORDINATES.some(attribute => previous.IfcMapConversion[attribute] !== next.IfcMapConversion[attribute]))) {
      throw new Error('IFCX contains conflicting model georeferences.');
    }
    // Composition can copy the same placement through inheritance (#6824).
    result ??= next;
    paths.push(node.path);
  }
  return { georeference: result, paths };
}

function refusal(attribute: string): string {
  if (attribute === 'Name' || attribute === 'MapUnit') return `Invalid IFCX projected CRS (${attribute}).`;
  return `Invalid IFCX map conversion (${attribute}).`;
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
