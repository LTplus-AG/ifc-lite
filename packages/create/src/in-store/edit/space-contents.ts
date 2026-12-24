/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import { effectiveStoreyResolver, type IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { effectiveSpatialContext } from './effective-storey.js';
import { readAttributes } from './placement-core.js';
import { refToken } from '../copy-frame.js';
import { asRef, refList } from '../style-entity-reader.js';

/** The slots of the relations that give an object its place: the place, and what it holds. */
const HOLDING = {
  IFCRELAGGREGATES: { place: 4, held: 5 },
  IFCRELCONTAINEDINSPATIALSTRUCTURE: { place: 5, held: 4 },
} as const;
type Holding = keyof typeof HOLDING;

/**
 * Before spaces are removed, give what they hold a new place: the export drops
 * a relation whose space is gone, which would leave its parts and elements
 * without a storey (#14892). `removed` maps each space to the one that takes
 * over its area, or to null when none does.
 *
 * The parts of a space go to the nearest whole above it that stays, on the same
 * storey, or else to the storey itself. Elements contained in it go to the space
 * that takes over its area, or else to where the parts go. What another relation
 * already gives a place keeps only that one. Each relation keeps its identity
 * and is only pointed at the new place.
 */
export function rehomeSpaceContents(dataStore: IfcDataStore, editor: StoreEditor, removed: ReadonlyMap<number, number | null>): void {
  if (removed.size === 0) return;
  const view = editor.getMutationView(), stays = (id: number) => !removed.has(id) && !view.isDeleted(id);
  const relations = [...iterateEffectiveEntities(dataStore, view, Object.keys(HOLDING))].flatMap(({ expressId, type }) => {
    const holding = type.toUpperCase() as Holding, attrs = readAttributes(dataStore, view, editor, expressId);
    const place = asRef(attrs?.[HOLDING[holding].place]);
    return attrs && place !== null ? [{ expressId, holding, place, held: refList(attrs[HOLDING[holding].held]) }] : [];
  });
  const leaving = relations.filter(({ place, held }) => removed.has(place) && held.some(stays));
  if (leaving.length === 0) return;

  const placed = new Set(relations.filter(({ place }) => stays(place)).flatMap(({ held }) => held));
  const storeyOf = effectiveStoreyResolver(dataStore, effectiveSpatialContext(dataStore, view));
  const remainingWhole = (id: number): number | undefined => {
    const storey = storeyOf(id), visited = new Set<number>();
    for (let whole: number | undefined = id; whole !== undefined && !visited.has(whole);) {
      if (!removed.has(whole)) return storey === undefined || whole === storey || storeyOf(whole) === storey ? whole : storey;
      visited.add(whole);
      const part: number = whole;
      whole = relations.find(({ holding, place, held }) => holding === 'IFCRELAGGREGATES' && held.includes(part) && !view.isDeleted(place))?.place;
    }
    return storey;
  };
  // Every place is found before the first relation moves, so one move cannot change the answer for the next.
  const homes = leaving.map(({ holding, place }) => (holding === 'IFCRELAGGREGATES' ? null : removed.get(place)) ?? remainingWhole(place));
  leaving.forEach(({ expressId, holding, held }, i) => {
    const home = homes[i], moving = held.filter(id => stays(id) && !placed.has(id));
    if (home === undefined || moving.length === 0) return;
    for (const id of moving) placed.add(id);
    if (moving.length < held.length) editor.setPositionalAttribute(expressId, HOLDING[holding].held, moving.map(refToken));
    editor.setPositionalAttribute(expressId, HOLDING[holding].place, refToken(home));
  });
}
