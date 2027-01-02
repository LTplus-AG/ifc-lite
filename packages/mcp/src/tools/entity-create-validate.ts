/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Positional attribute validation and SELECT normalization for MCP
 * `entity_create` (#16210 Repair 1).
 *
 * Runs BEFORE `StoreEditor.addEntity` / overlay writes:
 *  - rejects surplus positional attributes beyond the entity's schema layout;
 *  - rejects omission (`null`/`undefined`/`"$"`) or missing slots for mandatory
 *    (`!optional`) attributes, and permits `"*"` ONLY on attributes redeclared
 *    as `DERIVE` in EXPRESS;
 *  - validates dot-wrapped STEP enums, 1D/2D collection bounds (including
 *    `IfcCartesianPointList3D` 3-component rows), constrained numeric measures
 *    (preserving exact integer digits beyond `Number.MAX_SAFE_INTEGER`),
 *    typed entity references, and SELECT membership;
 *  - normalizes `[typeName, value]` SELECT tuples and explicit `IFCTYPE(...)`
 *    tokens into `{ typed: { type, value } }` markers while refusing aggregate
 *    defined-type SELECT members that `StepExporter` cannot serialize.
 */

import { isCompleteStepNumericLiteral, largeIntegerDigits } from '@ifc-lite/data';
import { decodeStepStringLiteral, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { IfcAttributeValue } from '@ifc-lite/mutations';
import type { SchemaRegistry } from '@ifc-lite/parser';
import {
  describeValue, EXPRESS_PRIMITIVES, flattenSelect, innerBoundsForSlot, invalidInput, invalidSlot,
  isDerivedAttributeForSlot, matchSelectMember, own, resolveDefinedType, validateEntityRef,
  type AttributeMetadata, type EffectiveEntityLookup, type ResolvedCreateEntity, type SlotContext,
} from './entity-create-schema.js';

const AGGREGATE_TYPE_RE = /^(?:LIST|ARRAY|SET|BAG)\s*(?:\[(\d+):(\d+|\?)\])?\s+OF\s+(\w+)$/i;
const EXACT_INT_RE = /^[+-]?\d+$/;
const NUMERIC_BASES = new Set(['REAL', 'NUMBER', 'INTEGER']);
function hasZeroBinaryPadding(digits: string): boolean {
  const unused = Number.parseInt(digits[0], 16);
  const payload = digits.slice(1);
  return payload.length === 0 ? unused === 0 : (Number.parseInt(payload[0], 16) & ((0xf << (4 - unused)) & 0xf)) === 0;
}

const isOmitted = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '$');
const isDerived = (v: unknown): boolean => typeof v === 'string' && v.trim() === '*';
const isRealMarker = (v: unknown): v is { real: number } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && 'real' in v && typeof (v as { real: unknown }).real === 'number';
const isLiteralMarker = (v: unknown): v is { literal: string } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && 'literal' in v && typeof (v as { literal: unknown }).literal === 'string';
function isTypedMarker(v: unknown): v is { typed: { type: string; value: unknown } } {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !('typed' in v)) return false;
  const inner = (v as { typed: unknown }).typed;
  return typeof inner === 'object' && inner !== null && !Array.isArray(inner)
    && typeof (inner as { type?: unknown }).type === 'string' && 'value' in inner;
}
function isAggregateDefinedType(typeName: string, registry: SchemaRegistry): boolean {
  const underlying: string | undefined = own(registry.types, typeName);
  return underlying !== undefined && AGGREGATE_TYPE_RE.test(underlying);
}
function previewEnumValues(allowed: readonly string[]): string {
  return allowed.length <= 8
    ? allowed.map((v) => `.${v}.`).join(', ')
    : `${allowed.slice(0, 6).map((v) => `.${v}.`).join(', ')}, ... (${allowed.length} total)`;
}

/** Validate all positional attributes and return normalized `IfcAttributeValue[]` ready for staging. */
export function validateAndNormalizeCreateAttributes(
  entity: ResolvedCreateEntity, attrs: readonly unknown[], lookup: EffectiveEntityLookup,
): IfcAttributeValue[] {
  const { canonical: entityType, registry, attributes: declaredAttributes, inheritanceChain } = entity;
  if (attrs.length > declaredAttributes.length) {
    throw invalidInput(
      `Too many positional attributes for ${entityType}: expected at most ${declaredAttributes.length}, got ${attrs.length}.`,
      { type: entityType, expectedMax: declaredAttributes.length, received: attrs.length },
    );
  }
  const out: IfcAttributeValue[] = [];
  for (let i = 0; i < declaredAttributes.length; i++) {
    const attr: AttributeMetadata = declaredAttributes[i];
    const supplied = i < attrs.length;
    const value: unknown = supplied ? attrs[i] : undefined;
    const slot: SlotContext = { entityType, inheritanceChain, attrName: attr.name, index: i, expectedType: attr.type, registry, lookup };
    const path = `${entityType}.${attr.name} (attribute ${i})`;
    if (isDerived(value)) {
      if (!isDerivedAttributeForSlot(slot)) {
        throw invalidSlot(slot, `Invalid ${path}: "*" is only valid on attributes redeclared as DERIVE in EXPRESS; ${entityType}.${attr.name} is not derived.`);
      }
      out.push('*');
      continue;
    }
    if (isOmitted(value)) {
      if (!supplied && isDerivedAttributeForSlot(slot)) {
        out.push('*');
        continue;
      }
      if (!attr.optional) throw invalidSlot(slot, `Missing required attribute ${path}: ${attr.name} (${attr.type}) is mandatory and cannot be omitted.`);
      out.push(value === null || value === undefined ? null : '$');
      continue;
    }
    if (attr.isArray || attr.isList || attr.isSet) {
      const maxRaw: unknown = attr.arrayBounds?.[1];
      out.push(validateCollection(value, attr.type, attr.arrayBounds?.[0], typeof maxRaw === 'number' ? maxRaw : undefined, path, slot));
    } else {
      out.push(validateTypeValue(value, attr.type, path, slot));
    }
  }
  return out;
}

function validateCollection(
  value: unknown, elementType: string, minItems: number | undefined, maxItems: number | undefined,
  path: string, slot: SlotContext,
): IfcAttributeValue[] {
  if (!Array.isArray(value)) throw invalidSlot(slot, `Invalid ${path}: expected a list of ${elementType}, got ${describeValue(value)}.`);
  if (minItems !== undefined && value.length < minItems) {
    throw invalidSlot(slot, `Invalid ${path}: expected at least ${minItems} item(s) of ${elementType}, got ${value.length}.`);
  }
  if (maxItems !== undefined && value.length > maxItems) {
    throw invalidSlot(slot, `Invalid ${path}: expected at most ${maxItems} item(s) of ${elementType}, got ${value.length}.`);
  }
  const normalized: IfcAttributeValue[] = [];
  for (let k = 0; k < value.length; k++) {
    const item: unknown = value[k];
    const itemPath = `${slot.entityType}.${slot.attrName}[${k}] (attribute ${slot.index})`;
    if (item === null || item === undefined || (typeof item === 'string' && item.trim() === '$')) {
      throw invalidSlot(slot, `Invalid ${itemPath}: list elements cannot be null or "$".`);
    }
    normalized.push(validateTypeValue(item, elementType, itemPath, slot));
  }
  return normalized;
}

function validateTypeValue(value: unknown, rawType: string, path: string, slot: SlotContext): IfcAttributeValue {
  if (rawType.endsWith('[]')) {
    const [innerMin, innerMax] = innerBoundsForSlot(slot);
    return validateCollection(value, rawType.slice(0, -2), innerMin, innerMax, path, slot);
  }
  const typeName = rawType.replace(/\(.*$/, '').trim();
  const { registry } = slot;
  const enumValues = own(registry.enums, typeName);
  if (enumValues !== undefined) return validateEnum(value, typeName, enumValues, path, slot);
  if (own(registry.selects, typeName) !== undefined) return validateSelect(value, typeName, path, slot);
  if (own(registry.entities, typeName) !== undefined) return validateEntityRef(value, typeName, [typeName], path, slot);
  const definedUnderlying: string | undefined = own(registry.types, typeName);
  if (definedUnderlying !== undefined) {
    const agg = AGGREGATE_TYPE_RE.exec(definedUnderlying);
    if (agg) {
      const min = agg[1] !== undefined ? Number.parseInt(agg[1], 10) : undefined;
      const max = agg[2] !== undefined && agg[2] !== '?' ? Number.parseInt(agg[2], 10) : undefined;
      return validateCollection(value, agg[3], min, max, path, slot);
    }
    const { base, constraintType } = resolveDefinedType(typeName, registry);
    if (base !== null) return validatePrimitive(value, base, typeName, constraintType, path, slot);
  }
  const upper = typeName.toUpperCase();
  if (EXPRESS_PRIMITIVES.has(upper)) return validatePrimitive(value, upper, typeName, null, path, slot);
  return value as IfcAttributeValue;
}

function validateEnum(value: unknown, enumName: string, allowed: readonly string[], path: string, slot: SlotContext): string {
  const preview = previewEnumValues(allowed);
  const example = allowed[0] ?? 'NOTDEFINED';
  if (typeof value !== 'string') {
    throw invalidSlot(slot, `Invalid ${path}: expected a dot-wrapped STEP enum literal for ${enumName} (e.g. ".${example}."), got ${describeValue(value)}. Valid values: ${preview}.`);
  }
  const trimmed = value.trim();
  const dotted = /^\.([A-Za-z][A-Za-z0-9_]*)\.$/.exec(trimmed);
  if (dotted) {
    if (allowed.includes(dotted[1].toUpperCase())) return value;
    throw invalidSlot(slot, `Invalid ${path}: "${trimmed}" is not a valid ${enumName} value. Valid STEP enum values: ${preview}.`);
  }
  const bare = trimmed.replace(/^'+|'+$/g, '').toUpperCase();
  if (allowed.includes(bare)) {
    throw invalidSlot(slot, `Invalid ${path}: ${JSON.stringify(value)} is a plain string, not a STEP enum literal — STEP writes un-dotted strings as quoted text. Use dot-wrapped enum syntax ".${bare}." (valid ${enumName} values: ${preview}).`);
  }
  throw invalidSlot(slot, `Invalid ${path}: ${JSON.stringify(value)} is not a valid STEP enum literal for ${enumName}. STEP enums must be dot-wrapped (e.g. ".${example}."). Valid values: ${preview}.`);
}

function rejectUnsupportedAggregateSelect(member: string, selectName: string, hasNumericLeaf: boolean, path: string, slot: SlotContext): void {
  if (hasNumericLeaf && isAggregateDefinedType(member, slot.registry)) {
    throw invalidSlot(
      slot,
      `Invalid ${path}: aggregate-valued SELECT member ${member} is not supported in ${selectName} (the STEP exporter cannot serialize array-valued defined types in this slot).`,
    );
  }
}

function toTypedMarker(member: string, checked: IfcAttributeValue, path: string, slot: SlotContext): IfcAttributeValue {
  if (typeof checked === 'string' || typeof checked === 'number' || typeof checked === 'boolean') return { typed: { type: member, value: checked } };
  if (isRealMarker(checked)) return { typed: { type: member, value: checked.real } };
  if (isLiteralMarker(checked)) return { typed: { type: member, value: checked.literal } };
  if (Array.isArray(checked) && checked.every((v): v is number => typeof v === 'number')) return { typed: { type: member, value: checked } };
  throw invalidSlot(slot, `Invalid ${path}: unsupported inner value for typed SELECT member ${member}.`);
}

function parseExplicitTypedString(
  raw: string, selectName: string, otherMembers: readonly string[], hasNumericLeaf: boolean, path: string, slot: SlotContext,
): IfcAttributeValue | undefined {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/.exec(raw.trim());
  if (!match) return undefined;
  const [, rawType, rawInner] = match;
  const member = matchSelectMember(rawType, otherMembers);
  if (member === undefined) {
    if (/^IFC[A-Z0-9_]+$/i.test(rawType)) throw invalidSlot(slot, `Invalid ${path}: "${rawType}" is not a valid member of ${selectName}.`);
    return undefined;
  }
  rejectUnsupportedAggregateSelect(member, selectName, hasNumericLeaf, path, slot);
  const inner = rawInner.trim();
  const { base } = resolveDefinedType(member, slot.registry);
  let parsed: unknown = inner;
  if (base === 'STRING') {
    if (!inner.startsWith("'") || /[\r\n]/.test(inner) || stepStringLiteralEnd(inner, 0) !== inner.length) {
      throw invalidSlot(slot, `Invalid ${path}: ${JSON.stringify(raw)} must wrap a single-quoted STEP string for ${member}.`);
    }
    parsed = decodeStepStringLiteral(inner.slice(1, -1));
  }
  return toTypedMarker(member, validateTypeValue(parsed, member, path, slot), path, slot);
}

function matchingDefinedLeaves(otherMembers: readonly string[], families: readonly string[], registry: SchemaRegistry): string[] {
  for (const family of families) {
    const matches: string[] = [];
    for (const member of otherMembers) {
      if (resolveDefinedType(member, registry).base === family) matches.push(member);
    }
    if (matches.length > 0) return matches;
  }
  return [];
}

function validateSelect(value: unknown, selectName: string, path: string, slot: SlotContext): IfcAttributeValue {
  const { entityMembers, otherMembers } = flattenSelect(selectName, slot.registry);
  if (otherMembers.length === 0) return validateEntityRef(value, selectName, entityMembers, path, slot);
  const hasNumericLeaf = otherMembers.some((m) => {
    const base = resolveDefinedType(m, slot.registry).base;
    return base !== null && NUMERIC_BASES.has(base);
  });

  if (typeof value === 'string' && /^#\d+$/.test(value.trim())) {
    if (entityMembers.length > 0) return validateEntityRef(value, selectName, entityMembers, path, slot);
    throw invalidSlot(slot, `Invalid ${path}: ${selectName} does not accept entity references (got ${JSON.stringify(value)}).`);
  }
  if (isTypedMarker(value)) {
    const member = matchSelectMember(value.typed.type, otherMembers);
    if (!member) throw invalidSlot(slot, `Invalid ${path}: typed value "${value.typed.type}" is not a valid member of ${selectName}.`);
    rejectUnsupportedAggregateSelect(member, selectName, hasNumericLeaf, path, slot);
    return toTypedMarker(member, validateTypeValue(value.typed.value, member, path, slot), path, slot);
  }
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') {
    const member = matchSelectMember(value[0], otherMembers);
    if (member) {
      rejectUnsupportedAggregateSelect(member, selectName, hasNumericLeaf, path, slot);
      return toTypedMarker(member, validateTypeValue(value[1], member, path, slot), path, slot);
    }
  }
  if (typeof value === 'string') {
    const explicit = parseExplicitTypedString(value, selectName, otherMembers, hasNumericLeaf, path, slot);
    if (explicit !== undefined) return explicit;
  }
  if (typeof value === 'number' || isRealMarker(value) || (typeof value === 'string' && isCompleteStepNumericLiteral(value.trim()))) {
    const matches = matchingDefinedLeaves(otherMembers, ['REAL', 'NUMBER', 'INTEGER'], slot.registry);
    if (matches.length === 1) return validateTypeValue(value, matches[0], path, slot);
    if (matches.length > 1) {
      throw invalidSlot(slot, `Invalid ${path}: bare number ${describeValue(value)} is ambiguous for ${selectName}. Pass a typed value such as ["${matches[0]}", ${describeValue(value)}] or {"typed":{"type":"${matches[0]}","value":${describeValue(value)}}}.`);
    }
  }
  if (typeof value === 'boolean' || (typeof value === 'string' && /^\.[TFU]\.$/i.test(value.trim()))) {
    const families = typeof value === 'string' && value.trim().toUpperCase() === '.U.' ? ['LOGICAL'] : ['BOOLEAN', 'LOGICAL'];
    const matches = matchingDefinedLeaves(otherMembers, families, slot.registry);
    if (matches.length === 1) return validateTypeValue(value, matches[0], path, slot);
  }
  if (typeof value === 'string' || isLiteralMarker(value)) {
    const matches = matchingDefinedLeaves(otherMembers, ['STRING', 'BINARY'], slot.registry);
    if (matches.length === 1) {
      return toTypedMarker(matches[0], validateTypeValue(value, matches[0], path, slot), path, slot);
    }
    if (matches.length > 1 && hasNumericLeaf) {
      throw invalidSlot(slot, `Invalid ${path}: bare string ${describeValue(value)} is ambiguous for ${selectName}. Pass a typed value such as ["IfcLabel", ${describeValue(value)}] or {"typed":{"type":"IfcLabel","value":${describeValue(value)}}}.`);
    }
  }
  if (!hasNumericLeaf) {
    for (const member of otherMembers) {
      try { return validateTypeValue(value, member, path, slot); } catch (err) {
        if (!(err instanceof Error) || err.name !== 'ToolExecutionError') throw err;
      }
    }
  }
  throw invalidSlot(slot, `Invalid ${path}: ${describeValue(value)} is not a valid value for ${selectName}.`);
}

function validatePrimitive(
  value: unknown, base: string, displayType: string, constraintType: string | null, path: string, slot: SlotContext,
): IfcAttributeValue {
  switch (base) {
    case 'INTEGER':
    case 'NUMBER':
    case 'REAL': {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if ((base === 'INTEGER' || base === 'NUMBER') && EXACT_INT_RE.test(trimmed)) {
          validateBigIntConstraint(BigInt(trimmed), constraintType, path, slot);
          return largeIntegerDigits(trimmed) !== null ? trimmed : Number(trimmed);
        }
        if (base === 'INTEGER') {
          throw invalidSlot(slot, `Invalid ${path}: expected an integer for ${displayType}, got ${describeValue(value)}.`);
        }
        if (!isCompleteStepNumericLiteral(trimmed)) {
          throw invalidSlot(slot, `Invalid ${path}: expected a finite number for ${displayType}, got ${describeValue(value)}.`);
        }
        const num = Number(trimmed);
        if (!Number.isFinite(num)) throw invalidSlot(slot, `Invalid ${path}: expected a finite number for ${displayType}, got ${describeValue(value)}.`);
        validateNumericConstraint(num, constraintType, path, slot);
        return num;
      }
      const num = typeof value === 'number' ? value : (base !== 'INTEGER' && isRealMarker(value) ? value.real : Number.NaN);
      if (typeof value !== 'number' && !(base !== 'INTEGER' && isRealMarker(value))) {
        throw invalidSlot(slot, `Invalid ${path}: expected a finite ${base === 'INTEGER' ? 'integer' : 'number'} for ${displayType}, got ${describeValue(value)}.`);
      }
      if (!Number.isFinite(num)) throw invalidSlot(slot, `Invalid ${path}: expected a finite number for ${displayType}, got ${String(num)}.`);
      if (base === 'INTEGER' && (!Number.isInteger(num) || Math.abs(num) >= 1e21)) {
        throw invalidSlot(slot, `Invalid ${path}: expected an exact integer below 1e21 for ${displayType}, got ${num}.`);
      }
      validateNumericConstraint(num, constraintType, path, slot);
      return isRealMarker(value) ? value : num;
    }
    case 'BOOLEAN':
      if (typeof value === 'boolean' || (typeof value === 'string' && /^\.[TF]\.$/i.test(value.trim()))) return value;
      throw invalidSlot(slot, `Invalid ${path}: expected a boolean (true/false or STEP ".T."/".F.") for ${displayType}, got ${describeValue(value)}.`);
    case 'LOGICAL':
      if (typeof value === 'boolean' || (typeof value === 'string' && /^\.[TFU]\.$/i.test(value.trim()))) return value;
      throw invalidSlot(slot, `Invalid ${path}: expected a logical value (true/false or STEP ".T."/".F."/".U.") for ${displayType}, got ${describeValue(value)}.`);
    case 'STRING': {
      if (isLiteralMarker(value)) return value;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed === '*' || trimmed === '$' || /^#\d+$/.test(trimmed) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) {
          return { literal: value };
        }
        return value;
      }
      throw invalidSlot(slot, `Invalid ${path}: expected a string for ${displayType}, got ${describeValue(value)}.`);
    }
    case 'BINARY': {
      if (typeof value === 'string') {
        const match = /^\s*(?:"([0-3][0-9A-F]*)"|([0-3][0-9A-F]*))\s*$/i.exec(value);
        const digits = match ? (match[1] ?? match[2]).toUpperCase() : null;
        if (digits !== null && hasZeroBinaryPadding(digits)) return `"${digits}"`;
      }
      throw invalidSlot(slot, `Invalid ${path}: expected a STEP binary literal (e.g. "0FF") for ${displayType}, got ${describeValue(value)}.`);
    }
    default:
      return value as IfcAttributeValue;
  }
}

function validateBigIntConstraint(val: bigint, constraintType: string | null, path: string, slot: SlotContext): void {
  switch (constraintType) {
    case 'IfcPositiveLengthMeasure':
    case 'IfcPositivePlaneAngleMeasure':
    case 'IfcPositiveRatioMeasure':
    case 'IfcPositiveInteger':
      if (!(val > 0n)) throw invalidSlot(slot, `Invalid ${path}: ${val} is not valid for ${constraintType} (must be > 0).`);
      return;
    case 'IfcNonNegativeLengthMeasure':
      if (!(val >= 0n)) throw invalidSlot(slot, `Invalid ${path}: ${val} is not valid for ${constraintType} (must be >= 0).`);
      return;
    case 'IfcNormalisedRatioMeasure':
      if (!(val >= 0n && val <= 1n)) throw invalidSlot(slot, `Invalid ${path}: ${val} is not valid for ${constraintType} (must be between 0 and 1).`);
      return;
    case 'IfcDimensionCount':
      if (val < 1n || val > 3n) throw invalidSlot(slot, `Invalid ${path}: ${val} is not valid for IfcDimensionCount (must be 1, 2, or 3).`);
      return;
    default:
      return;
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
