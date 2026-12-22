/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcBuildingStorey` of a later model is which storey of the first.
 * Twin of `rust/export/src/merged/storey_match.rs`; both are held to
 * `rust/export/tests/fixtures/merged_storey_match_vectors.json`.
 *
 * 1. A storey that repeats a GlobalId is that storey.
 * 2. Otherwise it only matches inside its own building: the first model's
 *    building its building was unified with. A building kept apart keeps its
 *    storeys.
 * 3. Names go first, for every storey, before any height is looked at. Where a
 *    building repeats a name, the pairs closest in height go first.
 * 4. Of the rest, two storeys are one when each is the other's single nearest,
 *    at most {@link STOREY_TOLERANCE_METRES} apart. "Nearest" looks at matched
 *    storeys too, so a storey never falls through to the next floor. A tie
 *    matches nothing.
 */

/** Below a floor height, and a length: the same in a metre and a millimetre file. */
const STOREY_TOLERANCE_METRES = 0.5;
/** Heights this close are equal: unit conversion rounds the last digits. */
const HEIGHT_NOISE_METRES = 1e-6;

/** One storey as the matcher compares it. */
export interface StoreyRow {
  id: number;
  guid: string | null;
  /** Lowercased; an empty Name is none. */
  name: string | null;
  metres: number | null;
  /** The nearest `IfcBuilding` above it, else the model's only one. */
  building: number | null;
}

export interface ModelStoreys {
  rows: StoreyRow[];
  /** How many buildings the model declares. */
  buildings: number;
}

export type StoreyMode = 'by-name' | 'by-elevation' | 'by-name-then-elevation';

const heightGap = (a: StoreyRow, b: StoreyRow): number =>
  a.metres === null || b.metres === null ? Infinity : Math.abs(a.metres - b.metres);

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

/**
 * Match `later`'s storeys to `first`'s, each at most once: later id to first id.
 * `buildingOf` is the first model's building a later one was unified with.
 */
export function matchStoreys(
  first: ModelStoreys,
  later: ModelStoreys,
  mode: StoreyMode,
  buildingOf: (laterBuilding: number) => number | undefined,
): Map<number, number> {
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

  const byGuid = new Map<string, StoreyRow>();
  const byName = new Map<string, StoreyRow[]>();
  for (const b of first.rows) {
    if (b.guid !== null && !byGuid.has(b.guid)) byGuid.set(b.guid, b);
    if (b.name === null) continue;
    const named = byName.get(b.name);
    if (named) named.push(b);
    else byName.set(b.name, [b]);
  }

  for (const a of later.rows) {
    const b = a.guid === null ? undefined : byGuid.get(a.guid);
    if (b && free(a, b)) join(a, b);
  }

  if (mode !== 'by-elevation') {
    const pairs: Array<{ a: StoreyRow; b: StoreyRow; gap: number }> = [];
    for (const a of later.rows) {
      for (const b of (a.name !== null && byName.get(a.name)) || []) {
        if (free(a, b) && sameBuilding(a, b)) pairs.push({ a, b, gap: heightGap(a, b) });
      }
    }
    // Two unknown heights are both Infinity, whose difference is NaN.
    pairs.sort((p, q) => (p.gap === q.gap ? 0 : p.gap - q.gap));
    for (const { a, b } of pairs) if (free(a, b)) join(a, b);
  }

  if (mode !== 'by-name') {
    for (const a of later.rows) {
      if (matches.has(a.id)) continue;
      const b = singleNearest(a, first.rows, other => sameBuilding(a, other));
      if (b && free(a, b) && singleNearest(b, later.rows, other => sameBuilding(other, b)) === a) join(a, b);
    }
  }
  return matches;
}
