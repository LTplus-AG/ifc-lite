/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A quantity and what it measures belong together (#14866), whoever writes them and in whatever order. */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCollabDoc, entitiesMap, LOCAL_ORIGIN } from '../src/doc/schema.js';
import { createEntity, deleteEntity, deleteQuantityValue, getQuantityValue, setQuantityValue } from '../src/doc/entity.js';
import { declaredQuantity, listDeclaredQuantities, quantityTypesMap, type QuantityDeclaration } from '../src/doc/quantity-types.js';
import { seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { seedFromStep } from '../src/snapshot/from-step.js';
import { createUndoManager } from '../src/undo.js';

const WALL = '/m0/wall', SET = 'Qto_WallBaseQuantities', NAME = 'Size';
const LENGTH: QuantityDeclaration = { type: 'IfcQuantityLength', unit: { symbol: 'mm', siScale: 0.001 } };
const AREA: QuantityDeclaration = { type: 'IfcQuantityArea' };

function room(clientID = 1): Y.Doc {
  const doc = createCollabDoc();
  doc.clientID = clientID;
  createEntity(doc, WALL, { ifcClass: 'IfcWall' });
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
const write = (doc: Y.Doc, value: number, declaration?: QuantityDeclaration) =>
  doc.transact(() => setQuantityValue(doc, WALL, SET, NAME, value, declaration), LOCAL_ORIGIN);
const read = (doc: Y.Doc) => {
  const value = getQuantityValue(doc, WALL, SET, NAME);
  return value === undefined ? undefined : { value, declared: declaredQuantity(doc, WALL, SET, NAME, value) };
};
/** What an older viewer does: it knows the number only. */
const oldWrite = (doc: Y.Doc, value: number) => {
  const sets = entitiesMap(doc).get(WALL)!.get('quantities') as Y.Map<Y.Map<number>>;
  if (!sets.has(SET)) sets.set(SET, new Y.Map<number>());
  sets.get(SET)!.set(NAME, value);
};
const oldDelete = (doc: Y.Doc) => (entitiesMap(doc).get(WALL)!.get('quantities') as Y.Map<Y.Map<number>>).delete(SET);

it('keeps a concurrent sibling when the last space quantity is deleted (#14971)', () => {
  const a = room(), path = '/m0/space', set = 'Qto_SpaceBaseQuantities';
  createEntity(a, path, { ifcClass: 'IfcSpace' });
  setQuantityValue(a, path, set, 'Height', 3);
  const b = twin(a, 2);
  expect(deleteQuantityValue(a, path, set, 'Height')).toBe(true);
  setQuantityValue(b, path, set, 'GrossFloorArea', 7.5, AREA);
  meet(a, b);
  for (const doc of [a, b, twin(a, 3)]) {
    expect(getQuantityValue(doc, path, set, 'Height')).toBeUndefined();
    expect(getQuantityValue(doc, path, set, 'GrossFloorArea')).toBe(7.5);
    expect(declaredQuantity(doc, path, set, 'GrossFloorArea', 7.5)).toEqual(AREA);
  }
});

describe('what a quantity measures', () => {
  it('is read back with the number', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    expect(read(doc)).toEqual({ value: 3000, declared: LENGTH });
  });

  it('is taken from what a file states, never from what every object has', () => {
    const doc = createCollabDoc();
    seedFromStep(doc, { entities: [
      { guid: 'a', ifcClass: 'IfcWall', quantities: JSON.parse('{"__proto__":{"constructor":4}}'), quantityTypes: {} },
      { guid: 'b', ifcClass: 'IfcWall', quantities: { [SET]: { constructor: 5, [NAME]: 6 } }, quantityTypes: { [SET]: { [NAME]: AREA } } },
      { guid: 'c', ifcClass: 'IfcWall', quantities: JSON.parse('{"__proto__":{"constructor":7}}'), quantityTypes: JSON.parse('{"__proto__":{"constructor":{"type":"IfcQuantityArea"}}}') },
    ] });
    expect(listDeclaredQuantities(doc).map(({ set, name, value, declaration }) => [set, name, value, declaration]))
      .toEqual([[SET, NAME, 6, AREA], ['__proto__', 'constructor', 7, AREA]]);
  });

  it.each([[1, 2], [2, 1]])('ends as one matching pair for two people who set it at once (clients %i and %i)', (first, second) => {
    const a = room(first), b = twin(a, second);
    write(a, 3000, LENGTH);
    write(b, 12, AREA);
    meet(a, b);
    expect(read(a)).toEqual(read(b));
    expect([{ value: 3000, declared: LENGTH }, { value: 12, declared: AREA }]).toContainEqual(read(a));
  });

  it('never pairs a number with an entry that was written for another', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    oldWrite(doc, 12);
    expect(read(doc)).toEqual({ value: 12, declared: undefined });
  });

  it('goes with the quantity, its set and its element', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    deleteQuantityValue(doc, WALL, SET, NAME);
    expect(quantityTypesMap(doc).size).toBe(0);
    write(doc, 3000, LENGTH);
    createEntity(doc, `${WALL}2`, { ifcClass: 'IfcWall' });
    setQuantityValue(doc, `${WALL}2`, SET, NAME, 5, AREA);
    deleteEntity(doc, WALL);
    expect(declaredQuantity(doc, `${WALL}2`, SET, NAME, 5)).toEqual(AREA);
    expect(quantityTypesMap(doc).size).toBe(1);
  });

  it('is new when the quantity is deleted and made again, also after an older viewer deleted it', () => {
    for (const remove of [(doc: Y.Doc) => { deleteQuantityValue(doc, WALL, SET, NAME); }, oldDelete]) {
      const doc = room();
      write(doc, 3000, LENGTH);
      remove(doc);
      expect(read(doc)).toBeUndefined();
      write(doc, 3000, AREA);
      expect(read(doc)).toEqual({ value: 3000, declared: AREA });
      remove(doc);
      write(doc, 3000);
      expect(read(doc)).toEqual({ value: 3000, declared: undefined });
    }
  });

  it('stays when an older viewer deletes a quantity and makes it again with the same number, which nobody can tell', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    oldDelete(doc);
    expect(listDeclaredQuantities(doc)).toHaveLength(1);
    oldWrite(doc, 3000);
    expect(read(doc)).toEqual({ value: 3000, declared: LENGTH });
    oldWrite(doc, 12);
    expect(read(doc)).toEqual({ value: 12, declared: undefined });
  });

  it('has one entry for a quantity, whatever else is written beside it', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    for (const key of [`[ "${WALL}","${SET}","${NAME}"]`, JSON.stringify([WALL, SET, NAME, 'more']), JSON.stringify([WALL, SET]), JSON.stringify([WALL, SET, 7]), 'no key', '{}']) {
      quantityTypesMap(doc).set(key, { value: 3000, ...AREA });
    }
    expect(listDeclaredQuantities(doc)).toEqual([{ path: WALL, set: SET, name: NAME, value: 3000, declaration: LENGTH }]);
  });

  it('is not kept for what replaces the whole document', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    seedFromIfcx(doc, { header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {}, data: [] } as never, { reset: true });
    expect(quantityTypesMap(doc).size).toBe(0);
  });

  it('looks only at the quantities of the element that is deleted, however many the room has', () => {
    const doc = room();
    write(doc, 3000, LENGTH);
    for (let i = 0; i < 500; i++) {
      createEntity(doc, `/m0/other${i}`, { ifcClass: 'IfcWall' });
      setQuantityValue(doc, `/m0/other${i}`, SET, NAME, i, AREA);
    }
    const entries = quantityTypesMap(doc), visited: string[] = [];
    const { has, keys } = entries;
    entries.has = (key) => { visited.push(key); return has.call(entries, key); };
    entries.keys = () => { visited.push('all'); return keys.call(entries); };
    entries.forEach = () => { visited.push('all'); };
    deleteEntity(doc, WALL);
    expect(visited).toEqual([JSON.stringify([WALL, SET, NAME])]);
    expect(entries.size).toBe(500);
  });

  it('follows undo and redo', () => {
    const doc = room(), history = createUndoManager(doc, { captureTimeout: 0 });
    write(doc, 3000, LENGTH);
    write(doc, 12, AREA);
    history.undo();
    expect(read(doc)).toEqual({ value: 3000, declared: LENGTH });
    history.undo();
    expect(read(doc)).toBeUndefined();
    expect(quantityTypesMap(doc).size).toBe(0);
    history.redo();
    expect(read(doc)).toEqual({ value: 3000, declared: LENGTH });
    doc.transact(() => { deleteEntity(doc, WALL); }, LOCAL_ORIGIN);
    history.undo();
    expect(read(doc)).toEqual({ value: 3000, declared: LENGTH });
  });

  it('says that an entry cannot be read, and does not guess', () => {
    const doc = room(), key = JSON.stringify([WALL, SET, NAME]);
    write(doc, 3000, LENGTH);
    for (const [entry, declared] of [
      [{ value: 3000, type: 7 }, { type: null }],
      [{ value: 3000, type: 'IfcQuantityLength', unit: { symbol: 'mm', siScale: 0 } }, { type: 'IfcQuantityLength', unit: null }],
      ['mm', undefined], [null, undefined],
    ] as const) {
      quantityTypesMap(doc).set(key, entry);
      expect(declaredQuantity(doc, WALL, SET, NAME, 3000)).toEqual(declared);
    }
  });
});
