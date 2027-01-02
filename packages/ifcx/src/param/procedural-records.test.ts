/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Which solid a record describes (ifcx-param, spec/hashes-records.md and spec/ops.md).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readRecord } from './procedural-records.js';

const path = '#/representations/0/ops/0';
const rectangle = { profile: 'rectangle', origin: [1, 0], x: 1, y: 2 };
const circle = { profile: 'circle', origin: [2, 0], radius: 0.5 };
const extrude = (profile: object, more = {}) => ({ record: 'extrude', path, frames: [], profile, depth: 2, ...more });
const revolve = (profile: object, angle: number) => ({ record: 'revolve', path, frames: [], profile, angle });
const block = (x: number, more = {}) => ({ record: 'extrude', path, frames: [], block: { x: [x, x + 1], y: [0, 1], z: [0, 1] }, ...more });
const boolean = (...operands: unknown[]) => ({ record: 'boolean', path: '#/b', frames: [{ origin: [9, 9, 9] }], operation: 'union', operands });

it('applies the frames from the innermost out, and normalises their axes', () => {
  const shape = readRecord(extrude(rectangle, { frames: [{ origin: [1, 0, 0] }, { origin: [0, 0, 5], axis: [2, 0, 0], refDirection: [0, 3, 0] }] }));
  // The outer frame has x along the y of the element, y along its z and z along its x.
  assert.deepEqual(shape?.solid?.matrix, [[0, 1, 0, 0], [0, 0, 1, 0], [1, 0, 0, 0], [0, 1, 5, 1]]);
});

it('places an outline by the frame of its profile, and keeps it counter-clockwise when that turns it over', () => {
  const frame = { origin: [3, 0, 0], axis: [0, 0, -1], refDirection: [-1, 0, 0] };
  const [outline] = readRecord(extrude({ ...rectangle, frame }))!.solid!.outlines;
  assert.deepEqual(outline, { kind: 'polygon', points: [[2, 0], [2, 2], [1, 2], [1, 0]] });
  const [ring] = readRecord(extrude({ ...circle, frame }))!.solid!.outlines;
  assert.deepEqual(ring, { kind: 'circle', center: [1, 0], start: [0.5, 0], radius: 0.5 });
});

it('has no solid for a boolean, a supplied mesh, and what the precision of the output cannot show', () => {
  for (const [record, op] of [
    [boolean(block(0), block(1)), 'union'], [{ record: 'mesh', path, frames: [], digest: 'sha256-0' }, 'mesh'],
    [boolean({ record: 'mesh', path, frames: [], digest: 'sha256-0' }), 'union'],
    [extrude({ ...circle, radius: 0.5, profile: 'circleHollow', wall: 1e-6 }), 'extrude'],
    [extrude({ profile: 'polygon', points: [[0, 0], [1, 0], [1, 1e-6], [0, 1]] }), 'extrude'],
    [extrude(rectangle, { depth: 1e-6 }), 'extrude'], [block(0, { block: { x: [0, 1], y: [0, 1], z: [0, 1e-6] } }), 'block'],
  ] as const) {
    const shape = readRecord(record);
    assert.deepEqual([shape?.op, shape?.solid], [op, undefined]);
  }
  assert.equal(readRecord({ record: 'sweep', path, frames: [] }), undefined);
  assert.equal(readRecord(extrude(circle, { frames: [{ origin: [0, 0, 0], axis: [0, 0, 0], refDirection: [1, 0, 0] }] })), undefined);
});

it('puts a block at its lowest z, and turns a revolution by its angle', () => {
  const { solid } = readRecord(block(4, { frames: [{ origin: [0, 0, 5] }], block: { x: [4, 6], y: [1, 2], z: [-1, 3] } }))!;
  assert.deepEqual(solid, {
    kind: 'extrusion', matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 4, 1]], depth: 4,
    outlines: [{ kind: 'polygon', points: [[4, 1], [6, 1], [6, 2], [4, 2]] }],
  });
  const turned = readRecord(revolve(circle, 1.5))!.solid;
  assert.deepEqual(turned && [turned.kind, 'angle' in turned && turned.angle], ['revolution', 1.5]);
  assert.equal(readRecord(revolve(circle, 7)), undefined);
});

it('takes the one operand of a boolean for its result, where the operand stands', () => {
  const only = readRecord(boolean(block(4)))!;
  // The frames of the operand hold already those of the boolean.
  assert.deepEqual(only, { ...readRecord(block(4)), path: '#/b' });
  assert.equal(only.solid?.kind, 'extrusion');
});

it('bounds a cycle of single operands without rejecting a deep finite chain (ifcx-param#95)', () => {
  const cycle = boolean();
  cycle.operands.push(cycle);
  assert.equal(readRecord(cycle), undefined);
  let nested: unknown = block(4);
  for (let i = 0; i < 10_000; i++) nested = boolean(nested);
  assert.equal(readRecord(nested)?.solid?.kind, 'extrusion');
});

it('does not emit degenerate profile holes or parallel frame axes', () => {
  assert.equal(readRecord(extrude({ ...circle, profile: 'circleHollow', wall: 0.6 })), undefined);
  assert.equal(readRecord(extrude({ ...rectangle, profile: 'rectangleHollow', wall: 0.5 })), undefined);
  const parallel = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [0, 0, 1] };
  assert.equal(readRecord(extrude(circle, { frames: [parallel] })), undefined);
});

it('propagates undefined when frame composition or block base transform overflows to non-finite', () => {
  const overflowFrames = [{ origin: [1e308, 0, 0] }, { origin: [1e308, 0, 0] }];
  assert.equal(readRecord(extrude(rectangle, { frames: overflowFrames })), undefined);
  assert.equal(
    readRecord(block(0, { frames: [{ origin: [0, 0, 1e308] }], block: { x: [0, 1], y: [0, 1], z: [1e308, 1.5e308] } })),
    undefined,
  );
  // Valid non-overflowing frame composition and block z-offset still resolve cleanly.
  const validExtrude = readRecord(extrude(rectangle, { frames: [{ origin: [1, 2, 3] }, { origin: [4, 5, 6] }] }));
  assert.deepEqual(validExtrude?.solid?.matrix[3], [5, 7, 9, 1]);
  const validBlock = readRecord(block(0, { frames: [{ origin: [0, 0, 5] }], block: { x: [0, 1], y: [0, 1], z: [2, 6] } }));
  assert.deepEqual(validBlock?.solid?.matrix[3], [0, 0, 7, 1]);
});
