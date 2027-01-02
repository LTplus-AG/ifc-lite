/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema lookup and effective entity-reference checks for MCP `entity_create`
 * (#16210 Repair 1).
 *
 * Consults the loaded model's active IFC schema registry first (no cross-schema
 * fallback when the model's schema is known) so schema-specific abstractness
 * (e.g. IFC2X3 concrete `IfcRepresentationContext` vs abstract `IfcProfileDef`)
 * is honoured accurately, and resolves effective entity types for both parsed
 * and staged/retyped entities so `#N` references and SELECT entity members are
 * type-checked against EXPRESS inheritance chains.
 */

import {
  getCanonicalEntityName,
  getSchemaRegistryForVersion,
  isKnownType,
  schemaFromIdentifier,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';

export type AttributeMetadata = NonNullable<SchemaRegistry['entities'][string]['allAttributes']>[number];

export interface ResolvedCreateEntity {
  readonly canonical: string;
  readonly registry: SchemaRegistry;
  readonly attributes: readonly AttributeMetadata[];
  readonly inheritanceChain: readonly string[];
}

export interface EffectiveEntityLookup {
  checkRef(expressId: number): string | null;
  getEffectiveType(expressId: number): string | undefined;
}

export interface SlotContext {
  readonly entityType: string;
  readonly inheritanceChain: readonly string[];
  readonly attrName: string;
  readonly index: number;
  readonly expectedType: string;
  readonly registry: SchemaRegistry;
  readonly lookup: EffectiveEntityLookup;
}

const REGISTRY_VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];

export const EXPRESS_PRIMITIVES = new Set([
  'BOOLEAN',
  'LOGICAL',
  'INTEGER',
  'REAL',
  'NUMBER',
  'STRING',
  'BINARY',
]);

const CONSTRAINED_NUMERIC_TYPES = new Set([
  'IfcPositiveLengthMeasure',
  'IfcPositivePlaneAngleMeasure',
  'IfcPositiveRatioMeasure',
  'IfcPositiveInteger',
  'IfcNonNegativeLengthMeasure',
  'IfcNormalisedRatioMeasure',
  'IfcDimensionCount',
]);

/** Inner row bounds `[min, max]` for EXPRESS 2D list attributes (`type.endsWith('[]')`). */
const NESTED_LIST_INNER_BOUNDS: Readonly<Record<string, readonly [number, number | undefined]>> = {
  'IfcBSplineSurface.ControlPointsList': [2, undefined],
  'IfcCartesianPointList2D.CoordList': [2, 2],
  'IfcCartesianPointList3D.CoordList': [3, 3],
  'IfcColourRgbList.ColourList': [3, 3],
  'IfcIndexedPolygonalFaceWithVoids.InnerCoordIndices': [3, undefined],
  'IfcIndexedTriangleTextureMap.TexCoordIndex': [3, 3],
  'IfcRationalBSplineSurfaceWithKnots.WeightsData': [2, undefined],
  'IfcStructuralLoadConfiguration.Locations': [1, 2],
  'IfcTextureCoordinateIndicesWithVoids.InnerTexCoordIndices': [3, undefined],
  'IfcTextureVertexList.TexCoordsList': [2, 2],
  'IfcTriangulatedFaceSet.CoordIndex': [3, 3],
  'IfcTriangulatedFaceSet.Normals': [3, 3],
};

/**
 * Exact `SELF\<Super>.<Attr>` DERIVE redeclarations across IFC2X3, IFC4, and
 * IFC4X3 EXPRESS schemas — the only slots where STEP `"*"` is legal.
 */
const DERIVED_REDECLARED_ATTRIBUTES: ReadonlySet<string> = new Set([
  'IfcGeometricRepresentationSubContext.CoordinateSpaceDimension',
  'IfcGeometricRepresentationSubContext.Precision',
  'IfcGeometricRepresentationSubContext.WorldCoordinateSystem',
  'IfcGeometricRepresentationSubContext.TrueNorth',
  'IfcMirroredProfileDef.Operator',
  'IfcOrientedEdge.EdgeStart',
  'IfcOrientedEdge.EdgeEnd',
  'IfcSIUnit.Dimensions',
]);

export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

export function invalidInput(message: string, details: Record<string, unknown>): ToolExecutionError {
  return new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message, details });
}

export function invalidSlot(slot: SlotContext, message: string, extra: Record<string, unknown> = {}): ToolExecutionError {
  return invalidInput(message, {
    type: slot.entityType,
    attribute: slot.attrName,
    index: slot.index,
    expectedType: slot.expectedType,
    ...extra,
  });
}

export function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}...` : json;
  } catch {
    // swallow-ok: fallback formatting for non-JSON-serializable values in error text
  }
  return typeof value;
}

/**
 * Resolve an IFC entity class strictly against the model's active schema when
 * known (`IFC2X3`, `IFC4`, `IFC4X3`), falling back across bundled schemas only
 * when the model has no known STEP schema version.
 */
export function resolveCreateEntityType(type: string, schemaVersion: string | undefined): ResolvedCreateEntity {
  const trimmed = type.trim();
  if (trimmed.length === 0) {
    throw invalidInput('type must be a non-empty IFC entity name (e.g. "IfcWall").', { type });
  }

  const family = schemaVersion ? schemaFromIdentifier(schemaVersion) : undefined;
  if (family === 'IFC2X3' || family === 'IFC4' || family === 'IFC4X3') {
    const registry = getSchemaRegistryForVersion(family);
    const name = getCanonicalEntityName(registry, trimmed);
    const entity = name !== undefined ? own(registry.entities, name) : undefined;
    if (!entity || name === undefined) {
      if (isKnownType(trimmed)) {
        throw invalidInput(
          `IFC entity type "${type}" is not in the ${family} schema registry.`,
          { type, schema: family },
        );
      }
      throw invalidInput(
        `Unknown IFC entity type "${type}": not in the IFC schema registry. Pass a concrete IFC entity name such as "IfcWall" or "IfcExtrudedAreaSolid".`,
        { type, schema: family },
      );
    }
    if (entity.isAbstract) {
      throw invalidInput(
        `Abstract IFC entity type "${name}" cannot be instantiated directly in ${family} (not in the IFC schema registry of concrete types). Pass a concrete subtype instead.`,
        { type: name, schema: family },
      );
    }
    return {
      canonical: name,
      registry,
      attributes: entity.allAttributes ?? [],
      inheritanceChain: entity.inheritanceChain ?? [name],
    };
  }

  for (const version of REGISTRY_VERSIONS) {
    const registry = getSchemaRegistryForVersion(version);
    const name = getCanonicalEntityName(registry, trimmed);
    const entity = name !== undefined ? own(registry.entities, name) : undefined;
    if (!entity || name === undefined) continue;
    if (entity.isAbstract) {
      throw invalidInput(
        `Abstract IFC entity type "${name}" cannot be instantiated directly (not in the IFC schema registry of concrete types). Pass a concrete subtype instead.`,
        { type: name },
      );
    }
    return {
      canonical: name,
      registry,
      attributes: entity.allAttributes ?? [],
      inheritanceChain: entity.inheritanceChain ?? [name],
    };
  }

  throw invalidInput(
    `Unknown IFC entity type "${type}": not in the IFC schema registry. Pass a concrete IFC entity name such as "IfcWall" or "IfcExtrudedAreaSolid".`,
    { type },
  );
}

/** Return inner list bounds `[min, max]` for a 2D attribute on `slot.entityType` (checking supertypes). */
export function innerBoundsForSlot(slot: SlotContext): readonly [number, number | undefined] {
  for (let i = slot.inheritanceChain.length - 1; i >= 0; i--) {
    const hit = own(NESTED_LIST_INNER_BOUNDS, `${slot.inheritanceChain[i]}.${slot.attrName}`);
    if (hit !== undefined) return hit;
  }
  return [1, undefined];
}

/** True only when the attribute is redeclared as `DERIVE` on `slot.entityType` (or a supertype) in EXPRESS. */
export function isDerivedAttributeForSlot(slot: SlotContext): boolean {
  for (let i = slot.inheritanceChain.length - 1; i >= 0; i--) {
    if (DERIVED_REDECLARED_ATTRIBUTES.has(`${slot.inheritanceChain[i]}.${slot.attrName}`)) {
      return true;
    }
  }
  return false;
}

export function resolveDefinedType(
  typeName: string,
  registry: SchemaRegistry,
): { base: string | null; constraintType: string | null } {
  let cursor: string | undefined = typeName;
  let constraintType: string | null = null;
  const seen = new Set<string>();
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    if (constraintType === null && CONSTRAINED_NUMERIC_TYPES.has(cursor)) constraintType = cursor;
    const underlying: string | undefined = own(registry.types, cursor);
    if (underlying === undefined) break;
    const head = underlying.replace(/\(.*$/, '').trim().toUpperCase();
    if (EXPRESS_PRIMITIVES.has(head)) return { base: head, constraintType };
    cursor = underlying;
  }
  return { base: null, constraintType };
}

export function flattenSelect(
  selectName: string,
  registry: SchemaRegistry,
): { entityMembers: string[]; otherMembers: string[] } {
  const entityMembers: string[] = [];
  const otherMembers: string[] = [];
  const seen = new Set<string>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const member of own(registry.selects, name) ?? []) {
      if (own(registry.selects, member) !== undefined) walk(member);
      else if (own(registry.entities, member) !== undefined) entityMembers.push(member);
      else otherMembers.push(member);
    }
  };
  walk(selectName);
  return { entityMembers, otherMembers };
}

export function matchSelectMember(token: string, members: readonly string[]): string | undefined {
  const upper = token.trim().toUpperCase();
  const withPrefix = upper.startsWith('IFC') ? upper : `IFC${upper}`;
  return members.find((m) => m.toUpperCase() === withPrefix);
}

/** True when `actualType` is one of `allowedTypes` or a subtype of one in `registry`. */
function matchesAllowedEntityTypes(
  actualType: string,
  allowedTypes: readonly string[],
  registry: SchemaRegistry,
): boolean {
  const canonicalActual = getCanonicalEntityName(registry, actualType);
  if (canonicalActual === undefined) return false;
  const meta = own(registry.entities, canonicalActual);
  const chain = meta?.inheritanceChain ?? [canonicalActual];
  for (const expected of allowedTypes) {
    const canonicalExpected = getCanonicalEntityName(registry, expected) ?? expected;
    if (chain.includes(canonicalExpected)) return true;
  }
  return false;
}

/**
 * Validate a `"#N"` entity reference against both effective existence (source +
 * staged overlay, excluding tombstones) and EXPRESS entity/SELECT subtype rules.
 */
export function validateEntityRef(
  value: unknown,
  expectedLabel: string,
  allowedEntityTypes: readonly string[],
  path: string,
  slot: SlotContext,
): string {
  if (typeof value !== 'string') {
    throw invalidSlot(
      slot,
      `Invalid ${path}: expected an entity reference ("#N") to ${expectedLabel}, got ${describeValue(value)}. Create the ${expectedLabel} entity first and pass its "#N" reference.`,
    );
  }
  const match = /^#0*([1-9]\d*)$/.exec(value.trim());
  if (!match) {
    throw invalidSlot(
      slot,
      `Invalid ${path}: expected an entity reference ("#N" with positive expressId) to ${expectedLabel}, got ${JSON.stringify(value)}.`,
    );
  }
  const expressId = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(expressId)) {
    throw invalidSlot(slot, `Invalid ${path}: entity reference ${JSON.stringify(value)} is out of range.`);
  }
  const reason = slot.lookup.checkRef(expressId);
  if (reason !== null) {
    throw invalidSlot(
      slot,
      `Invalid ${path}: unresolved entity reference #${expressId} (${reason}). Create the referenced ${expectedLabel} first or pass an existing/staged "#N" ID.`,
      { unresolvedRef: expressId },
    );
  }
  const actualType = slot.lookup.getEffectiveType(expressId);
  if (actualType === undefined) {
    throw invalidSlot(
      slot,
      `Invalid ${path}: cannot determine the IFC type of entity #${expressId} to verify it matches ${expectedLabel}.`,
      { referencedId: expressId },
    );
  }
  if (!matchesAllowedEntityTypes(actualType, allowedEntityTypes, slot.registry)) {
    const canonicalActual = getCanonicalEntityName(slot.registry, actualType) ?? actualType;
    const expectedText =
      allowedEntityTypes.length === 1
        ? `${allowedEntityTypes[0]} (or a subtype)`
        : `${expectedLabel} (allowed entity types: ${allowedEntityTypes.join(', ')})`;
    throw invalidSlot(
      slot,
      `Invalid ${path}: #${expressId} is ${canonicalActual}, expected ${expectedText}.`,
      { referencedId: expressId, referencedType: canonicalActual },
    );
  }
  return value;
}
