/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point } from '../types/model.js';

/** Any arrow in space. */
export type Direction = Point;

/** Three rows of x, y and height each, and what is added at the end. Maps a point p to matrix · p + move. Nothing ever tilts a model, so height never mixes with x and y. */
interface Affine { matrix: readonly number[]; move: readonly [number, number, number] }

/**
 * Between two systems of coordinates: a model's own project coordinates and the shared ones of the models it was aligned to,
 * or one model and another one it is laid over. Parts come in the shared ones. What a caller hands in or gets back belongs
 * to the model: turn it with toShared on the way in, toOwn on the way out.
 */
export interface Alignment {
  toShared(own: Point): Point;
  toOwn(shared: Point): Point;
  directionToShared(own: Direction): Direction;
  directionToOwn(shared: Direction): Direction;
  /** For planes and surfaces: stays at a right angle to them, also with different scales. Its length is 1; one without a direction stays without. */
  normalToShared(own: Direction): Direction;
  normalToOwn(shared: Direction): Direction;
  /** Sizes change too if the scale isn't 1: a volume from parts has to be divided by this. Never negative. */
  readonly volumeScale: number;
  /** As in a mirror: the corners of each triangle have to be taken in the other order. */
  readonly mirrored: boolean;
  /** toShared as numbers, for a graphics card: x, y and height with z up, not the y-up numbers of a part. */
  readonly affine: Affine;
}

/** First scaled along the model's own axes, then turned around the vertical, then moved. `rotation` in radians, from x towards y. */
export interface Placement { move: Point; rotation: number; scale: Point }

const apply = (m: readonly number[], { x, y, height }: Point): Point => ({
  x: m[0] * x + m[1] * y + m[2] * height, y: m[3] * x + m[4] * y + m[5] * height, height: m[6] * x + m[7] * y + m[8] * height,
});
const flip = (m: readonly number[]) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const unit = ({ x, y, height }: Direction): Direction => {
  const length = Math.hypot(x, y, height) || 1;
  return { x: x / length, y: y / length, height: height / length };
};

/** A scale of 0, or a number that isn't one, can't be undone: then it throws, and whoever reads the file has to say so. */
function fromAffine(affine: Affine): Alignment {
  const { matrix: m, move } = affine;
  const flat = m[0] * m[4] - m[1] * m[3];
  const det = flat * m[8];
  if (!Number.isFinite(1 / det) || !move.every(Number.isFinite)) throw new RangeError('This placement has no way back: a scale of 0, or a number is missing.');
  const back = [m[4] / flat, -m[1] / flat, 0, -m[3] / flat, m[0] / flat, 0, 0, 0, 1 / m[8]];
  const [x, y, height] = move;
  return {
    toShared: (own) => { const p = apply(m, own); return { x: p.x + x, y: p.y + y, height: p.height + height }; },
    toOwn: (shared) => apply(back, { x: shared.x - x, y: shared.y - y, height: shared.height - height }),
    directionToShared: (own) => apply(m, own),
    directionToOwn: (shared) => apply(back, shared),
    normalToShared: (own) => unit(apply(flip(back), own)),
    normalToOwn: (shared) => unit(apply(flip(m), shared)),
    volumeScale: Math.abs(det), mirrored: det < 0, affine,
  };
}

export function makeAlignment({ move, rotation, scale }: Placement): Alignment {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return fromAffine({
    matrix: [cos * scale.x, -sin * scale.y, 0, sin * scale.x, cos * scale.y, 0, 0, 0, scale.height], move: [move.x, move.y, move.height],
  });
}

/** First one, then the other. */
export function oneAfterTheOther(first: Alignment, then: Alignment): Alignment {
  const column = (i: 0 | 1 | 2) => apply(then.affine.matrix, { x: first.affine.matrix[i], y: first.affine.matrix[i + 3], height: first.affine.matrix[i + 6] });
  const [a, b, c] = [column(0), column(1), column(2)];
  const [x, y, height] = first.affine.move;
  const move = then.toShared({ x, y, height });
  return fromAffine({ matrix: [a.x, b.x, c.x, a.y, b.y, c.y, a.height, b.height, c.height], move: [move.x, move.y, move.height] });
}

export function theOtherWay(alignment: Alignment): Alignment {
  const ends = [{ x: 1, y: 0, height: 0 }, { x: 0, y: 1, height: 0 }, { x: 0, y: 0, height: 1 }].map(alignment.directionToOwn);
  const move = alignment.toOwn({ x: 0, y: 0, height: 0 });
  return fromAffine({ matrix: [...ends.map(({ x }) => x), ...ends.map(({ y }) => y), ...ends.map(({ height }) => height)], move: [move.x, move.y, move.height] });
}

export const notMoved: Alignment = makeAlignment({ move: { x: 0, y: 0, height: 0 }, rotation: 0, scale: { x: 1, y: 1, height: 1 } });
