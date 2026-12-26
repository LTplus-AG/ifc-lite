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

import { IFC_ENTITY_NAMES, isCompleteStepNumericLiteral } from '@ifc-lite/data';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { ifc4Registry } from './ifc4-registry.js';
import type { IfcAttributeValue, SchemaRegistry } from '@ifc-lite/parser';
import { resolveExpressBase, serializeSlotValue, serializeTypedMarker, type SlotForm } from './step-serialization.js';

function isSelectType(type: string, registry: SchemaRegistry = ifc4Registry()): boolean {
  return Object.prototype.hasOwnProperty.call(registry.selects, type);
}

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

// Memoized, per registry, `ENTITY` → Map<slotIndex, { select: selectName; isAggregate: boolean }>
// for scalar and 1D-aggregate SELECT slots.
interface SelectSlotEntry { readonly select: string; readonly isAggregate: boolean }
const selectSlotCache = new WeakMap<SchemaRegistry, Map<string, Map<number, SelectSlotEntry>>>();

function getSelectSlots(entityType: string, registry: SchemaRegistry = ifc4Registry()): Map<number, SelectSlotEntry> {
  let cache = selectSlotCache.get(registry);
  if (!cache) selectSlotCache.set(registry, (cache = new Map()));
  const key = entityType.toUpperCase();
  const cached = cache.get(key);
  if (cached) return cached;
  const slots = new Map<number, SelectSlotEntry>();
  const canonical = IFC_ENTITY_NAMES[key] ?? entityType;
  const entity = Object.prototype.hasOwnProperty.call(registry.entities, canonical)
    ? registry.entities[canonical]
    : undefined;
  const attrs = entity?.allAttributes ?? entity?.attributes ?? [];
  attrs.forEach((attr, i) => {
    const baseName = attr.type.replace(/\[\]/g, '');
    if (isSelectType(baseName, registry)) {
      const isAggregate = Boolean(attr.isArray || attr.isList || attr.isSet || attr.type !== baseName);
      slots.set(i, { select: baseName, isAggregate });
    }
  });
  cache.set(key, slots);
  return slots;
}

/**
 * Serialize a parser/room 2-tuple `['IFCTYPE', value]` (e.g. `['IFCPARAMETERVALUE', 1.5]`,
 * `['IFCMONETARYMEASURE', 5]`, `['IFCLINEINDEX', [1, 2]]`) when `type` names a
 * declared defined-type member of `selectName` (#15350). Returns `null` otherwise.
 */
function serializeSelectTuple(
  selectName: string,
  value: unknown,
  registry: SchemaRegistry,
  form?: SlotForm,
): string | null {
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string') return null;
  let upper = value[0].trim().toUpperCase();
  if (!upper.startsWith('IFC')) upper = `IFC${upper}`;
  const member = getSelectMembers(selectName, registry).find(
    (m) => m.toUpperCase() === upper && isDefinedType(m, registry),
  );
  if (!member) return null;
  return serializeTypedMarker(member, value[1] as string | number | boolean | number[], form);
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
  const slot = getSelectSlots(entityType, registry).get(index);
  if (slot === undefined) return null;
  if (slot.isAggregate) {
    if (!Array.isArray(value)) return null;
    if (!value.some((item) => Array.isArray(item) && item.length === 2 && typeof item[0] === 'string')) {
      return null;
    }
    const parts: string[] = [];
    for (const item of value) {
      let bad = false;
      const itemForm = form?.reject
        ? { ...form, reject: (x: unknown, r?: string) => { bad = true; form.reject?.(x, r); } }
        : form;
      const tupleToken = serializeSelectTuple(slot.select, item, registry, itemForm);
      if (bad) return '$';
      if (tupleToken !== null) {
        parts.push(tupleToken);
      } else {
        const part = serializeSlotValue(item, itemForm ?? {}, true);
        if (bad) return '$';
        parts.push(part);
      }
    }
    return `(${parts.join(',')})`;
  }
  const tupleToken = serializeSelectTuple(slot.select, value, registry, form);
  if (tupleToken !== null) return tupleToken;
  if (!isQualifiableScalar(value)) return null;
  const member = qualifyingMember(slot.select, value, registry);
  if (member === null) return null;
  return serializeTypedMarker(member, value, form);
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
  const slot = getSelectSlots(entityType, registry).get(index);
  if (slot === undefined || slot.isAggregate) return { kind: 'not-numeric-select' };
  const selectName = slot.select;
  const leaves = getSelectDefinedLeaves(selectName, registry);
  let hasNumeric = false;
  let hasBoolOrLogical = false;
  for (const base of leaves.values()) {
    if (NUMERIC_BASES.has(base)) hasNumeric = true;
    if (base === 'BOOLEAN' || base === 'LOGICAL') hasBoolOrLogical = true;
  }
  if (!hasNumeric) return { kind: 'not-numeric-select' };

  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '$') return { kind: 'written', token: '$' };
  if (trimmed === '*') return { kind: 'written', token: '*' };
  if (/^#\d+$/.test(trimmed)) {
    return selectHasEntityMember(selectName, registry)
      ? { kind: 'written', token: trimmed.replace(/^#0+(?=\d)/, '#') }
      : { kind: 'rejected', reason: invalidSelectMember(value, selectName) };
  }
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
