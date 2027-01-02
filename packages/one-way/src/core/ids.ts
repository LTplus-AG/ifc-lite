/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getInheritanceChainAcrossSchemas, isKnownType, type IfcDataStore } from '@ifc-lite/parser';
import type { Problem } from '../types/model.js';

/**
 * The number an element has inside: its `expressId` in the tables of the store. In an IFC file that is also the number of
 * its record. Elements from IFCX and elements added later have one too, but no record.
 */
export type Key = number;

/** Between the ids people see and the numbers inside, both ways. Only things that exist or are types of them: walls, storeys, wall types. No units, no property sets. */
export interface Ids {
  /** undefined = this model has no such element. */
  key(id: string): Key | undefined;
  /** undefined = this model has no such element, or it isn't one. */
  id(key: Key): string | undefined;
  /** Number of the record in the file. null = it has none. */
  record(key: Key): number | null;
}

type Store = Pick<IfcDataStore, 'sourceKind'> & {
  entities: Pick<IfcDataStore['entities'], 'count' | 'expressId' | 'getGlobalId' | 'getTypeName'>;
  entityIndex: { byId: { get(key: Key): { byteOffset: number } | undefined } };
};

/** Whether a class is a thing or a type of things. null = no IFC version knows this class. */
function objectClasses(): (ifcClass: string) => boolean | null {
  const known = new Map<string, boolean | null>();
  return (ifcClass) => {
    const before = known.get(ifcClass);
    if (before !== undefined) return before;
    const chain = getInheritanceChainAcrossSchemas(ifcClass);
    const answer = chain.includes('IfcRoot') ? chain.includes('IfcObjectDefinition') : isKnownType(ifcClass) ? false : null;
    known.set(ifcClass, answer);
    return answer;
  };
}

/** A function of its own: inside readIds, the answer would hold on to `before`, and through it to every earlier state. */
function keysWithRecord(keys: Iterable<Key>, before: Ids): ReadonlySet<Key> {
  const found = new Set<Key>();
  for (const key of keys) if (before.record(key) !== null) found.add(key);
  return found;
}

/**
 * If an id is there twice, the one that comes first in the file keeps it. The others get the next free `~2`, `~3`.
 * `before`: the ids of the state before an edit. An element that is still there keeps the id it had, also a made-up one:
 * nobody's list may suddenly point to another element. What is new since has no record in the file.
 */
export function readIds(store: Store, before?: Ids): { ids: Ids; notes: Problem[] } {
  const { entities, entityIndex } = store;
  const isObject = objectClasses();
  const owners = new Map<string, Key[]>();
  const keys = new Map<string, Key>();
  const names = new Map<Key, string>();
  const nameless: Key[] = [];
  const stays: [id: string, key: Key, own: string][] = [];
  // @raw-entity-enumeration-ok each state has a store of its own that already holds its edits
  for (let row = 0; row < entities.count; row++) {
    const key = entities.expressId[row];
    const own = entities.getGlobalId(key).trim();
    const object = isObject(entities.getTypeName(key));
    if (object === false || (object === null && own === '')) continue;
    const had = before?.id(key);
    if (had !== undefined && (had === own || had.startsWith(`${own}~`) || (own === '' && had.startsWith('#')))) {
      stays.push([had, key, own]);
      continue;
    }
    if (own === '') {
      nameless.push(key);
      continue;
    }
    const first = keys.get(own);
    if (first === undefined) {
      keys.set(own, key);
      names.set(key, own);
      continue;
    }
    const all = owners.get(own);
    if (all) all.push(key);
    else owners.set(own, [first, key]);
  }

  // @raw-entity-enumeration-ok where a record stands in the file itself; an added element has no place there
  const place = (key: Key) => entityIndex.byId.get(key)?.byteOffset;
  const free = (start: string, from: number) => {
    let n = from;
    while (keys.has(`${start}~${n}`)) n++;
    return `${start}~${n}`;
  };
  const give = (id: string, key: Key) => { keys.set(id, key); names.set(key, id); };
  const twice: string[] = [];
  for (const [id, key] of stays) {
    const other = keys.get(id);
    give(id, key);
    if (other !== undefined) owners.set(id, [key, ...(owners.get(id) ?? [other])]);
  }
  const old = new Set(stays.map(([, key]) => key));
  for (const [own, all] of owners) {
    const [first, ...others] = all.sort((a, b) => Number(old.has(b)) - Number(old.has(a)) || (place(a) ?? a) - (place(b) ?? b));
    give(own, first);
    for (const key of others) {
      const id = free(own, 2);
      give(id, key);
      twice.push(id);
    }
  }
  // What an element that stays is told depends on the file as it is now: the other one with its id may be gone.
  const made = new Map<string, string[]>();
  for (const [id, , own] of stays) {
    if (own === '' || id === own) continue;
    const same = made.get(own);
    if (same) same.push(id);
    else made.set(own, [id]);
  }
  for (const [own, same] of made) if (same.length > 1 || keys.has(own)) twice.push(...same);
  const without = stays.filter(([, , own]) => own === '').map(([id]) => id);
  for (const key of nameless) {
    const plain = `#${key}`;
    const id = keys.has(plain) ? free(plain, 2) : plain;
    give(id, key);
    without.push(id);
  }

  const notes: Problem[] = [];
  if (twice.length > 0) {
    notes.push({ code: 'same-id', message: `${twice.length} elements have an id that is already taken in this file. They got a number at the end.`, ids: twice });
  }
  if (without.length > 0) {
    notes.push({ code: 'not-read', message: `${without.length} elements have no id in the file. They got the number of their record instead.`, ids: without });
  }
  const records = store.sourceKind !== 'tabular';
  // Worked out at once after an edit, so this state doesn't hold on to all the earlier ones.
  const withRecord = before && keysWithRecord(names.keys(), before);
  return {
    ids: {
      key: (id) => keys.get(id),
      id: (key) => names.get(key),
      record: (key) => ((withRecord ? withRecord.has(key) : records && names.has(key) && place(key) !== undefined) ? key : null),
    },
    notes,
  };
}
