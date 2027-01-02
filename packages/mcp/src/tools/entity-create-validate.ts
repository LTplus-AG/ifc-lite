/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-driven pre-write validation for MCP `entity_create` (#16210).
 *
 * Validates entity class and positional STEP attributes against the model's
 * IFC EXPRESS schema registry BEFORE `StoreEditor.addEntity` runs, refusing
 * invalid enum strings (e.g. `"DIFFERENCE"` instead of `".DIFFERENCE."`),
 * wrong argument shapes (e.g. nested coordinates in `IfcPolyline.Points`),
 * non-positive lengths/radii, unresolved `#N` references, and unknown/abstract
 * classes with `INVALID_INPUT` while leaving the session overlay untouched.
 */

import { isCompleteStepNumericLiteral } from '@ifc-lite/data';
import {
  getCanonicalEntityName,
  getSchemaRegistryForVersion,
  isInstantiable,
  isKnownType,
  normalizeIfcTypeName,
  schemaFromIdentifier,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';

type AttributeMetadata = NonNullable<SchemaRegistry['entities'][string]['allAttributes']>[number];

export interface ResolvedCreateEntity {
  readonly canonical: string;
  readonly registry: SchemaRegistry;
  readonly attributes: readonly AttributeMetadata[];
}

export type EffectiveRefChecker = (expressId: number) => string | null;

interface SlotContext {
  readonly entityType: string;
  readonly attrName: string;
  readonly index: number;
  readonly expectedType: string;
  readonly registry: SchemaRegistry;
  readonly checkRef: EffectiveRefChecker;
}

const REGISTRY_VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];
const EXPRESS_PRIMITIVES = new Set(['BOOLEAN', 'LOGICAL', 'INTEGER', 'REAL', 'NUMBER', 'STRING', 'BINARY']);
const CONSTRAINED_NUMERIC_TYPES = new Set([
  'IfcPositiveLengthMeasure',
  'IfcPositivePlaneAngleMeasure',
  'IfcPositiveRatioMeasure',
  'IfcPositiveInteger',
  'IfcNonNegativeLengthMeasure',
  'IfcNormalisedRatioMeasure',
  'IfcDimensionCount',
]);
const AGGREGATE_TYPE_RE = /^(?:LIST|ARRAY|SET|BAG)\s*(?:\[(\d+):(\d+|\?)\])?\s+OF\s+(\w+)$/i;

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function invalidInput(message: string, details: Record<string, unknown>): ToolExecutionError {
  return new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message, details });
}

function invalidSlot(slot: SlotContext, message: string, extra: Record<string, unknown> = {}): ToolExecutionError {
  return invalidInput(message, {
    type: slot.entityType, attribute: slot.attrName, index: slot.index, expectedType: slot.expectedType, ...extra,
  });
}

function describeValue(value: unknown): string {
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

function isOmittedOrDerived(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '$' || trimmed === '*';
  }
  return false;
}

function isRealMarker(value: unknown): value is { real: number } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'real' in value && typeof (value as { real: unknown }).real === 'number';
}

function isLiteralMarker(value: unknown): value is { literal: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'literal' in value && typeof (value as { literal: unknown }).literal === 'string';
}

function isTypedMarker(value: unknown): value is { typed: { type: string; value: unknown } } {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('typed' in value)) return false;
  const inner = (value as { typed: unknown }).typed;
  return typeof inner === 'object' && inner !== null && !Array.isArray(inner)
    && typeof (inner as { type?: unknown }).type === 'string' && 'value' in inner;
}

function previewEnumValues(allowed: readonly string[]): string {
  if (allowed.length <= 8) return allowed.map((v) => `.${v}.`).join(', ');
  return `${allowed.slice(0, 6).map((v) => `.${v}.`).join(', ')}, ... (${allowed.length} total)`;
}

/** Resolve an IFC entity class for `entity_create`, throwing `INVALID_INPUT` for empty/unknown/abstract classes. */
export function resolveCreateEntityType(type: string, schemaVersion: string | undefined): ResolvedCreateEntity {
  const trimmed = type.trim();
  if (trimmed.length === 0) {
    throw invalidInput('type must be a non-empty IFC entity name (e.g. "IfcWall").', { type });
  }
  if (!isKnownType(trimmed)) {
    throw invalidInput(
      `Unknown IFC entity type "${type}": not in the IFC schema registry. Pass a concrete IFC entity name such as "IfcWall" or "IfcExtrudedAreaSolid".`,
      { type },
    );
  }
  const canonical = normalizeIfcTypeName(trimmed);
  if (!isInstantiable(trimmed)) {
    throw invalidInput(
      `Abstract IFC entity type "${canonical}" cannot be instantiated directly (not in the IFC schema registry of concrete types). Pass a concrete subtype instead.`,
      { type: canonical },
    );
  }

  const family = schemaVersion ? schemaFromIdentifier(schemaVersion) : undefined;
  const versions: SchemaVersionWithRegistry[] =
    family === 'IFC2X3' || family === 'IFC4' || family === 'IFC4X3'
      ? [family, ...REGISTRY_VERSIONS.filter((v) => v !== family)]
      : [...REGISTRY_VERSIONS];

  for (const version of versions) {
    const registry = getSchemaRegistryForVersion(version);
    const name = getCanonicalEntityName(registry, canonical);
    if (name !== undefined) {
      const entity = own(registry.entities, name);
      if (entity) return { canonical: name, registry, attributes: entity.allAttributes ?? [] };
    }
  }
  return { canonical, registry: getSchemaRegistryForVersion('IFC4X3'), attributes: [] };
}

/** Validate all supplied positional attributes against the resolved entity schema. */
export function validateCreateAttributes(
  entityType: string,
  registry: SchemaRegistry,
  declaredAttributes: readonly AttributeMetadata[],
  attrs: readonly unknown[],
  checkRef: EffectiveRefChecker,
): void {
  const count = Math.min(attrs.length, declaredAttributes.length);
  for (let i = 0; i < count; i++) {
    const attr = declaredAttributes[i];
    const value = attrs[i];
    if (isOmittedOrDerived(value)) continue;
    const slot: SlotContext = { entityType, attrName: attr.name, index: i, expectedType: attr.type, registry, checkRef };
    const path = `${entityType}.${attr.name} (attribute ${i})`;
    if (attr.isArray || attr.isList || attr.isSet) {
      const minItems = attr.arrayBounds?.[0];
      const maxRaw = attr.arrayBounds?.[1];
      const maxItems = typeof maxRaw === 'number' ? maxRaw : undefined;
      validateCollection(value, attr.type, minItems, maxItems, path, slot);
    } else {
      validateTypeValue(value, attr.type, path, slot);
    }
  }
}

function validateCollection(
  value: unknown, elementType: string, minItems: number | undefined, maxItems: number | undefined,
  path: string, slot: SlotContext,
): void {
  if (!Array.isArray(value)) {
    throw invalidSlot(slot, `Invalid ${path}: expected a list of ${elementType}, got ${describeValue(value)}.`);
  }
  if (minItems !== undefined && value.length < minItems) {
    throw invalidSlot(slot, `Invalid ${path}: expected at least ${minItems} item(s) of ${elementType}, got ${value.length}.`);
  }
  if (maxItems !== undefined && value.length > maxItems) {
    throw invalidSlot(slot, `Invalid ${path}: expected at most ${maxItems} item(s) of ${elementType}, got ${value.length}.`);
  }
  for (let k = 0; k < value.length; k++) {
    const item = value[k];
    const itemPath = `${slot.entityType}.${slot.attrName}[${k}] (attribute ${slot.index})`;
    if (item === null || item === undefined || (typeof item === 'string' && item.trim() === '$')) {
      throw invalidSlot(slot, `Invalid ${itemPath}: list elements cannot be null or "$".`);
    }
    validateTypeValue(item, elementType, itemPath, slot);
  }
}

function resolveDefinedType(typeName: string, registry: SchemaRegistry): { base: string | null; constraintType: string | null } {
  let cursor: string | undefined = typeName;
  let constraintType: string | null = null;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (constraintType === null && CONSTRAINED_NUMERIC_TYPES.has(cursor)) constraintType = cursor;
    const underlying = own(registry.types, cursor);
    if (!underlying) break;
    const head = underlying.replace(/\(.*$/, '').trim().toUpperCase();
    if (EXPRESS_PRIMITIVES.has(head)) return { base: head, constraintType };
    cursor = underlying;
  }
  return { base: null, constraintType };
}

function flattenSelect(selectName: string, registry: SchemaRegistry): { entityMembers: string[]; otherMembers: string[] } {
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

function matchSelectMember(token: string, members: readonly string[]): string | undefined {
  const upper = token.trim().toUpperCase();
  const withPrefix = upper.startsWith('IFC') ? upper : `IFC${upper}`;
  return members.find((m) => m.toUpperCase() === withPrefix);
}

function validateTypeValue(value: unknown, rawType: string, path: string, slot: SlotContext): void {
  if (rawType.endsWith('[]')) {
    validateCollection(value, rawType.slice(0, -2), 1, undefined, path, slot);
    return;
  }
  const typeName = rawType.replace(/\(.*$/, '').trim();
  const { registry } = slot;

  const enumValues = own(registry.enums, typeName);
  if (enumValues !== undefined) { validateEnum(value, typeName, enumValues, path, slot); return; }
  if (own(registry.selects, typeName) !== undefined) { validateSelect(value, typeName, path, slot); return; }
  if (own(registry.entities, typeName) !== undefined) { validateEntityRef(value, typeName, path, slot); return; }

  const definedUnderlying = own(registry.types, typeName);
  if (definedUnderlying !== undefined) {
    const agg = AGGREGATE_TYPE_RE.exec(definedUnderlying);
    if (agg) {
      const min = agg[1] !== undefined ? Number.parseInt(agg[1], 10) : undefined;
      const max = agg[2] !== undefined && agg[2] !== '?' ? Number.parseInt(agg[2], 10) : undefined;
      validateCollection(value, agg[3], min, max, path, slot);
      return;
    }
    const { base, constraintType } = resolveDefinedType(typeName, registry);
    if (base !== null) { validatePrimitive(value, base, typeName, constraintType, path, slot); return; }
  }

  const upper = typeName.toUpperCase();
  if (EXPRESS_PRIMITIVES.has(upper)) validatePrimitive(value, upper, typeName, null, path, slot);
}

function validateEnum(value: unknown, enumName: string, allowed: readonly string[], path: string, slot: SlotContext): void {
  const preview = previewEnumValues(allowed);
  const example = allowed[0] ?? 'NOTDEFINED';
  if (typeof value !== 'string') {
    throw invalidSlot(slot, `Invalid ${path}: expected a dot-wrapped STEP enum literal for ${enumName} (e.g. ".${example}."), got ${describeValue(value)}. Valid values: ${preview}.`);
  }
  const trimmed = value.trim();
  const dotted = /^\.([A-Za-z][A-Za-z0-9_]*)\.$/.exec(trimmed);
  if (dotted) {
    if (allowed.includes(dotted[1].toUpperCase())) return;
    throw invalidSlot(slot, `Invalid ${path}: "${trimmed}" is not a valid ${enumName} value. Valid STEP enum values: ${preview}.`);
  }
  const bare = trimmed.replace(/^'+|'+$/g, '').toUpperCase();
  if (allowed.includes(bare)) {
    throw invalidSlot(slot, `Invalid ${path}: ${JSON.stringify(value)} is a plain string, not a STEP enum literal — STEP writes un-dotted strings as quoted text. Use dot-wrapped enum syntax ".${bare}." (valid ${enumName} values: ${preview}).`);
  }
  throw invalidSlot(slot, `Invalid ${path}: ${JSON.stringify(value)} is not a valid STEP enum literal for ${enumName}. STEP enums must be dot-wrapped (e.g. ".${example}."). Valid values: ${preview}.`);
}

function validateEntityRef(value: unknown, expectedEntity: string, path: string, slot: SlotContext): void {
  if (typeof value !== 'string') {
    throw invalidSlot(slot, `Invalid ${path}: expected an entity reference ("#N") to ${expectedEntity}, got ${describeValue(value)}. Create the ${expectedEntity} entity first and pass its "#N" reference.`);
  }
  const match = /^#0*([1-9]\d*)$/.exec(value.trim());
  if (!match) {
    throw invalidSlot(slot, `Invalid ${path}: expected an entity reference ("#N" with positive expressId) to ${expectedEntity}, got ${JSON.stringify(value)}.`);
  }
  const expressId = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(expressId)) {
    throw invalidSlot(slot, `Invalid ${path}: entity reference ${JSON.stringify(value)} is out of range.`);
  }
  const reason = slot.checkRef(expressId);
  if (reason !== null) {
    throw invalidSlot(slot, `Invalid ${path}: unresolved entity reference #${expressId} (${reason}). Create the referenced ${expectedEntity} first or pass an existing/staged "#N" ID.`, { unresolvedRef: expressId });
  }
}

function validateSelect(value: unknown, selectName: string, path: string, slot: SlotContext): void {
  const { entityMembers, otherMembers } = flattenSelect(selectName, slot.registry);
  if (otherMembers.length === 0) { validateEntityRef(value, selectName, path, slot); return; }

  if (typeof value === 'string' && /^#\d+$/.test(value.trim())) {
    if (entityMembers.length > 0) { validateEntityRef(value, selectName, path, slot); return; }
    throw invalidSlot(slot, `Invalid ${path}: ${selectName} does not accept entity references (got ${JSON.stringify(value)}).`);
  }
  if (isTypedMarker(value)) {
    const member = matchSelectMember(value.typed.type, otherMembers);
    if (!member) throw invalidSlot(slot, `Invalid ${path}: typed value "${value.typed.type}" is not a valid member of ${selectName}.`);
    validateTypeValue(value.typed.value, member, path, slot);
    return;
  }
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') {
    const member = matchSelectMember(value[0], otherMembers);
    if (member) { validateTypeValue(value[1], member, path, slot); return; }
  }
  for (const member of otherMembers) {
    try { validateTypeValue(value, member, path, slot); return; } catch (err) {
      if (!(err instanceof ToolExecutionError)) throw err;
    }
  }
  throw invalidSlot(slot, `Invalid ${path}: ${describeValue(value)} is not a valid value for ${selectName}.`);
}

function validatePrimitive(
  value: unknown, base: string, displayType: string, constraintType: string | null,
  path: string, slot: SlotContext,
): void {
  switch (base) {
    case 'REAL':
    case 'NUMBER':
    case 'INTEGER': {
      let num: number;
      if (typeof value === 'number') num = value;
      else if (base !== 'INTEGER' && isRealMarker(value)) num = value.real;
      else if (typeof value === 'string' && isCompleteStepNumericLiteral(value.trim())) num = Number(value.trim());
      else throw invalidSlot(slot, `Invalid ${path}: expected a finite ${base === 'INTEGER' ? 'integer' : 'number'} for ${displayType}, got ${describeValue(value)}.`);
      if (!Number.isFinite(num)) throw invalidSlot(slot, `Invalid ${path}: expected a finite number for ${displayType}, got ${String(num)}.`);
      if (base === 'INTEGER' && !Number.isInteger(num)) throw invalidSlot(slot, `Invalid ${path}: expected an integer for ${displayType}, got ${num}.`);
      validateNumericConstraint(num, constraintType, path, slot);
      return;
    }
    case 'BOOLEAN':
      if (typeof value === 'boolean' || (typeof value === 'string' && /^\.[TF]\.$/i.test(value.trim()))) return;
      throw invalidSlot(slot, `Invalid ${path}: expected a boolean (true/false or STEP ".T."/".F.") for ${displayType}, got ${describeValue(value)}.`);
    case 'LOGICAL':
      if (typeof value === 'boolean' || (typeof value === 'string' && /^\.[TFU]\.$/i.test(value.trim()))) return;
      throw invalidSlot(slot, `Invalid ${path}: expected a logical value (true/false or STEP ".T."/".F."/".U.") for ${displayType}, got ${describeValue(value)}.`);
    case 'STRING':
      if (typeof value === 'string' || isLiteralMarker(value)) return;
      throw invalidSlot(slot, `Invalid ${path}: expected a string for ${displayType}, got ${describeValue(value)}.`);
    case 'BINARY':
      if (typeof value === 'string') return;
      throw invalidSlot(slot, `Invalid ${path}: expected a STEP binary string for ${displayType}, got ${describeValue(value)}.`);
  }
}

function validateNumericConstraint(num: number, constraintType: string | null, path: string, slot: SlotContext): void {
  switch (constraintType) {
    case 'IfcPositiveLengthMeasure':
    case 'IfcPositivePlaneAngleMeasure':
    case 'IfcPositiveRatioMeasure':
    case 'IfcPositiveInteger':
      if (!(num > 0)) throw invalidSlot(slot, `Invalid ${path}: ${num} is not valid for ${constraintType} (must be > 0).`);
      return;
    case 'IfcNonNegativeLengthMeasure':
      if (!(num >= 0)) throw invalidSlot(slot, `Invalid ${path}: ${num} is not valid for ${constraintType} (must be >= 0).`);
      return;
    case 'IfcNormalisedRatioMeasure':
      if (!(num >= 0 && num <= 1)) throw invalidSlot(slot, `Invalid ${path}: ${num} is not valid for ${constraintType} (must be between 0 and 1).`);
      return;
    case 'IfcDimensionCount':
      if (!Number.isInteger(num) || num < 1 || num > 3) throw invalidSlot(slot, `Invalid ${path}: ${num} is not valid for IfcDimensionCount (must be 1, 2, or 3).`);
      return;
    default:
      return;
  }
}
