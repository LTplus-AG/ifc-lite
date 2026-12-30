/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Row-matching strategies for `CsvConnector` (#5167 task 3.1), split into a
 * sibling module so `csv-connector.ts` stays within its module-size budget.
 *
 * The index built here replaces a full linear scan of every entity FOR EVERY
 * CSV ROW (`O(rows × entities)`, ~2.5 billion comparisons for a 5k-row CSV
 * against a 500k-entity model) with one scan of the entities that builds a
 * `Map<string, number[]>` once per `import`/`preview`/`match` call, reused
 * across every row (`O(entities + rows)`).
 */

import type { EntityTable } from '@ifc-lite/data';
import { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView } from './mutable-property-view.js';
import { iterateEffectiveEntityIds } from './effective-entity-enumeration.js';
import {
  createdEntityStringAttribute,
  resolveSourceTypeName,
  sourceEntityStringAttribute,
} from './created-entity-attributes.js';
import type { ModelSchema } from './schema-attribute-names.js';
import type { PropertyValue } from './types.js';
import { cellNumberKey, isNumberType, storedNumberKeys, unclaimed, type PrintedNumber } from './csv-number-key.js';
import { PARSE_INVALID, parseValue } from './csv-parse-value.js';

/** A parsed CSV row. */
export interface CsvRow {
  [column: string]: string;
}

/** Match strategy for linking CSV rows to IFC entities. */
export type MatchStrategy =
  | { type: 'globalId'; column: string }
  | { type: 'expressId'; column: string }
  | { type: 'name'; column: string }
  /** Match on the IFC `Tag` attribute — the usual join key from a scheduling
   *  or fabrication spreadsheet (assembly/fabrication mark). */
  | { type: 'tag'; column: string }
  | { type: 'property'; psetName: string; propName: string; column: string };

/** Result of matching a CSV row to entities. */
export interface MatchResult {
  row: CsvRow;
  rowIndex: number;
  matchedEntityIds: number[];
  confidence: number; // 0-1, how confident the match is
  warnings?: string[];
}

/** Minimal string table shape `CsvConnector` is constructed with. */
type StringLookup = { get(idx: number): string } | null;

/**
 * Built once per `import`/`preview`/`match` call and reused across every
 * row. `index` maps a canonicalized match key to every entity express id
 * carrying it. `valueType` is only meaningful for the `property` strategy
 * (see {@link buildPropertyIndex}) and defaults to `String` otherwise.
 * `columnMissing` distinguishes "this CSV has no such column at all" from
 * "the cell in an existing column is blank", so the caller can warn once
 * instead of once per row.
 */
interface MatchContext {
  index: Map<string, number[]>;
  /**
   * Every distinct `PropertyValueType` the indexed property was stored under.
   * A pset property is not guaranteed to carry one type across entities, so a
   * single captured type would canonicalize an unrelated value into the same
   * key — an Integer `1` and a String `"01"` both becoming `"1"`.
   */
  valueTypes: PropertyValueType[];
  columnMissing: boolean;
}

/** Index key that keeps values of different declared types apart. */
function typedKey(type: PropertyValueType, canonical: string): string {
  return `${type}\u0000${canonical}`;
}

function addToIndex(index: Map<string, number[]>, key: string, expressId: number): void {
  const list = index.get(key);
  if (list) list.push(expressId);
  else index.set(key, [expressId]);
}

/**
 * Canonical string form of a typed property value. Used both to build the
 * `property` index (from the model's own stored values) and to key a
 * CSV cell parsed via {@link parseValue} against it, so e.g. a Boolean
 * property compares `"yes"` against `true` semantically instead of by raw
 * string identity. Numbers have their own keys, see csv-number-key.ts.
 */
function canonicalPropertyKey(value: PropertyValue, type: PropertyValueType): string {
  switch (type) {
    case PropertyValueType.Boolean:
    case PropertyValueType.Logical:
      return value ? 'true' : 'false';
    case PropertyValueType.List:
      // Preserve member boundaries (including literal semicolons) while comparing
      // scalar members as text across JSON arrays and semicolon-delimited cells.
      return JSON.stringify(Array.isArray(value) ? value : [value], (_, member: unknown) =>
        Array.isArray(member) ? member : String(member));
    default:
      return String(value);
  }
}

/** The key a CSV cell looks up as `type`; null for a value of that type that no stored one can equal. */
function cellKey(cell: string, type: PropertyValueType): string | null | typeof PARSE_INVALID {
  if (isNumberType(type)) return cellNumberKey(cell, type);
  const parsed = parseValue(cell, type);
  return parsed === PARSE_INVALID ? PARSE_INVALID : canonicalPropertyKey(parsed, type);
}

/**
 * Effective root attribute (`GlobalId`, `Name`, or `Tag`) for a source entity
 * in export precedence (retype, positional override including `null` clear,
 * queued named edit, else base column). `EntityTable.getTag` is optional
 * (server-parsed stores only, #1765); when absent, only an overlay edit can
 * supply a Tag match.
 */
function resolveSourceAttribute(
  entities: EntityTable,
  mutationView: MutablePropertyView,
  strings: StringLookup,
  row: number,
  expressId: number,
  attribute: 'GlobalId' | 'Name' | 'Tag',
  schemaVersion?: ModelSchema,
): string {
  const baseValue = attribute === 'GlobalId'
    ? (strings?.get(entities.globalId[row]) || '')
    : attribute === 'Name'
      ? (strings?.get(entities.name[row]) || '')
      : (entities.getTag?.(expressId) ?? '');
  return sourceEntityStringAttribute(
    mutationView,
    expressId,
    () => resolveSourceTypeName(entities, row, expressId),
    attribute,
    baseValue,
    schemaVersion,
  );
}

/** No parsed index here: `CsvConnector` holds only the `EntityTable`. */
const NO_INDEX = { byType: new Map<string, readonly number[]>(), byId: { get: () => undefined } };

/**
 * The session's effective candidates (#5198, #5249): every `EntityTable` row
 * except a tombstoned entity, plus every overlay-created entity, from the
 * shared effective-entity iterator with the table's rows as its source
 * domain. No match strategy, including one added later, can then match a
 * deleted entity or miss a created one. Deletion is overlay-only and never
 * written back to the table, which is why enumerating the table directly got
 * both directions wrong. `rowOf` answers the column row of a source entity,
 * and `undefined` for an overlay-created one, which has no row.
 */
function effectiveCandidates(
  entities: EntityTable,
  mutationView: MutablePropertyView,
): { ids: number[]; rowOf(expressId: number): number | undefined } {
  const rows = new Map<number, number>();
  entities.expressId.forEach((expressId, row) => rows.set(expressId, row));
  const ids = Array.from(
    iterateEffectiveEntityIds({ entityIndex: NO_INDEX, entities }, mutationView, undefined, rows.keys()),
    ({ expressId }) => expressId,
  );
  return { ids, rowOf: (expressId) => rows.get(expressId) };
}

function buildSimpleIndex(
  entities: EntityTable,
  mutationView: MutablePropertyView,
  strings: StringLookup,
  strategy: Extract<MatchStrategy, { type: 'globalId' | 'expressId' | 'name' | 'tag' }>,
  schemaVersion?: ModelSchema,
): Map<string, number[]> {
  const index = new Map<string, number[]>();
  const { ids, rowOf } = effectiveCandidates(entities, mutationView);
  for (const expressId of ids) {
    const row = rowOf(expressId);
    // No table row means overlay-created: its keys come from its authored
    // attributes, with queued attribute edits applied.
    const created = row === undefined
      ? (typeof mutationView.readNewEntity === 'function' ? mutationView.readNewEntity(expressId) : mutationView.getNewEntity(expressId))
      : null;
    let key: string;
    switch (strategy.type) {
      case 'globalId':
        key = created
          ? createdEntityStringAttribute(mutationView, created, 'GlobalId', schemaVersion)
          : resolveSourceAttribute(entities, mutationView, strings, row!, expressId, 'GlobalId', schemaVersion);
        break;
      case 'expressId':
        key = String(expressId);
        break;
      case 'name':
        key = (created
          ? createdEntityStringAttribute(mutationView, created, 'Name', schemaVersion)
          : resolveSourceAttribute(entities, mutationView, strings, row!, expressId, 'Name', schemaVersion)).toLowerCase();
        break;
      case 'tag':
        key = created
          ? createdEntityStringAttribute(mutationView, created, 'Tag', schemaVersion)
          : resolveSourceAttribute(entities, mutationView, strings, row!, expressId, 'Tag', schemaVersion);
        break;
    }
    if (key) addToIndex(index, key, expressId);
  }
  return index;
}

/**
 * Index the `property` strategy over the model ONCE. `getForEntity` returns
 * property sets with pending mutations already applied — the correct read
 * path (see `MutablePropertyView.getForEntity`'s own docs) — and, critically,
 * this loop visits EVERY property set carrying `psetName`, not just the
 * first: an entity can carry a TYPE pset and an OCCURRENCE pset that share a
 * name (two distinct `IfcRelDefinesByProperties` relations). `@ifc-lite/data`
 * has no per-instance identity for same-named sets, so `psets.find(s =>
 * s.name === X)` silently sees only the first one.
 * `@ifc-lite/query`'s `findPropertyInSets`/`findAllPropertiesInSets` encode
 * this exact "scan every same-named set" contract, but `@ifc-lite/mutations`
 * does not depend on `@ifc-lite/query` (see AGENTS.md's package-dependency
 * rule) — so this is that contract's from-scratch equivalent, kept in sync
 * by intent rather than import. See `scripts/check-pset-name-find*.mjs`.
 *
 * The strategy names a (psetName, propName) pair, not a type, so every declared
 * type found is returned as `valueTypes`, and a CSV cell is tried as each.
 */
function buildPropertyIndex(
  entities: EntityTable,
  mutationView: MutablePropertyView,
  strategy: Extract<MatchStrategy, { type: 'property' }>
): { index: Map<string, number[]>; valueTypes: PropertyValueType[] } {
  const index = new Map<string, number[]>();
  const valueTypes = new Set<PropertyValueType>();
  const printedNumbers: PrintedNumber[] = [];

  // Request only the target pset when the view supports named on-demand reads.
  const readOptions = { asked: (name: string) => name === strategy.psetName };
  for (const expressId of effectiveCandidates(entities, mutationView).ids) {
    const psets = mutationView.getForEntity(expressId, undefined, readOptions);
    // Scan every same-named set (type + occurrence), deduplicating identical
    // keys per entity without allocating a Set for 0- or 1-hit entities.
    let firstKey: string | undefined;
    let keyed: Set<string> | undefined;
    for (const pset of psets) {
      if (pset.name !== strategy.psetName) continue;
      for (const prop of pset.properties) {
        if (prop.name !== strategy.propName) continue;
        if (prop.value === null || prop.value === undefined) continue;
        valueTypes.add(prop.type);
        // Keyed by the property's OWN declared type, never the first one seen.
        const { exact, printed } = isNumberType(prop.type) ? storedNumberKeys(prop.value)
          : { exact: canonicalPropertyKey(prop.value, prop.type), printed: null };
        if (printed !== null) printedNumbers.push({ type: prop.type, printed, expressId });
        const key = typedKey(prop.type, exact);
        if (firstKey === undefined) firstKey = key;
        else if (key === firstKey) continue;
        else if (keyed?.has(key)) continue;
        else (keyed ??= new Set([firstKey])).add(key);
        addToIndex(index, key, expressId);
      }
    }
  }
  for (const { type, printed, expressId } of unclaimed(printedNumbers, (kind, key) => index.has(typedKey(kind, key)))) {
    const key = typedKey(type, printed);
    if (index.get(key)?.at(-1) !== expressId) addToIndex(index, key, expressId);
  }

  return {
    index,
    valueTypes: valueTypes.size > 0 ? [...valueTypes] : [PropertyValueType.String],
  };
}

/**
 * Build the (once per call) match index plus the missing-column flag for
 * `strategy`. Only the index the given strategy actually needs is built —
 * never all five.
 */
export function buildMatchContext(
  entities: EntityTable,
  mutationView: MutablePropertyView,
  strings: StringLookup,
  strategy: MatchStrategy,
  rows: CsvRow[],
  schemaVersion?: ModelSchema,
): MatchContext {
  const columnMissing =
    rows.length > 0 && !rows.some((row) => Object.prototype.hasOwnProperty.call(row, strategy.column));

  if (strategy.type === 'property') {
    const { index, valueTypes } = buildPropertyIndex(entities, mutationView, strategy);
    return { index, valueTypes, columnMissing };
  }

  return {
    index: buildSimpleIndex(entities, mutationView, strings, strategy, schemaVersion),
    valueTypes: [PropertyValueType.String],
    columnMissing,
  };
}

/** Match one CSV row against a context built by {@link buildMatchContext}. */
export function matchRowAgainstContext(
  row: CsvRow,
  rowIndex: number,
  strategy: MatchStrategy,
  context: MatchContext
): MatchResult {
  const matchValue = row[strategy.column];
  const matchedEntityIds: number[] = [];
  const warnings: string[] = [];

  // A column absent from the CSV entirely is a file-level problem, not a
  // per-row one: warn once (on the first row only), not once per row.
  if (context.columnMissing) {
    if (rowIndex === 0) warnings.push(`Match column "${strategy.column}" not found in CSV header`);
    return { row, rowIndex, matchedEntityIds, confidence: 0, warnings };
  }

  if (!matchValue || matchValue.trim() === '') {
    warnings.push(`Empty match value in column "${strategy.column}"`);
    return { row, rowIndex, matchedEntityIds, confidence: 0, warnings };
  }

  switch (strategy.type) {
    case 'globalId':
    case 'tag': {
      const ids = context.index.get(matchValue);
      if (ids) matchedEntityIds.push(...ids);
      break;
    }

    case 'expressId': {
      // `parseInt` stops at the first non-digit, so "1abc", "1.5" and "1e2"
      // would all silently select entity 1 and the import would then write
      // mutations onto the wrong entity. The whole trimmed cell has to be a
      // positive decimal integer.
      const raw = matchValue.trim();
      if (!/^\d+$/.test(raw) || raw === '0') {
        warnings.push(`Invalid Express ID: ${matchValue}`);
      } else {
        const ids = context.index.get(String(Number(raw)));
        if (ids) matchedEntityIds.push(...ids);
      }
      break;
    }

    case 'name': {
      const ids = context.index.get(matchValue.toLowerCase());
      if (ids) matchedEntityIds.push(...ids);
      break;
    }

    case 'property': {
      // Malformed-cell contract mirrors generateMutations: a cell that is not
      // exactly a value of the type is SKIPPED with a warning, never coerced
      // to a fabricated match (see csv-parse-value.ts's PARSE_INVALID doc).
      // The property may be stored under several declared types across
      // entities; try each, and only report a parse failure when the cell is
      // unusable for ALL of them. An entity is collected at most once even if
      // two of its typed keys resolve to the same cell.
      const seen = new Set<number>();
      let parsedAny = false;
      for (const type of context.valueTypes) {
        const key = cellKey(matchValue, type);
        if (key === PARSE_INVALID) continue;
        parsedAny = true;
        for (const id of (key !== null && context.index.get(typedKey(type, key))) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          matchedEntityIds.push(id);
        }
      }
      if (!parsedAny) {
        warnings.push(
          `Row ${rowIndex}: could not parse "${matchValue}" in column "${strategy.column}" as ` +
            `${context.valueTypes.map((t) => PropertyValueType[t]).join('/')} for property match ` +
            `${strategy.psetName}.${strategy.propName}`
        );
      }
      break;
    }
  }

  const confidence = matchedEntityIds.length === 1 ? 1 : matchedEntityIds.length > 1 ? 0.5 : 0;
  if (matchedEntityIds.length > 1) {
    warnings.push(`Multiple entities (${matchedEntityIds.length}) matched for value "${matchValue}"`);
  }

  return { row, rowIndex, matchedEntityIds, confidence, warnings };
}
