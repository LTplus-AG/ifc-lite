/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-schema attribute names of every IFC class, delegated to the shared
 * `@ifc-lite/data` lookup so known 0-attribute classes (e.g. `IfcVertex`)
 * stay distinct from unknown classes across mutations and parser (#15086).
 */

import {
  resolveSchemaEntityAttributeNames,
  schemaEntityAttributeNames,
  type IfcStoreBase,
} from '@ifc-lite/data';

/** The schemas a loaded model can declare (`IfcDataStore.schemaVersion`). */
export type ModelSchema = IfcStoreBase['schemaVersion'];

const BUNDLED_SCHEMAS: readonly ModelSchema[] = ['IFC4X3', 'IFC4', 'IFC2X3'];

/**
 * Attribute names (inherited included, in declaration order) of `type` in
 * `schema`, or `undefined` when that schema has no such class.
 */
export function schemaAttributeNames(schema: ModelSchema, type: string): readonly string[] | undefined {
  return schemaEntityAttributeNames(schema, type);
}

/**
 * Attribute names of `type` in `schema` (or the newest bundled schema that
 * declares it), returning `[]` for a known 0-attribute class and `undefined`
 * for an unknown class.
 */
export function resolveAttributeNames(type: string, schema?: ModelSchema): readonly string[] | undefined {
  // IFCX slots follow the parser's pinned IFC4 layout, then the cross-schema
  // fallback. Public data lookups keep their documented IFC5 → IFC4X3 layout.
  // These three IFC4.3 leaves share the bundled supertype's slots (#860).
  const canonical = /^IFC(SOLID|VOID|WATER)STRATUM$/i.test(type) ? 'IfcGeotechnicalStratum' : type;
  return resolveSchemaEntityAttributeNames(canonical, schema === 'IFC5' ? 'IFC4' : schema);
}

/** Every bundled schema's attribute names for `type`, newest schema first. */
export function allSchemaAttributeNames(type: string): Array<readonly string[]> {
  const found: Array<readonly string[]> = [];
  for (const schema of BUNDLED_SCHEMAS) {
    const names = schemaEntityAttributeNames(schema, type);
    if (names !== undefined) found.push(names);
  }
  return found;
}
