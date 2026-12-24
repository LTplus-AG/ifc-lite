/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The dark studio the facets stand in: soft boxes drawn from numbers, as an equirectangular picture. */

type Vec = [number, number, number];

const unit = ([x, y, z]: Vec): Vec => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};

interface Box {
  towards: Vec;
  /** Half width and height as tangents, edge softness, and light. */
  size: [number, number];
  soft: number;
  /** Heights between which a flag cuts the light off from below. */
  flag?: [number, number];
  light: Vec;
}

const BOXES: readonly Box[] = [
  // Behind the camera's left shoulder: narrow, so each facet of the chamfer catches a different share of it.
  { towards: unit([-0.9, 0.24, -0.4]), size: [0.03, 0.3], soft: 0.44, flag: [-0.19, -0.05], light: [2.35, 2.5, 2.72] },
  // Overhead, wide and low: the upper flat goes from grey to dark along its length.
  { towards: unit([0.2, 0.98, -0.55]), size: [0.35, 0.12], soft: 0.7, light: [0.52, 0.575, 0.66] },
  // A thin strip far right, only a sheen along the lower flat's edge.
  { towards: unit([0.98, -0.2, 0.55]), size: [0.05, 0.8], soft: 0.3, light: [0.045, 0.049, 0.056] },
  // Just under the lens, faint: the facet below the hero vertex catches it, the next one down already turns out of it,
  // so the steel gets darker towards the foot of the picture, where the headline stands.
  { towards: unit([-0.98, -0.14, 0.03]), size: [0.02, 0.03], soft: 0.25, light: [0.125, 0.133, 0.145] },
  { towards: unit([-0.5, -0.8, -0.5]), size: [0.4, 0.12], soft: 0.4, light: [0.135, 0.14, 0.15] },
];

const smooth = (a: number, b: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

/** Light from direction (u, v) of an equirectangular picture, v up. */
export function studioPixel(u: number, v: number): Vec {
  const phi = (u - 0.5) * 2 * Math.PI;
  const theta = (v - 0.5) * Math.PI;
  const d: Vec = [Math.cos(theta) * Math.cos(phi), Math.sin(theta), Math.cos(theta) * Math.sin(phi)];
  const floor = 0.010 + 0.022 * smooth(-0.4, 1, d[1]);
  const sum: Vec = [floor * 0.92, floor, floor * 1.12];
  for (const { towards: n, size, soft, flag, light } of BOXES) {
    const front = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
    if (front <= 0) continue;
    const side = unit([n[2], 0, -n[0]]);
    const up: Vec = [n[1] * side[2] - n[2] * side[1], n[2] * side[0] - n[0] * side[2], n[0] * side[1] - n[1] * side[0]];
    const x = Math.abs((d[0] * side[0] + d[1] * side[1] + d[2] * side[2]) / front);
    const y = Math.abs((d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / front);
    const k = (1 - smooth(size[0], size[0] + soft, x)) * (1 - smooth(size[1], size[1] + soft, y)) * (flag ? smooth(...flag, d[1]) : 1);
    for (let c = 0; c < 3; c += 1) sum[c] += light[c] * k;
  }
  return sum;
}
