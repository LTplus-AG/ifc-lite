/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The filter option lists after an edit, without reading the whole model again
 * (#15259).
 *
 * One scan counts how many elements of the unedited model give each name and
 * each value. An edit then costs the edited elements only: what they gave
 * before is taken off, what they give now is put on. The counts describe the
 * model without its edits, so an undo needs nothing special.
 *
 * Only edits that no other element can show are counted (`locallyEdited`).
 * For all others, and wherever the order or a cap makes a count ambiguous,
 * both functions return `null` and the caller scans the model as before.
 */

import { MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { hasConfiguredReaders, mutationViewBaseStore, rebindConfiguredMutationView } from '@/utils/mutation-view-hooks';
import { cappedKeys, effectiveCandidateIds } from './filter-schema-effective.js';
import {
  addClassifications, addMaterials, addPredefinedType, eachPropertyValue, finalizePsetQto,
  propertySetNames, quantitySetNames, sortStrings, MAX_VALUES_PER_KEY, NAME_SAMPLE_CAP, VALUE_SAMPLE_CAP, type NamedSet,
} from './filter-schema-reads.js';
import type { FilterValueSchema, PsetQtoSchema } from './filter-schema.js';

/** Elements per set name, and per member name of that set. */
type NameCounts = Map<string, { sets: number; members: Map<string, number> }>;
interface CountedNames { ids: Uint32Array; counts: NameCounts }

/** One value list, how many times each value occurs, and the place in the sample of the element that filled the list. */
interface ValueCounts { list: string[]; uses: number[]; fullAt: number }

interface CountedValues {
  materialIds: Uint32Array; materials: Set<string>;
  predefinedIds: Uint32Array; predefinedTypes: Set<string>;
  classificationIds: Uint32Array; systems: Set<string>; classifications: Set<string>;
  propertyIds: Uint32Array;
  properties: Map<string, ValueCounts>;
  /** The four other lists, sorted. */
  lists: Omit<FilterValueSchema, 'propertyValues'>;
}

interface ModelCounts {
  parts: readonly unknown[];
  /** `null`: the unedited model cannot be counted. */
  psets?: CountedNames | null; qtos?: CountedNames | null; values?: CountedValues | null;
}

const countsByStore = new WeakMap<IfcDataStore, ModelCounts>();

/** The keys and targets of a map, in order: the sample and the order of the lists follow it. */
function contentOf(map: ReadonlyMap<number | string, unknown> | undefined): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  const add = (value: number) => {
    a = Math.imul(a ^ value, 0x01000193); a ^= a >>> 15;
    b = Math.imul(b + value, 0x85ebca6b); b ^= b >>> 13;
  };
  for (const [key, targets] of map ?? []) {
    if (typeof key === 'number') add(key);
    else for (let index = 0; index < key.length; index++) add(key.charCodeAt(index));
    if (!Array.isArray(targets)) continue;
    add(-targets.length);
    for (const target of targets) add(target);
  }
  return `${map?.size}:${a}:${b}`;
}

/** Everything a read depends on. A host may replace any of it in place. */
function partsOf(store: IfcDataStore): unknown[] {
  const maps = [store.onDemandPropertyMap, store.onDemandQuantityMap, store.onDemandMaterialMap, store.onDemandClassificationMap];
  // @raw-entity-enumeration-ok compares the indexes, reads no entity
  const { byId, byType } = store.entityIndex;
  return [
    store.source, store.source.byteLength, store.schemaVersion, store.getEntity, store.entities, store.relationships,
    store.properties, store.quantities, store.entityIndex, byId, store.deferredEntityIndex, ...maps, ...maps.map(contentOf),
    // A list without a map of its own samples the buckets of all classes, in their order.
    byType, contentOf(byType),
  ];
}

function countsOf(store: IfcDataStore): ModelCounts {
  const parts = partsOf(store), known = countsByStore.get(store);
  if (known && known.parts.every((part, index) => part === parts[index])) return known;
  const fresh: ModelCounts = { parts };
  countsByStore.set(store, fresh);
  return fresh;
}

/** Labels of an element. No option list but the storeys shows them, and those are not counted here. */
const OWN_LABELS = new Set(['Name', 'Description', 'ObjectType', 'LongName', 'Tag']);
/** Up to here a recount is always cheaper than a scan; above, it depends on the size of the model. */
const FEW_EDITS = 64;

/**
 * The elements with edits, if each edit can show on its own element only:
 * property and quantity edits and labels, on objects of the file. `null` when
 * anything else was edited, such as a type, a relationship, a set's own record
 * or a class, or when an element was added or deleted. Also `null` for a view
 * with readers of its own: the counts are shared by all views of the model.
 */
function locallyEdited(store: IfcDataStore, view: MutablePropertyView): number[] | null {
  if (store.sourceKind !== 'step' || !store.source?.byteLength || store.relationshipsPending
    || !store.onDemandPropertyMap || !store.onDemandQuantityMap || mutationViewBaseStore(view) !== store || !hasConfiguredReaders(view)) return null;
  const edited: number[] = [];
  const objects = new Map<string, boolean>();
  for (const id of view.getEditedEntityIds()) {
    if (view.hasNewEntity(id) || view.isDeleted(id) || view.getEntityTypeMutation(id) || view.getEntityAlias(id) !== null
      || view.getPositionalMutationsForEntity(id) !== null) return null;
    // @raw-entity-enumeration-ok the class in the file; created, deleted and retyped ids returned above
    const type = store.entityIndex.byId.get(id)?.type;
    if (!type) {
      if (store.deferredEntityIndex?.get(id)) return null;
      continue; // added in this session and taken back: no list reads it
    }
    let isObject = objects.get(type);
    if (isObject === undefined) objects.set(type, isObject = getInheritanceChainAcrossSchemas(type).includes('IfcObject'));
    if (!isObject || view.getAttributeMutationsForEntity(id).some(({ name }) => !OWN_LABELS.has(name))) return null;
    edited.push(id);
  }
  return edited.length <= Math.max(FEW_EDITS, (store.onDemandPropertyMap.size + store.onDemandQuantityMap.size) / 8) ? edited : null;
}

/** The view of one recount: which elements are edited, and how each read before. */
interface Recount { edited: number[]; changed: Set<number>; unedited: MutablePropertyView; before: (id: number) => MutablePropertyView }

/** Run `recount` if the edits allow it. A read that fails is left to the full scan, which reports it as always. */
function recounting<T>(store: IfcDataStore, view: MutablePropertyView, recount: (counts: ModelCounts, now: Recount) => T | null): T | null {
  const edited = locallyEdited(store, view);
  if (!edited) return null;
  const unedited = new MutablePropertyView(store.properties ?? null, 'filter-options');
  rebindConfiguredMutationView(unedited, store);
  const ids = new Set(edited);
  try {
    return recount(countsOf(store), {
      edited, changed: new Set(view.getEffectiveChanges().map((change) => change.entityId)), unedited,
      // An element without edits reads the same through the live view, which keeps its records for the next query.
      before: (id) => (ids.has(id) ? unedited : view),
    });
  } catch {
    // swallow-ok: the caller's full scan reads the same elements and raises its own error
    return null;
  }
}

/** Build one part of the counts once. A part whose scan fails is not tried again. */
function once<K extends 'psets' | 'qtos' | 'values'>(counts: ModelCounts, part: K, build: () => NonNullable<ModelCounts[K]>): ModelCounts[K] {
  if (counts[part] === undefined) {
    counts[part] = null as ModelCounts[K];
    counts[part] = build();
  }
  return counts[part];
}

/** The places in `sample` of the edited elements it holds, found in one pass however many elements are edited. */
function placesIn(sample: Uint32Array, edited: readonly number[]): Map<number, number> {
  const wanted = new Set(edited), places = new Map<number, number>();
  for (let place = 0; place < sample.length && places.size < wanted.size; place++) {
    if (wanted.has(sample[place])) places.set(sample[place], place);
  }
  return places;
}

type ReadSets = (id: number, view: MutablePropertyView) => NamedSet[];

function countSets(counts: NameCounts, sets: readonly NamedSet[], by: 1 | -1): void {
  for (const set of sets) {
    let entry = counts.get(set.name);
    if (!entry) counts.set(set.name, entry = { sets: 0, members: new Map() });
    entry.sets += by;
    for (const { name } of set.members) entry.members.set(name, (entry.members.get(name) ?? 0) + by);
  }
}

/** The set and member names in use: `counted` corrected by the edited elements. */
function currentNames(counted: CountedNames, now: Recount, view: MutablePropertyView, read: ReadSets): Map<string, Set<string>> {
  const delta: NameCounts = new Map(), places = placesIn(counted.ids, now.edited);
  for (const id of now.edited) {
    const scanned = places.has(id);
    if (scanned) countSets(delta, read(id, now.unedited), -1);
    if (scanned || now.changed.has(id)) countSets(delta, read(id, view), 1);
  }
  const names = new Map<string, Set<string>>();
  for (const setName of new Set([...counted.counts.keys(), ...delta.keys()])) {
    const base = counted.counts.get(setName), change = delta.get(setName);
    if ((base?.sets ?? 0) + (change?.sets ?? 0) <= 0) continue;
    const members = new Set<string>(base?.members.keys());
    for (const [name, by] of change?.members ?? []) {
      if ((base?.members.get(name) ?? 0) + by > 0) members.add(name);
      else members.delete(name);
    }
    names.set(setName, members);
  }
  return names;
}

/** `localeCompare` calls some different names equal; which one comes first then depends on the scan. */
function hasTie(sorted: readonly string[]): boolean {
  return sorted.some((name, index) => index > 0 && name.localeCompare(sorted[index - 1]) === 0);
}

/** {@link PsetQtoSchema} of the whole model, or `null` if it takes a full scan. */
export function recountNames(store: IfcDataStore, view: MutablePropertyView): PsetQtoSchema | null {
  return recounting(store, view, (counts, now) => {
    const count = (source: ReadonlyMap<number, unknown>, read: ReadSets) => (): CountedNames => {
      const ids = effectiveCandidateIds(store, now.unedited, source.keys(), NAME_SAMPLE_CAP), found: NameCounts = new Map();
      for (const id of ids) countSets(found, read(id, now.before(id)), 1);
      return { ids: Uint32Array.from(ids), counts: found };
    };
    const readPsets: ReadSets = (id, from) => propertySetNames(store, id, from);
    const readQtos: ReadSets = (id, from) => quantitySetNames(store, id, from);
    const psets = once(counts, 'psets', count(store.onDemandPropertyMap!, readPsets));
    const qtos = once(counts, 'qtos', count(store.onDemandQuantityMap!, readQtos));
    if (!psets || !qtos) return null;
    const units = Array.from(currentNames(qtos, now, view, readQtos), ([set, names]) => [set, new Map(Array.from(names, (name) => [name, '']))] as const);
    const result = finalizePsetQto(currentNames(psets, now, view, readPsets), new Map(units));
    return hasTie(result.psets.map(([name]) => name)) || hasTie(result.qtos.map(([name]) => name))
      || result.qtos.some(([, names]) => hasTie(names.map(([name]) => name))) ? null : result;
  });
}

function countValues(store: IfcDataStore, now: Recount): CountedValues {
  const sample = (map?: ReadonlyMap<number, unknown>) => Uint32Array.from(cappedKeys(map, store, now.unedited, VALUE_SAMPLE_CAP));
  const materialIds = sample(store.onDemandMaterialMap), predefinedIds = sample();
  const classificationIds = sample(store.onDemandClassificationMap), propertyIds = sample(store.onDemandPropertyMap);
  const materials = new Set<string>(), predefinedTypes = new Set<string>(), systems = new Set<string>(), classifications = new Set<string>();
  for (const id of materialIds) addMaterials(store, id, materials);
  for (const id of predefinedIds) addPredefinedType(store, id, now.before(id), predefinedTypes);
  for (const id of classificationIds) addClassifications(store, id, now.before(id), systems, classifications);
  const found = new Map<string, { uses: Map<string, number>; fullAt: number }>();
  propertyIds.forEach((id, place) => eachPropertyValue(store, id, now.before(id), (key, value) => {
    let bucket = found.get(key);
    if (!bucket) found.set(key, bucket = { uses: new Map(), fullAt: Infinity });
    if (bucket.fullAt !== Infinity) return;
    bucket.uses.set(value, (bucket.uses.get(value) ?? 0) + 1);
    if (bucket.uses.size === MAX_VALUES_PER_KEY) bucket.fullAt = place;
  }));
  const properties = new Map(Array.from(found, ([key, { uses, fullAt }]): [string, ValueCounts] => {
    const list = sortStrings(uses.keys()).slice(); // held for the life of the model: without spare room
    // A full list is only ever kept or scanned again, so its counts are not needed.
    return [key, { list, uses: fullAt === Infinity ? list.map((value) => uses.get(value)!) : [], fullAt }];
  }));
  const lists = {
    materials: sortStrings(materials), classificationSystems: sortStrings(systems),
    classifications: sortStrings(classifications), predefinedTypes: sortStrings(predefinedTypes),
  };
  return { materialIds, materials, predefinedIds, predefinedTypes, classificationIds, systems, classifications, propertyIds, properties, lists };
}

/** The property values that changed, as a new list per key (empty: the key is gone), or `null` if the order or a cap decides. */
function changedValues(store: IfcDataStore, view: MutablePropertyView, counted: CountedValues, now: Recount): Map<string, string[]> | null {
  const read = (id: number, from: MutablePropertyView) => {
    const values = new Map<string, string[]>();
    eachPropertyValue(store, id, from, (key, value) => { const list = values.get(key); if (list) list.push(value); else values.set(key, [value]); });
    return values;
  };
  const delta = new Map<string, Map<string, number>>(), places = placesIn(counted.propertyIds, now.edited);
  for (const id of now.edited) {
    const place = places.get(id) ?? -1;
    if (place < 0 && !now.changed.has(id)) continue;
    const before = place < 0 ? new Map<string, string[]>() : read(id, now.unedited), after = read(id, view);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(key) ?? [], current = after.get(key) ?? [];
      if (old.length === current.length && old.every((value, index) => value === current[index])) continue;
      const fullAt = counted.properties.get(key)?.fullAt ?? Infinity;
      if (fullAt !== Infinity) {
        if (place >= 0 && place <= fullAt) return null;
        continue; // the list was full before this element was read
      }
      let by = delta.get(key);
      if (!by) delta.set(key, by = new Map());
      for (const value of old) by.set(value, (by.get(value) ?? 0) - 1);
      for (const value of current) by.set(value, (by.get(value) ?? 0) + 1);
    }
  }
  const lists = new Map<string, string[]>();
  for (const [key, by] of delta) {
    const base = counted.properties.get(key), values = new Set(base?.list);
    for (const [value, change] of by) {
      if ((base?.uses[base.list.indexOf(value)] ?? 0) + change > 0) values.add(value);
      else values.delete(value);
    }
    const sorted = sortStrings(values);
    if (sorted.length > MAX_VALUES_PER_KEY || hasTie(sorted)) return null;
    lists.set(key, sorted);
  }
  return lists;
}

/** {@link FilterValueSchema} of the model, or `null` if it takes a full scan. */
export function recountValues(store: IfcDataStore, view: MutablePropertyView): FilterValueSchema | null {
  return recounting(store, view, (counts, now) => {
    const counted = once(counts, 'values', () => countValues(store, now));
    const changed = counted && changedValues(store, view, counted, now);
    if (!counted || !changed) return null;
    const propertyValues = new Map(Array.from(counted.properties, ([key, { list }]) => [key, [...list]]));
    for (const [key, list] of changed) {
      if (list.length > 0) propertyValues.set(key, list);
      else propertyValues.delete(key);
    }
    // These edits do not change what an element gives to the other lists, but an edited element outside the sample joins it.
    const joined = (sample: Uint32Array) => {
      const places = placesIn(sample, now.edited);
      return now.edited.filter((id) => now.changed.has(id) && !places.has(id));
    };
    const materials = new Set(counted.materials), predefinedTypes = new Set(counted.predefinedTypes);
    const systems = new Set(counted.systems), classifications = new Set(counted.classifications);
    for (const id of joined(counted.materialIds)) addMaterials(store, id, materials);
    for (const id of joined(counted.predefinedIds)) addPredefinedType(store, id, view, predefinedTypes);
    for (const id of joined(counted.classificationIds)) addClassifications(store, id, view, systems, classifications);
    let tie = false;
    const list = (values: Set<string>, known: Set<string>, sorted: string[]) => {
      if (values.size === known.size) return [...sorted];
      const next = sortStrings(values);
      tie ||= hasTie(next);
      return next;
    };
    const result: FilterValueSchema = {
      materials: list(materials, counted.materials, counted.lists.materials),
      classificationSystems: list(systems, counted.systems, counted.lists.classificationSystems),
      classifications: list(classifications, counted.classifications, counted.lists.classifications),
      predefinedTypes: list(predefinedTypes, counted.predefinedTypes, counted.lists.predefinedTypes),
      propertyValues,
    };
    return tie ? null : result;
  });
}
