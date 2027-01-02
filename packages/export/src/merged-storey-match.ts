/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcBuildingStorey` of a later model is which storey of the first.
 * Twin of `rust/export/src/merged/storey_match.rs`; both are held to
 * `rust/export/tests/fixtures/merged_storey_match_vectors.json`.
 *
 * 1. A storey that repeats a GlobalId is that storey, if each model has the
 *    GlobalId on one storey only. It is not when the two agree in neither name
 *    nor height and another storey of the matched building agrees in both: two
 *    projects from one template share GlobalIds without sharing storeys.
 *    `by-name` leaves the heights out of that.
 * 2. Otherwise it only matches inside its own building: the first model's
 *    building its building was matched to. A building kept apart keeps its
 *    storeys. An IFC4X3 facility counts as a building.
 * 3. Names go first, for every storey, before any height is looked at. Where a
 *    building repeats a name, the pairs closest in height go first; of equally
 *    close ones the lower storey, then the lesser GlobalId.
 *    Unless the names are shifted ("Level 0" to "Level 2" against "Level 1" to
 *    "Level 3"): heights place more storeys of the building than names do, and
 *    a storey without a namesake, in either model, stands where one is whose
 *    namesake is at another height. There, a name only counts where the heights
 *    do not contradict it. An even count keeps the names, and warns.
 * 4. Of the rest, two storeys are one when each is the other's single nearest,
 *    at most {@link STOREY_TOLERANCE_METRES} apart. "Nearest" looks at matched
 *    storeys too, so a storey never falls through to the next floor. A tie
 *    matches nothing.
 */

import { codedLine, shortList, type ExportWarningDetail } from './export-warning-details.js';

/** Below a floor height, and a length: the same in a metre and a millimetre file. */
const STOREY_TOLERANCE_METRES = 0.5;
/** Heights this close are equal: unit conversion rounds the last digits. */
const HEIGHT_NOISE_METRES = 1e-6;
/** The least difference a warning shows, since it gives heights to the millimetre. */
const SHOWN_METRES = 1e-3;

/** One storey as the matcher compares it. */
export interface StoreyRow {
  id: number;
  guid: string | null;
  /** Lowercased; an empty Name is none. */
  name: string | null;
  /** The Name as written, for warnings. */
  label: string | null;
  metres: number | null;
  /** The nearest building or facility above it, else the model's only one. */
  building: number | null;
}

export interface ModelStoreys {
  rows: StoreyRow[];
  /** How many buildings and facilities the model declares. */
  buildings: number;
}

export interface StoreyMatches {
  /** Later id to first id. */
  matches: Map<number, number>;
  /** By later id, what a warning says of a storey that joined one at another height. */
  moved: Map<number, MovedStorey>;
}

/** A storey and the one it joined, in English and without words: `"EG" (0 m) → – (0.5 m)`. */
export interface MovedStorey { english: string; neutral: string }

export type StoreyMode = 'by-name' | 'by-elevation' | 'by-name-then-elevation';

const heightGap = (a: StoreyRow, b: StoreyRow): number =>
  a.metres === null || b.metres === null ? Infinity : Math.abs(a.metres - b.metres);

const sameHeight = (a: StoreyRow, b: StoreyRow): boolean => heightGap(a, b) <= STOREY_TOLERANCE_METRES + HEIGHT_NOISE_METRES;
const sameName = (a: StoreyRow, b: StoreyRow): boolean => a.name !== null && a.name === b.name;

const describe = (row: StoreyRow, unnamed: string): string => `${row.label ? `"${row.label}"` : unnamed} (${Math.round(row.metres! * 1000) / 1000} m)`;

/** `items` by GlobalId. A GlobalId on two of them says nothing about which is meant, so it is left out. */
export function byUniqueGuid<T>(items: Iterable<T>, guidOf: (item: T) => string | null): Map<string, T> {
  const found = new Map<string, T>();
  const repeated = new Set<string>();
  for (const item of items) {
    const guid = guidOf(item);
    if (guid === null) continue;
    if (found.has(guid)) repeated.add(guid);
    else found.set(guid, item);
  }
  for (const guid of repeated) found.delete(guid);
  return found;
}

/** The one storey nearest to `row` and within tolerance, or none when two tie for it. */
function singleNearest(row: StoreyRow, among: StoreyRow[], comparable: (other: StoreyRow) => boolean): StoreyRow | undefined {
  let nearest: StoreyRow | undefined;
  let gap = Infinity;
  let runnerUp = Infinity;
  for (const other of among) {
    if (!comparable(other)) continue;
    const distance = heightGap(row, other);
    if (distance < gap) {
      runnerUp = gap;
      gap = distance;
      nearest = other;
    } else if (distance < runnerUp) {
      runnerUp = distance;
    }
  }
  return gap <= STOREY_TOLERANCE_METRES + HEIGHT_NOISE_METRES && runnerUp - gap > HEIGHT_NOISE_METRES ? nearest : undefined;
}

/** To the micrometre, so unit conversion does not decide an order; an unknown height is last. */
const rounded = (metres: number | null): number => (metres === null ? Infinity : Math.floor(metres / HEIGHT_NOISE_METRES + 0.5));
const compare = <T extends number | string>(p: T, q: T): number => (p < q ? -1 : p > q ? 1 : 0);
/** After every GlobalId, whose characters are ASCII. */
const NO_GUID = '\u007f';

/** The order in which name pairs are joined. No two records' order in a file decides it. */
const closestFirst = (p: NamePair, q: NamePair): number =>
  compare(rounded(p.gap), rounded(q.gap))
  || compare(rounded(p.b.metres), rounded(q.b.metres)) || compare(rounded(p.a.metres), rounded(q.a.metres))
  || compare(p.b.guid ?? NO_GUID, q.b.guid ?? NO_GUID) || compare(p.a.guid ?? NO_GUID, q.a.guid ?? NO_GUID);

interface NamePair { a: StoreyRow; b: StoreyRow; gap: number }

/**
 * The name pairs to give up because their building's names are shifted (rule 3).
 * `standing` pairs every later storey with the first model's storey it stands at.
 */
function shiftedNames(
  named: NamePair[], standing: Array<Omit<NamePair, 'gap'>>, matches: ReadonlyMap<number, number>, taken: ReadonlySet<number>,
): NamePair[] {
  const known = named.filter(({ gap }) => gap !== Infinity);
  const clashing = known.filter(({ a, b }) => !sameHeight(a, b));
  return [...new Set(clashing.map(({ b }) => b.building))].flatMap(building => {
    const inBuilding = ({ b }: { b: StoreyRow }) => b.building === building;
    const clashes = clashing.filter(inBuilding);
    const stands = standing.filter(inBuilding);
    const displaced = stands.some(({ a, b }) => clashes.some(clash =>
      (clash.b === b && !matches.has(a.id)) || (clash.a === a && !taken.has(b.id))));
    return displaced && stands.length > known.filter(inBuilding).length ? clashes : [];
  });
}

/**
 * Match `later`'s storeys to `first`'s, each at most once.
 * `buildingOf` is the first model's building a later one was matched to.
 */
export function matchStoreys(
  first: ModelStoreys,
  later: ModelStoreys,
  mode: StoreyMode,
  buildingOf: (laterBuilding: number) => number | undefined,
): StoreyMatches {
  const matches = new Map<number, number>();
  const taken = new Set<number>();
  const free = (a: StoreyRow, b: StoreyRow) => !matches.has(a.id) && !taken.has(b.id);
  const join = (a: StoreyRow, b: StoreyRow) => {
    matches.set(a.id, b.id);
    taken.add(b.id);
  };
  // A model without buildings leaves no choice only against a model with one.
  const sameBuilding = (a: StoreyRow, b: StoreyRow) => {
    if (a.building !== null && b.building !== null) return buildingOf(a.building) === b.building;
    if (a.building === null && b.building === null) return true;
    const [without, within] = a.building === null ? [later, first] : [first, later];
    return without.buildings === 0 && within.buildings === 1;
  };

  const byName = new Map<string, StoreyRow[]>();
  for (const b of first.rows) {
    if (b.name === null) continue;
    const named = byName.get(b.name);
    if (named) named.push(b);
    else byName.set(b.name, [b]);
  }

  const guidOf = (row: StoreyRow) => row.guid;
  const firstByGuid = byUniqueGuid(first.rows, guidOf);
  for (const [guid, a] of byUniqueGuid(later.rows, guidOf)) {
    const b = firstByGuid.get(guid);
    if (!b) continue;
    const nameOnly = mode === 'by-name';
    const isAnother = !sameName(a, b) && (nameOnly || !sameHeight(a, b))
      && first.rows.some(other => sameBuilding(a, other) && sameName(a, other) && (nameOnly || sameHeight(a, other)));
    if (!isAnother) join(a, b);
  }

  const [byGuid, takenByGuid] = [new Set(matches.keys()), new Set(taken)];
  /** The first model's storey that `a` stands at: each is the other's single nearest. */
  const standsAt = (a: StoreyRow): StoreyRow | undefined => {
    const b = singleNearest(a, first.rows, other => sameBuilding(a, other));
    return b && singleNearest(b, later.rows, other => sameBuilding(other, b)) === a ? b : undefined;
  };

  if (mode !== 'by-elevation') {
    const pairs: NamePair[] = [];
    for (const a of later.rows) {
      for (const b of (a.name !== null && byName.get(a.name)) || []) {
        if (free(a, b) && sameBuilding(a, b)) pairs.push({ a, b, gap: heightGap(a, b) });
      }
    }
    pairs.sort(closestFirst);
    const named = pairs.filter(({ a, b }) => {
      const joins = free(a, b);
      if (joins) join(a, b);
      return joins;
    });
    if (mode !== 'by-name') {
      const standing = later.rows.flatMap(a => {
        const b = byGuid.has(a.id) ? undefined : standsAt(a);
        return b && !takenByGuid.has(b.id) ? [{ a, b }] : [];
      });
      for (const { a, b } of shiftedNames(named, standing, matches, taken)) {
        matches.delete(a.id);
        taken.delete(b.id);
      }
    }
  }

  if (mode !== 'by-name') {
    for (const a of later.rows) {
      const b = matches.has(a.id) ? undefined : standsAt(a);
      if (b && free(a, b)) join(a, b);
    }
  }

  // A repeated GlobalId says which storey is meant, and `by-name` rules heights out.
  const moved = new Map<number, MovedStorey>();
  const firstById = new Map(first.rows.map(b => [b.id, b]));
  for (const a of mode === 'by-name' ? [] : later.rows) {
    const b = byGuid.has(a.id) ? undefined : firstById.get(matches.get(a.id) ?? -1);
    if (!b || heightGap(a, b) === Infinity) continue;
    if (sameName(a, b) ? !sameHeight(a, b) : heightGap(a, b) >= SHOWN_METRES - HEIGHT_NOISE_METRES) {
      moved.set(a.id, { english: `${describe(a, 'unnamed')} into ${describe(b, 'unnamed')}`, neutral: `${describe(a, '–')} → ${describe(b, '–')}` });
    }
  }
  return { matches, moved };
}

/** The most storeys {@link movedStoreysWarning} names. */
const NAMED_IN_WARNING = 10;

/** The warning for all {@link StoreyMatches.moved} of a merge, if any. */
export function movedStoreysWarning(moved: readonly MovedStorey[], details: ExportWarningDetail[] = []): string[] {
  if (moved.length === 0) return [];
  const named = moved.slice(0, NAMED_IN_WARNING), more = moved.length - named.length;
  return [codedLine(details, 'mergeStoreysMoved', {
    count: moved.length,
    listEn: named.map(({ english }) => english).join('; ') + (more > 0 ? `; and ${more} more` : ''),
    storeys: shortList(named.map(({ neutral }) => neutral), more, '; '),
  })];
}
