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
  createSourceSetReader,
  type extractPropertiesOnDemand, type extractQuantitiesOnDemand, type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { compileGuardedRegex } from '@ifc-lite/regex-guard';
import { nameMatches } from './filter-match.js';
import type { FilterRule, PropertyRule, QuantityRule, TextKind } from './filter-rules.js';
import { readsThroughSubject } from './subject-read-options.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;
type QtySets = ReturnType<typeof extractQuantitiesOnDemand>;
type NameTest = (setName: string) => boolean;

/** Names whose test is remembered: this many, and none longer than this. */
const KNOWN_NAMES = 256, KNOWN_LENGTH = 64;

export interface AskedSetReads {
  /** The element's own property sets that a rule can match, or `undefined` where all of them have to be read. */
  ownPropertySets(expressId: number): PsetSets | undefined;
  /** The element's own quantity sets that a rule can match, or `undefined` where all of them have to be read. */
  ownQuantitySets(expressId: number): QtySets | undefined;
  /** With a mutation view: `asked` tells whether a rule can match a property set of that name. The view reads the sets, with its edits. */
  inView?: { asked: NameTest };
  /** Those of a type's property sets that a rule can match. */
  namedOf(typeSets: PsetSets): PsetSets;
}

type SetRule = PropertyRule | QuantityRule;

/**
 * Whether `name` is a pattern that may not compile. Comparing one prints a
 * warning or fails the run, for each row it is compared with. Some plain names
 * with slashes count as well, which costs time and changes no answer.
 */
function mayNotCompile(name: string, kind: TextKind | undefined): boolean {
  if (kind === 'literal' || (kind === undefined && !name.startsWith('/'))) return false;
  const pattern = kind === 'regex' ? `/${name}/` : name, end = pattern.lastIndexOf('/');
  try {
    // The matcher checks the source of the expression, which can be longer than the name: `/` is escaped in it.
    compileGuardedRegex(new RegExp(pattern.slice(1, end), pattern.slice(end + 1)).source);
    return false;
  } catch {
    // swallow-ok: the caller then reads all sets, and the rule itself warns or fails as it always did
    return true;
  }
}

function askedNames(asking: readonly SetRule[]): NameTest {
  // A model repeats a few set names over all its elements.
  const known = new Map<string, boolean>();
  return (setName) => {
    let asked = known.get(setName);
    if (asked === undefined) {
      try {
        asked = asking.some((rule) => nameMatches(rule.setName, setName, rule.setNameKind, rule.kind === 'property' ? rule.nameCaseMode : undefined));
      } catch {
        // swallow-ok: the set is then read, and the rule fails where it compares a row, or is never reached
        asked = true;
      }
      if (setName.length <= KNOWN_LENGTH) {
        if (known.size >= KNOWN_NAMES) known.clear();
        known.set(setName, asked);
      }
    }
    return asked;
  };
}

/** One kind of set of `store`, by name. Starts again when the store got another file or index. */
function namedReads<K extends 'propertySets' | 'quantitySets'>(
  store: IfcDataStore, kind: K, mapOf: () => Map<number, number[]> | undefined,
): () => ReturnType<typeof createSourceSetReader<K>> {
  let read: ReturnType<typeof createSourceSetReader<K>>;
  let source: unknown, index: unknown, map: unknown;
  return () => {
    const sets = mapOf();
    if (!store.source?.length || !sets) return undefined;
    // @raw-entity-enumeration-ok compares the identity of the index, reads no entity
    const byId = store.entityIndex.byId;
    if (source !== store.source || index !== byId || map !== sets) {
      read = createSourceSetReader(store, kind);
      source = store.source; index = byId; map = sets;
    }
    return read;
  };
}

const ALL_SETS: AskedSetReads = { ownPropertySets: () => undefined, ownQuantitySets: () => undefined, namedOf: (typeSets) => typeSets };

/**
 * The sets that `rules` name, for one run over `store`. The rules are the
 * input of the run and must not change while it goes on. A mutation view reads
 * the property sets by name itself. All quantity sets are read through it: it
 * refuses an element whose quantity sets are unreadable or too many, whatever a
 * rule names.
 */
export function askedSetReads(store: IfcDataStore, rules: readonly FilterRule[], view: MutablePropertyView | undefined): AskedSetReads {
  const asking = rules.flatMap((rule): SetRule[] => (rule.kind === 'property' || rule.kind === 'quantity') && !readsThroughSubject(rule) ? [rule] : []);
  if (asking.some((rule) => mayNotCompile(rule.setName, rule.setNameKind))) return ALL_SETS;
  const askedProperty = askedNames(asking.filter((rule) => rule.kind === 'property'));
  if (view) return { ...ALL_SETS, inView: { asked: askedProperty } };
  const askedQuantity = askedNames(asking.filter((rule) => rule.kind === 'quantity'));
  const properties = namedReads(store, 'propertySets', () => store.onDemandPropertyMap);
  const quantities = namedReads(store, 'quantitySets', () => store.onDemandQuantityMap);
  const ofType = new WeakMap<PsetSets, PsetSets>();
  return {
    ownPropertySets: (expressId) => properties()?.(expressId, askedProperty),
    ownQuantitySets: (expressId) => quantities()?.(expressId, askedQuantity),
    namedOf(typeSets) {
      // An element without a type brings a new empty list each time.
      if (typeSets.length === 0) return typeSets;
      let named = ofType.get(typeSets);
      if (!named) ofType.set(typeSets, (named = typeSets.filter((set) => askedProperty(set.name))));
      return named;
    },
  };
}
