/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { readRelationAttributes } from './placement-core.js';
import { HOLDING } from './space-contents.js';
import { refToken } from '../copy-frame.js';
import { asRef, refList } from '../style-entity-reader.js';

/**
 * The relations that only say that things belong together, by the slot of the one side and of the list. A room can be
 * on either side: a zone lists rooms, and a room lists the elements that also reach into it, or its finishes.
 * Types of the same `kind` mean the same: a zone needs a room once, with or without a factor.
 */
const MEMBERSHIPS = {
  IFCRELASSIGNSTOGROUP: { kind: 'group', one: 6, list: 4 },
  IFCRELASSIGNSTOGROUPBYFACTOR: { kind: 'group', one: 6, list: 4 },
  IFCRELSERVICESBUILDINGS: { kind: 'system', one: 4, list: 5 },
  IFCRELREFERENCEDINSPATIALSTRUCTURE: { kind: 'reference', one: 5, list: 4 },
  IFCRELCOVERSSPACES: { kind: 'finish', one: 4, list: 5 },
} as const;

/** What each of `rooms` holds: the elements it contains, and its parts. */
export function roomContents(dataStore: IfcDataStore, editor: StoreEditor, rooms: ReadonlySet<number>): Map<number, Set<number>> {
  const view = editor.getMutationView(), contents = new Map([...rooms].map((room): [number, Set<number>] => [room, new Set()]));
  if (rooms.size > 0) for (const { expressId, type } of iterateEffectiveEntities(dataStore, view, Object.keys(HOLDING))) {
    const slots = HOLDING[type.toUpperCase() as keyof typeof HOLDING], attrs = readRelationAttributes(dataStore, view, editor, expressId);
    const room = asRef(attrs?.[slots.place]), held = room === null ? undefined : contents.get(room);
    if (attrs && held) for (const id of refList(attrs[slots.held])) held.add(id);
  }
  return contents;
}

/**
 * Before merged rooms are removed, let the room that takes over the area of each (`merged`) take its place in zones
 * and other groups, for the systems that serve it, and with the elements and finishes that name it (#14972). The
 * relations stay the same ones. What the remaining room already has, or holds, is not listed a second time.
 *
 * Call it once the contents of the merged rooms have moved. `before` is what the remaining rooms held until then:
 * an element that came since is taken out of the references of its new room, and what the file already gave twice stays.
 */
export function moveSpaceMemberships(dataStore: IfcDataStore, editor: StoreEditor, merged: ReadonlyMap<number, number>, before: ReadonlyMap<number, ReadonlySet<number>>): void {
  if (merged.size === 0) return;
  const view = editor.getMutationView(), now = (id: number) => merged.get(id) ?? id;
  const relations = [...iterateEffectiveEntities(dataStore, view, Object.keys(MEMBERSHIPS))].flatMap(({ expressId, type }) => {
    const slots = MEMBERSHIPS[type.toUpperCase() as keyof typeof MEMBERSHIPS], attrs = readRelationAttributes(dataStore, view, editor, expressId);
    const one = asRef(attrs?.[slots.one]);
    return attrs && one !== null ? [{ expressId, slots, one, members: refList(attrs[slots.list]) }] : [];
  });
  const known = new Map<string, Set<number>>();
  const membersOf = (kind: string, one: number) => {
    const key = `${kind}#${one}`;
    let members = known.get(key);
    if (!members) known.set(key, members = new Set());
    return members;
  };
  // What a room holds is in it already: a reference is for what reaches in from elsewhere.
  const contents = roomContents(dataStore, editor, new Set(merged.values()));
  for (const [room, held] of contents) for (const id of held) membersOf('reference', room).add(id);
  const came = (room: number, id: number) => contents.get(room)?.has(id) === true && !before.get(room)?.has(id);
  for (const { slots, one, members } of relations) if (!merged.has(one)) {
    for (const id of members) if (!merged.has(id)) membersOf(slots.kind, one).add(id);
  }
  for (const { expressId, slots, one, members } of relations) {
    const place = now(one), listed = membersOf(slots.kind, place), next: number[] = [];
    let taken = false, left = false;
    for (const id of members) {
      const member = now(id);
      if (place === one && member === id) {
        if (slots.kind === 'reference' && came(one, id)) left = true; else next.push(id);
        continue;
      }
      if (member === place || listed.has(member)) continue;
      listed.add(member);
      next.push(member);
      taken = true;
    }
    // Without anything to take over, the relation loses the merged room when that is removed.
    if (!taken && !left) continue;
    if (next.length === 0) { editor.removeEntity(expressId); continue; }
    if (place !== one) editor.setPositionalAttribute(expressId, slots.one, refToken(place));
    if (next.length !== members.length || next.some((id, i) => id !== members[i])) editor.setPositionalAttribute(expressId, slots.list, next.map(refToken));
  }
}
