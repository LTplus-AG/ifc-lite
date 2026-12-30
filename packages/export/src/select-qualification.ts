/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-driven auto-qualification of SELECT-typed STEP attribute slots.
 *
 * ISO 10303-21 requires a SELECT member that is a defined type (not an entity
 * instance) to be TYPE-QUALIFIED: a boolean in an `IfcTranslationalStiffnessSelect`
 * slot must serialize as `IFCBOOLEAN(.T.)`, not a bare `.T.`; a length in an
 * `IfcSizeSelect` slot as `IFCLENGTHMEASURE(3.)`. A bare token is non-conformant
 * — strict validators reject it and even ifc-lite's own reader loses the member
 * type on round-trip. See the follow-up on LTplus-AG/ifc-lite#1839.
 *
 * The declared type of each slot is statically known from the schema registry.
 * When a bare JS value maps UNAMBIGUOUSLY to exactly one defined-type member of
 * the slot's SELECT (a boolean → the sole BOOLEAN member; a number → the sole
 * REAL member), we emit the qualified token automatically — no caller change.
 * A genuinely ambiguous slot (a number in `IfcValue`, which has 100+ REAL
 * members) is left for the caller's explicit `{ typed }` marker to resolve.
 *
 * Consults `form?.registry` (the file's own schema registry) and falls back to
 * IFC4 (`SCHEMA_REGISTRY`) when no registry is supplied. IFC2X3 and IFC4
 * disagree on whether several slots are `SELECT`s (notably the four structural
 * boundary-condition classes, which are plain REAL measures in IFC2X3 and
 * `SELECT`s in IFC4, #14981); an entity the active registry does not know is
 * not auto-qualified.
 */

import { getSelectSlots, isOptionalSlot, isSelectType } from './select-slot-schema.js';
import { isCompleteStepNumericLiteral } from '@ifc-lite/data';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { ifc4Registry } from './ifc4-registry.js';
import type { IfcAttributeValue, SchemaRegistry } from '@ifc-lite/parser';
import { resolveExpressBase, serializeTypedMarker, type SlotForm } from './step-serialization.js';

function isDefinedType(type: string, registry: SchemaRegistry = ifc4Registry()): boolean {
  return Object.prototype.hasOwnProperty.call(registry.types, type);
}

/**
 * Every member of `selectName` that is not itself a select (nested selects
 * flattened), in `registry`'s order: defined types and entities alike.
 */
export function getSelectMembers(selectName: string, registry: SchemaRegistry = ifc4Registry()): string[] {
  const members: string[] = [];
  const seen = new Set<string>();
  const walk = (sel: string): void => {
    if (seen.has(sel)) return;
    seen.add(sel);
    for (const member of registry.selects[sel] ?? []) {
      if (isSelectType(member, registry)) walk(member);
      else members.push(member);
    }
  };
  walk(selectName);
  return members;
}

// Memoized, per registry, `selectName` → Map<memberTypeName, expressBase> over
// the select's DEFINED-TYPE leaves (recursing nested selects; entity members
// are skipped — they serialize as `#ref`, never qualified).
const selectLeafCache = new WeakMap<SchemaRegistry, Map<string, Map<string, string>>>();

/**
 * `selectName` → its DEFINED-TYPE leaves, mapped to the EXPRESS primitive each
 * bottoms out in (`IfcText` → `STRING`, `IfcLengthMeasure` → `REAL`). Nested
 * selects are flattened; entity members are skipped (they serialize as `#ref`
 * and are never type-qualified).
 *
 * Exported for `declared-property-type.ts`, which asks the same question of
 * `IfcValue` for a different reason: not "which member does this bare value
 * imply" but "is this token a member at all, and does it agree with the value".
 * One walk, one cache, one definition of what a qualifiable member is.
 */
export function getSelectDefinedLeaves(selectName: string, registry: SchemaRegistry = ifc4Registry()): Map<string, string> {
  let cache = selectLeafCache.get(registry);
  if (!cache) selectLeafCache.set(registry, (cache = new Map()));
  const cached = cache.get(selectName);
  if (cached) return cached;
  const leaves = new Map<string, string>();
  for (const member of getSelectMembers(selectName, registry)) {
    // An entity member is not qualifiable; an aggregate-typed one has no base.
    if (!isDefinedType(member, registry)) continue;
    const base = resolveExpressBase(member, registry);
    if (base) leaves.set(member, base);
  }
  cache.set(selectName, leaves);
  return leaves;
}

/**
 * A value that could stand in for a defined-type SELECT member: a bare boolean,
 * finite number, or plain string. Entity references (`#5`), null/derived
 * markers (`$`/`*`), and enum tokens (`.X.`) are entity/other members and are
 * never qualified.
 */
function isQualifiableScalar(value: IfcAttributeValue): value is boolean | number | string {
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '$' || t === '*') return false;
    if (/^#\d+$/.test(t)) return false;
    if (/^\.[A-Za-z0-9_]+\.$/.test(t)) return false;
    return true;
  }
  return false;
}

// Ordered EXPRESS-primitive preference for each JS value class. A boolean is an
// IfcBoolean before an IfcLogical; a number is a REAL measure before an integer.
function preferredBases(value: boolean | number | string): string[] {
  if (typeof value === 'boolean') return ['BOOLEAN', 'LOGICAL'];
  if (typeof value === 'number') return ['REAL', 'NUMBER', 'INTEGER'];
  return ['STRING', 'BINARY'];
}

/**
 * The single defined-type member of `selectName` that `value` unambiguously maps
 * to (e.g. `IfcBoolean` for a boolean in `IfcTranslationalStiffnessSelect`), or
 * `null` when zero or more-than-one members match — the ambiguous case the
 * `{ typed }` marker exists for.
 */
function qualifyingMember(
  selectName: string,
  value: boolean | number | string,
  registry: SchemaRegistry = ifc4Registry(),
): string | null {
  const leaves = getSelectDefinedLeaves(selectName, registry);
  if (leaves.size === 0) return null;
  for (const family of preferredBases(value)) {
    const matches: string[] = [];
    for (const [type, base] of leaves) {
      if (base === family) matches.push(type);
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null; // ambiguous within the preferred family
  }
  return null;
}

/**
 * Emit the type-qualified STEP token for a SELECT slot when it can be resolved
 * unambiguously from the schema, else `null` (the caller falls back to the
 * default / REAL-forcing serializer). `entityType` may be PascalCase or the
 * upper STEP form; `index` is the zero-based positional slot.
 */
export function serializeQualifiedSelectSlot(
  entityType: string,
  index: number,
  value: IfcAttributeValue,
  form?: SlotForm,
): string | null {
  const registry = form?.registry ?? ifc4Registry();
  const selectName = getSelectSlots(entityType, registry).get(index);
  if (selectName === undefined) return null;
  if (!isQualifiableScalar(value)) return null;
  const member = qualifyingMember(selectName, value, registry);
  if (member === null) return null;
  return serializeTypedMarker(member, value, form);
}

/**
 * An unqualified number in a measure SELECT needs the same decision as a
 * named edit (#14996). Keep a positional string's own text member when one
 * exists, even if its content looks numeric.
 */
export function serializeAuthoredSelectSlot(
  entityType: string, index: number, value: IfcAttributeValue, form: SlotForm,
): NamedSelectResult {
  const registry = form.registry ?? ifc4Registry();
  const select = getSelectSlots(entityType, registry).get(index);
  if (!select) return { kind: 'not-numeric-select' };
  // Some other SELECTs admit aggregate members (e.g. IfcPropertySetDefinitionSet).
  // Only measure SELECTs here require a primitive or entity alternative.
  if (value !== null && (typeof value === 'boolean' || Array.isArray(value)
    || (typeof value === 'object' && 'typed' in value)
    || (typeof value === 'string' && /^\.[A-Z0-9_]+\.$/i.test(value.trim())))) {
    const leaves = getSelectDefinedLeaves(select, registry);
    if ([...leaves.values()].some(base => NUMERIC_BASES.has(base))) {
      if (typeof value === 'string' || typeof value === 'boolean') {
        return serializeNamedSelectSlot(entityType, index, typeof value === 'boolean' ? (value ? '.T.' : '.F.') : value, form);
      }
      if (Array.isArray(value)) return { kind: 'rejected', reason: invalidSelectMember('list', select) };
      const { type, value: inner } = value.typed;
      const upper = type.toUpperCase();
      const token = upper.startsWith('IFC') ? upper : 'IFC' + upper;
      // Preserve the writer's hard failure for a malformed STEP identifier.
      if (!/^IFC[A-Z][A-Z0-9_]*$/.test(token)) return { kind: 'not-numeric-select' };
      const member = [...leaves.keys()].find(name => name.toUpperCase() === token);
      if (!member || Array.isArray(inner)) return { kind: 'rejected', reason: invalidSelectMember(type, select) };
      const base = leaves.get(member)!;
      if ((base === 'BOOLEAN' || base === 'LOGICAL') && typeof inner === 'string'
        && !/^(?:true|false|t|f|0|1|\.[tf]\.)$/i.test(inner.trim())
        && !(base === 'LOGICAL' && /^(?:unknown|u|\.u\.)$/i.test(inner.trim()))) {
        return { kind: 'rejected', reason: invalidSelectMember(inner, select) };
      }
      // Let the typed writer throw its shared STEP error for non-finite
      // conversions (#7679). Only reject coercible but invalid inputs here.
      if (NUMERIC_BASES.has(base) && Number.isFinite(Number(inner))
        && (typeof inner === 'boolean' || !isCompleteStepNumericLiteral(String(inner).trim()))) {
        return { kind: 'rejected', reason: invalidSelectMember(String(inner), select) };
      }
      return { kind: 'written', token: serializeTypedMarker(member, inner, form) };
    }
  }
  if (typeof value === 'string') {
    const reference = selectReference(value, select, registry);
    if (reference) return reference;
  }
  // REAL specifies a number format, not a SELECT member. A quoted literal
  // must remain text even when it looks like a reference, number or sentinel.
  if (value && typeof value === 'object' && 'literal' in value) {
    const leaves = [...getSelectDefinedLeaves(select, registry)];
    const strings = leaves.filter(([, base]) => base === 'STRING');
    if (strings.length === 1) {
      return { kind: 'written', token: serializeTypedMarker(strings[0][0], value.literal, form) };
    }
    if (!strings.length && leaves.some(([, base]) => NUMERIC_BASES.has(base))) {
      return { kind: 'rejected', reason: invalidSelectMember(value.literal, select) };
    }
    return { kind: 'not-numeric-select' };
  }
  if (value && typeof value === 'object' && 'real' in value) {
    // IfcValue preserves explicit REAL markers in the shared step-log format
    // (#14996, positional-typed-markers). Narrow measure SELECTs still need a member.
    if (select === 'IfcValue') return { kind: 'not-numeric-select' };
    value = value.real;
  }
  const token = serializeQualifiedSelectSlot(entityType, index, value, form);
  if (token !== null) return { kind: 'written', token };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return serializeNamedSelectSlot(entityType, index, String(value), form);
  }
  if (typeof value === 'string' && isQualifiableScalar(value)) {
    const bases = [...getSelectDefinedLeaves(select, registry).values()];
    if (!bases.some(b => b === 'STRING' || b === 'BINARY')) {
      return serializeNamedSelectSlot(entityType, index, value, form);
    }
  }
  return { kind: 'not-numeric-select' };
}

const NUMERIC_BASES = new Set(['REAL', 'NUMBER', 'INTEGER']);
const BOOLEAN_TRUE = new Set(['.T.', 'TRUE']);
const BOOLEAN_FALSE = new Set(['.F.', 'FALSE']);
const LOGICAL_UNKNOWN = new Set(['.U.', 'UNKNOWN']);

export type NamedSelectResult =
  | { kind: 'not-numeric-select' }
  | { kind: 'written'; token: string }
  | { kind: 'rejected'; reason: string };

/** Reason when a bare number cannot pick among several measure members of a SELECT (#14985). */
export function needsSelectMemberType(value: string, selectName: string): string {
  return `${JSON.stringify(value)} needs a member type for ${selectName}`;
}

/** Reason when a value does not name or fit any member of a SELECT (#14985). */
export function invalidSelectMember(value: string, selectName: string): string {
  return `${JSON.stringify(value)} is not a valid member of ${selectName}`;
}

/** Whether `selectName` in `registry` admits at least one entity reference member. */
function selectHasEntityMember(selectName: string, registry: SchemaRegistry): boolean {
  return getSelectMembers(selectName, registry).some((member) =>
    Object.prototype.hasOwnProperty.call(registry.entities, member));
}

function selectReference(value: string, selectName: string, registry: SchemaRegistry): NamedSelectResult | null {
  const trimmed = value.trim();
  if (!/^#\d+$/.test(trimmed)) return null;
  return selectHasEntityMember(selectName, registry)
    ? { kind: 'written', token: trimmed.replace(/^#0+(?=\d)/, '#') }
    : { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
}

function parseExplicitSelectToken(
  selectName: string,
  value: string,
  trimmed: string,
  leaves: ReadonlyMap<string, string>,
  form?: SlotForm,
): Exclude<NamedSelectResult, { kind: 'not-numeric-select' }> | null {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/.exec(trimmed);
  if (!match) return null;
  const [, rawType, rawInner] = match;
  const upperType = rawType.toUpperCase();
  let matched: [string, string] | undefined;
  for (const entry of leaves) {
    if (entry[0].toUpperCase() === upperType) {
      matched = entry;
      break;
    }
  }
  if (!matched) {
    return /^IFC[A-Z0-9_]+$/.test(upperType)
      ? { kind: 'rejected', reason: invalidSelectMember(value, selectName) }
      : null;
  }
  const [member, base] = matched;
  const inner = rawInner.trim();
  if (base === 'REAL' || base === 'NUMBER' || base === 'INTEGER') {
    if (!isCompleteStepNumericLiteral(inner)) return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
    const numberValue = Number(inner);
    if (!Number.isFinite(numberValue)) return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
    return { kind: 'written', token: serializeTypedMarker(member, base === 'REAL' ? numberValue : inner, form) };
  }
  if (base === 'BOOLEAN' || base === 'LOGICAL') {
    const up = inner.toUpperCase();
    if (BOOLEAN_TRUE.has(up)) return { kind: 'written', token: `${upperType}(.T.)` };
    if (BOOLEAN_FALSE.has(up)) return { kind: 'written', token: `${upperType}(.F.)` };
    if (base === 'LOGICAL' && LOGICAL_UNKNOWN.has(up)) return { kind: 'written', token: `${upperType}(.U.)` };
    return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
  }
  if (base === 'STRING') {
    return inner.startsWith("'") && !/[\r\n]/.test(inner) && stepStringLiteralEnd(inner, 0) === inner.length
      ? { kind: 'written', token: `${upperType}(${inner})` }
      : { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
  }
  if (base === 'BINARY') {
    return /^"[0-3][0-9A-F]*"$/i.test(inner)
      ? { kind: 'written', token: `${upperType}(${inner.toUpperCase()})` }
      : { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
  }
  return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
}

/**
 * Serialize a named string edit into a scalar SELECT slot that admits measure /
 * numeric defined types (#14985). Emits a type-qualified STEP token when the
 * member is unambiguous or explicitly supplied (`IFCPARAMETERVALUE(1.5)`), an
 * entity reference when the SELECT admits entities, or refuses with a reason so
 * the caller keeps the old value and warns.
 */
export function serializeNamedSelectSlot(
  entityType: string,
  index: number,
  value: string,
  form?: SlotForm,
): NamedSelectResult {
  const registry = form?.registry ?? ifc4Registry();
  const selectName = getSelectSlots(entityType, registry).get(index);
  if (selectName === undefined) return { kind: 'not-numeric-select' };
  const leaves = getSelectDefinedLeaves(selectName, registry);
  let hasNumeric = false;
  let hasBoolOrLogical = false;
  let hasText = false;
  for (const base of leaves.values()) {
    if (base === 'STRING' || base === 'BINARY') hasText = true;
    if (NUMERIC_BASES.has(base)) hasNumeric = true;
    if (base === 'BOOLEAN' || base === 'LOGICAL') hasBoolOrLogical = true;
  }
  if (!hasNumeric) return { kind: 'not-numeric-select' };

  const trimmed = value.trim();
  // Blank text clears an optional measure. A required one has no unset form.
  if (trimmed === '' && !hasText && !isOptionalSlot(entityType, index, registry)) {
    return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
  }
  if (trimmed === '' || trimmed === '$') return { kind: 'written', token: '$' };
  if (trimmed === '*') return { kind: 'written', token: '*' };
  const reference = selectReference(value, selectName, registry);
  if (reference) return reference;
  const explicit = parseExplicitSelectToken(selectName, value, trimmed, leaves, form);
  if (explicit !== null) return explicit;

  if (isCompleteStepNumericLiteral(trimmed)) {
    const numberValue = Number(trimmed);
    if (!Number.isFinite(numberValue)) return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
    const member = qualifyingMember(selectName, numberValue, registry);
    if (member === null) return { kind: 'rejected', reason: needsSelectMemberType(value, selectName) };
    return { kind: 'written', token: serializeTypedMarker(member, numberValue, form) };
  }

  const upper = trimmed.toUpperCase();
  if (hasBoolOrLogical || upper === '.T.' || upper === '.F.' || upper === '.U.') {
    if (BOOLEAN_TRUE.has(upper) || BOOLEAN_FALSE.has(upper)) {
      const boolValue = BOOLEAN_TRUE.has(upper);
      const member = qualifyingMember(selectName, boolValue, registry);
      if (member !== null) return { kind: 'written', token: serializeTypedMarker(member, boolValue, form) };
      return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
    }
    if (LOGICAL_UNKNOWN.has(upper)) {
      const logicals = [...leaves].filter(([, base]) => base === 'LOGICAL').map(([type]) => type);
      if (logicals.length === 1) return { kind: 'written', token: `${logicals[0].toUpperCase()}(.U.)` };
      return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
    }
  }

  if (isQualifiableScalar(value)) {
    const member = qualifyingMember(selectName, value, registry);
    if (member !== null) return { kind: 'written', token: serializeTypedMarker(member, value, form) };
  }
  return { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
}
