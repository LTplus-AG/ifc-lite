/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The records a converted tessellated set leaves behind (#12565): its point
 * list, its polygonal face records, the colour and texture maps that map it
 * and what only those maps name (colour and texture vertex lists, texture
 * coordinate records). Twin of `rust/export/src/schema_tessellation_omit.rs`.
 * Each is omitted only when no record outside the conversion still names it,
 * whatever else the file says about it.
 */
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, type SourceRecords } from './schema-converter-structural-source.js';

export const COLOUR_MAP = 'IFCINDEXEDCOLOURMAP';
export const TEXTURE_MAP = 'IFCINDEXEDTRIANGLETEXTUREMAP';
export const POLYGONAL_TEXTURE_MAP = 'IFCINDEXEDPOLYGONALTEXTUREMAP';
export const TEXTURE_INDICES = 'IFCTEXTURECOORDINATEINDICES';
export const TEXTURE_INDICES_WITH_VOIDS = 'IFCTEXTURECOORDINATEINDICESWITHVOIDS';

export const MAP_TYPES = [COLOUR_MAP, TEXTURE_MAP, POLYGONAL_TEXTURE_MAP] as const;
export type MapType = (typeof MAP_TYPES)[number];
export const MAP_LABEL: Record<MapType, string> = {
  [COLOUR_MAP]: 'IfcIndexedColourMap',
  [TEXTURE_MAP]: 'IfcIndexedTriangleTextureMap',
  [POLYGONAL_TEXTURE_MAP]: 'IfcIndexedPolygonalTextureMap',
};
/** Per map type: the slot naming the set it maps, and the slots naming records only the map uses. */
const MAP_SLOTS: Record<MapType, readonly [number, readonly number[]]> = {
  [COLOUR_MAP]: [0, [2]],
  [TEXTURE_MAP]: [1, [2]],
  [POLYGONAL_TEXTURE_MAP]: [1, [2, 3]],
};
const TEXTURE_INDICES_TYPES = [TEXTURE_INDICES, TEXTURE_INDICES_WITH_VOIDS];

/** The entities a slot names, whether it holds one reference or a list of them. */
function named(token: string | undefined): number[] {
  const one = slotRef(token ?? '');
  if (one !== null) return [one];
  return (listItems(token)?.map(slotRef) ?? []).filter((r): r is number => r !== null);
}

/**
 * Adds to `omitted` every record only the `consumers` (the converted `sets`
 * and the refused ones, whose own record stops the export) and the maps over
 * the converted sets name, counts each dropped map by type in `dropped`, and
 * returns how many omitted point lists carried a `TagList`. `lists` counts,
 * per point list, the consumers over it; `facesOf` reads a polygonal set's faces.
 */
export function omitResources(
  source: SourceRecords,
  sets: ReadonlyMap<number, unknown>,
  consumers: Iterable<number>,
  lists: ReadonlyMap<number, number>,
  omitted: Set<number>,
  dropped: Map<string, number>,
  facesOf: (set: number) => number[] | null | undefined,
  extraListClaims?: ReadonlyMap<number, number>,
): number {
  const claims = new Map<number, number>(lists);
  if (extraListClaims) {
    for (const [list, n] of extraListClaims) {
      if (claims.has(list)) claims.set(list, claims.get(list)! + n);
    }
  }
  const faces = new Map<number, number>();
  for (const id of consumers) {
    for (const f of new Set(facesOf(id) ?? [])) faces.set(f, (faces.get(f) ?? 0) + 1);
  }
  const maps: [MapType, number, number[]][] = [];
  for (const type of MAP_TYPES) {
    const [mapped, only] = MAP_SLOTS[type];
    for (const id of source.ids(type)) {
      const slots = source.slots(id);
      const target = slotRef(slots?.[mapped] ?? '');
      if (target !== null && sets.has(target)) maps.push([type, id, [...new Set(only.flatMap((slot) => named(slots?.[slot])))]]);
    }
  }
  const uses = source.referrers(new Set([...claims.keys(), ...faces.keys(), ...maps.flatMap(([, id, only]) => [id, ...only])]));
  // A map another record names stays, and the export refuses it, rather than leave that name dangling.
  for (const [type, id, only] of maps) {
    if (uses.has(id)) continue;
    omitted.add(id);
    dropped.set(type, (dropped.get(type) ?? 0) + 1);
    for (const r of only) claims.set(r, (claims.get(r) ?? 0) + 1);
  }
  const settle = (counts: ReadonlyMap<number, number>) => {
    for (const [id, n] of counts) if (uses.get(id) === n) omitted.add(id);
  };
  settle(claims);
  // A texture coordinate record names a face of its own, and holds it only while it stays.
  for (const id of claims.keys()) {
    if (!omitted.has(id) || !TEXTURE_INDICES_TYPES.includes(source.type(id) ?? '')) continue;
    const face = slotRef(source.slots(id)?.[1] ?? '');
    if (face !== null && faces.has(face)) faces.set(face, faces.get(face)! + 1);
  }
  settle(faces);
  let tagged = 0;
  for (const list of lists.keys()) {
    const slots = source.slots(list);
    if (omitted.has(list) && slots !== undefined && slots.length > 1 && !slotUnset(slots[1])) tagged++;
  }
  return tagged;
}
