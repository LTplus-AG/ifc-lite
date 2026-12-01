/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walk from a point (#12224): arming leaves Walk for Select, a click on the
 * model starts Walk with that spot pending, a miss disarms.
 */

import '@/test/setup-dom.js';

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { resetFeaturesForTest } from '@/lib/features';
import type { MouseHandlerContext } from '../mouseHandlerTypes.js';
import { placesOnTap, runToolAt } from '../toolTap.js';
import { armWalkStartPick, disarmWalkStartPick, takeWalkStart, toggleWalkStartPick, walkStartStore } from './walkStart.js';

interface Vec3 { x: number; y: number; z: number }

function ctxWith(hit: { point: Vec3; normal: Vec3 } | null, camera: Vec3): MouseHandlerContext {
  const renderer = {
    raycastScene: () => (hit ? { intersection: { ...hit, expressId: 1 } } : null),
    getCamera: () => ({ getPosition: () => camera }),
  };
  return { renderer, getPickOptions: () => ({}) } as unknown as MouseHandlerContext;
}

const originalTool = useViewerStore.getState().activeTool;
afterEach(() => {
  resetFeaturesForTest();
  disarmWalkStartPick();
  takeWalkStart();
  useViewerStore.setState({ activeTool: originalTool });
});

describe('walk start pick', () => {
  it('arming from Walk switches to Select so the user can orbit to the spot', () => {
    useViewerStore.getState().setActiveTool('walk');
    armWalkStartPick();
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(walkStartStore.isArmed(), true);
    assert.equal(placesOnTap(null, 'select'), true, 'a long tap places, like the other placing tools');
  });

  it('a click on the model starts Walk there, the normal turned toward the viewer', () => {
    armWalkStartPick();
    // A wall face at z = 5 whose stored normal points away from a camera at z = 0.
    const ctx = ctxWith({ point: { x: 1, y: 1.2, z: 5 }, normal: { x: 0, y: 0, z: 1 } }, { x: 1, y: 1.6, z: 0 });
    assert.equal(runToolAt(ctx, 'select', 10, 10, () => {}), true, 'the click selects nothing');
    assert.equal(useViewerStore.getState().activeTool, 'walk');
    assert.equal(walkStartStore.isArmed(), false);
    const start = takeWalkStart();
    assert.deepEqual(start?.point, { x: 1, y: 1.2, z: 5 });
    assert.equal(start?.normal.z, -1, 'flipped to face the camera');
    assert.ok(Math.abs(start!.look.z - 5) < 1e-9, 'faces from the camera toward the spot');
    assert.equal(takeWalkStart(), null, 'taken once');
  });

  it('a normal already facing the camera is kept, not negated', () => {
    armWalkStartPick();
    const ctx = ctxWith({ point: { x: 1, y: 1.2, z: 5 }, normal: { x: 0, y: 0, z: -1 } }, { x: 1, y: 1.6, z: 0 });
    runToolAt(ctx, 'select', 10, 10, () => {});
    assert.equal(takeWalkStart()?.normal.z, -1);
  });

  it('a miss disarms and stays on Select, with nothing pending', () => {
    armWalkStartPick();
    assert.equal(runToolAt(ctxWith(null, { x: 0, y: 0, z: 0 }), 'select', 10, 10, () => {}), true);
    assert.equal(walkStartStore.isArmed(), false);
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(takeWalkStart(), null);
  });

  it('leaving Select disarms; a second press of the command cancels', () => {
    armWalkStartPick();
    useViewerStore.getState().setActiveTool('measure');
    assert.equal(walkStartStore.isArmed(), false, 'another tool disarms');
    toggleWalkStartPick();
    assert.equal(walkStartStore.isArmed(), true);
    toggleWalkStartPick();
    assert.equal(walkStartStore.isArmed(), false, 'pressed again, cancelled');
  });

  it('with Walk switched off by the host, a pick leaves no start pending', () => {
    armWalkStartPick();
    resetFeaturesForTest({ default: 'all', disable: ['tools.walk'] });
    assert.equal(runToolAt(ctxWith({ point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }, { x: 0, y: 5, z: -5 }), 'select', 1, 1, () => {}), true);
    assert.equal(walkStartStore.isArmed(), false, 'the pick was taken, then refused');
    assert.equal(useViewerStore.getState().activeTool, 'select');
    assert.equal(takeWalkStart(), null, 'nothing left for a later Walk entry');
  });

  it('unarmed, Select clicks are not taken', () => {
    assert.equal(runToolAt(ctxWith(null, { x: 0, y: 0, z: 0 }), 'select', 10, 10, () => {}), false);
  });
});
