/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared synchronous attribute-name lookup across the bundled IFC schema
 * tables (#15086). Distinguishes a known IFC entity class with zero explicit
 * attributes (such as `IfcVertex`, returning `[]`) from an unknown class or
 * non-entity EXPRESS defined type (returning `undefined`).
 *
 * Built lazily on first call so importing `@ifc-lite/data` decodes no table.
 */

import type { IfcStoreBase } from '../data-store.js';
import { getEntitiesIfc2x3 } from './generated/entities-ifc2x3.js';
import { getEntitiesIfc4Express } from './entities-ifc4-express.js';
import { getEntitiesIfc4x3 } from './generated/entities-ifc4x3.js';
import { getIfcDataTypes } from './generated/data-types.js';
import { ENTITY_NAME_ALIASES } from './entity-aliases.js';
import type { IfcEntityInfo } from './types.js';

type BundledSchema = Exclude<IfcStoreBase['schemaVersion'], 'IFC5'>;

/** Newest first for classes without a layout in the requested registry. */
const TABLES: ReadonlyArray<readonly [BundledSchema, () => readonly IfcEntityInfo[]]> = [
  ['IFC4X3', getEntitiesIfc4x3],
  ['IFC4', getEntitiesIfc4Express],
  ['IFC2X3', getEntitiesIfc2x3],
];

/**
 * EXPRESS `TYPE` declarations that ride along in the bundled `ENTITIES_*`
 * SchemaInfo tables (with `attributes: []`) but are omitted from the
 * IDS-derived `IFC_DATA_TYPES` list. Combined with `getIfcDataTypes()` in
 * {@link getNonEntityTypeNamesUpper}, this is the one shared non-entity set
 * subtracted by both `@ifc-lite/data` and `@ifc-lite/parser` (#15086).
 */
const EXTRA_NON_ENTITY_TYPE_NAMES: readonly string[] = [
  'IfcBinary',
  'IfcArcIndex',
  'IfcLineIndex',
  'IfcComplexNumber',
  'IfcCompoundPlaneAngleMeasure',
  'IfcPropertySetDefinitionSet',
];

let nonEntityNamesUpper: ReadonlySet<string> | undefined;

/**
 * Uppercase names of EXPRESS non-entity types (`IFC_DATA_TYPES` plus the six
 * defined types it omits) that appear as attribute-less rows in the bundled
 * `ENTITIES_*` tables. Built lazily on first call.
 */
export function getNonEntityTypeNamesUpper(): ReadonlySet<string> {
  if (nonEntityNamesUpper === undefined) {
    const set = new Set<string>(getIfcDataTypes().map((t) => t.name.toUpperCase()));
    for (const name of EXTRA_NON_ENTITY_TYPE_NAMES) set.add(name.toUpperCase());
    nonEntityNamesUpper = set;
  }
  return nonEntityNamesUpper;
}

let index: Map<BundledSchema, Map<string, readonly string[]>> | undefined;

function bySchema(): Map<BundledSchema, Map<string, readonly string[]>> {
  if (index === undefined) {
    const nonEntities = getNonEntityTypeNamesUpper();
    index = new Map(
      TABLES.map(([schema, table]) => {
        const map = new Map<string, readonly string[]>();
        for (const entity of table()) {
          const upper = entity.name.toUpperCase();
          if (!nonEntities.has(upper)) map.set(upper, entity.attributes);
        }
        return [schema, map];
      }),
    );
  }
  return index;
}

/**
 * Attribute names (inherited included, in declaration order) of `type` in
 * `schema`. Returns `[]` for a known entity class with zero explicit
 * attributes (e.g. `IfcVertex`) and `undefined` when `schema` declares no
 * such entity class.
 */
export function schemaEntityAttributeNames(
  schema: IfcStoreBase['schemaVersion'],
  type: string,
): readonly string[] | undefined {
  const names = bySchema(), upper = type.toUpperCase();
  if (schema !== 'IFC5') return names.get(schema)?.get(upper);
  // IFCX has no EXPRESS registry. Match the pinned parser and STEP replay:
  // use IFC4 for known classes and add infrastructure and legacy classes.
  return names.get('IFC4')?.get(upper) ?? names.get('IFC4X3')?.get(upper) ?? names.get('IFC2X3')?.get(upper);
}

/**
 * Resolve `type`'s attribute names in `schema` when given and that schema
 * declares the class or its known alias, falling back to the newest bundled schema that declares
 * the class. Returns `[]` for a known 0-attribute class (e.g. `IfcVertex`) and
 * `undefined` when no bundled schema declares the class.
 */
export function resolveSchemaEntityAttributeNames(
  type: string,
  schema?: IfcStoreBase['schemaVersion'],
): readonly string[] | undefined {
  const canonical = ENTITY_NAME_ALIASES[type.toUpperCase()] ?? type;
  if (schema !== undefined) {
    const own = schemaEntityAttributeNames(schema, canonical);
    if (own !== undefined) return own;
  }
  for (const [bundled] of TABLES) {
    const names = schemaEntityAttributeNames(bundled, canonical);
    if (names !== undefined) return names;
  }
  return undefined;
}
