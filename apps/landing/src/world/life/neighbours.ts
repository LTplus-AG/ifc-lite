/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Which triangles touch, and how many edges lie between two of them. */

/** For each triangle of a closed body the three it touches: number k lies across the side opposite corner k. */
export function neighbours(position: ArrayLike<number>): number[][] {
  const count = position.length / 9;
  const name = (v: number): string => [0, 1, 2].map((k) => Math.round(position[v * 3 + k] * 500)).join(' ');
  const sides = new Map<string, Array<[number, number]>>();
  for (let t = 0; t < count; t += 1) {
    const corners = [name(t * 3), name(t * 3 + 1), name(t * 3 + 2)];
    for (let k = 0; k < 3; k += 1) {
      const [a, b] = [corners[(k + 1) % 3], corners[(k + 2) % 3]];
      const side = a < b ? `${a}|${b}` : `${b}|${a}`;
      sides.set(side, [...(sides.get(side) ?? []), [t, k]]);
    }
  }
  const next: number[][] = Array.from({ length: count }, () => []);
  for (const pair of sides.values()) for (const [a, k] of pair) for (const [b] of pair) if (a !== b) next[a][k] = b;
  return next;
}

/** Edges to cross from the nearest of `from` to every triangle. */
export function stepsFrom(from: readonly number[], next: readonly number[][]): Float32Array {
  const steps = new Float32Array(next.length).fill(Infinity);
  let ring = [...from];
  for (const t of ring) steps[t] = 0;
  for (let n = 1; ring.length > 0; n += 1) {
    const after: number[] = [];
    for (const t of ring) {
      for (const other of next[t]) {
        if (steps[other] !== Infinity) continue;
        steps[other] = n;
        after.push(other);
      }
    }
    ring = after;
  }
  return steps;
}
