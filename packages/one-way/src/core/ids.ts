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

/** If an id is there twice, the one that comes first in the file keeps it. The others get the next free `~2`, `~3`. */
export function readIds(store: Store): { ids: Ids; notes: Problem[] } {
  const { entities, entityIndex } = store;
  const isObject = objectClasses();
  const owners = new Map<string, Key[]>();
  const keys = new Map<string, Key>();
  const names = new Map<Key, string>();
  const nameless: Key[] = [];
  // @raw-entity-enumeration-ok the ids of the file as it was opened; edit() builds the ids of every later state
  for (let row = 0; row < entities.count; row++) {
    const key = entities.expressId[row];
    const own = entities.getGlobalId(key).trim();
    const object = isObject(entities.getTypeName(key));
    if (object === false || (object === null && own === '')) continue;
    if (own === '') {
      nameless.push(key);
      continue;
    }
    const before = keys.get(own);
    if (before === undefined) {
      keys.set(own, key);
      names.set(key, own);
      continue;
    }
    const all = owners.get(own);
    if (all) all.push(key);
    else owners.set(own, [before, key]);
  }

  // @raw-entity-enumeration-ok the order of the records in the file decides who keeps an id that is there twice
  const place = (key: Key) => entityIndex.byId.get(key)?.byteOffset ?? key;
  const free = (start: string, from: number) => {
    let n = from;
    while (keys.has(`${start}~${n}`)) n++;
    return `${start}~${n}`;
  };
  const give = (id: string, key: Key) => { keys.set(id, key); names.set(key, id); };
  const twice: string[] = [];
  for (const [own, all] of owners) {
    const [first, ...others] = all.sort((a, b) => place(a) - place(b));
    give(own, first);
    for (const key of others) {
      const id = free(own, 2);
      give(id, key);
      twice.push(id);
    }
  }
  const without = nameless.map((key) => {
    const plain = `#${key}`;
    const id = keys.has(plain) ? free(plain, 2) : plain;
    give(id, key);
    return id;
  });

  const notes: Problem[] = [];
  if (twice.length > 0) {
    notes.push({ code: 'same-id', message: `${twice.length} elements have an id that is already taken in this file. They got a number at the end.`, ids: twice });
  }
  if (without.length > 0) {
    notes.push({ code: 'not-read', message: `${without.length} elements have no id in the file. They got the number of their record instead.`, ids: without });
  }
  const records = store.sourceKind !== 'tabular';
  return {
    ids: {
      key: (id) => keys.get(id),
      id: (key) => names.get(key),
      // @raw-entity-enumeration-ok only a record of the file itself has a number in it; added elements have none
      record: (key) => (records && entityIndex.byId.get(key) !== undefined ? key : null),
    },
    notes,
  };
}
