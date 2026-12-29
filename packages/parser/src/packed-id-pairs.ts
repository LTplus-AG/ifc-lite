/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wire form of a whole-model `Map<number, number>`, and the deferred build of
 * the plain `Map` it stands for.
 *
 * Structured clone rebuilds a map, or an array of pairs, entry by entry while
 * the receiving thread is blocked. Two typed columns transfer without a copy,
 * and the receiver builds the `Map` when something first reads it.
 */

export interface PackedIdPairs {
  /** Keys in the source map's insertion order. */
  keys: Uint32Array;
  values: Uint32Array;
}

function isU32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff && !Object.is(value, -0);
}

/** `undefined` when an id does not fit a u32, so the caller sends the pairs themselves. */
export function packIdPairs(map: ReadonlyMap<number, number>): PackedIdPairs | undefined {
  const keys = new Uint32Array(map.size);
  const values = new Uint32Array(map.size);
  let row = 0;
  for (const [key, value] of map) {
    if (!isU32(key) || !isU32(value)) return undefined;
    keys[row] = key;
    values[row++] = value;
  }
  return { keys, values };
}

export function unpackIdPairs({ keys, values }: PackedIdPairs): Map<number, number> {
  if (keys.length !== values.length) throw new Error('Invalid packed id pair columns');
  const map = new Map<number, number>();
  for (let row = 0; row < keys.length; row++) map.set(keys[row], values[row]);
  return map;
}

/** The map `pairs` stand for, built by the first call, which also lets go of the columns. */
export function unpackIdPairsOnce(pairs: PackedIdPairs): () => Map<number, number> {
  let packed: PackedIdPairs | undefined = pairs;
  let map = new Map<number, number>();
  return () => {
    if (packed) {
      map = unpackIdPairs(packed);
      packed = undefined;
    }
    return map;
  };
}

/**
 * Give `target[key]` its value on first read. Reading, copying (`{ ...target }`)
 * and cloning all see the built value, and an assignment replaces it, so the
 * property behaves as if it had been filled in from the start.
 */
export function defineOnFirstRead<T extends object, K extends keyof T>(target: T, key: K, build: () => T[K]): void {
  const settle = (value: T[K]): T[K] => {
    Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    return value;
  };
  Object.defineProperty(target, key, {
    get: () => settle(build()),
    set: settle,
    enumerable: true,
    configurable: true,
  });
}
