/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import { effectiveStoreyResolver, type IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { effectiveSpatialContext } from './effective-storey.js';
import { readRelationAttributes } from './placement-core.js';
import { refToken } from '../copy-frame.js';
import { asRef, refList } from '../style-entity-reader.js';

/** The slots of the relations that give an object its place: the place, and what it holds. */
export const HOLDING = {
  IFCRELAGGREGATES: { place: 4, held: 5 },
  // Nesting counts as aggregation, as in the parsed tree.
  IFCRELNESTS: { place: 4, held: 5 },
  IFCRELCONTAINEDINSPATIALSTRUCTURE: { place: 5, held: 4 },
} as const;
type Holding = keyof typeof HOLDING;
const CONTAINMENT: Holding = 'IFCRELCONTAINEDINSPATIALSTRUCTURE';
interface Relation { expressId: number; holding: Holding; place: number; held: number[] }
type View = ReturnType<StoreEditor['getMutationView']>;

/**
 * Before spaces are removed, give what they hold a new place: the export drops
 * a relation whose space is gone, which would leave its parts and elements
 * without a storey (#14892). `removed` maps each space to the one that takes
 * over its area, or to null when none does.
 *
 * The parts of a space go to the nearest whole above it that stays, on the same
 * storey, or else to the storey itself; a space it only contains counts as a
 * part. Elements contained in it go to the space that takes over its area, or
 * else to where the parts go. What another relation already gives a place keeps
 * only that one. Each relation keeps its identity and is only pointed at the
 * new place; where parts and elements of one relation go to different places,
 * the parts join a relation their new place already has.
 */
export function rehomeSpaceContents(dataStore: IfcDataStore, editor: StoreEditor, removed: ReadonlyMap<number, number | null>): void {
  if (removed.size === 0) return;
  const view = editor.getMutationView(), stays = (id: number) => !removed.has(id) && !view.isDeleted(id);
  // In the order of the file, then as created: of several places, the first one declared can matter.
  // @raw-entity-enumeration-ok position in the file only; the records themselves come from the effective iterator below
  const offsetOf = (id: number) => view.hasNewEntity(id) ? Infinity : dataStore.entityIndex.byId.get(id)?.byteOffset ?? Infinity;
  const records = Array.from(iterateEffectiveEntities(dataStore, view, Object.keys(HOLDING)), record => ({ ...record, at: offsetOf(record.expressId) }))
    .sort((a, b) => a.at === b.at ? 0 : a.at - b.at);
  const relations: Relation[] = records.flatMap(({ expressId, type }) => {
    const holding = type.toUpperCase() as Holding, attrs = readRelationAttributes(dataStore, view, editor, expressId);
    const place = asRef(attrs?.[HOLDING[holding].place]);
    return attrs && place !== null && !view.isDeleted(place) ? [{ expressId, holding, place, held: refList(attrs[HOLDING[holding].held]) }] : [];
  });
  const leaving = relations.filter(({ place, held }) => removed.has(place) && held.some(stays));
  if (leaving.length === 0) return;

  const placed = new Set(relations.filter(({ place }) => stays(place)).flatMap(({ held }) => held));
  const spaces = new Set([...iterateEffectiveEntities(dataStore, view, ['IFCSPACE', 'IFCSPATIALZONE'])].map(({ expressId }) => expressId));
  const relationAt = new Map<number, Relation>();
  for (const relation of relations) {
    const found = relationAt.get(relation.place);
    if (stays(relation.place) && (!found || (relation.holding === 'IFCRELAGGREGATES' && found.holding !== 'IFCRELAGGREGATES'))) relationAt.set(relation.place, relation);
  }
  const wholeOf = remainingWholes(dataStore, view, relations, removed);

  // Every place is found before the first relation moves, so one move cannot change the answer for the next.
  const homes = leaving.map(({ holding, place }) => {
    const whole = wholeOf(place);
    return { whole, home: (holding === CONTAINMENT ? removed.get(place) : null) ?? whole };
  });
  const joined = new Map<Relation, number[]>();
  const point = ({ expressId, holding, held }: Relation, place: number, moved: number[]) => {
    if (moved.length < held.length) editor.setPositionalAttribute(expressId, HOLDING[holding].held, moved.map(refToken));
    editor.setPositionalAttribute(expressId, HOLDING[holding].place, refToken(place));
  };
  leaving.forEach((relation, i) => {
    const { whole, home } = homes[i], moving = relation.held.filter(id => stays(id) && !placed.has(id));
    if (home === undefined || moving.length === 0) return;
    for (const id of moving) placed.add(id);
    const apart = whole !== undefined && whole !== home, parts = apart ? moving.filter(id => spaces.has(id)) : [];
    // A place never holds itself: the space that takes over can be one the removed space held.
    const rest = moving.filter(id => !(apart && spaces.has(id)) && id !== home);
    const host = parts.length > 0 && rest.length > 0 ? relationAt.get(whole!) : undefined;
    if (host) joined.set(host, [...(joined.get(host) ?? []), ...parts]);
    if (parts.length > 0 && !host) point(relation, whole!, [...rest, ...parts]);
    else if (rest.length > 0) point(relation, home, rest);
  });
  for (const [{ expressId, holding, held }, parts] of joined) {
    editor.setPositionalAttribute(expressId, HOLDING[holding].held, [...held.filter(stays), ...parts].map(refToken));
  }
}

/**
 * The nearest whole above a removed space that stays, on the storey the space is
 * on, or else that storey. Of several wholes a space follows the one the parsed
 * tree does (`computeCanonicalParent`): the first that closes no cycle, and a
 * container only when nothing aggregates it.
 */
function remainingWholes(dataStore: IfcDataStore, view: View, relations: readonly Relation[], removed: ReadonlyMap<number, unknown>): (space: number) => number | undefined {
  const wholes = new Map<number, number[]>(), containers = new Map<number, number>(), parts = new Map<number, number[]>();
  const add = (to: Map<number, number[]>, key: number, id: number) => { const ids = to.get(key); if (ids) ids.push(id); else to.set(key, [id]); };
  for (const { holding, place, held } of relations) for (const id of held) {
    if (holding !== CONTAINMENT) { add(wholes, id, place); add(parts, place, id); }
    else if (!containers.has(id)) containers.set(id, place);
  }
  const belowOf = (id: number) => {
    const below = new Set([id]);
    for (const part of below) for (const next of parts.get(part) ?? []) below.add(next);
    return below;
  };
  const above = (id: number): number | undefined => {
    const all = wholes.get(id) ?? [];
    if (all.length < 2) return all[0] ?? containers.get(id);
    const below = belowOf(id);
    return all.find(whole => !below.has(whole)) ?? all[0];
  };
  const storeyOf = effectiveStoreyResolver(dataStore, effectiveSpatialContext(dataStore, view));
  const known = new Map<number, number | undefined>();
  const find = (space: number): number | undefined => {
    const storey = storeyOf(space), visited = new Set<number>();
    for (let whole: number | undefined = space; whole !== undefined && !visited.has(whole); whole = above(whole)) {
      if (!removed.has(whole)) return storey === undefined || whole === storey || storeyOf(whole) === storey ? whole : storey;
      visited.add(whole);
    }
    return storey;
  };
  return space => {
    if (!known.has(space)) known.set(space, find(space));
    return known.get(space);
  };
}
