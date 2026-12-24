/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Weather in numbers: when a cloud passes, and noise that needs no texture. */

const smooth = (from: number, to: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

const scatter = (n: number): number => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Sunlight between passing clouds, 0 to 1, at a second of life. Full at first; then clouds of different length and
 * weight come through, one in every stretch of `every` seconds, never the same twice.
 */
export function sunshine(time: number, every = 17): number {
  let sun = 1;
  const first = Math.floor(time / every);
  for (let n = first - 1; n <= first; n += 1) {
    if (n < 0) continue;
    const start = (n + 0.32 + 0.25 * scatter(n)) * every;
    const length = every * (0.34 + 0.3 * scatter(n + 0.5));
    const weight = 0.55 + 0.4 * scatter(n + 0.25);
    const at = time - start;
    // The edge of a cloud takes seconds to cross; it leaves faster than it comes.
    sun *= 1 - weight * smooth(0, 3.6, at) * (1 - smooth(length, length + 2.6, at));
  }
  return sun;
}

/** Smooth noise 0..1 of a place in units of its cells, with its own hash so that no texture has to be loaded. */
export const NOISE_GLSL = /* glsl */ `
float cell(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float drift(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(cell(i), cell(i + vec2(1.0, 0.0)), f.x), mix(cell(i + vec2(0.0, 1.0)), cell(i + vec2(1.0, 1.0)), f.x), f.y);
}
float billow(vec2 p) {
  return 0.52 * drift(p) + 0.28 * drift(mat2(0.8, 0.6, -0.6, 0.8) * p * 2.1 + 7.3) + 0.2 * drift(mat2(0.6, 0.8, -0.8, 0.6) * p * 4.3 + 3.1);
}
`;
