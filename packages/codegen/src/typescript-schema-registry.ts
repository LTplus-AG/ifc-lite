/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runtime TypeScript schema-registry module emitter.
 */

import type { ExpressSchema } from './generator-schema.js';
import {
  buildSchemaRegistry,
  concreteRelationshipTypes,
  encodeSchemaRegistry,
  SCHEMA_REGISTRY_DECODER_SOURCE,
} from './schema-registry-codec.js';

/**
 * Generate schema registry with runtime metadata.
 *
 * Everything inside the template below is EMITTED TEXT. A bare backtick in it
 * closes the literal (only `tsc` on this package catches that), and every
 * lookup it emits must be an own-property check: registry objects are plain
 * objects, so `in` and `obj[key]` would answer for `constructor`,
 * `toString` and `__proto__` (#3063).
 */
export function generateSchemaRegistry(schema: ExpressSchema): string {
  let code = `/**
 * IFC Schema Registry
 * Generated from EXPRESS schema: ${schema.name}
 *
 * Runtime metadata for IFC entities, types, and relationships.
 *
 * DO NOT EDIT - This file is auto-generated
 */

export interface EntityMetadata {
  name: string;
  isAbstract: boolean;
  parent?: string;
  attributes: AttributeMetadata[];
  allAttributes?: AttributeMetadata[];  // Including inherited
  inheritanceChain?: string[];  // From root to entity
}

export interface AttributeMetadata {
  name: string;
  type: string;
  optional: boolean;
  isArray: boolean;
  isList: boolean;
  isSet: boolean;
  arrayBounds?: [number, number];
}

export interface SchemaRegistry {
  name: string;
  entities: Record<string, EntityMetadata>;
  types: Record<string, string>;  // name -> underlying type
  enums: Record<string, string[]>;  // name -> values
  selects: Record<string, string[]>;  // name -> types
}

/**
 * This schema's registry in the compact form of
 * \`packages/codegen/src/schema-registry-codec.ts\`, decoded on first use.
 * A bundle that never asks a question of this schema only scans the string.
 */
const ENCODED_SCHEMA_REGISTRY = ${JSON.stringify(JSON.stringify(encodeSchemaRegistry(buildSchemaRegistry(schema))))};

let decodedSchemaRegistry: SchemaRegistry | undefined;

/**
 * The registry, decoded from {@link ENCODED_SCHEMA_REGISTRY} the first time it
 * is asked for and the same object afterwards. Code that may never need this
 * schema should call this rather than read {@link SCHEMA_REGISTRY}, which
 * decodes when the module loads.
 */
export function getSchemaRegistry(): SchemaRegistry {
  if (decodedSchemaRegistry === undefined) {
    decodedSchemaRegistry = decodeSchemaRegistry(JSON.parse(ENCODED_SCHEMA_REGISTRY) as EncodedSchemaRegistry);
  }
  return decodedSchemaRegistry;
}

const eagerRegistriesEvaluated: string[] = [];

/** The exported-constant form: returns \`get()\`, and records a marker that
 * survives in a built bundle exactly where this constant does
 * (\`apps/viewer/scripts/check-schema-tables-lazy.mjs\` keeps it off the
 * viewer's startup chunks). */
function eagerSchemaRegistry(marker: string, get: () => SchemaRegistry): SchemaRegistry {
  eagerRegistriesEvaluated.push(marker);
  return get();
}

export const SCHEMA_REGISTRY: SchemaRegistry = /* @__PURE__ */ eagerSchemaRegistry('ifc-lite-eager-table:SCHEMA_REGISTRY:${schema.name}', getSchemaRegistry);

/**
 * Every concrete (non-abstract) \`IfcRelationship\` subtype of this schema, as
 * an upper-cased STEP keyword, in registry order. Generated from the registry,
 * so a relationship gate can be built without decoding it.
 */
export const CONCRETE_RELATIONSHIP_TYPES: readonly string[] = ${JSON.stringify(concreteRelationshipTypes(buildSchemaRegistry(schema)))};

/**
 * Get entity metadata by name (case-insensitive)
 */
export function getEntityMetadata(typeName: string): EntityMetadata | undefined {
  // Normalize to IfcXxx format
  const normalized = normalizeTypeName(typeName);
  const entities = getSchemaRegistry().entities;
  if (!Object.prototype.hasOwnProperty.call(entities, normalized)) return undefined;
  return entities[normalized];
}

/**
 * Get all attributes for an entity (including inherited)
 */
export function getAllAttributesForEntity(typeName: string): AttributeMetadata[] {
  const metadata = getEntityMetadata(typeName);
  return metadata?.allAttributes || [];
}

/**
 * Get inheritance chain for an entity
 */
export function getInheritanceChainForEntity(typeName: string): string[] {
  const metadata = getEntityMetadata(typeName);
  return metadata?.inheritanceChain || [];
}

/**
 * Check if a type is a known entity
 */
export function isKnownEntity(typeName: string): boolean {
  return getEntityMetadata(typeName) !== undefined;
}

/**
 * Normalize type name to IfcXxx format
 */
function normalizeTypeName(name: string): string {
  // Already in IfcPascalCase — return as-is
  if (name.startsWith('Ifc') && name.length > 3 && name[3] >= 'A' && name[3] <= 'Z') {
    return name;
  }
  // Convert UPPERCASE STEP names: IFCWALL -> IfcWall, IFCWALLTYPE -> IfcWallType
  const upper = name.toUpperCase();
  if (upper.startsWith('IFC')) {
    const rest = upper.substring(3);
    // Lookup by matching uppercase keys in the registry
    for (const key of Object.keys(getSchemaRegistry().entities)) {
      if (key.toUpperCase() === 'IFC' + rest) return key;
    }
    // Fallback: best-effort single-word conversion
    return 'Ifc' + rest.charAt(0) + rest.substring(1).toLowerCase();
  }
  return name;
}

${SCHEMA_REGISTRY_DECODER_SOURCE}`;

  return code;
}
