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
import type { IfcSchemaVersion } from './schema-converter.js';
import { resolveExpressBase, serializeSlotValue } from './step-serialization.js';
import { noteSlot, type NoteWhole, type RoundedSlots } from './rounded-records.js';
import { serializeQualifiedSelectSlot } from './select-qualification.js';

/**
 * True for the write-only `{ real }` / `{ typed }` markers — an explicit caller
 * intent that `serializeStepValue` handles directly and that must bypass the
 * schema-driven SELECT/REAL inference below.
 */
export function isTypedMarker(value: IfcAttributeValue): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    ('real' in value || 'typed' in value || 'literal' in value)
  );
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
): string {
  const form = { note, registry: typeRegistry(version, countSchema) };
  if (isTypedMarker(value)) return serializeSlotValue(value, form);
  const qualified = serializeQualifiedSelectSlot(entityType, index, value, form);
  if (qualified !== null) return qualified;
  try {
    return serializeSlotValue(value, {
      ...form, real: getRealTypedSlots(entityType, version).has(index), whole: getWholeTypedSlots(entityType, version, countSchema).has(index),
    });
  } catch (error) {
    // Name the record the unwritable value came from (#5217).
    throw new Error(`${entityType} attribute ${index}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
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
  const registry = getSchemaRegistryForVersion(dataVersion);
  const { entities, selects } = registry;
  const declared = entities[IFC_ENTITY_NAMES[upperType] ?? entityType]?.allAttributes;
  const slots = new Set<number>();
  for (let i = 0; i < names.length; i++) {
    const xsd = getAttributeXsdTypes(dataVersion, upperType, names[i]);
    if (!xsd?.includes('xs:double')) continue;
    const own = declared?.[i];
    // The XSD table also lists `xs:integer` for some lengths, such as the Width of an L profile (#14996).
    if (!xsd.includes('xs:integer') || (own && resolveExpressBase(own.type, registry) === 'REAL')) {
      // The XSD writes the numbers of a point list in place; in STEP the slot is a reference to it. A list
      // of such records stays refused, as one edit by name cannot give a list.
      // A scalar SELECT slot needs a member type name (`IFCLENGTHMEASURE(1.5)`), never a bare REAL (#14985).
      if (own && !own.isList && !own.isSet && !own.isArray
        && (Object.hasOwn(entities, own.type) || Object.hasOwn(selects, own.type))) continue;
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
): string {
  return values.map((value, i) => noteSlot(rounded, i, (note) => serializeAttributeSlot(entityType, i, value, version, note, countSchema))).join(',');
}
