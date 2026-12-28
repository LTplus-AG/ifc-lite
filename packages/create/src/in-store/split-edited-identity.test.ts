/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A new room from a split is named after the room as it is saved, whatever way
 * the session wrote its attributes, and never takes a GlobalId that the session
 * gave another record.
 */

import { describe, expect, it } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { STOREY, candidate, face, open, type Session } from './__test__/room-relations.oracle.js';
import { deriveSplitGlobalId } from './edit/split-guid.js';
import { splitElementInStore } from './element-split.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';

const EDITED = '1EEEEEEEEEEEEEEEEEEE99', SOURCE = '1AAAAAAAAAAAAAAAAAAA20', BUILDING = 13;
const FIRST = deriveSplitGlobalId(SOURCE, () => false), SECOND = deriveSplitGlobalId(SOURCE, id => id === FIRST);
const SLOTS = { GlobalId: 0, Name: 2, ObjectType: 4 } as const;
type Slot = keyof typeof SLOTS;

/** A room read from a file, with a fixed GlobalId. */
async function start() {
  const s = await open();
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [
    { outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Room', ObjectType: 'Old', grossArea: 12, netArea: 12, derived: false }]);
  s.editor.setPositionalAttribute(room, 0, SOURCE);
  return { s: await open(s.save()), room };
}

const splits: Record<string, (s: Session, room: number) => number> = {
  'room layout': ({ store, editor }, room) => {
    const { created } = syncRoomLayoutInStore(store, editor, [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(3, 22.5, 24)]);
    expect(created).toHaveLength(1);
    return created[0];
  },
  'split tool': ({ store, editor }, room) => splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }).addedId,
};
const edits: Record<string, (s: Session, id: number, slot: Slot, text: string) => void> = {
  'as literal text': ({ editor }, id, slot, text) => { editor.setPositionalAttribute(id, SLOTS[slot], stepString(text)); },
  'by name': ({ view }, id, slot, text) => { view.setAttribute(id, slot, text); },
};
/** GlobalId, Name and ObjectType of a room as the saved file writes them. */
const savedRoom = (s: Session, id: number) =>
  new RegExp(`^#${id}=IFCSPACE\\(('[^']*'),[^,]*,([^,]*),[^,]*,([^,]*),`, 'm').exec(s.save())!.slice(1);

describe.each(Object.keys(splits))('a room split by the %s', how => {
  it.each(Object.keys(edits))('takes its names from a source edited %s', async edit => {
    const { s, room } = await start();
    for (const [slot, text] of [['GlobalId', EDITED], ['Name', 'New name'], ['ObjectType', 'Office']] as const) edits[edit](s, room, slot, text);
    const [globalId, name, objectType] = savedRoom(s, splits[how](s, room));
    expect(globalId).toBe(`'${deriveSplitGlobalId(EDITED, () => false)}'`);
    expect(name).toBe("'New name'");
    expect(objectType).toBe("'Office'");
  });

  it.each<[string, (s: Session) => void]>([
    ['edited as literal text', s => edits['as literal text'](s, BUILDING, 'GlobalId', FIRST)],
    ['edited by name', s => edits['by name'](s, BUILDING, 'GlobalId', FIRST)],
    ['edited by position', s => { s.editor.setPositionalAttribute(BUILDING, 0, FIRST); }],
    ['created as literal text', s => { s.editor.addEntity('IfcGroup', [stepString(FIRST), null, null, null, null]); }],
  ])('passes over the GlobalId of a record %s', async (_, change) => {
    const { s, room } = await start();
    change(s);
    const [globalId] = savedRoom(s, splits[how](s, room));
    expect(globalId).not.toBe(`'${FIRST}'`);
    expect(globalId).toBe(`'${SECOND}'`);
  });

  it.each(['#42', '$', '*', '.A.'])('keeps %s as text', async text => {
    const { s, room } = await start();
    for (const slot of ['Name', 'ObjectType'] as const) edits['as literal text'](s, room, slot, text);
    expect(savedRoom(s, splits[how](s, room)).slice(1)).toEqual([`'${text}'`, `'${text}'`]);
  });

  it('keeps a cleared Name unset instead of defaulting to Space', async () => {
    const { s, room } = await start();
    s.view.setAttribute(room, 'Name', '$');
    expect(savedRoom(s, splits[how](s, room))[1]).toBe('$');
  });
});
