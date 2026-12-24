/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewport glue: camera moves made by someone else (a tween, inertia, a
 * zoom) set the walker down once they stop, never once per frame; float mode
 * follows the camera instead of dropping to a floor; dispose stops writing.
 */

import '@/test/setup-dom.js';

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer } from '@ifc-lite/renderer';
import { TestScene } from '@/test/walk-scene-fixture.js';
import { createWalkController, type WalkController } from './walkController.js';

interface Vec3 { x: number; y: number; z: number }

function twoSlabs(scene: TestScene): void {
  scene.box([-20, -0.3, -20], [20, 0, 20], 'IfcSlab');
  scene.box([-20, 4, -20], [20, 4.3, 20], 'IfcSlab');
}

/** A roofed 6 x 6 m house open towards +z, without terrain. */
function openHouse(scene: TestScene): void {
  scene.box([-3, -0.3, -3], [3, 0, 3], 'IfcSlab');
  scene.box([-3, 3, -3], [3, 3.3, 3], 'IfcRoof');
  scene.box([-3, 0, -3], [3, 3, -2.8]);
  scene.box([-3, 0, -3], [-2.8, 3, 3]);
  scene.box([2.8, 0, -3], [3, 3, 3]);
}

function rig(build: (scene: TestScene) => void = twoSlabs) {
  const scene = new TestScene();
  build(scene);
  const pose = { position: { x: 0, y: 1.6, z: 0 } as Vec3, target: { x: 0, y: 1.6, z: 5 } as Vec3, up: { x: 0, y: 1, z: 0 } as Vec3 };
  const writes = { count: 0 };
  const camera = {
    getPosition: () => ({ ...pose.position }),
    getTarget: () => ({ ...pose.target }),
    setPosition: (x: number, y: number, z: number) => { pose.position = { x, y, z }; writes.count++; },
    setTarget: (x: number, y: number, z: number) => { pose.target = { x, y, z }; },
    getUp: () => ({ ...pose.up }),
    setUp: (x: number, y: number, z: number) => { pose.up = { x, y, z }; },
    stopInertia: () => {},
  };
  const sceneContents = {
    getAllMeshDataExpressIds: () => [...scene.entityIds()],
    getEntityBoundingBox: (id: number) => scene.bounds(id),
    getMeshDataPieces: (id: number) => scene.pieces(id),
    isInstancedEntity: () => false,
    getInstancedEntityBounds: () => null,
    getInstancedMeshDataPieces: () => undefined,
    getBatchedMeshes: () => [],
    getMeshes: () => [],
    getInstancedEntityCount: () => 0,
  };
  const renderer = { getCamera: () => camera, getScene: () => sceneContents, requestRender: () => {} } as unknown as Renderer;
  return { pose, writes, renderer };
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const frames = async (n: number) => { for (let i = 0; i < n; i++) await frame(); };
/** Frames spaced 20 ms apart: walking advances in fixed ticks of elapsed time, and bare frames can come a millisecond apart. */
const timedFrames = async (n: number) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 20)); await frame(); } };
const hook = () => (globalThis as { __ifc_lite_walk__?: () => { feet: Vec3 | null; spawn: { outcome: string } | null } }).__ifc_lite_walk__?.();

describe('createWalkController', () => {
  let controller: WalkController | null = null;
  afterEach(() => { controller?.dispose(); controller = null; });

  it('waits out a camera tween, then sets the walker down once where it ended', async () => {
    const { pose, writes, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    assert.ok(Math.abs(hook()!.feet!.y) < 0.05, 'standing on the ground floor');
    const before = writes.count;
    for (let i = 1; i <= 10; i++) {
      // A tween moving the camera every frame, up to the next storey.
      pose.position = { x: i, y: 1.6 + i * 0.4, z: 0 };
      pose.target = { x: i, y: 1.6 + i * 0.4, z: 5 };
      await frame();
    }
    assert.equal(writes.count, before, 'no spawn while the camera is still moving');
    await frames(4);
    assert.ok(writes.count > before, 'set down once the tween ended');
    const feet = hook()!.feet!;
    assert.ok(Math.abs(feet.x - 10) < 0.05 && Math.abs(feet.y - 4.3) < 0.05, `on the upper floor under the tween's end (${feet.x}, ${feet.y})`);
  });

  it('floating, follows a camera move instead of dropping to the floor below', async () => {
    const { pose, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    controller.togglePhysics();
    pose.position = { x: 3, y: 10, z: 3 };
    pose.target = { x: 3, y: 10, z: 8 };
    await frames(5);
    assert.equal(hook()!.spawn!.outcome, 'float');
    assert.ok(Math.abs(pose.position.y - 10) < 1e-6, `the camera stays where it was moved (${pose.position.y})`);
  });

  it('set down from a top preset, faces the screen-up and levels up (#9501)', async () => {
    const { pose, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    // A top preset, rotated once: straight down, screen-up = -X, carried by `up`.
    pose.position = { x: 2, y: 3.5, z: 2 };
    pose.target = { x: 2, y: 0, z: 2 };
    pose.up = { x: -1, y: 0, z: 0 };
    await frames(6);
    const look = { x: pose.target.x - pose.position.x, y: pose.target.y - pose.position.y, z: pose.target.z - pose.position.z };
    const flat = Math.hypot(look.x, look.z);
    assert.ok(Math.abs(look.y) < 1e-6 && flat > 1, `the view is levelled (${JSON.stringify(look)})`);
    assert.ok(look.x / flat < -0.999, `it faces what was at the top of the screen, -X (${JSON.stringify(look)})`);
    assert.deepEqual(pose.up, { x: 0, y: 1, z: 0 }, 'a level walker has world Y up, not the plan\'s horizontal up');
  });

  it('floating over a top preset, W walks toward the top of the screen (#9501)', async () => {
    const { pose, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    controller.togglePhysics();
    // A top preset, rotated once: straight down, screen-up = -X, carried by `up`.
    pose.position = { x: 2, y: 3.5, z: 2 };
    pose.target = { x: 2, y: 0, z: 2 };
    pose.up = { x: -1, y: 0, z: 0 };
    await frames(5);
    const start = { ...pose.position };
    controller.setKey('w', true);
    await timedFrames(10);
    controller.setKey('w', false);
    const moved = { x: pose.position.x - start.x, z: pose.position.z - start.z };
    const flat = Math.hypot(moved.x, moved.z);
    assert.ok(flat > 0.1, `W moved the walker (${JSON.stringify(moved)})`);
    assert.ok(moved.x / flat < -0.999, `toward -X, the top of the screen (${JSON.stringify(moved)})`);
  });

  it('starts at a placed spot, levelled and facing the way the pick looked (#12224)', async () => {
    const { pose, renderer } = rig();
    // Picked from above and behind, on the ground floor at (6, 0, -4).
    const look = { x: 6 - 0, y: 0 - 10, z: -4 - (-14) };
    controller = createWalkController(renderer, () => true, () => 0, undefined, {
      point: { x: 6, y: 0, z: -4 }, normal: { x: 0, y: 1, z: 0 }, look,
    });
    await frames(5);
    const state = hook()!;
    assert.equal(state.spawn!.outcome, 'placed');
    assert.ok(Math.abs(state.feet!.x - 6) < 0.05 && Math.abs(state.feet!.z + 4) < 0.05 && Math.abs(state.feet!.y) < 0.05,
      `stands at the pick (${JSON.stringify(state.feet)})`);
    const view = { x: pose.target.x - pose.position.x, y: pose.target.y - pose.position.y, z: pose.target.z - pose.position.z };
    const flat = Math.hypot(view.x, view.z);
    assert.ok(Math.abs(view.y) < 1e-6, `level view (${JSON.stringify(view)})`);
    assert.ok(Math.abs(view.x / flat - look.x / Math.hypot(look.x, look.z)) < 1e-6 && Math.abs(view.z / flat - look.z / Math.hypot(look.x, look.z)) < 1e-6,
      `faces the pick's heading (${JSON.stringify(view)})`);
  });

  it('floating, Shift alone raises the walker (#12224)', async () => {
    const { pose, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    controller.togglePhysics();
    await frames(2);
    const start = pose.position.y;
    controller.setKey('shift', true);
    await timedFrames(10);
    controller.setKey('shift', false);
    assert.ok(pose.position.y > start + 0.1, `rose (${start} -> ${pose.position.y})`);
  });

  it('C crouches like Z (#12224)', async () => {
    const { pose, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    const standing = pose.position.y;
    controller.setKey('c', true);
    await timedFrames(10);
    assert.ok(pose.position.y < standing - 0.2, `the eye dropped (${standing} -> ${pose.position.y})`);
    // Let the crouched eye settle, then release: the walker stands back up.
    await timedFrames(30);
    controller.setKey('c', false);
    await timedFrames(30);
    assert.ok(Math.abs(pose.position.y - standing) < 0.02, `stood up after release (${standing} -> ${pose.position.y})`);
  });

  it('walks out of a house and stays outside through a zoom, a preset view and landing from a float (#12224)', async () => {
    const { pose, renderer } = rig(openHouse);
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    assert.ok(Math.abs(hook()!.feet!.z) < 0.05, 'starts indoors');
    const indoors = hook()!.spawn;
    controller.setKey('shift', true);
    controller.setKey('w', true);
    await timedFrames(60);
    controller.setKey('w', false);
    controller.setKey('shift', false);
    await timedFrames(20);
    const out = hook()!.feet!.z;
    assert.ok(out > 4, `walked out (z ${out})`);
    assert.equal(hook()!.spawn, indoors, 'walking out alone does not set the walker down again');

    const lookAtHouse = (position: Vec3) => { pose.position = position; pose.target = { x: 0, y: position.y, z: 0 }; };
    // A zoom out, then a front view of the whole house.
    for (const position of [{ x: 0, y: pose.position.y, z: out + 3 }, { x: 0, y: 1.5, z: 20 }]) {
      lookAtHouse(position);
      await frames(5);
      assert.ok(Math.abs(hook()!.feet!.z - position.z) < 0.05, `outside, where the camera went (${JSON.stringify(hook()!.feet)})`);
    }
    // Float up past the roof, then switch gravity back on.
    controller.togglePhysics();
    lookAtHouse({ x: 0, y: 8, z: 12 });
    await frames(5);
    controller.togglePhysics();
    await frames(5);
    const landed = hook()!.feet!;
    assert.ok(Math.abs(landed.z - 12) < 0.05 && landed.y < 0.05, `lands below the float, outside (${JSON.stringify(landed)})`);
  });

  it('stops writing to the camera and removes its hook on dispose', async () => {
    const { writes, renderer } = rig();
    controller = createWalkController(renderer, () => true, () => 0);
    await frames(5);
    controller.setKey('w', true);
    controller.dispose();
    controller = null;
    const after = writes.count;
    await frames(5);
    assert.equal(writes.count, after);
    assert.equal(hook(), undefined);
  });
});
