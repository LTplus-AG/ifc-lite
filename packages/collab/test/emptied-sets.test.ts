/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A set that loses its last member keeps what someone else adds to it at the same moment (#15606). */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCollabDoc, entitiesMap, LOCAL_ORIGIN } from '../src/doc/schema.js';
import {
  createEntity, deletePropertyValue, deleteQuantityValue, entityToJSON, getPropertyValue, getQuantityValue, setPropertyValue, setQuantityValue,
} from '../src/doc/entity.js';
import { declaredQuantity } from '../src/doc/quantity-types.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';
import { createUndoManager } from '../src/undo.js';

const WALL = '/m0/wall';
const text = (value: string) => ({ type: 'IfcLabel', value });

function room(clientID: number): Y.Doc {
  const doc = createCollabDoc();
  doc.clientID = clientID;
  createEntity(doc, WALL, { ifcClass: 'IfcWall' });
  setPropertyValue(doc, WALL, 'P', 'X', text('1'));
  setQuantityValue(doc, WALL, 'Q', 'X', 1, { type: 'IfcQuantityLength' });
  return doc;
}
function twin(doc: Y.Doc, clientID: number): Y.Doc {
  const other = createCollabDoc();
  other.clientID = clientID;
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  return other;
}
function meet(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
}
const wall = (doc: Y.Doc) => entityToJSON(entitiesMap(doc).get(WALL)!);

describe('the last member of a set is deleted while someone else adds one', () => {
  for (const [first, second] of [[1, 2], [2, 1]] as const) {
    it(`keeps the added one for both and for who joins later (clients ${first} and ${second})`, () => {
      const a = room(first), b = twin(a, second);
      expect(deletePropertyValue(a, WALL, 'P', 'X')).toBe(true);
      expect(deleteQuantityValue(a, WALL, 'Q', 'X')).toBe(true);
      setPropertyValue(b, WALL, 'P', 'Y', text('2'));
      setQuantityValue(b, WALL, 'Q', 'Y', 2, { type: 'IfcQuantityArea' });
      meet(a, b);
      for (const doc of [a, b, twin(a, 3)]) {
        expect(getPropertyValue(doc, WALL, 'P', 'X')).toBeUndefined();
        expect(getPropertyValue(doc, WALL, 'P', 'Y')).toEqual(text('2'));
        expect(getQuantityValue(doc, WALL, 'Q', 'X')).toBeUndefined();
        expect(getQuantityValue(doc, WALL, 'Q', 'Y')).toBe(2);
        expect(declaredQuantity(doc, WALL, 'Q', 'Y', 2)).toEqual({ type: 'IfcQuantityArea' });
      }
    });
  }

  it('is a set without members for nobody who reads it', () => {
    const doc = room(1);
    deletePropertyValue(doc, WALL, 'P', 'X');
    deleteQuantityValue(doc, WALL, 'Q', 'X');
    expect(Object.keys(wall(doc).psets)).toEqual([]);
    expect(Object.keys(wall(doc).quantities)).toEqual([]);
    expect(JSON.stringify(snapshotToIfcx(doc))).not.toMatch(/setEmptied|"[^"]*::P::|"[^"]*::Q::/);
    expect(deletePropertyValue(doc, WALL, 'P', 'X')).toBe(false);
  });

  it('comes back with one undo', () => {
    const doc = room(1), history = createUndoManager(doc, { captureTimeout: 0 });
    doc.transact(() => { deletePropertyValue(doc, WALL, 'P', 'X'); }, LOCAL_ORIGIN);
    history.undo();
    expect(getPropertyValue(doc, WALL, 'P', 'X')).toEqual(text('1'));
    history.redo();
    expect(getPropertyValue(doc, WALL, 'P', 'X')).toBeUndefined();
  });
});
