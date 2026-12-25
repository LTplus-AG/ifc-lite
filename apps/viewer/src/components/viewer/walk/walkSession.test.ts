/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walk physics end to end on small built scenes: spawn, gravity, walls,
 * stairs, doors, hidden elements, non-resident geometry, georeferenced
 * origins and a triangle budget small enough to force eviction mid-walk.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TestScene } from '@/test/walk-scene-fixture.js';
import { WalkCollisionWorld } from './walkCollisionWorld.js';
import { TriangleList } from './walkTriangles.js';
import { prefetchAround } from './walkPrefetch.js';
import { NO_INPUT, WalkSession, WALK_TICK, type Vec3, type WalkInput } from './walkSession.js';
import { WALK_RADIUS, WALK_STAND_EYE } from './walkCharacter.js';

const FORWARD_Z: Vec3 = { x: 0, y: 0, z: 1 };

function run(session: WalkSession, seconds: number, input: WalkInput = NO_INPUT, look: Vec3 = FORWARD_Z): Vec3 {
  let eye: Vec3 = { x: 0, y: 0, z: 0 };
  const frames = Math.round(seconds * 60);
  for (let i = 0; i < frames; i++) eye = session.frame(1 / 60, input, look);
  return eye;
}

const walk = (forward = 1, right = 0): WalkInput => ({ ...NO_INPUT, forward, right });

/** A 20 x 20 m room: 0.3 m floor slab with its top at y = 0, four 3 m walls. */
function room(scene: TestScene): void {
  scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
  scene.box([-10, 0, 9.8], [10, 3, 10]);
  scene.box([-10, 0, -10], [10, 3, -9.8]);
  scene.box([9.8, 0, -10], [10, 3, 10]);
  scene.box([-10, 0, -10], [-9.8, 3, 10]);
}

describe('WalkSession', () => {
  it('spawns on the floor below an eye inside the model and stands at eye height', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z), 'floor-below');
    const eye = run(session, 1);
    assert.ok(Math.abs(eye.y - WALK_STAND_EYE) < 0.02, `eye ${eye.y}`);
    assert.ok(session.character.grounded);
    assert.ok(session.isSettled());
  });

  it('lands where an aerial view is aimed, in front of the wall it hits', () => {
    const scene = new TestScene();
    scene.box([-50, -0.3, -50], [50, 0, 50], 'IfcSite');
    scene.box([-5, 0, 5], [5, 6, 5.3]);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    // From far outside and above, looking at the wall's face.
    const eye = { x: 0, y: 20, z: -40 };
    const look = { x: 0, y: 3 - 20, z: 5 + 40 };
    assert.equal(session.spawn(eye, look), 'view-target');
    const c = session.character;
    assert.ok(c.feetZ < 5 && c.feetZ > 3.5, `feet z ${c.feetZ}`);
    assert.ok(Math.abs(c.feetY) < 0.05, `feet y ${c.feetY}`);
  });

  it('aimed at a roof from outside, enters the top storey under it instead of standing on it', () => {
    const scene = new TestScene();
    scene.box([-50, -0.3, -50], [50, 0, 50], 'IfcSite');
    // Two storeys, 3 m each, 0.3 m slabs, a flat roof on top.
    scene.box([-5, 2.7, -5], [5, 3, 5], 'IfcSlab');
    scene.box([-5, 5.7, -5], [5, 6, 5], 'IfcRoof');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 40, z: -30 }, { x: 0, y: -40, z: 30 }), 'view-target');
    assert.ok(Math.abs(session.character.feetY - 3) < 0.05, `upper floor, not the roof (feet ${session.character.feetY})`);
  });

  it('aimed into an empty courtyard, lands on the nearest floor along the line of sight', () => {
    const scene = new TestScene();
    // An L: one wing along x, one along z, nothing at the inner corner, no site.
    scene.box([0, -0.3, 0], [30, 0, 8], 'IfcSlab');
    scene.box([0, 2.7, 0], [30, 3, 8], 'IfcRoof');
    scene.box([0, -0.3, 8], [8, 0, 30], 'IfcSlab');
    scene.box([0, 2.7, 8], [8, 3, 30], 'IfcRoof');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    // From high above the empty quadrant, looking down into it: the view ray hits nothing.
    const eye = { x: 60, y: 60, z: 60 };
    assert.equal(session.spawn(eye, { x: 20 - 60, y: 0 - 60, z: 20 - 60 }), 'view-target');
    const c = session.character;
    assert.ok(Math.abs(c.feetY) < 0.05, `inside on the ground floor (feet ${c.feetY})`);
    assert.ok(c.feetX <= 8 || c.feetZ <= 8, `on a wing (${c.feetX}, ${c.feetZ})`);
  });

  it('aimed along a line that crosses no building, lands on the floor nearest the aim point', () => {
    const scene = new TestScene();
    // Two separate pavilions in opposite corners of the model box, roofed.
    scene.box([0, -0.3, 0], [5, 0, 5], 'IfcSlab');
    scene.box([0, 2.7, 0], [5, 3, 5], 'IfcRoof');
    scene.box([25, -0.3, 25], [30, 0, 30], 'IfcSlab');
    scene.box([25, 2.7, 25], [30, 3, 30], 'IfcRoof');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    // The view's ground track runs along z = 15, between the two.
    assert.equal(session.spawn({ x: 60, y: 40, z: 15 }, { x: 26 - 60, y: 0 - 40, z: 15 - 15 }), 'view-target');
    const c = session.character;
    assert.ok(Math.abs(c.feetY) < 0.05, `under a roof (feet ${c.feetY})`);
    assert.ok(c.feetX >= 25 && c.feetZ >= 25, `the pavilion nearest the aim point (${c.feetX}, ${c.feetZ})`);
  });

  it('prefers an enclosed room over a sheltered ledge outside the facade (BWK)', () => {
    const scene = new TestScene();
    // A walled room with a roof, and outside its +x wall a balcony ledge under a canopy.
    scene.box([0, -0.3, 0], [10, 0, 10], 'IfcSlab');
    scene.box([0, 6, 0], [10, 6.3, 10], 'IfcRoof');
    scene.box([0, 0, 0], [0.2, 6, 10]);
    scene.box([9.8, 0, 0], [10, 6, 10]);
    scene.box([0, 0, 0], [10, 6, 0.2]);
    scene.box([0, 0, 9.8], [10, 6, 10]);
    scene.box([10.5, 2.7, 0], [12, 3, 10], 'IfcSlab');
    scene.box([10.5, 5.7, 0], [12, 6, 10], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    // The line of sight's ground track runs straight over the ledge; the ray itself passes under everything.
    assert.equal(session.spawn({ x: 11.2, y: 40, z: 60 }, { x: 0, y: -40, z: -40 }), 'view-target');
    const c = session.character;
    assert.ok(c.feetX > 0.2 && c.feetX < 9.8, `inside the room, not on the ledge (x ${c.feetX})`);
    assert.ok(Math.abs(c.feetY) < 0.05, `on the room floor (feet ${c.feetY})`);
  });

  /** A 10 x 10 m house, 3 m walls under a flat roof, with a door in its +z facade. */
  function house(scene: TestScene): void {
    scene.box([-5, -0.3, -5], [5, 0, 5], 'IfcSlab');
    scene.box([-5, 3, -5], [5, 3.3, 5], 'IfcRoof');
    scene.box([-5, 0, -5], [5, 3, -4.8]);
    scene.box([-5, 0, -5], [-4.8, 3, 5]);
    scene.box([4.8, 0, -5], [5, 3, 5]);
    scene.box([-5, 0, 4.8], [-0.5, 3, 5]);
    scene.box([0.5, 0, 4.8], [5, 3, 5]);
    scene.box([-0.5, 0, 4.8], [0.5, 2.1, 5], 'IfcDoor');
  }
  const isInHouse = (s: WalkSession): boolean => Math.abs(s.character.feetX) < 5 && Math.abs(s.character.feetZ) < 5;
  const at = (s: WalkSession): string => `(${s.character.feetX.toFixed(2)}, ${s.character.feetY.toFixed(2)}, ${s.character.feetZ.toFixed(2)})`;
  const TOWARDS_HOUSE: Vec3 = { x: 0, y: 0, z: -1 };

  /** Indoors, then out through the door on foot. */
  function walkedOut(scene: TestScene): WalkSession {
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    assert.ok(isInHouse(session), `starts indoors ${at(session)}`);
    run(session, 4, walk());
    assert.ok(session.character.feetZ > 8, `walked out through the door ${at(session)}`);
    return session;
  }

  it('having walked out of a house without terrain, a camera move outside stays outside (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    const session = walkedOut(scene);
    // A zoom out while facing the facade.
    assert.equal(session.spawn({ x: 0, y: 1.4, z: 14 }, TOWARDS_HOUSE), 'ground-plane');
    assert.ok(Math.abs(session.character.feetZ - 14) < 0.05, `where the zoom ended ${at(session)}`);
    // Looking up at the roof edge while zooming out sinks the eye below everything.
    session.spawn({ x: 0, y: -3, z: 22 }, { x: 0, y: 0.5, z: -1 });
    assert.ok(Math.abs(session.character.feetZ - 22) < 0.05, `still outside ${at(session)}`);
    // Looking down while zooming out lifts it over the roof.
    session.spawn({ x: 0, y: 9, z: 30 }, { x: 0, y: -0.3, z: -1 });
    assert.ok(Math.abs(session.character.feetZ - 30) < 0.05, `still outside ${at(session)}`);
  });

  it('having walked out onto terrain, an eye that sank below it or rose over the roof stays outside (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    // Deep terrain in one solid around the house: its inside is not a room.
    scene.box([-40, -4, 5], [40, -0.05, 40], 'IfcSite');
    const session = walkedOut(scene);
    for (const eye of [{ x: 0, y: -1, z: 15 }, { x: 0, y: 12, z: 25 }]) {
      assert.equal(session.spawn(eye, TOWARDS_HOUSE), 'floor-below');
      const c = session.character;
      assert.ok(Math.abs(c.feetZ - eye.z) < 0.05 && Math.abs(c.feetY + 0.05) < 0.05, `on the terrain at the eye ${at(session)}`);
    }
  });

  it('having walked out onto terrain, an eye beyond its edge and below its surface lands on the edge (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-40, -4, 5], [40, -0.05, 40], 'IfcSite');
    const session = walkedOut(scene);
    assert.equal(session.spawn({ x: 0, y: -1, z: 45 }, TOWARDS_HOUSE), 'terrain-edge');
    const c = session.character;
    assert.ok(c.feetZ > 38 && c.feetZ < 40 && Math.abs(c.feetY + 0.05) < 0.05, `on its near edge ${at(session)}`);
  });

  it('the roof of a building modelled as one element is not ground outside (#12224)', () => {
    const scene = new TestScene();
    scene.boxes([
      [[-5, -0.3, -5], [5, 0, 5]], [[-5, 3, -5], [5, 3.3, 5]],
      [[-5, 0, -5], [5, 3, -4.8]], [[-5, 0, 4.8], [5, 3, 5]], [[-5, 0, -5], [-4.8, 3, 5]], [[4.8, 0, -5], [5, 3, 5]],
    ], 'IfcBuildingElementProxy');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 12 }, TOWARDS_HOUSE);
    assert.ok(!isInHouse(session), `starts outside ${at(session)}`);
    session.spawn({ x: 1, y: 12, z: 0.5 }, { x: 0, y: -1, z: 0 });
    assert.ok(isInHouse(session) && Math.abs(session.character.feetY) < 0.05, `a view over the building enters it ${at(session)}`);
  });

  it('entered from outside at eye level or halfway up the facade, starts outside, whichever way it looks (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    for (const eye of [{ x: 0, y: 1.6, z: 9 }, { x: 2, y: 2.5, z: 30 }]) {
      for (const look of [TOWARDS_HOUSE, FORWARD_Z]) {
        const session = new WalkSession(new WalkCollisionWorld(scene));
        assert.equal(session.spawn(eye, look), 'ground-plane');
        const c = session.character;
        assert.ok(Math.abs(c.feetX - eye.x) < 0.05 && Math.abs(c.feetZ - eye.z) < 0.05, `below the eye ${at(session)}`);
      }
    }
  });

  it('entered beyond the edge of the terrain, stands on the terrain nearest the eye (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-20, -0.5, -20], [20, -0.3, 20], 'IfcSite');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 2, z: 45 }, TOWARDS_HOUSE), 'terrain-edge');
    const c = session.character;
    assert.ok(c.feetZ > 18 && c.feetZ < 20 && Math.abs(c.feetY + 0.3) < 0.05, `on its near edge ${at(session)}`);
  });

  it('a narrow strip of terrain in front of the facade counts as terrain (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    // As in AC20-FZK-Haus: the site ends 2 m in front of the house.
    scene.box([-7, -1, -7], [7, -0.05, 7], 'IfcSite');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 1.6, z: 10 }, TOWARDS_HOUSE), 'terrain-edge');
    const c = session.character;
    assert.ok(c.feetZ > 5.3 && c.feetZ < 7 && Math.abs(c.feetY + 0.05) < 0.05, `on the strip, outside ${at(session)}`);
  });

  it('the eaves of the roof are not terrain (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    // A roof slab overhanging every facade by a metre, and a separate gutter on its edge.
    scene.box([-6, 3.3, -6], [6, 3.5, 6], 'IfcRoof');
    scene.box([-6, 3.3, 6], [6, 3.5, 6.2], 'IfcPipeSegment');
    for (const eye of [{ x: 0, y: 1.6, z: 10 }, { x: 0, y: 4.5, z: 20 }]) {
      const session = new WalkSession(new WalkCollisionWorld(scene));
      session.spawn(eye, TOWARDS_HOUSE);
      const c = session.character;
      assert.ok(Math.abs(c.feetZ - eye.z) < 0.05 && c.feetY < 0.05, `on the ground below the eye ${at(session)}`);
    }
  });

  it('a doorstep does not pull the walker over from where the eye is (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-1, -0.3, 5], [1, -0.05, 6], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 20 }, TOWARDS_HOUSE);
    assert.ok(Math.abs(session.character.feetZ - 20) < 0.05, `where the eye is ${at(session)}`);
  });

  it('entered under a canopy outside, stands under it, not on top of it or indoors (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-3, 2.6, 5], [3, 2.8, 8], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 7 }, TOWARDS_HOUSE);
    const c = session.character;
    assert.ok(Math.abs(c.feetZ - 7) < 0.05 && c.feetY < 0.05, `on the ground under it ${at(session)}`);
  });

  it('sheltered outside is still outside: a zoom above the roof from under a canopy does not lead indoors (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-3, 2.6, 5], [3, 2.8, 9], 'IfcSlab');
    const aboveTheRoof = { x: 0, y: 12, z: 12 }, down: Vec3 = { x: 0, y: -12, z: -12 };
    const arrivals: Record<string, (s: WalkSession) => void> = {
      'started under it': (s) => { s.spawn({ x: 0, y: 1.6, z: 7 }, TOWARDS_HOUSE); },
      'came out of the door under it': (s) => { s.spawn({ x: 0, y: 1.6, z: 3 }, FORWARD_Z); run(s, 1.6, walk()); },
      'came in from open ground': (s) => { s.spawn({ x: 0, y: 1.6, z: 12 }, TOWARDS_HOUSE); run(s, 1.8, walk(), TOWARDS_HOUSE); },
    };
    for (const [how, arrive] of Object.entries(arrivals)) {
      const session = new WalkSession(new WalkCollisionWorld(scene));
      arrive(session);
      assert.ok(session.character.feetZ > 5.3 && session.character.feetZ < 9, `${how}: under the canopy ${at(session)}`);
      session.spawn(aboveTheRoof, down);
      assert.ok(Math.abs(session.character.feetZ - 12) < 0.05, `${how}: stays outside ${at(session)}`);
    }
  });

  it('having walked in through the door, a zoom stays inside, also in line with the open door (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-20, -0.3, 5], [20, -0.05, 20], 'IfcSite');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 9 }, TOWARDS_HOUSE);
    run(session, 3.6, walk(), TOWARDS_HOUSE);
    assert.ok(isInHouse(session), `walked in ${at(session)}`);
    session.spawn({ x: 0, y: 1.8, z: 2 }, TOWARDS_HOUSE);
    assert.ok(isInHouse(session), `a zoom in the room ${at(session)}`);
    session.spawn({ x: 0, y: 12, z: 12 }, { x: 0, y: -12, z: -12 });
    assert.ok(isInHouse(session), `a view from above the roof ${at(session)}`);
  });

  it('finds a narrow strip of terrain at the end of a model a kilometre long (#12224)', () => {
    const scene = new TestScene();
    scene.box([-5, -3, -1000], [5, 0, 8], 'IfcSlab');
    scene.box([-5, 3, -1000], [5, 3.3, 8], 'IfcRoof');
    scene.box([-10, -0.3, 8], [10, -0.05, 10], 'IfcSite');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 1.6, z: 14 }, TOWARDS_HOUSE), 'terrain-edge');
    const c = session.character;
    assert.ok(c.feetZ > 8 && c.feetZ < 10 && Math.abs(c.feetY + 0.05) < 0.05, `on the strip ${at(session)}`);
  });

  it('indoors stays indoors: at a start, after a zoom, and from a view high above the roof (#12224)', () => {
    const scene = new TestScene();
    house(scene);
    scene.box([-40, -0.5, -40], [40, -0.3, 40], 'IfcSite');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    for (const eye of [{ x: 0, y: 1.6, z: 0 }, { x: 2, y: 1.8, z: 2 }]) {
      session.spawn(eye, FORWARD_Z);
      assert.ok(isInHouse(session) && Math.abs(session.character.feetY) < 0.05, `on the ground floor ${at(session)}`);
    }
    assert.equal(session.spawn({ x: 25, y: 28, z: 25 }, { x: -25, y: -25, z: -25 }), 'view-target');
    assert.ok(isInHouse(session) && Math.abs(session.character.feetY) < 0.05, `the aerial view enters the house ${at(session)}`);
  });

  it('falls under gravity and stops on a floor', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    session.character.teleport(0, 2, 0);
    run(session, 2);
    assert.ok(Math.abs(session.character.feetY) < 0.02, `feet ${session.character.feetY}`);
  });

  it('is stopped by a wall a capsule radius short of it', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    run(session, 8, walk());
    const z = session.character.feetZ;
    assert.ok(z < 9.8 - WALK_RADIUS + 0.01 && z > 9.8 - WALK_RADIUS - 0.05, `stopped at ${z}`);
  });

  it('slides along a wall when walking into it at an angle', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 8 }, FORWARD_Z);
    const start = session.character.feetX;
    run(session, 1, walk(1, 1));
    // Screen-right while looking +Z in a right-handed Y-up frame is -X.
    assert.ok(start - session.character.feetX > 0.8, 'kept moving along the wall');
  });

  it('climbs a flight of 180 mm risers and walks back down it', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 30], 'IfcSlab');
    scene.stairs(-1, 0, 0, 2, 10, 0.18, 0.28);
    // Landing at the top.
    scene.box([-1, 0, 2.8], [1, 1.8, 12], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: -2 }, FORWARD_Z);
    run(session, 4, walk());
    assert.ok(Math.abs(session.character.feetY - 1.8) < 0.03, `top at ${session.character.feetY}`);
    run(session, 6, walk(-1));
    assert.ok(Math.abs(session.character.feetY) < 0.03, `bottom at ${session.character.feetY}`);
    assert.ok(session.character.feetZ < -1, 'walked off the bottom step');
  });

  it('does not climb a 600 mm ledge, but can jump onto it', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
    scene.box([-10, 0, 2], [10, 0.6, 10], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    run(session, 2, walk());
    assert.ok(session.character.feetY < 0.05, 'blocked by the ledge');
    session.queueJump();
    run(session, 1.5, walk());
    assert.ok(Math.abs(session.character.feetY - 0.6) < 0.03, `on the ledge at ${session.character.feetY}`);
  });

  it('walks up a 30° ramp but not a 60° one', () => {
    for (const [degrees, climbs] of [[30, true], [60, false]] as const) {
      const scene = new TestScene();
      scene.box([-10, -0.3, -10], [10, 0, 30], 'IfcSlab');
      // A ramp surface rising along +Z from z = 1 to a 2 m top.
      const going = 2 / Math.tan((degrees * Math.PI) / 180);
      scene.quad([[-1, 0, 1], [1, 0, 1], [1, 2, 1 + going], [-1, 2, 1 + going]], 'IfcRamp');
      const session = new WalkSession(new WalkCollisionWorld(scene));
      session.spawn({ x: 0, y: 1.6, z: -1 }, FORWARD_Z);
      let highest = 0;
      for (let i = 0; i < 180; i++) {
        session.frame(1 / 60, walk(), FORWARD_Z);
        highest = Math.max(highest, session.character.feetY);
      }
      assert.equal(highest > 1.5, climbs, `${degrees}° ramp: highest feet ${highest}`);
    }
  });

  it('walks through doors and spaces but not through windows', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
    scene.box([-1, 0, 2], [1, 2.1, 2.1], 'IfcDoor');
    scene.box([-10, 0, -10], [10, 3, 10], 'IfcSpace');
    scene.box([-1, 0, 5], [1, 2.1, 5.1], 'IfcWindow');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    run(session, 4, walk());
    const z = session.character.feetZ;
    assert.ok(z > 2.1 && z < 5, `through the door, stopped at the window (${z})`);
  });

  it('walks through hidden elements and collides again once they are shown', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
    const wall = scene.box([-10, 0, 2], [10, 3, 2.2]);
    const hidden = new Set([wall]);
    const session = new WalkSession(new WalkCollisionWorld(scene, { collidable: (id) => !hidden.has(id) }));
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    run(session, 1.5, walk());
    assert.ok(session.character.feetZ > 2.2, 'passed the hidden wall');
    hidden.clear();
    run(session, 1.5, walk(-1));
    assert.ok(session.character.feetZ > 2.2, 'blocked once shown');
  });

  it('treats geometry that is not resident as absent, and collides once it is', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
    const wall = scene.box([-10, 0, 2], [10, 3, 2.2]);
    scene.nonResident.add(wall);
    const world = new WalkCollisionWorld(scene);
    const session = new WalkSession(world);
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    run(session, 1.5, walk());
    assert.ok(session.character.feetZ > 2.2);
    assert.ok(world.stats.missing > 0, 'the miss is reported');
    scene.nonResident.clear();
    run(session, 1.5, walk(-1));
    assert.ok(session.character.feetZ > 2.2, 'restored geometry collides (the miss was not cached)');
  });

  it('collides with a large tessellated floor at georeferenced coordinates', () => {
    const scene = new TestScene();
    const origin: [number, number, number] = [2_600_000, 400, 1_200_000];
    // 80 x 80 quads = 12 800 triangles: indexed by a triangle tree, not scanned.
    scene.grid(origin[0] - 40, origin[2] - 40, 80, origin[1], 80, 'IfcSlab', origin);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: origin[0], y: origin[1] + 3, z: origin[2] }, FORWARD_Z);
    run(session, 3, walk());
    assert.ok(Math.abs(session.character.feetY - origin[1]) < 0.03, `feet ${session.character.feetY}`);
    assert.ok(session.character.feetZ - origin[2] > 5, 'walked across it');
  });

  it('keeps colliding correctly while a tiny triangle budget evicts entities mid-walk', () => {
    const scene = new TestScene();
    for (let i = 0; i < 40; i++) scene.grid(-10, i * 2, 20, 0, 4, 'IfcSlab');
    const world = new WalkCollisionWorld(scene, { triangleBudget: 200 });
    const session = new WalkSession(world);
    session.spawn({ x: 0, y: 1.6, z: 1 }, FORWARD_Z);
    run(session, 20, walk());
    assert.ok(world.stats.evicted > 0, 'the budget forced evictions');
    assert.ok(Math.abs(session.character.feetY) < 0.03, `never fell through (feet ${session.character.feetY})`);
    assert.ok(session.character.feetZ > 40, 'walked the whole strip');
  });

  it('a queued jump un-settles a resting walker, so a tapped key is never lost', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    run(session, 1);
    assert.ok(session.isSettled());
    session.queueJump();
    assert.ok(!session.isSettled());
    run(session, 0.2);
    assert.ok(session.character.feetY > 0.5, `in the air (feet ${session.character.feetY})`);
  });

  it('keeps entity boxes conservative under float32 rounding at georeferenced coordinates', () => {
    const scene = new TestScene();
    // At 2.6e6 m float32 steps by 0.25 m: 2600005.13 rounds UP to 2600005.25.
    // Vertices local to an origin (as georeferenced meshes are): exact; only the world box rounds.
    scene.box([2_600_005.13, 0, -1], [2_600_005.2, 3, 1], 'IfcWall', [2_600_000, 0, 0]);
    const world = new WalkCollisionWorld(scene);
    const tris = new TriangleList();
    world.gather(2_600_004.8, 0.5, -0.5, 2_600_005.14, 1.5, 0.5, tris);
    assert.ok(tris.length > 0, 'a query reaching just past the true face must find the wall');
  });

  it('spawning under a low soffit moves to the nearest spot where a standing capsule fits', () => {
    const scene = new TestScene();
    room(scene);
    // A downstand beam across the room, 1.5 m above the floor, right over the eye.
    scene.box([-0.2, 1.5, -10], [0.2, 3, 10], 'IfcBeam');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawn({ x: 0, y: 1.2, z: 0 }, FORWARD_Z), 'floor-below');
    const c = session.character;
    assert.ok(Math.abs(c.feetY) < 0.05, `same floor (feet ${c.feetY})`);
    assert.ok(!c.overlaps(c.feetX, c.feetY, c.feetZ, 1.75), `fits where it stands (${c.feetX}, ${c.feetZ})`);
  });

  it('turning collision off while crouched stands the eye back up without further input', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    run(session, 1, { ...NO_INPUT, crouch: true });
    assert.ok(session.character.crouching);
    session.physics = false;
    assert.ok(!session.isSettled(), 'the eye still has to rise');
    const eye = run(session, 1);
    assert.ok(Math.abs(eye.y - session.character.feetY - WALK_STAND_EYE) < 0.01, `stood up (eye ${eye.y})`);
    assert.ok(session.isSettled());
  });

  it('passes through a door whose pieces carry no ifcType (instanced) when the entity type says IfcDoor', () => {
    const scene = new TestScene();
    scene.box([-10, -0.3, -10], [10, 0, 10], 'IfcSlab');
    const door = scene.box([-10, 0, 2], [10, 2.1, 2.1], 'IfcDoor');
    // Instanced occurrences and colour-merged extracts arrive without ifcType.
    const pieces = (id: number) => scene.pieces(id)?.map((p) => (id === door ? { ...p, ifcType: undefined } : p));
    const types = (id: number) => (id === door ? 'IfcDoor' : undefined);
    const solid = new WalkSession(new WalkCollisionWorld({ entityIds: () => scene.entityIds(), bounds: (id) => scene.bounds(id), pieces }));
    const open = new WalkSession(new WalkCollisionWorld({ entityIds: () => scene.entityIds(), bounds: (id) => scene.bounds(id), pieces, entityType: types }));
    for (const s of [solid, open]) { s.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z); run(s, 3, walk()); }
    assert.ok(solid.character.feetZ < 2, 'without the entity type the untyped door blocks (the defect)');
    assert.ok(open.character.feetZ > 2.1, `with it, the walker passes (z ${open.character.feetZ})`);
  });

  it('does not thrash the prepared ring when one entity alone is over the triangle budget', () => {
    const scene = new TestScene();
    scene.grid(-20, -20, 40, 0, 40, 'IfcSlab'); // 3 200 triangles
    for (let i = 0; i < 20; i++) scene.box([-5 + i * 0.5, 0, 3], [-4.8 + i * 0.5, 1, 3.2], 'IfcFurnishingElement');
    const world = new WalkCollisionWorld(scene, { triangleBudget: 3000 });
    const session = new WalkSession(world);
    session.spawn({ x: 0, y: 1.6, z: 0 }, FORWARD_Z);
    for (let i = 0; i < 120; i++) {
      session.frame(1 / 60, NO_INPUT, FORWARD_Z);
      prefetchAround(world, session.character, 2);
    }
    assert.ok(world.stats.prepared < 60, `prepared ${world.stats.prepared} times: the ring was rebuilt over and over`);
  });

  it('a view straight down into an empty courtyard spawns without NaN probes', () => {
    const scene = new TestScene();
    scene.box([0, -0.3, 0], [30, 0, 8], 'IfcSlab');
    scene.box([0, 2.7, 0], [30, 3, 8], 'IfcRoof');
    scene.box([0, -0.3, 8], [8, 0, 30], 'IfcSlab');
    scene.box([0, 2.7, 8], [8, 3, 30], 'IfcRoof');
    const world = new WalkCollisionWorld(scene);
    // A NaN probe matches every box in the tree, so it would index the whole model.
    let nanRays = 0;
    const raycast = world.raycast.bind(world);
    world.raycast = (...args: Parameters<WalkCollisionWorld['raycast']>) => {
      if (args.some(Number.isNaN)) nanRays++;
      return raycast(...args);
    };
    const session = new WalkSession(world);
    assert.equal(session.spawn({ x: 20, y: 50, z: 20 }, { x: 0, y: -1, z: 0 }), 'view-target');
    const c = session.character;
    assert.equal(nanRays, 0, 'no NaN probes');
    assert.ok(Number.isFinite(c.feetX) && Number.isFinite(c.feetY) && Number.isFinite(c.feetZ), `finite (${c.feetX}, ${c.feetY}, ${c.feetZ})`);
  });

  it('floats through walls with physics off', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    session.physics = false;
    run(session, 6, walk());
    assert.ok(session.character.feetZ > 10, 'passed the wall');
  });

  it('floating, Shift goes up like Space and Z goes down (#12224)', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: 0 }, FORWARD_Z);
    session.physics = false;
    run(session, 1, { ...NO_INPUT, run: true });
    const raised = session.character.feetY;
    assert.ok(raised > 2.5, `Shift raised the walker (${raised})`);
    assert.ok(Math.abs(session.character.feetX) < 1e-9 && Math.abs(session.character.feetZ) < 1e-9, 'straight up, no forward drift');
    run(session, 1, { ...NO_INPUT, crouch: true });
    assert.ok(Math.abs(session.character.feetY) < 0.05, `Z lowered it back (${session.character.feetY})`);
  });

  it('a placed start on a floor stands on that floor at eye height (#12224)', () => {
    const scene = new TestScene();
    room(scene);
    // A second storey over half the room: the pick on the ground floor must not climb to it.
    scene.box([-10, 3, -10], [0, 3.3, 10], 'IfcSlab');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    assert.equal(session.spawnAt({ x: -5, y: 0, z: 2 }, { x: 0, y: 1, z: 0 }), 'placed');
    const eye = run(session, 1);
    const c = session.character;
    assert.ok(Math.abs(c.feetX + 5) < 1e-6 && Math.abs(c.feetZ - 2) < 1e-6, `at the pick (${c.feetX}, ${c.feetZ})`);
    assert.ok(Math.abs(eye.y - WALK_STAND_EYE) < 0.02, `eye at standing height above the ground floor (${eye.y})`);
  });

  it('a placed start on a roof stands on the roof: the user chose it', () => {
    const scene = new TestScene();
    room(scene);
    scene.box([-10, 3, -10], [10, 3.3, 10], 'IfcRoof');
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawnAt({ x: 0, y: 3.3, z: 0 }, { x: 0, y: 1, z: 0 });
    assert.ok(Math.abs(session.character.feetY - 3.3) < 0.05, `on the roof (${session.character.feetY})`);
  });

  it('a placed start on a wall stands on the floor in front of it, on the picked side', () => {
    const scene = new TestScene();
    room(scene);
    // Picked on the inside face of the +Z wall at chest height; normal faces the viewer (-Z).
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawnAt({ x: 0, y: 1.2, z: 9.8 }, { x: 0, y: 0, z: -1 });
    const c = session.character;
    assert.ok(c.feetZ < 9.8 - WALK_RADIUS && c.feetZ > 8.5, `in front of the wall, inside the room (${c.feetZ})`);
    assert.ok(Math.abs(c.feetY) < 0.05, `on the floor (${c.feetY})`);
    run(session, 1);
    assert.ok(c.feetZ < 9.8 - WALK_RADIUS + 1e-3, 'not pushed through the wall');
  });

  it('a placed start on a ceiling or high on a wall stays in that room, not on the slab above', () => {
    const scene = new TestScene();
    room(scene);
    scene.box([-10, 3, -10], [10, 3.3, 10], 'IfcSlab');
    const ceiling = new WalkSession(new WalkCollisionWorld(scene));
    ceiling.spawnAt({ x: 0, y: 3, z: 0 }, { x: 0, y: -1, z: 0 });
    assert.ok(Math.abs(ceiling.character.feetY) < 0.05, `under the ceiling (${ceiling.character.feetY})`);
    const wall = new WalkSession(new WalkCollisionWorld(scene));
    wall.spawnAt({ x: 0, y: 2.9, z: 9.8 }, { x: 0, y: 0, z: -1 });
    assert.ok(Math.abs(wall.character.feetY) < 0.05, `in front of the wall, ground floor (${wall.character.feetY})`);
  });

  it('released under a low ceiling, stays crouched and comes to rest', () => {
    const scene = new TestScene();
    room(scene);
    scene.box([-3, 1.3, -3], [3, 1.5, 3]);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.resume(0, 0, 0, true);
    run(session, 1, { ...NO_INPUT, crouch: true });
    assert.equal(session.moves(NO_INPUT), true, 'the release wakes a step');
    run(session, 1);
    assert.ok(session.character.crouching, 'no room to stand');
    assert.equal(session.moves(NO_INPUT), false, 'and the walker may rest');
    assert.ok(session.isSettled());
  });

  it('interpolates between ticks: the eye never jumps a whole tick on a fast frame rate', () => {
    const scene = new TestScene();
    room(scene);
    const session = new WalkSession(new WalkCollisionWorld(scene));
    session.spawn({ x: 0, y: 2.5, z: -5 }, FORWARD_Z);
    run(session, 1, walk());
    let last = session.frame(1 / 240, walk(), FORWARD_Z).z;
    for (let i = 0; i < 240; i++) {
      const z = session.frame(1 / 240, walk(), FORWARD_Z).z;
      assert.ok(z - last <= 2.5 * WALK_TICK + 1e-6, 'at most one tick of travel per 240 Hz frame');
      last = z;
    }
  });
});
