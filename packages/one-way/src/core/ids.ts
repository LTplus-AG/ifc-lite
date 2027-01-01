/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { Problem } from '../types/model.js';

/** Between the ids people see and the record numbers in the file, both ways. */
export interface Ids {
  /** undefined = this model has no such element. */
  record(id: string): number | undefined;
  id(record: number): string;
}

type Table = Pick<IfcDataStore['entities'], 'count' | 'expressId' | 'getGlobalId'>;

/** In the order of the file: the first of two equal ids keeps it, the next ones get `~2`, `~3`. */
export function readIds(entities: Table): { ids: Ids; notes: Problem[] } {
  const records = new Map<string, number>();
  const names = new Map<number, string>();
  const times = new Map<string, number>();
  const twice: string[] = [];
  const without: string[] = [];
  // @raw-entity-enumeration-ok the ids of the file as it was opened; elements added later get theirs from edit()
  for (let row = 0; row < entities.count; row++) {
    const record = entities.expressId[row];
    const own = entities.getGlobalId(record).trim();
    let id = own;
    if (own === '') {
      id = `#${record}`;
      without.push(id);
    } else {
      const time = (times.get(own) ?? 0) + 1;
      times.set(own, time);
      if (time > 1) {
        id = `${own}~${time}`;
        twice.push(id);
      }
    }
    records.set(id, record);
    names.set(record, id);
  }
  const notes: Problem[] = [];
  if (twice.length > 0) {
    notes.push({ code: 'same-id', message: `${twice.length} elements have an id that is already taken in this file. They got a number at the end.`, ids: twice });
  }
  if (without.length > 0) {
    notes.push({ code: 'not-read', message: `${without.length} elements have no id in the file. They got the number of their record instead.`, ids: without });
  }
  return {
    ids: {
      record: (id) => records.get(id),
      id: (record) => names.get(record) ?? `#${record}`,
    },
    notes,
  };
}
