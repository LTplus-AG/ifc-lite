/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plain-data column representation of a `CompactEntityIndex`. Holds the
 * four numeric backing arrays plus a copied type-string list. Numeric backing
 * remains valid until its owner detaches it. Transport may transfer a retired
 * index; cache consumers must neither mutate nor detach the borrowed columns.
 */
export type TypeIndexArray = Uint16Array | Uint32Array;

export interface CompactEntityIndexColumns {
  expressIds: Uint32Array;
  byteOffsets: Uint32Array;
  byteLengths: Uint32Array;
  typeIndices: TypeIndexArray;
  typeStrings: string[];
}

/** Widen a `Uint16Array` type-index column to `Uint32Array` once indices pass 65,535. */
export function widenTypeIndices(typeIndices: TypeIndexArray, written: number, index: number): TypeIndexArray {
  if (index <= 0xffff || typeIndices instanceof Uint32Array) return typeIndices;
  const widened = new Uint32Array(typeIndices.length);
  widened.set(typeIndices.subarray(0, written));
  return widened;
}

/** Intern `type` into the parallel string table/lookup pair, returning the
 *  index the type column stores. */
export function internType(typeStrings: string[], typeStringMap: Map<string, number>, type: string): number {
  let index = typeStringMap.get(type);
  if (index === undefined) {
    index = typeStrings.length;
    typeStrings.push(type);
    typeStringMap.set(type, index);
  }
  return index;
}

/**
 * Index of the last entry equal to `ids[at]` in a sorted column. Duplicate
 * express ids sit adjacent in file order, and the last record wins, as in the
 * Rust core, the server and the exporter (#7675).
 */
export function lastEqualIndex(ids: Uint32Array, at: number): number {
  const id = ids[at];
  let last = at;
  while (last + 1 < ids.length && ids[last + 1] === id) last++;
  return last;
}
