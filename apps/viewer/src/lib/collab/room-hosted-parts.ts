/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The openings that come with their wall or slab in one edit, as in a copy (#14903).
 *
 * An opening placed in a wall of the room is tagged with that wall, so that it moves with it and is held when the wall
 * goes (`room-hosted.ts`). The tag compares the body of the wall, which has to be in the room for that. So what is
 * copied goes there in parts: first everything else, the walls included, then each opening with its door or window.
 */

import { PROP, ref } from './room-hosted-ends';

export interface RoomPart {
  readonly rows: readonly number[];
  /** Whether this is an opening whose host is in an earlier part. */
  readonly hosted: boolean;
}

/** `paths` are those of the records `types` and `attributes` describe, in the same order. */
export function hostedParts(types: readonly string[], paths: readonly (string | undefined)[], attributes: readonly Record<string, unknown>[]): RoomPart[] {
  const all = types.map((_, row) => row), rowAt = new Map<string, number>();
  paths.forEach((path, row) => { if (path !== undefined) rowAt.set(path, row); });
  const at = (row: number, name: string): number | undefined => rowAt.get(ref(attributes[row][PROP + name]) ?? '');
  const ofType = (name: string) => all.filter((row) => types[row].toUpperCase() === name);

  const openings = ofType('IFCRELVOIDSELEMENT').flatMap((relation) => {
    const host = at(relation, 'RelatingBuildingElement'), opening = at(relation, 'RelatedOpeningElement');
    return host === undefined || opening === undefined ? [] : [{ relation, host, opening }];
  });
  if (openings.length === 0) return [{ rows: all, hosted: false }];
  const fills = new Map<number, number[]>();
  for (const relation of ofType('IFCRELFILLSELEMENT')) {
    const opening = at(relation, 'RelatingOpeningElement');
    if (opening !== undefined) fills.set(opening, [...fills.get(opening) ?? [], relation]);
  }

  const targets = all.map((row) => rowsIn(Object.values(attributes[row]), rowAt));
  /** The rows of the hosts, and those that two hosts share, each with all it refers to: they are in the first part. */
  const first = new Set<number>(), partOf = new Map<number, number>();
  const putFirst = (starts: readonly number[]) => walk(starts, targets, (row) => {
    partOf.delete(row);
    return first.size < first.add(row).size;
  });
  putFirst(openings.map(({ host }) => host));
  openings.forEach(({ relation, opening }, part) => {
    walk([relation, opening, ...fills.get(opening) ?? []], targets, (row) => {
      if (first.has(row)) return false;
      const other = partOf.get(row);
      if (other === part) return false;
      if (other === undefined) { partOf.set(row, part); return true; }
      if (openings[other].host !== openings[part].host) putFirst([row]);
      return false;
    });
  });
  // What only refers to rows of one part belongs to it: the storey relationship of a door, the style of its solid.
  for (let changed = true; changed;) {
    changed = false;
    for (const row of all) {
      if (first.has(row) || partOf.has(row) || targets[row].size === 0) continue;
      const parts = new Set([...targets[row]].map((target) => partOf.get(target)));
      const [part] = parts;
      if (parts.size === 1 && part !== undefined) { partOf.set(row, part); changed = true; }
    }
  }
  const rows = openings.map((): number[] => []);
  for (const [row, part] of partOf) rows[part].push(row);
  return [
    { rows: all.filter((row) => !partOf.has(row)), hosted: false },
    ...rows.filter((part) => part.length > 0).map((part) => ({ rows: part.sort((a, b) => a - b), hosted: true })),
  ];
}

/** Visits `starts` and what they refer to; `enter` says whether to go on from a row. */
function walk(starts: readonly number[], targets: readonly ReadonlySet<number>[], enter: (row: number) => boolean): void {
  const pending = [...starts];
  for (let row = pending.pop(); row !== undefined; row = pending.pop()) if (enter(row)) pending.push(...targets[row]);
}

function rowsIn(values: readonly unknown[], rowAt: ReadonlyMap<string, number>): Set<number> {
  const found = new Set<number>(), pending = [...values];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) for (const item of value) pending.push(item);
    else if (value && typeof value === 'object') {
      const target = ref(value), row = target ? rowAt.get(target) : undefined;
      if (row !== undefined) found.add(row);
      else if (!target) pending.push(...Object.values(value));
    }
  }
  return found;
}
