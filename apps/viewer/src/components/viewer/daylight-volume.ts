/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PhotorealSceneData } from '@/lib/photoreal/photoreal-scene';

// Cubic cells in model-local metres, with two cells of air around the bounds.
const side = 96;
const count = side ** 3;
const plane = side * side;

type Bounds = NonNullable<PhotorealSceneData['bounds']>;

const channelByte = (value: number) => Math.max(0, Math.min(255, Math.round((Number.isFinite(value) ? value : 0) * 255)));

export function bakeDaylight(scene: PhotorealSceneData) {
  const bounds = scene.bounds;
  if (!bounds) return;
  const size = Math.max(...bounds.max.map((v, i) => v - bounds.min[i])) / (side - 4);
  if (!(size > 0 && Number.isFinite(size))) return;
  const origin = bounds.min.map((v, i) => v + scene.anchor[i] - 2 * size);
  const solid = rasterize(scene, bounds, size);
  if (!solid) return;
  return { origin, size, light: transport(solid) };
}

// Average integer 0-255 sample colours per solid cell so neither group arrival
// order nor triangle order can change the baked light (#15191). Float64Array
// keeps exact integer sums past Uint32's limit (24M samples * 255 = 6.12e9) and
// is released before transport() runs.
function rasterize(scene: PhotorealSceneData, bounds: Bounds, size: number): Uint32Array | undefined {
  const sumR = new Float64Array(count), sumG = new Float64Array(count), sumB = new Float64Array(count);
  const hits = new Uint32Array(count);
  let budget = 24_000_000;
  for (const group of scene.groups) {
    if (!('positions' in group) || group.material.color[3] < 0.95) continue;
    const [r, g, b] = group.material.color;
    const red = channelByte(r), green = channelByte(g), blue = channelByte(b);
    const { indices, positions: p } = group;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b0 = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const x = (p[a] - bounds.min[0]) / size + 2, y = (p[a+1] - bounds.min[1]) / size + 2;
      const z = (p[a+2] - bounds.min[2]) / size + 2;
      const ux = (p[b0]-p[a])/size, uy = (p[b0+1]-p[a+1])/size, uz = (p[b0+2]-p[a+2])/size;
      const vx = (p[c]-p[a])/size, vy = (p[c+1]-p[a+1])/size, vz = (p[c+2]-p[a+2])/size;
      const n = Math.max(1, Math.ceil(2 * Math.max(Math.hypot(ux,uy,uz), Math.hypot(vx,vy,vz))));
      budget -= (n + 1) * (n + 2) / 2;
      if (!(budget >= 0)) return;
      for (let j = 0; j <= n; j++) for (let k = 0; k <= n - j; k++) {
        const u = j/n, v = k/n;
        const cell = Math.floor(x+u*ux+v*vx) + side*Math.floor(y+u*uy+v*vy) + plane*Math.floor(z+u*uz+v*vz);
        sumR[cell] += red;
        sumG[cell] += green;
        sumB[cell] += blue;
        hits[cell] += 1;
      }
    }
  }
  const solid = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const n = hits[i];
    if (!n) continue;
    solid[i] = 0x1000000 | (Math.round(sumR[i] / n) << 16) | (Math.round(sumG[i] / n) << 8) | Math.round(sumB[i] / n);
  }
  return solid;
}

// Sweep complete lines from the boundary. First measure open sky, then
// transport one diffuse bounce from the first surface hit in each direction.
function transport(solid: Uint32Array) {
  const sky = new Float32Array(count);
  const light = new Uint8Array(count * 4);
  for (const bounce of [false, true]) {
    for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!(dx || dy || dz)) continue;
      const step = dx + dy * side + dz * plane;
      const weight = dy < 0 ? 1.7 : dy === 0 ? 1 : 0.3;
      for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) {
        const edge = y-dy < 0 || y-dy >= side || z-dz < 0 || z-dz >= side;
        if (!edge && !dx) continue;
        const first = edge || dx > 0 ? 0 : side-1;
        for (let x = first; x < (edge ? side : first+1); x++) {
          let open = true, red = 0, green = 0, blue = 0;
          let index = x + y * side + z * plane;
          for (let a=x,b=y,c=z; a>=0 && b>=0 && c>=0 && a<side && b<side && c<side;
            a+=dx,b+=dy,c+=dz,index+=step) {
            const wall = solid[index];
            if (wall) {
              open = false;
              if (bounce) {
                const energy = (sky[index + step] ?? 0) * weight * 0.23;
                red = energy * (((wall >> 16) & 255) / 255) ** 2;
                green = energy * (((wall >> 8) & 255) / 255) ** 2;
                blue = energy * ((wall & 255) / 255) ** 2;
              }
            } else if (!bounce) {
              if (open) sky[index] += weight;
            } else {
              const o = index * 4;
              light[o] += Math.round(red);
              light[o+1] += Math.round(green);
              light[o+2] += Math.round(blue);
            }
          }
        }
      }
    }
  }
  // Diffuse the sparse directional samples only through air. Solid neighbours
  // contribute the centre value so a bright exterior cannot blur through a wall.
  const scratch = sky.slice();
  for (let pass = 0; pass < 10; pass++) {
    const src = pass % 2 ? scratch : sky, dst = pass % 2 ? sky : scratch;
    for (let z = 1; z < side-1; z++) for (let y = 1; y < side-1; y++) {
      const end = z*plane + y*side + side-1;
      for (let i = end-side+2; i < end; i++) {
        if (solid[i]) continue;
        const value = src[i];
        dst[i] = (2*value + (solid[i-1] ? value : src[i-1]) + (solid[i+1] ? value : src[i+1])
          + (solid[i-side] ? value : src[i-side]) + (solid[i+side] ? value : src[i+side])
          + (solid[i-plane] ? value : src[i-plane]) + (solid[i+plane] ? value : src[i+plane])) / 8;
      }
    }
  }
  for (let i=0; i<count; i++) light[i*4+3] = Math.round(sky[i] * 255 / 26);
  return light;
}
