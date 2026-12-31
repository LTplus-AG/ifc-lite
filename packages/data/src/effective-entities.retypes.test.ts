/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { iterateEffectiveEntities, type EffectiveEntityOverlay, type EffectiveEntitySource } from './effective-entities.js';

it('checks each source bucket once when many rows move into a requested class (#15259)', () => {
  const ids = Array.from({ length: 256 }, (_, i) => i + 1);
  let reads = 0;
  const walls = new Proxy(ids, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const source: EffectiveEntitySource = {
    entityIndex: {
      byType: new Map([['IFCWALL', walls], ['IFCDOOR', [500]]]),
      byId: new Map(ids.map(id => [id, { type: 'IFCWALL' }])),
    },
  };
  const order = [...ids].reverse();
  const retypes = new Map(order.map(id => [id, { newType: 'IfcDoor' }]));
  const overlay: EffectiveEntityOverlay = {
    isDeleted: () => false,
    getTypeMutations: () => retypes,
    getNewEntities: () => [{ expressId: 600, type: 'IfcDoor' }],
  };
  const rows = [...iterateEffectiveEntities(source, overlay, ['IfcDoor'])];
  expect(rows).toEqual([500, ...order, 600].map(expressId => ({
    expressId, type: 'IFCDOOR', overlayCreated: expressId === 600,
  })));
  expect(reads).toBeLessThanOrEqual(ids.length);
});

it('requires membership in the original class even for deferred records and repeated queries (#15259)', () => {
  const beams = [4, 2];
  const source: EffectiveEntitySource = {
    entityIndex: {
      byType: new Map([['IFCBEAM', beams], ['IFCWALL', [3, 1, 3]]]),
      byId: new Map([[1, { type: 'IfcWall' }], [2, { type: 'IfcBeam' }], [3, { type: 'IfcBeam' }]]),
    },
    deferredEntityIndex: new Map([[4, { type: 'IfcBeam' }]]),
  };
  // #3 occurs in the wall list but its point lookup names a different bucket.
  const retypes = new Map([1, 2, 3, 4].map(id => [id, { newType: 'IfcDoor' }]));
  const overlay: EffectiveEntityOverlay = {
    isDeleted: () => false,
    getTypeMutations: () => retypes,
    getNewEntities: () => [],
  };
  const doors = () => Array.from(iterateEffectiveEntities(source, overlay, ['IFCDOOR']), row => row.expressId);
  expect(doors()).toEqual([1, 2, 4]);
  beams.splice(0, 2, 3, 4);
  expect(doors()).toEqual([1, 3, 4]);
});

it('preserves membership for live retype entries appended while the iterator is suspended (#15259)', () => {
  const source: EffectiveEntitySource = {
    entityIndex: {
      byType: new Map([['IFCWALL', [1, 2, 3, 4]]]),
      byId: new Map([1, 2, 3, 4, 9].map(id => [id, { type: 'IfcWall' }])),
    },
  };
  const retypes = new Map([
    [3, { newType: 'IfcDoor' }],
    [2, { newType: 'IfcDoor' }],
  ]);
  const overlay: EffectiveEntityOverlay = {
    isDeleted: () => false,
    getTypeMutations: () => retypes,
    getNewEntities: () => [],
  };
  const iter = iterateEffectiveEntities(source, overlay, ['IfcDoor']);
  expect(iter.next()).toEqual({ done: false, value: { expressId: 3, type: 'IFCDOOR', overlayCreated: false } });

  // Append an already-passed id (#1), an unvisited id (#4), and a non-member (#9).
  retypes.set(1, { newType: 'IfcDoor' });
  retypes.set(4, { newType: 'IfcDoor' });
  retypes.set(9, { newType: 'IfcDoor' });

  const rest = Array.from(iter, row => row.expressId);
  expect(rest).toEqual([2, 1, 4]);
});
