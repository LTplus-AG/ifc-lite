/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Camera positions along the route, for the bake scripts that drop surfaces nobody can see.
 *   npx tsx world/tools/eyes.ts STOP FROM TO COUNT X Y Z [ASPECT] > eyes.json
 * FROM and TO are the stop's own t; X Y Z is the stop's origin in IFC metres, and so are the results. Upright screens
 * take another way: run it again with their ASPECT, such as 0.46, and join the two lists.
 */
import { STOPS } from '../../src/world/journey.js';
import { direction, poseIn } from '../../src/world/route.js';

const [id, from, to, count, x, y, z, aspect] = process.argv.slice(2);
const index = STOPS.findIndex((stop) => stop.id === id);
if (index < 0 || !z) throw new Error('usage: eyes.ts STOP FROM TO COUNT X Y Z [ASPECT]');
const { unit } = STOPS[index];
const eyes: number[][] = [];
for (let i = 0; i < Number(count); i += 1) {
  const t = Number(from) + ((Number(to) - Number(from)) * i) / (Number(count) - 1);
  const pose = poseIn(index, index + t, aspect ? Number(aspect) : undefined);
  // The hand on the world sways the camera; a drag turns it further.
  for (const [az, el] of [[0, 0], [-9, 0], [9, 0], [0, 5], [0, -5]]) {
    const d = direction(pose.azimuth + az, pose.elevation + el);
    const p = pose.focus.map((v, axis) => (v + d[axis] * pose.distance) * unit);
    eyes.push([p[0] + Number(x), Number(y) - p[2], p[1] + Number(z)].map((v) => Number(v.toFixed(4))));
  }
}
process.stdout.write(JSON.stringify(eyes));
