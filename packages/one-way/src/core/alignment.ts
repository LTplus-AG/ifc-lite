/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point } from '../types/model.js';

/** Any arrow in space. As long as nobody scales the axes differently, a normal and a direction turn alike. */
export type Direction = Point;

/**
 * Between a model's own project coordinates and those it shares with the model it was aligned to. Parts come in the shared
 * ones. What a caller hands in or gets back belongs to the model: turn it with toShared on the way in, toOwn on the way out.
 * Sizes change too if the scale isn't 1: a volume from parts has to be divided by `volumeScale`.
 */
export interface Alignment {
  toShared(own: Point): Point;
  toOwn(shared: Point): Point;
  directionToShared(own: Direction): Direction;
  directionToOwn(shared: Direction): Direction;
  /** For planes: stays at a right angle to the plane, also with different scales. Its length is 1. */
  normalToShared(own: Direction): Direction;
  normalToOwn(shared: Direction): Direction;
  readonly volumeScale: number;
}

/** First scaled along the model's own axes, then turned around the vertical, then moved. `rotation` in radians, from x towards y. */
export interface Placement { move: Point; rotation: number; scale: Point }

const unit = ({ x, y, height }: Direction): Direction => {
  const length = Math.hypot(x, y, height);
  return { x: x / length, y: y / length, height: height / length };
};

export function makeAlignment({ move, rotation, scale }: Placement): Alignment {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const turn = ({ x, y, height }: Point): Point => ({ x: cos * x - sin * y, y: sin * x + cos * y, height });
  const turnBack = ({ x, y, height }: Point): Point => ({ x: cos * x + sin * y, y: cos * y - sin * x, height });
  const times = (p: Point, by: Point): Point => ({ x: p.x * by.x, y: p.y * by.y, height: p.height * by.height });
  const inverse: Point = { x: 1 / scale.x, y: 1 / scale.y, height: 1 / scale.height };
  return {
    toShared: (own) => { const p = turn(times(own, scale)); return { x: p.x + move.x, y: p.y + move.y, height: p.height + move.height }; },
    toOwn: (shared) => times(turnBack({ x: shared.x - move.x, y: shared.y - move.y, height: shared.height - move.height }), inverse),
    directionToShared: (own) => turn(times(own, scale)),
    directionToOwn: (shared) => times(turnBack(shared), inverse),
    normalToShared: (own) => unit(turn(times(own, inverse))),
    normalToOwn: (shared) => unit(times(turnBack(shared), scale)),
    volumeScale: Math.abs(scale.x * scale.y * scale.height),
  };
}

export const notMoved: Alignment = makeAlignment({ move: { x: 0, y: 0, height: 0 }, rotation: 0, scale: { x: 1, y: 1, height: 1 } });
