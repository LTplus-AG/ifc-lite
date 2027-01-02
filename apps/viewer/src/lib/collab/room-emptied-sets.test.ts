/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A set that a peer empties while another adds to it, as the viewer that listens gets it (#15606).
 * The document and the helpers are the real ones; only the handlers are written down.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { roomYjs as Y, type RoomDoc } from '../../test/collab-room-harness.js';
import { registerEntityMaps } from './entity-paths.js';
import { attachRemoteApply } from './mutation-bridge.js';
import { collabAttemptApis } from './session-attempt.js';

const WALL = '/m0/wall', MODEL = 'm', ID = 7;
const { doc: api } = collabAttemptApis(collab);
const text = (value: string) => ({ type: 'IfcLabel', value });

const KINDS = [
  { kind: 'property', set: (doc: RoomDoc, name: string, value: string) => { collab.setPropertyValue(doc, WALL, 'Own', name, text(value)); },
    remove: (doc: RoomDoc, name: string) => { collab.deletePropertyValue(doc, WALL, 'Own', name); } },
  { kind: 'quantity', set: (doc: RoomDoc, name: string, value: string) => { collab.setQuantityValue(doc, WALL, 'Own', name, Number(value)); },
    remove: (doc: RoomDoc, name: string) => { collab.deleteQuantityValue(doc, WALL, 'Own', name); } },
] as const;

/** A viewer in the room, what it was told, and the way a copy of the room gets to it. */
function viewer(doc: RoomDoc) {
  const told: string[] = [];
  const store = { entityIndex: { byId: new Map() } } as unknown as IfcDataStore;
  registerEntityMaps(store, new Map([[ID, WALL]]), new Map([[WALL, ID]]));
  const detach = attachRemoteApply(api, { doc } as Pick<CollabSession, 'doc'>, () => ({ modelId: MODEL, store }), {
    isLocallyDeleted: () => false, onRejectedWrite: (reason) => assert.fail(reason), onAttribute: () => {},
    onProperty: (_model, _id, _set, name, value) => { told.push(`${name}=${String(value)}`); },
    onPropertyDelete: (_model, _id, _set, name) => { told.push(`-${name}`); },
    onPsetDelete: () => { told.push('-set'); },
    onQuantity: (_model, _id, _set, name, value) => { told.push(`${name}=${value}`); },
    onQuantityDelete: (_model, _id, _set, name) => { told.push(`-${name}`); },
    onQsetDelete: () => { told.push('-set'); },
  });
  return { told, detach, take: (from: RoomDoc) => { Y.applyUpdate(doc, Y.encodeStateAsUpdate(from)); } };
}

function copyOf(doc: RoomDoc): RoomDoc {
  const copy: RoomDoc = collab.createCollabDoc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

for (const { kind, set, remove } of KINDS) {
  describe(`a ${kind} set that loses its last member (#15606)`, () => {
    const shared = (): RoomDoc => {
      const doc: RoomDoc = collab.createCollabDoc();
      collab.createEntity(doc, WALL, { ifcClass: 'IfcWall' });
      set(doc, 'X', '1');
      return doc;
    };

    for (const order of ['the deletion comes first', 'the addition comes first']) {
      it(`shows the member someone else added meanwhile, when ${order}`, () => {
        const doc = shared(), deleting = copyOf(doc), adding = copyOf(doc), { told, detach, take } = viewer(doc);
        remove(deleting, 'X');
        set(adding, 'Y', '2');
        const [first, second] = order.startsWith('the deletion') ? [deleting, adding] : [adding, deleting];
        take(first);
        take(second);
        detach();
        const shown = new Set<string>();
        for (const each of told) {
          if (each === '-set') shown.clear();
          else if (each[0] === '-') shown.delete(each.slice(1));
          else shown.add(each.split('=')[0]);
        }
        assert.deepEqual([...shown], ['Y'], told.join());
      });
    }

    it('is replaced as a whole when it is emptied and filled again before the change comes', () => {
      const doc = shared(), other = copyOf(doc), { told, detach, take } = viewer(doc);
      remove(other, 'X');
      set(other, 'X', '3');
      take(other);
      // A member that was only written over leaves the rest of the set alone.
      set(other, 'X', '4');
      take(other);
      detach();
      assert.deepEqual(told, ['-set', 'X=3', 'X=4']);
    });
  });
}
