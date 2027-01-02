/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-aware detection of REAL-typed STEP attribute slots.
 *
 * ISO 10303-21 requires a REAL-typed attribute (`IfcLengthMeasure` and every
 * other `<real>`-backed defined type) to carry a decimal point — `450.`, never
 * `450`. A bare JavaScript number is ambiguous at the value level (it could be
 * an `IfcInteger`), so `serializeStepValue` defaults to emitting whole numbers
 * as STEP INTEGER literals. That default silently produces strict-invalid files
 * whenever a whole number lands in a REAL slot — the natural
 * `setPositionalAttribute(profId, 3, 450)` call, `addEntity` args, and the
 * geometry the in-store builders emit themselves (millimetre models round to
 * whole numbers, making this the common case). See LTplus-AG/ifc-lite#1839.
 *
 * The slot's declared type is statically known from the schema registry, so we
 * resolve it once per (entity, version) and force a REAL literal on those slots
 * at serialization time — no caller change, no `{ real }` marker required.
 */

import type { IfcAttributeValue, SchemaRegistry } from '@ifc-lite/parser';
import { getAttributeNamesForSchema, getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { IFC_ENTITY_NAMES, getAttributeXsdTypes } from '@ifc-lite/data';
import { schemaAttributeNames } from './schema-attribute-names.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { resolveExpressBase, serializeSlotValue } from './step-serialization.js';
import { noteSlot, type NoteWhole, type RoundedSlots } from './rounded-records.js';
import { serializeAuthoredSelectSlot } from './select-qualification.js';

/** Told of an attribute edit or creation slot that was not written, and why. */
export type OnSlotRejected = (attrName: string, reason: string) => void;

/** The reason a numeric slot refuses a non-numeric value (#15053, #15069). */
export function notANumberReason(value: unknown, real: boolean): string {
  return `${JSON.stringify(value)} is not a number and the slot ${real ? 'is REAL-typed' : 'holds numbers only'}`;
}

/**
 * True for the write-only `{ real }` / `{ typed }` markers — an explicit caller
 * intent that bypasses ordinary slot formatting after SELECT qualification.
 */
export function isTypedMarker(value: IfcAttributeValue): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    ('real' in value || 'typed' in value || 'literal' in value)
  );
}

/** True for `{ literal }` (`stepString`): quoted text that is never valid in a numeric slot (#15069). */
export function isLiteralMarker(value: IfcAttributeValue): value is { literal: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'literal' in value;
}

/** Check simple quantities before marker formatting or slot rounding (#14820). */
export function negativeQuantitySlot(entityType: string, index: number, value: IfcAttributeValue): string | undefined {
  if (index !== 3) return;
  const upper = entityType.toUpperCase();
  if (!/^IFCQUANTITY(LENGTH|AREA|VOLUME|COUNT|WEIGHT|TIME)$/.test(upper)) return;
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? 'real' in value ? value.real : 'typed' in value ? value.typed.value : undefined
    : value;
  if (typeof raw !== 'string' && typeof raw !== 'number') return;
  const n = Number(raw);
  if (n < 0) return `${n} is negative, and ${IFC_ENTITY_NAMES[upper]} must be at least 0`;
}

/**
 * Serialize one positional attribute slot to its STEP token, composing the
 * schema-aware passes in priority order:
 *   1. an explicit `{ real }` / `{ typed }` marker wins outright;
 *   2. a SELECT slot auto-qualifies an unambiguous bare value (`IFCBOOLEAN(.T.)`);
 *   3. otherwise a REAL-backed slot forces a decimal point (#1839);
 *   4. otherwise the default value serialization.
 */
export function serializeAttributeSlot(
  entityType: string,
  index: number,
  value: IfcAttributeValue,
  version: IfcSchemaVersion,
  note?: NoteWhole,
  countSchema?: IfcSchemaVersion,
  onRejected?: OnSlotRejected,
): string {
  const reason = negativeQuantitySlot(entityType, index, value);
  if (reason) {
    onRejected?.(schemaAttributeNames(entityType, version)[index] ?? String(index), reason);
    return '$';
  }
  const form = { note, registry: typeRegistry(version, countSchema) };
  // Shared STEP log parity (#14981) preserves bare booleans in the initial
  // IFC2X3 IfcAppliedValue.AppliedValue slot. Keep positional edits strict.
  if (version === 'IFC2X3' && entityType.toUpperCase() === 'IFCAPPLIEDVALUE' && index === 2 && typeof value === 'boolean') {
    return serializeSlotValue(value, form);
  }
  const qualified = serializeAuthoredSelectSlot(entityType, index, value, form);
  if (qualified.kind === 'written') return qualified.token;
  if (qualified.kind === 'rejected') {
    onRejected?.(schemaAttributeNames(entityType, version)[index] ?? String(index), qualified.reason);
    return '$';
  }
  if (isTypedMarker(value) && !isLiteralMarker(value)) return serializeSlotValue(value, form);
  const real = getRealTypedSlots(entityType, version).has(index);
  const whole = getWholeTypedSlots(entityType, version, countSchema).has(index);
  const number = !whole && !real && getWholeTypedSlots(entityType, version, 'IFC4X3').has(index);
  const binaryDepth = !real && !whole && !number ? getBinaryTypedSlots(entityType, version).get(index) : undefined;
  const pending: Array<[unknown, string | null]> = [];
  let rejected: { value: unknown } | undefined;
  let token: string;
  try {
    token = serializeSlotValue(value, {
      ...form,
      note: note ? (given, digits) => pending.push([given, digits]) : undefined,
      real,
      whole,
      number,
      binaryDepth,
      reject: (bad) => { if (!rejected) rejected = { value: bad }; },
    });
  } catch (error) {
    // Name the record the unwritable value came from (#5217).
    throw new Error(`${entityType} attribute ${index}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (rejected) {
    const name = schemaAttributeNames(entityType, version)[index] ?? String(index);
    if (binaryDepth !== undefined) {
      const reason = `${JSON.stringify(rejected.value)} is not a valid STEP BINARY literal`;
      if (!onRejected) throw new Error(`${entityType}.${name}: ${reason}`);
      onRejected(name, reason);
      return '$';
    }
    onRejected?.(name, notANumberReason(rejected.value, real));
    return '$';
  }
  for (const [given, digits] of pending) note?.(given, digits);
  return token;
}

/**
 * Map the exporter's schema tag to the version the attribute XSD index is keyed
 * by. `IFC4X3_ADD2` is not an exporter tag; `IFC5` has no bundled XSD table.
 * REAL-vs-INTEGER of a geometry slot is version-invariant, so any unmapped tag
 * falls back to IFC4 — a slot missing from that version simply won't be forced.
 */
function toDataSchemaVersion(v: IfcSchemaVersion): 'IFC2X3' | 'IFC4' | 'IFC4X3' {
  switch (v) {
    case 'IFC2X3':
      return 'IFC2X3';
    case 'IFC4X3':
      return 'IFC4X3';
    case 'IFC4':
      return 'IFC4';
    default:
      return 'IFC4';
  }
}

// Memoized `version|ENTITY` → set of positional slot indices that are
// unambiguously REAL-backed. Keyed by upper-case type so `IfcColumn`/`IFCCOLUMN`
// collapse to one entry.
const realSlotCache = new Map<string, Set<number>>();

/** Whether `type` is a REAL/NUMBER primitive or defined type (or aggregate of one) in `registry`. */
function isRealDeclaredType(type: string, registry: SchemaRegistry): boolean {
  const member = type.replace(/(\[\])+$/, '');
  const upper = member.toUpperCase();
  if (upper === 'REAL' || upper === 'NUMBER') return true;
  const base = resolveExpressBase(member, registry);
  if (base === 'REAL' || base === 'NUMBER') return true;
  const aggregate = /^(?:LIST|ARRAY|SET|BAG)\b.* OF (\w+)$/.exec(registry.types[member] ?? '');
  return aggregate !== null && isRealDeclaredType(aggregate[1], registry);
}

/**
 * The set of zero-based positional attribute indices on `entityType` whose
 * declared type is unambiguously REAL-backed: `xs:double`, and NOT also
 * `xs:integer` unless the schema declares a REAL type there. An index that
 * admits an integer — a genuine `SELECT(IfcInteger, IfcReal)` — stays out of
 * the set: it is truly ambiguous, and the explicit `{ real }` marker is the
 * caller's way to disambiguate it.
 *
 * Returns an empty set for entities the registry does not know (vendor
 * extensions, unmapped schema), preserving the historical default there.
 */
export function getRealTypedSlots(entityType: string, version: IfcSchemaVersion): Set<number> {
  const dataVersion = toDataSchemaVersion(version);
  const upperType = entityType.toUpperCase();
  const key = `${dataVersion}|${upperType}`;
  const cached = realSlotCache.get(key);
  if (cached) return cached;

  // The names in the order of the file's own schema: IFC2X3 has another
  // attribute in some places (#14967). A class that schema does not have
  // resolves across the bundled schemas.
  const names = getAttributeNamesForSchema(entityType, dataVersion);
  const canonical = IFC_ENTITY_NAMES[upperType] ?? entityType;
  let registry = getSchemaRegistryForVersion(dataVersion);
  let declared = registry.entities[canonical]?.allAttributes;
  if (!declared) {
    // A class absent from `dataVersion` resolved `names` across bundled schemas;
    // read its declared attribute types from the schema that defines it (#15069).
    for (const fallback of ['IFC4X3', 'IFC4', 'IFC2X3'] as const) {
      if (fallback === dataVersion) continue;
      const alt = getSchemaRegistryForVersion(fallback);
      if (alt.entities[canonical]?.allAttributes) {
        registry = alt;
        declared = alt.entities[canonical].allAttributes;
        break;
      }
    }
  }
  const slots = new Set<number>();
  for (let i = 0; i < names.length; i++) {
    const xsd = getAttributeXsdTypes(dataVersion, upperType, names[i]);
    if (!xsd?.includes('xs:double')) continue;
    const own = declared?.[i];
    // The XSD table also lists `xs:integer` for some lengths, such as the Width of an L profile (#14996).
    if (!xsd.includes('xs:integer') || (own && resolveExpressBase(own.type, registry) === 'REAL')) {
      // Only genuinely REAL/NUMBER-backed slots belong here: XSD also lists `xs:double` for
      // entity/SELECT/STRING slots (`IfcOffsetCurveByDistances.OffsetValues`,
      // `Ifc*Texture.Parameter`, IFC4X3 point-list refs, #14985, #15069).
      if (own && !isRealDeclaredType(own.type, registry)) continue;
      slots.add(i);
    }
  }
  realSlotCache.set(key, slots);
  return slots;
}

/**
 * The schema registry of `version` when it differs from IFC4 (`IFC2X3` and
 * `IFC4X3`), or when `countSchema` is `IFC4X3`. Used for `{ typed }` values
 * (`IFC4X3` made `IfcCountMeasure` an INTEGER, #15053) and SELECT
 * auto-qualification (`IFC2X3` boundary-condition slots are plain REAL
 * measures, not SELECTs, #14981). Undefined falls back to IFC4.
 */
export function typeRegistry(version: IfcSchemaVersion, countSchema = version): SchemaRegistry | undefined {
  return version === 'IFC2X3' || version === 'IFC4X3' || countSchema === 'IFC4X3'
    ? registryWithCounts(version, countSchema)
    : undefined;
}

const countRegistries = new Map<string, SchemaRegistry>();

/**
 * The registry of `version`, with `IfcCountMeasure` as `countSchema` declares
 * it. A converted file has its attributes in the order of the source, but the
 * finished file decides whether a count is whole (#15053).
 */
function registryWithCounts(version: IfcSchemaVersion, countSchema: IfcSchemaVersion): SchemaRegistry {
  const [schema, counts] = [toDataSchemaVersion(version), toDataSchemaVersion(countSchema)];
  const registry = getSchemaRegistryForVersion(schema);
  if (schema === counts) return registry;
  const key = `${schema}|${counts}`;
  let combined = countRegistries.get(key);
  if (!combined) {
    const { IfcCountMeasure } = getSchemaRegistryForVersion(counts).types;
    countRegistries.set(key, combined = { ...registry, types: { ...registry.types, IfcCountMeasure } });
  }
  return combined;
}

/** Whether `type` is INTEGER in `registry`, or a list of them: `IfcPositiveInteger[]`, `LIST [3:4] OF INTEGER`. */
function wholeForm(type: string, isList: boolean, registry: SchemaRegistry): 'scalar' | 'list' | null {
  const member = type.replace(/(\[\])+$/, '');
  if (member.toUpperCase() === 'INTEGER' || resolveExpressBase(member, registry) === 'INTEGER') {
    return isList || member !== type ? 'list' : 'scalar';
  }
  const aggregate = /^(?:LIST|ARRAY|SET|BAG)\b.* OF (\w+)$/.exec(registry.types[member] ?? '');
  return aggregate && wholeForm(aggregate[1], true, registry);
}

const wholeSlotCache = new Map<string, ReadonlyMap<number, 'scalar' | 'list'>>();

/**
 * The slots of `entityType` that `version` declares as INTEGER
 * (`IfcOwnerHistory.CreationDate`, IFC4X3's `IfcQuantityCount.CountValue`) or as
 * a list of them, nested or not (`IfcSite.RefLatitude`, `CoordIndex`): a
 * fraction there is rounded (#14819). Read from the schema of the file, as the
 * XSD types also allow a dateTime or a REAL for some. A count follows `countSchema`.
 */
export function getWholeTypedSlots(entityType: string, version: IfcSchemaVersion, countSchema = version): ReadonlyMap<number, 'scalar' | 'list'> {
  const key = `${version}|${countSchema}|${entityType.toUpperCase()}`;
  const cached = wholeSlotCache.get(key);
  if (cached) return cached;
  const registry = registryWithCounts(version, countSchema);
  const entity = registry.entities[IFC_ENTITY_NAMES[entityType.toUpperCase()] ?? entityType];
  const slots = new Map<number, 'scalar' | 'list'>();
  (entity?.allAttributes ?? entity?.attributes ?? []).forEach(({ type, isArray, isList, isSet }, i) => {
    const form = wholeForm(type, isArray || isList || isSet, registry);
    if (form) slots.set(i, form);
  });
  wholeSlotCache.set(key, slots);
  return slots;
}

const binarySlotCache = new Map<string, ReadonlyMap<number, number>>();

/** Nesting depth (`0` = scalar, `1` = 1D list, …) when `type` is BINARY in `registry`, else `null`. */
function binaryDepthOf(type: string, isCollection: boolean, registry: SchemaRegistry): number | null {
  const brackets = (type.match(/\[\]/g) ?? []).length;
  const ownDepth = brackets + (isCollection ? 1 : 0);
  const member = type.replace(/(\[\])+$/, '').replace(/\(.*$/, '').trim();
  if (member.toUpperCase() === 'BINARY' || resolveExpressBase(member, registry) === 'BINARY') {
    return ownDepth;
  }
  const aggregate = /^(?:LIST|ARRAY|SET|BAG)\b.* OF ([A-Za-z0-9_()[\]]+)$/.exec(registry.types[member] ?? '');
  if (!aggregate) return null;
  const inner = binaryDepthOf(aggregate[1], true, registry);
  return inner === null ? null : ownDepth + inner;
}

/**
 * Map of zero-based positional attribute index → nesting depth (`0` = scalar,
 * `1` = 1D list, …) for attributes on `entityType` whose declared type in
 * `version` is `BINARY` / `IfcBinary` (e.g. `IfcBlobTexture.RasterCode` → `0`,
 * `IfcPixelTexture.Pixel` → `1`).
 */
export function getBinaryTypedSlots(entityType: string, version: IfcSchemaVersion): ReadonlyMap<number, number> {
  const dataVersion = toDataSchemaVersion(version);
  const upperType = entityType.toUpperCase();
  const key = `${dataVersion}|${upperType}`;
  const cached = binarySlotCache.get(key);
  if (cached) return cached;

  const canonical = IFC_ENTITY_NAMES[upperType] ?? entityType;
  let registry = getSchemaRegistryForVersion(dataVersion);
  let declared = registry.entities[canonical]?.allAttributes ?? registry.entities[canonical]?.attributes;
  if (!declared) {
    for (const fallback of ['IFC4X3', 'IFC4', 'IFC2X3'] as const) {
      if (fallback === dataVersion) continue;
      const alt = getSchemaRegistryForVersion(fallback);
      const altAttrs = alt.entities[canonical]?.allAttributes ?? alt.entities[canonical]?.attributes;
      if (altAttrs) {
        registry = alt;
        declared = altAttrs;
        break;
      }
    }
  }
  const slots = new Map<number, number>();
  declared?.forEach(({ type, isArray, isList, isSet }, i) => {
    const depth = binaryDepthOf(type, Boolean(isArray || isList || isSet), registry);
    if (depth !== null) slots.set(i, depth);
  });
  binarySlotCache.set(key, slots);
  return slots;
}

/**
 * Serialize a full positional attribute list for an entity to a STEP body,
 * schema-aware per slot (SELECT qualification + REAL forcing). Used for
 * freshly-emitted overlay entities (`addEntity`, the in-store builders) whose
 * numbers never pass through a source token.
 */
export function serializeEntityArgs(
  entityType: string,
  values: readonly IfcAttributeValue[],
  version: IfcSchemaVersion,
  rounded?: RoundedSlots,
  countSchema?: IfcSchemaVersion,
  onRejected?: OnSlotRejected,
): string {
  return values.map((value, i) => noteSlot(rounded, i, (note) => serializeAttributeSlot(entityType, i, value, version, note, countSchema, onRejected))).join(',');
}
