/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14200: the engine refuses a wall removal whose union would have too many
 * corners. The callers that try a wall and carry on when it can't go must
 * report that refusal, not a smaller footprint or a misleading reason.
 *
 * The plate is a stand-in: two 4 x 3 m rooms side by side whose shared wall
 * gives a chosen refusal. The limit itself and the name of its refusal are
 * tested on the engine (`ring_limit_tests.rs`, `space_plate_tests.rs`).
 */
import { expect, it } from 'vitest';
import { applyLayoutOp, type Pt, type RoomPlate } from './room-layout-core.js';
import { storeyFootprintFaceInStore } from './room-footprint-native.js';

const OUTLINES: Record<number, Pt[]> = {
  1: [[0, 0], [4, 0], [4, 3], [0, 3]],
  2: [[4, 0], [8, 0], [8, 3], [4, 3]],
};
/** Half-edges per room, in outline order. 11 and 23 are the two sides of the shared wall. */
const EDGES: Record<number, number[]> = { 1: [10, 11, 12, 13], 2: [20, 21, 22, 23] };
const EXTERIOR = 0;

const refusal = (name: string, message: string) => Object.assign(new Error(message), { name });
const LIMIT = 'a room outline can have at most 16384 corners, and this edit would go past that';

/** A plate that answers the shared wall's removal with `mergeRefusal`. */
function twoRooms(mergeRefusal: Error): RoomPlate & { freed: boolean } {
  const unused = (): never => { throw new Error('not part of these edits'); };
  return {
    freed: false,
    snapshot: () => [1, 2].map((face) => ({ face, area: 12, simple: true, outline: OUTLINES[face] })),
    netOutline: (face) => new Float64Array(OUTLINES[face].flat()),
    boundingElements: (face) => EDGES[face].map((edge) => ({ edge, source: null })),
    findVertexNear: (x, y) => (x === 4 && y === 0 ? 5 : undefined),
    neighborAcross: (edge) => (edge === 11 ? 2 : edge === 23 ? 1 : EXTERIOR),
    roomIds: () => new Uint32Array([1, 2]),
    dissolveVertex: () => { throw refusal('VertexNotDissolvable', 'this node joins three or more walls'); },
    mergeFaces: () => { throw mergeRefusal; },
    removeEdge: () => { throw refusal('BordersExterior', 'this wall is the outer edge'); },
    prune: () => 0,
    splitEdge: unused,
    splitFace: unused,
    dragVertex: unused,
    duplicate: unused,
    free() { this.freed = true; },
  };
}

const wall = { corners: [[0, 0], [1, 0], [1, 1], [0, 1]] as Pt[], centreline: [[0, 0], [1, 0]] as [Pt, Pt], thickness: 1 };

it('footprint reports the corner limit instead of returning one room as the storey', () => {
  const plate = twoRooms(refusal('TooManyVertices', LIMIT));
  expect(() => storeyFootprintFaceInStore({ fromWallRects: () => plate }, [wall], 0.05)).toThrow(LIMIT);
  expect(plate.freed).toBe(true);
});

it('footprint still keeps a wall the engine refuses for another reason', () => {
  const plate = twoRooms(refusal('BridgeEdge', 'this wall bridges the room to itself'));
  expect(storeyFootprintFaceInStore({ fromWallRects: () => plate }, [wall], 0.05)?.centre).toEqual(OUTLINES[1]);
});

it('removing a wall at a junction reports the corner limit, not that no wall is there', () => {
  const remove = (error: Error) => () => applyLayoutOp(twoRooms(error), { kind: 'remove', at: [4, 0] }, 0.01);
  expect(remove(refusal('TooManyVertices', LIMIT))).toThrow(LIMIT);
  expect(remove(refusal('BridgeEdge', 'this wall bridges the room to itself'))).toThrow(/no wall here separates two rooms/);
});
