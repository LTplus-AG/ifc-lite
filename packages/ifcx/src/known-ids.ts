/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The highest id the entity table and the ids derived from it (signed 32-bit columns) can hold. */
const HIGHEST_ID = 0x7fffffff;

/**
 * Gives out the ids of a parse: a path in `knownIds` keeps its id, any other gets the next number above all of them.
 * Throws for ids that cannot be given out, since two entities would share a number or one would be read as another.
 */
export function idAllocator(knownIds?: ReadonlyMap<string, number>): (path: string) => number {
  let next = 1;
  const owners = new Map<number, string>();
  for (const [path, id] of knownIds ?? []) {
    if (!Number.isInteger(id) || id < 1 || id > HIGHEST_ID) {
      throw new RangeError(`knownIds: ${id} for "${path}" is not a whole number from 1 to ${HIGHEST_ID}`);
    }
    const owner = owners.get(id);
    if (owner !== undefined) throw new RangeError(`knownIds: ${id} is given to both "${owner}" and "${path}"`);
    owners.set(id, path);
    if (id >= next) next = id + 1;
  }
  return (path) => {
    const known = knownIds?.get(path);
    if (known !== undefined) return known;
    if (next > HIGHEST_ID) throw new RangeError(`knownIds: no number left for "${path}" above ${HIGHEST_ID}`);
    return next++;
  };
}
