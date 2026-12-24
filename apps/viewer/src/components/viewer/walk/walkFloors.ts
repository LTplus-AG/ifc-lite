/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a walker can stand: vertical probes through the collision world that
 * tell a storey's floor from a roof, and either from the ground outside.
 */

import { WALK_STAND_HEIGHT } from './walkCharacter.js';
import type { WalkCollisionWorld } from './walkCollisionWorld.js';
import type { Vec3 } from './walkSession.js';

/** Floor-like contacts only, the same threshold the character uses. */
export const FLOOR_NORMAL = 0.7;
/** Probes from the model's edge towards its middle when looking for terrain. */
const TERRAIN_SAMPLES = 48;
/** Terrain goes on at least this far (m), inwards or along the facade; a doorstep does not pull the walker over. */
const TERRAIN_REACH = 5;

/** How far a spot looks for a wall on each side to count as indoors. */
export const ENCLOSURE_REACH = 60;

interface Floor { y: number; entityId: number }

function floorHitBelow(world: WalkCollisionWorld, x: number, y: number, z: number): Floor | null {
  const b = world.bounds;
  if (!b) return null;
  let from = y;
  for (let attempts = 0; attempts < 8; attempts++) {
    const hit = world.raycast(x, from, z, 0, -1, 0, from - b.min.y + 1);
    if (!hit) return null;
    const floorY = from - hit.t;
    if (hit.ny > FLOOR_NORMAL) return { y: floorY + 0.01, entityId: hit.entityId };
    from = floorY - 0.01;
  }
  return null;
}

const ceilingOver = (world: WalkCollisionWorld, x: number, floorY: number, z: number) =>
  world.raycast(x, floorY + 0.1, z, 0, 1, 0, 1e4);

/**
 * The first floor-like surface straight below `y`, or null. Steeper hits (a
 * beam's side, a pitched roof) are passed through, up to a few of them.
 */
export function floorBelow(world: WalkCollisionWorld, x: number, y: number, z: number): number | null {
  return floorHitBelow(world, x, y, z)?.y ?? null;
}

/**
 * Like {@link floorBelow}, but skips floors open to the sky (roofs,
 * terraces) for the first one with a ceiling at least a standing height
 * overhead. The clearance also rejects a slab's own underside, which a ray
 * that started inside the slab sees as a floor (winding is unreliable, so
 * the normal cannot tell). Falls back to the first floor when no covered
 * one fits (an open site).
 */
export function interiorFloorBelow(world: WalkCollisionWorld, x: number, y: number, z: number): number | null {
  const first = floorBelow(world, x, y, z);
  let floor = first;
  for (let attempts = 0; floor !== null && attempts < 64; attempts++) {
    const ceiling = ceilingOver(world, x, floor, z);
    if (ceiling && ceiling.t + 0.1 >= WALK_STAND_HEIGHT) return floor;
    floor = floorBelow(world, x, floor - 0.05, z);
  }
  return first;
}

function isOpenToSky(world: WalkCollisionWorld, feet: Vec3): boolean {
  return ceilingOver(world, feet.x, feet.y, feet.z) === null;
}

/**
 * A walker with its feet here is outdoors: under the open sky, or under a
 * canopy or carport. Of eight directions a room leaves at most one open,
 * towards an open door; a shelter outside leaves its whole front open.
 */
export function isOutdoorsAt(world: WalkCollisionWorld, feet: Vec3): boolean {
  if (isOpenToSky(world, feet)) return true;
  let open = 0;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (!world.raycast(feet.x, feet.y + 1, feet.z, Math.cos(a), 0, Math.sin(a), ENCLOSURE_REACH) && ++open > 1) return true;
  }
  return false;
}

/**
 * True when a spot is inside one element's own solid: going up from it, that
 * element's surfaces are crossed an odd number of times. Above a room there is
 * an even number, the underside and the top of its roof, also when floor and
 * roof belong to one element.
 */
function isInsideSolid(world: WalkCollisionWorld, x: number, y: number, z: number, entityId: number): boolean {
  let from = y, crossings = 0;
  for (let attempts = 0; attempts < 64; attempts++) {
    const hit = world.raycast(x, from, z, 0, 1, 0, 1e4);
    if (!hit) break;
    if (hit.entityId === entityId) crossings++;
    from += hit.t + 1e-3;
  }
  return crossings % 2 === 1;
}

/**
 * The ground outside at (x, z), or null over a building or over nothing: the
 * topmost floor, open to the sky, with no room beneath it. That is what tells
 * terrain from a roof. The inside of a solid (deep terrain) is not a room.
 */
export function openGroundAt(world: WalkCollisionWorld, x: number, z: number): number | null {
  const b = world.bounds;
  if (!b) return null;
  const ground = floorHitBelow(world, x, b.max.y + 0.5, z);
  if (!ground || !isOpenToSky(world, { x, y: ground.y, z })) return null;
  let floor = floorHitBelow(world, x, ground.y - 0.05, z);
  for (let attempts = 0; floor && attempts < 64; attempts++) {
    const ceiling = ceilingOver(world, x, floor.y, z);
    if (ceiling && ceiling.t + 0.1 >= WALK_STAND_HEIGHT
      && (ceiling.entityId !== floor.entityId || !isInsideSolid(world, x, floor.y + 0.1, z, floor.entityId))) return null;
    floor = floorHitBelow(world, x, floor.y - 0.05, z);
  }
  return ground.y;
}

/** True when an eye stands beside the model or over a gap in it: no floor to be set down on. */
export function isBesideModel(world: WalkCollisionWorld, eye: Vec3): boolean {
  const b = world.bounds;
  if (!b) return true;
  if (floorBelow(world, eye.x, b.max.y + 0.5, eye.z) === null) return true;
  return eye.y >= b.min.y && floorBelow(world, eye.x, eye.y, eye.z) === null;
}

/**
 * The edge of the terrain nearest an eye beside it, going towards the middle
 * of the model, or null when a building comes first (a model without terrain).
 * What the eye meets first may be the eaves or a gutter instead: those lie
 * above `highest`, or belong to an element that also roofs a room further in.
 */
export function nearestTerrain(world: WalkCollisionWorld, eye: Vec3, highest: number): Vec3 | null {
  const b = world.bounds;
  if (!b) return null;
  const top = b.max.y + 0.5;
  const x0 = Math.min(b.max.x, Math.max(b.min.x, eye.x));
  const z0 = Math.min(b.max.z, Math.max(b.min.z, eye.z));
  const dx = (b.min.x + b.max.x) / 2 - x0, dz = (b.min.z + b.max.z) / 2 - z0;
  const length = Math.hypot(dx, dz);
  if (length < 1e-9) return null;
  const ix = (dx / length) * TERRAIN_REACH, iz = (dz / length) * TERRAIN_REACH;
  let edge: Vec3 | null = null;
  const seen = new Set<number>();
  for (let i = 0; i < TERRAIN_SAMPLES; i++) {
    // Densest at the edge, so a narrow strip is found on a long model too.
    const t = ((i + 0.5) / TERRAIN_SAMPLES) ** 2;
    const x = x0 + dx * t, z = z0 + dz * t;
    const surface = floorHitBelow(world, x, top, z);
    if (!surface) continue;
    const y = openGroundAt(world, x, z);
    // The building: whatever covers it is a roof, out to its eaves.
    if (y === null) return seen.has(surface.entityId) ? null : edge;
    seen.add(surface.entityId);
    if (edge) continue;
    const goesOn = [[ix, iz], [-iz, ix], [iz, -ix]].some(([ox, oz]) => openGroundAt(world, x + ox, z + oz) !== null);
    if (y > highest || !goesOn) return null;
    edge = { x, y, z };
  }
  return edge;
}
