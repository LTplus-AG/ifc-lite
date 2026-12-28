/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The building grid, read from `anchors.json`, and the room layout every storey shares. */
import { readFileSync } from 'node:fs';

interface Anchors {
  building: {
    footprint: { x: [number, number]; y: [number, number] };
    bay: number;
    storeyHeight: number;
    slab: number;
    storeys: { name: string; elevation: number; eastEdge: number }[];
    roof: number;
    facadeInset: { southNorth: number; eastWest: number };
  };
  room: { storey: string; x: [number, number]; y: [number, number]; floor: number; ceiling: number };
  node: { position: [number, number, number] };
  bolt: { position: [number, number, number] };
}

export const ANCHORS: Anchors = JSON.parse(readFileSync(new URL('../anchors.json', import.meta.url), 'utf8')) as Anchors;

const { footprint, bay, slab, storeyHeight, storeys, facadeInset, roof } = ANCHORS.building;

export const BAY = bay;
export const SLAB = slab;
/** Clear height from finished floor to soffit. */
export const CLEAR = storeyHeight - slab;
export const WEST = footprint.x[0];
export const SOUTH = footprint.y[0];
export const NORTH = footprint.y[1];
export const ROOF = 'Roof';
export const ROOF_ELEVATION = roof;

export interface Level {
  name: string;
  index: number;
  elevation: number;
  /** East edge of the slab above, and so of the piers and the facade line. */
  east: number;
  /** East edge of this storey's own floor slab: the storey below reaches this far. */
  slabEast: number;
  /** Inner face of the facade. */
  inner: { x0: number; x1: number; y0: number; y1: number };
}

const round = (v: number): number => Number(v.toFixed(4));

export const LEVELS: readonly Level[] = storeys.map((storey, index) => ({
  name: storey.name,
  index,
  elevation: storey.elevation,
  east: storey.eastEdge,
  slabEast: index === 0 ? storey.eastEdge : storeys[index - 1].eastEdge,
  inner: {
    x0: WEST + facadeInset.eastWest, x1: round(storey.eastEdge - facadeInset.eastWest),
    y0: SOUTH + facadeInset.southNorth, y1: NORTH - facadeInset.southNorth,
  },
}));

/** Core: stair west, lift in the middle, riser shaft east; walls 200 mm. */
export const CORE = { x0: -3.25, x1: 3.25, y0: 0, y1: 5, wall: 0.2, stair: 0.35, lift: 2.45 };
export const CORRIDOR = { y0: -1.6, y1: 0 };

/** Grid lines of a facade between two ends: every multiple of the bay in between. */
export function gridBetween(a: number, b: number): number[] {
  const lines = [a];
  for (let g = Math.ceil(a / BAY + 1e-6); g * BAY < b - 1e-6; g++) if (g * BAY - lines[lines.length - 1] > 0.6) lines.push(round(g * BAY));
  if (b - lines[lines.length - 1] < 0.6) lines.pop();
  lines.push(b);
  return lines;
}
