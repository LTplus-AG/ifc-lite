/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-IFC-version schema lookup.
 *
 * Backed by the generated tables in `./generated/`, which the generator
 * (`scripts/generate-ifc-schema.ts`) builds from buildingSMART/IDS-Audit-tool's
 * `SchemaInfo.*.g.cs` data. Every async query dynamically imports only the
 * table slice it needs so consumers bundling `@ifc-lite/data` do not pull the
 * full ~1 MB of generated tables into their startup chunks.
 *
 * Browser-runnable: no `fs`, no `path`, no Node-only APIs.
 */

import type {
  IfcAttributeInfo,
  IfcDataTypeInfo,
  IfcEntityInfo,
  IfcPropertySetInfo,
  IfcSchemaVersion,
  PartOfRelationInfo,
} from './types.js';

export type {
  IfcAttributeInfo,
  IfcDataTypeInfo,
  IfcEntityInfo,
  IfcPropertyInfo,
  IfcPropertySetInfo,
  IfcSchemaVersion,
  PartOfRelationInfo,
} from './types.js';

export { getAttributeXsdTypes } from './attribute-xsd-types.js';

/**
 * `Pset_*` and `Qto_*` are reserved for buildingSMART-published property
 * sets (see `IdsProperty.cs` in IDS-Audit-tool). User-defined sets must
 * not use these prefixes; the auditor surfaces a warning when an
 * unknown name does.
 */
export const RESERVED_PSET_PREFIXES: readonly string[] = ['Pset_', 'Qto_'];

const SUPPORTED_VERSIONS: ReadonlySet<string> = new Set<IfcSchemaVersion>([
  'IFC2X3',
  'IFC4',
  'IFC4X3',
  'IFC4X3_ADD2',
]);

function ensureVersion(v: IfcSchemaVersion): void {
  if (!SUPPORTED_VERSIONS.has(v)) {
    throw new Error(`Unsupported IFC schema version: ${v}`);
  }
}

export async function getEntities(
  v: IfcSchemaVersion,
): Promise<readonly IfcEntityInfo[]> {
  ensureVersion(v);
  switch (v) {
    case 'IFC2X3':
      return (await import('./loaders/entities-ifc2x3.js')).getEntitiesIfc2x3();
    case 'IFC4':
      return (await import('./loaders/entities-ifc4-express.js')).getEntitiesIfc4Express();
    case 'IFC4X3':
    case 'IFC4X3_ADD2':
      return (await import('./loaders/entities-ifc4x3.js')).getEntitiesIfc4x3();
  }
}

export async function getPropertySets(
  v: IfcSchemaVersion,
): Promise<readonly IfcPropertySetInfo[]> {
  ensureVersion(v);
  switch (v) {
    case 'IFC2X3':
      return (await import('./loaders/psets-ifc2x3.js')).getPropertySetsIfc2x3();
    case 'IFC4':
      return (await import('./loaders/psets-ifc4.js')).getPropertySetsIfc4();
    case 'IFC4X3':
    case 'IFC4X3_ADD2':
      return (await import('./loaders/psets-ifc4x3.js')).getPropertySetsIfc4x3();
  }
}

export async function getPartOfRelations(
  v: IfcSchemaVersion,
): Promise<readonly PartOfRelationInfo[]> {
  ensureVersion(v);
  const mod = await import('./generated/partof-relations.js');
  switch (v) {
    case 'IFC2X3':
      return mod.PART_OF_RELATIONS_IFC2X3;
    case 'IFC4':
      return mod.PART_OF_RELATIONS_IFC4;
    case 'IFC4X3':
    case 'IFC4X3_ADD2':
      return mod.PART_OF_RELATIONS_IFC4X3;
  }
}

/**
 * Case-insensitive entity lookup. Returns `undefined` when the entity
 * isn't part of the schema for the requested IFC version.
 */
export async function findEntity(
  v: IfcSchemaVersion,
  name: string,
): Promise<IfcEntityInfo | undefined> {
  const upper = name.toUpperCase();
  const list = await getEntities(v);
  return list.find((e) => e.name.toUpperCase() === upper);
}

export async function findPropertySet(
  v: IfcSchemaVersion,
  name: string,
): Promise<IfcPropertySetInfo | undefined> {
  const list = await getPropertySets(v);
  return list.find((p) => p.name === name);
}

// Loaders return stable readonly tables. Key by the actual table so IFC4
// uses its EXPRESS corrections and IFC4X3 shares its index with IFC4X3_ADD2.
const inheritanceIndexes = new WeakMap<readonly IfcEntityInfo[], Map<string, IfcEntityInfo>>();

/**
 * Walk the EXPRESS inheritance chain. Returns the named entity plus
 * every supertype, with `IfcRoot` last. `[]` when the entity isn't in
 * the schema.
 */
export async function getInheritanceChain(
  v: IfcSchemaVersion,
  name: string,
): Promise<readonly IfcEntityInfo[]> {
  const list = await getEntities(v);
  let byName = inheritanceIndexes.get(list);
  if (!byName) {
    byName = new Map<string, IfcEntityInfo>();
    for (const e of list) byName.set(e.name.toUpperCase(), e);
    inheritanceIndexes.set(list, byName);
  }
  const chain: IfcEntityInfo[] = [];
  let cursor: IfcEntityInfo | undefined = byName.get(name.toUpperCase());
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor.name)) {
    chain.push(cursor);
    seen.add(cursor.name);
    cursor = cursor.parent ? byName.get(cursor.parent.toUpperCase()) : undefined;
  }
  return chain;
}

/**
 * Test whether `entity` (or any supertype in its inheritance chain)
 * matches `target`. The check is case-insensitive on names.
 */
export async function isEntitySubtypeOf(
  v: IfcSchemaVersion,
  entity: string,
  target: string,
): Promise<boolean> {
  const chain = await getInheritanceChain(v, entity);
  const upper = target.toUpperCase();
  return chain.some((e) => e.name.toUpperCase() === upper);
}

/**
 * Look up an IFC dataType (e.g. `IFCLABEL`) for a given IFC version.
 * Returns the row when the dataType exists in that version, or
 * `undefined` if absent.
 */
export async function findDataType(
  v: IfcSchemaVersion,
  name: string,
): Promise<IfcDataTypeInfo | undefined> {
  const upper = name.toUpperCase();
  const versionKey = v === 'IFC4X3_ADD2' ? 'IFC4X3' : v;
  const { getIfcDataTypes } = await import('./loaders/data-types.js');
  for (const t of getIfcDataTypes()) {
    if (
      t.name === upper &&
      t.versions.some(
        (vv) => vv === versionKey || (vv === 'IFC4X3' && v === 'IFC4X3_ADD2'),
      )
    ) {
      return t;
    }
  }
  return undefined;
}

export async function getDataTypes(
  v: IfcSchemaVersion,
): Promise<readonly IfcDataTypeInfo[]> {
  const versionKey = v === 'IFC4X3_ADD2' ? 'IFC4X3' : v;
  const { getIfcDataTypes } = await import('./loaders/data-types.js');
  return getIfcDataTypes().filter((t) =>
    t.versions.some(
      (vv) => vv === versionKey || (vv === 'IFC4X3' && v === 'IFC4X3_ADD2'),
    ),
  );
}

export async function getAttributes(
  v: IfcSchemaVersion,
): Promise<readonly IfcAttributeInfo[]> {
  ensureVersion(v);
  const mod = await import('./loaders/attributes.js');
  switch (v) {
    case 'IFC2X3':
      return mod.getAttributesIfc2x3();
    case 'IFC4':
      return mod.getAttributesIfc4();
    case 'IFC4X3':
    case 'IFC4X3_ADD2':
      return mod.getAttributesIfc4x3();
  }
}

/**
 * Look up the IFC attribute named `name` for a specific IFC version.
 * Returns undefined when the attribute is unknown.
 */
export async function findAttribute(
  v: IfcSchemaVersion,
  name: string,
): Promise<IfcAttributeInfo | undefined> {
  const list = await getAttributes(v);
  const lower = name.toLowerCase();
  return list.find((a) => a.name.toLowerCase() === lower);
}
