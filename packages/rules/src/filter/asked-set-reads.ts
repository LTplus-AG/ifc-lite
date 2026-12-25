/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The property and quantity sets that the rules of one run name, read without
 * decoding the other sets of an element (#15259). A rule compares only rows
 * of sets it names, absence operators included, so a set that no rule can
 * match changes no answer.
 */

import {
  createNamedSetReader, getInheritanceChainAcrossSchemas,
  type extractPropertiesOnDemand, type extractQuantitiesOnDemand, type IfcDataStore, type NamedSetReader,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { nameMatches } from './filter-match.js';
import type { FilterRule } from './filter-rules.js';
import { readsThroughSubject } from './subject-read-options.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;
type QtySets = ReturnType<typeof extractQuantitiesOnDemand>;
type NameTest = (setName: string) => boolean;

/** A reader keeps what it decoded, for sets that elements share. After this many elements a new one starts, so a run does not hold all sets of a large model. */
const ELEMENTS_PER_READER = 4_096;

export interface AskedSetReads {
  /** The element's own property sets that a rule can match, or `undefined` where all of them have to be read. */
  ownPropertySets(expressId: number): PsetSets | undefined;
  /** The element's own quantity sets that a rule can match, or `undefined` where all of them have to be read. */
  ownQuantitySets(expressId: number): QtySets | undefined;
  /** Those of a type's property sets that a rule can match. */
  namedOf(typeSets: PsetSets): PsetSets;
}

function askedNames(rules: readonly FilterRule[], kind: 'property' | 'quantity'): NameTest {
  const asking = rules.flatMap((rule) => (rule.kind === 'property' || rule.kind === 'quantity')
    && rule.kind === kind && !readsThroughSubject(rule) ? [rule] : []);
  return (setName) => asking.some((rule) => {
    try {
      return nameMatches(rule.setName, setName, rule.setNameKind, rule.kind === 'property' ? rule.nameCaseMode : undefined);
    } catch {
      // swallow-ok: a refused pattern fails the run when a rule compares a row, as it does with all sets read. A set without rows must not fail it.
      return true;
    }
  });
}

/** One kind of set of `store`, by name. Starts again when the store got another file or index. */
function namedReads<K extends keyof NamedSetReader>(
  store: IfcDataStore, kind: K, mapOf: () => unknown,
): () => NamedSetReader[K] {
  let read: NamedSetReader[K];
  let from: readonly unknown[] | undefined;
  let left = 0;
  return () => {
    if (!store.source?.length) return undefined;
    // @raw-entity-enumeration-ok compares the identity of the index, reads no entity
    const now = [store.source, store.entityIndex?.byId, mapOf()];
    if (left <= 0 || now.some((part, i) => part !== from?.[i])) {
      read = createNamedSetReader(store, { fromSource: true })?.[kind];
      from = now;
      left = ELEMENTS_PER_READER;
    }
    left--;
    return read;
  };
}

/** The sets that `rules` name, for one run over `store`. */
export function askedSetReads(store: IfcDataStore, rules: readonly FilterRule[], view: MutablePropertyView | undefined): AskedSetReads {
  const askedProperty = askedNames(rules, 'property');
  const askedQuantity = askedNames(rules, 'quantity');
  const properties = namedReads(store, 'propertySets', () => store.onDemandPropertyMap);
  const quantities = namedReads(store, 'quantitySets', () => store.onDemandQuantityMap);
  const ofType = new WeakMap<PsetSets, PsetSets>();
  const typeClasses = new Map<string, boolean>();

  /** A view lists the sets a type names itself, the file's index only those a relationship gives it. */
  const isTypeObject = (expressId: number): boolean => {
    // @raw-entity-enumeration-ok class of the one element being read, in a session without edits
    const name = store.entityIndex.byId.get(expressId)?.type ?? '';
    let is = typeClasses.get(name);
    if (is === undefined) typeClasses.set(name, (is = !name || getInheritanceChainAcrossSchemas(name).includes('IfcTypeObject')));
    return is;
  };

  return {
    ownPropertySets(expressId) {
      // Edits can come while a run pauses, so ask for each element.
      if (view && (view.hasPendingChanges() || !view.hasPropertyBase() || !view.hasQuantityBase())) return undefined;
      const sets = properties()?.(expressId, askedProperty) as PsetSets | undefined;
      // An unchanged view gives the same rows, except where the budget cuts a complex property: read what is found through it.
      return view && sets && (sets.length > 0 || isTypeObject(expressId)) ? undefined : sets;
    },
    ownQuantitySets(expressId) {
      // A view refuses an element whose quantity sets are unreadable or exceed its limits, whatever the rule names.
      return view ? undefined : quantities()?.(expressId, askedQuantity) as QtySets | undefined;
    },
    namedOf(typeSets) {
      let named = ofType.get(typeSets);
      if (!named) ofType.set(typeSets, (named = typeSets.filter((set) => askedProperty(set.name))));
      return named;
    },
  };
}
