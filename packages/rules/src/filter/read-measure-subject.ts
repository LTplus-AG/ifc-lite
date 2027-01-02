/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `property` and `quantity` subjects for `readSubject`: the values, the
 * unit each is recorded in (#5300), its SI factor (#5225), the
 * `inherit` option (#5433), and a property's complex-property
 * `memberPath` (#5475). Split out of `read-subject.ts` for size.
 *
 * `inherit` (`SubjectReadOptions`):
 * - absent: the element's own values; a property also reads its type's
 *   property sets, per IFC's own inheritance (as it always has).
 * - `'type'`: a quantity also reads its type's quantity sets (properties
 *   already do, so for them it changes nothing).
 * - `'aggregation'`: when the element has no value of its own (type values
 *   included, quantities too), the nearest `IfcRelAggregates` ancestor
 *   that has one supplies it. The walk is iterative with a visited set (AGENTS.md
 *   "Bounding walks"), so a cyclic aggregation in a broken file ends.
 *
 * A `mutationView` (search and applicability pass the model's live one) puts
 * in-session edits on top of the file for an element, or type object, that
 * has edits, through the same overlay plain property rules read
 * (`filter-evaluate-mutations.ts`); an edited value keeps its unit and so its
 * SI factor. A complex property's `memberPath` reads the file as loaded because
 * the overlay does not carry complex members — so in-session edits or deletions
 * of a property set do not hide its complex members on `memberPath` reads. Type
 * quantity sets and validation (which passes no view) read the file as loaded.
 */

import {
  COMPLEX_PROPERTY_BUDGET_MARKER,
  extractPropertiesOnDemand,
  extractTypePropertiesOnDemand,
  extractTypeQuantitiesOnDemand,
  mergeInheritedPropertySets,
  mergeInheritedQuantitySets,
  type ExtractedProperty,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { QuantityType, RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertyRule, QuantityRule } from './filter-rules.js';
import { nameMatches, propertyCandidates, stringifyValue } from './filter-match.js';
import { measureDimension, ownUnitSiScale, projectSiScale, projectUnitSymbol, quantityValueSiScale, QUANTITY_MEASURE_TYPE } from './measure-units.js';
import { offsetUnitOf, type OffsetUnit } from './offset-unit.js';
import { isTypeObjectClass, ownPropertySetsFor, ownTypeObjectPropertySetsFor, ownTypeObjectQuantitySetsFor, quantitySetsFor, typePropertySetsFor } from './filter-evaluate-mutations.js';
import { cachedGet, cachedPsets, storeCacheOf, type RunCache } from '../engine/run-cache.js';

type MeasureSubject = Omit<PropertyRule, 'op' | 'value' | 'valueKind'> | Omit<QuantityRule, 'op' | 'value'>;

export interface MeasureValue {
  present: boolean;
  values: ReadonlyArray<string | number>;
  unit?: string;
  valueUnits: ReadonlyArray<string | undefined>;
  /** `NaN` for a value whose unit cannot be read. */
  valueSiScales: ReadonlyArray<number | undefined>;
  /** Properties only: scale and offset of a value whose unit has its own zero point (°C, °F). */
  valueOffsetUnits?: ReadonlyArray<OffsetUnit | undefined>;
  /** Physical dimension token aligned with `values`, when known. */
  valueDimensions?: ReadonlyArray<string | undefined>;
  /** Properties only: one display value per matched property, a list or table as its joined text. */
  displayValues?: ReadonlyArray<string>;
  /** Properties only: unit aligned with `displayValues`. */
  displayValueUnits?: ReadonlyArray<string | undefined>;
  /** Properties only: SI factor aligned with `displayValues` (`NaN` when unreadable). */
  displayValueSiScales?: ReadonlyArray<number | undefined>;
  /** Properties only: as `valueOffsetUnits`, aligned with `displayValues`. */
  displayValueOffsetUnits?: ReadonlyArray<OffsetUnit | undefined>;
  /** Properties only: physical dimension token aligned with `displayValues`. */
  displayValueDimensions?: ReadonlyArray<string | undefined>;
}

/** `expressId`'s type-level property sets via `IfcRelDefinesByType`, the type's edits on top when `mutationView` has any. */
function inheritedTypePsets(store: IfcDataStore, expressId: number, mutationView: MutablePropertyView | undefined) {
  if (!store.relationships) return [];
  const typeIds = store.relationships.getRelated(expressId, RelationshipType.DefinesByType, 'inverse');
  if (typeIds.length === 0) return [];
  const base = store.source && store.source.length > 0
    ? extractTypePropertiesOnDemand(store, expressId)?.properties ?? []
    : (store.properties?.getForEntity?.(typeIds[0]) ?? []) as ReturnType<typeof extractPropertiesOnDemand>;
  return typePropertySetsFor(base, typeIds[0], mutationView);
}

/** The view to read `expressId` through: only when it has edits there, so an unedited element reads the file at full fidelity. */
function editsOf(mutationView: MutablePropertyView | undefined, expressId: number): MutablePropertyView | undefined {
  return mutationView?.hasChanges(expressId) ? mutationView : undefined;
}

/**
 * The members of `property` that `memberPath` names, one level per entry
 * (#5475): only an `IfcComplexProperty` has members, so any other property,
 * or a name no member has, yields none. No `memberPath`: the property itself.
 * A level the parser's walk budget cut ends with its marker member (#7675): a
 * name not found there may lie past the cut, so it reads as that marker, not
 * as absent.
 */
function complexMembers(property: ExtractedProperty, memberPath: readonly string[] | undefined): ExtractedProperty[] {
  let level = [property];
  for (const name of memberPath ?? []) {
    const wanted = name.toLowerCase();
    level = level.flatMap((p) => {
      const members = p.members ?? [];
      const found = members.filter((m) => m.name.toLowerCase() === wanted);
      return found.length > 0 ? found : members.filter((m) => m.name === COMPLEX_PROPERTY_BUDGET_MARKER);
    });
  }
  return level;
}

type MergedPropertySets = ReturnType<typeof extractPropertiesOnDemand>;

function isTypeObjectEntity(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  expressId: number,
  knownIfcType?: string,
): boolean {
  if (knownIfcType !== undefined) return isTypeObjectClass(knownIfcType);
  const effectiveType = view?.getEntityTypeMutation(expressId)?.newType
    ?? view?.getNewEntityType?.(expressId)
    ?? view?.getNewEntity?.(expressId)?.type
    ?? store.entities?.getTypeName(expressId);
  return effectiveType ? isTypeObjectClass(effectiveType) : false;
}

function readProperty(
  subject: Extract<MeasureSubject, { kind: 'property' }>,
  store: IfcDataStore,
  expressId: number,
  mutationView: MutablePropertyView | undefined,
  propertySetCache?: Map<string, MergedPropertySets>,
  runCache?: RunCache,
  knownIfcType?: string,
): MeasureValue {
  // The overlay drops complex members, so a memberPath read stays file-only
  // (including across in-session deletions of the containing set).
  const fileOnly = Boolean(subject.memberPath);
  const view = fileOnly ? undefined : mutationView;
  const cacheKey = `${expressId}:${fileOnly ? 1 : 0}`;
  let merged = propertySetCache?.get(cacheKey);
  if (!merged) {
    merged = cachedPsets(view ? undefined : runCache, store, expressId, () => {
      const isType = isTypeObjectEntity(store, view, expressId, knownIfcType);
      const own = isType
        ? ownTypeObjectPropertySetsFor(store, expressId, view)
        : ownPropertySetsFor(store, expressId, editsOf(view, expressId));
      return isType ? own : mergeInheritedPropertySets(own, inheritedTypePsets(store, expressId, view));
    });
    propertySetCache?.set(cacheKey, merged);
  }
  const values: string[] = [];
  const valueUnits: Array<string | undefined> = [];
  const valueSiScales: Array<number | undefined> = [];
  const valueDimensions: Array<string | undefined> = [];
  const valueOffsetUnits: Array<OffsetUnit | undefined> = [];
  const displayValueOffsetUnits: Array<OffsetUnit | undefined> = [];
  const displayValues: string[] = [];
  const displayValueUnits: Array<string | undefined> = [];
  const displayValueSiScales: Array<number | undefined> = [];
  const displayValueDimensions: Array<string | undefined> = [];
  for (const set of merged) {
    if (!nameMatches(subject.setName, set.name, subject.setNameKind)) continue;
    const named = set.properties.filter((p) => nameMatches(subject.propertyName, p.name, subject.propertyNameKind));
    for (const p of named.flatMap((property) => complexMembers(property, subject.memberPath))) {
      // Every candidate of a list, enumerated or table value (#5475); they
      // share the property's unit.
      const unit = p.unit ?? projectUnitSymbol(store, p.dataType, expressId);
      // A unit with its own zero point (°C, °F) has no SI factor alone.
      const offsetUnit = offsetUnitOf(store, p, expressId);
      const siScale = offsetUnit ? undefined : p.unit !== undefined ? ownUnitSiScale(store, { ...p, unit: p.unit }) : projectSiScale(store, p.dataType, expressId);
      const dim = measureDimension(p.dataType);
      displayValues.push(stringifyValue(p.value));
      displayValueUnits.push(unit);
      displayValueSiScales.push(siScale);
      displayValueOffsetUnits.push(offsetUnit);
      displayValueDimensions.push(dim);
      for (const value of propertyCandidates(p)) {
        values.push(value);
        valueUnits.push(unit);
        valueSiScales.push(siScale);
        valueOffsetUnits.push(offsetUnit);
        valueDimensions.push(dim);
      }
    }
  }
  return {
    present: values.some((v) => v.trim().length > 0),
    values,
    valueUnits,
    valueSiScales,
    valueOffsetUnits,
    valueDimensions,
    displayValues,
    displayValueUnits,
    displayValueSiScales,
    displayValueOffsetUnits,
    displayValueDimensions,
  };
}

/**
 * `expressId`'s type-level quantity sets: parsed from the source, or for a
 * table-backed (server-parsed) store with no source, the type's rows in
 * `store.quantities`, the same branch `inheritedTypePsets` takes (review, #5440).
 */
function inheritedTypeQsets(store: IfcDataStore, expressId: number, runCache?: RunCache) {
  const typeIds = store.relationships?.getRelated(expressId, RelationshipType.DefinesByType, 'inverse') ?? [];
  if (typeIds.length === 0) return [];
  return cachedGet(storeCacheOf(runCache, store)?.typeQtys, typeIds[0], () => (
    store.source && store.source.length > 0
      ? extractTypeQuantitiesOnDemand(store, expressId)?.quantities ?? []
      : (store.quantities?.getForEntity?.(typeIds[0]) ?? [])
  ));
}

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function readQuantity(
  subject: Extract<MeasureSubject, { kind: 'quantity' }>,
  store: IfcDataStore,
  expressId: number,
  mutationView: MutablePropertyView | undefined,
  runCache?: RunCache,
  knownIfcType?: string,
): MeasureValue {
  const isType = isTypeObjectEntity(store, mutationView, expressId, knownIfcType);
  const own = isType
    ? ownTypeObjectQuantitySetsFor(store, expressId, mutationView)
    : quantitySetsFor(store, expressId, editsOf(mutationView, expressId));
  // Both options read the type's quantities: 'aggregation' falls back to
  // the aggregate parent only when neither the element nor its type has
  // the value, the same "own (type included) first" rule as properties.
  const sets = !isType && (subject.inherit === 'type' || subject.inherit === 'aggregation')
    ? mergeInheritedQuantitySets(own, inheritedTypeQsets(store, expressId, mutationView ? undefined : runCache))
    : own;
  const values: number[] = [];
  const valueUnits: Array<string | undefined> = [];
  const valueSiScales: Array<number | undefined> = [];
  const valueDimensions: Array<string | undefined> = [];
  for (const qset of sets) {
    if (!nameMatches(subject.setName, qset.name, subject.setNameKind)) continue;
    for (const q of qset.quantities) {
      if (!nameMatches(subject.quantityName, q.name, subject.quantityNameKind)) continue;
      if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true) continue;
      const measureType = QUANTITY_MEASURE_TYPE[q.type as QuantityType];
      values.push(q.value);
      // An explicit `IfcPhysicalSimpleQuantity.Unit` overrides the project
      // assignment, for display as much as for the check.
      valueUnits.push(q.explicitUnit ?? projectUnitSymbol(store, measureType, expressId));
      valueSiScales.push(quantityValueSiScale(store, q, expressId));
      valueDimensions.push(measureDimension(measureType));
    }
  }
  return { present: values.length > 0, values, unit: valueUnits.find((u) => u !== undefined), valueUnits, valueSiScales, valueDimensions };
}

function readOwn(
  subject: MeasureSubject,
  store: IfcDataStore,
  expressId: number,
  mutationView: MutablePropertyView | undefined,
  propertySetCache?: Map<string, MergedPropertySets>,
  runCache?: RunCache,
  knownIfcType?: string,
): MeasureValue {
  return subject.kind === 'property'
    ? readProperty(subject, store, expressId, mutationView, propertySetCache, runCache, knownIfcType)
    : readQuantity(subject, store, expressId, mutationView, runCache, knownIfcType);
}

export function readMeasureSubject(
  subject: MeasureSubject,
  store: IfcDataStore,
  expressId: number,
  mutationView?: MutablePropertyView,
  propertySetCache?: Map<string, MergedPropertySets>,
  runCache?: RunCache,
  knownIfcType?: string,
): MeasureValue {
  const own = readOwn(subject, store, expressId, mutationView, propertySetCache, runCache, knownIfcType);
  if (own.present || subject.inherit !== 'aggregation' || !store.relationships) return own;
  const visited = new Set<number>([expressId]);
  let frontier = store.relationships.getRelated(expressId, RelationshipType.Aggregates, 'inverse');
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const parent of frontier) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      const value = readOwn(subject, store, parent, mutationView, propertySetCache, runCache);
      if (value.present) return value;
      next.push(...store.relationships.getRelated(parent, RelationshipType.Aggregates, 'inverse'));
    }
    frontier = next;
  }
  return own;
}
