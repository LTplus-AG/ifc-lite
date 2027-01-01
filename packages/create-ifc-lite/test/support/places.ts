/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compare what a program put into its 3D scene with where every element belongs. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Box } from './hall.js';

export type { Box } from './hall.js';

/** Grows one box per element while the scene is read, and counts the triangles. */
export class ElementBoxes {
  readonly boxes = new Map<number, Box>();

  private box(id: number): Box {
    let box = this.boxes.get(id);
    if (!box) {
      box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], triangles: 0 };
      this.boxes.set(id, box);
    }
    return box;
  }

  addTriangles(id: number, count: number): void {
    this.box(id).triangles += count;
  }

  add(id: number, x: number, y: number, z: number): void {
    const box = this.box(id);
    [x, y, z].forEach((value, axis) => {
      if (value < box.min[axis]) box.min[axis] = value;
      if (value > box.max[axis]) box.max[axis] = value;
    });
  }
}

export interface Differences {
  missing: number[];
  misplaced: number[];
  extra: number[];
  /** In its place, but with too many or too few triangles: drawn twice, or only in part. */
  wrongCount: number[];
}

/** Nothing wrong: every element is there, once, in its place, and nothing else. */
export const ALL_IN_PLACE: Differences = { missing: [], misplaced: [], extra: [], wrongCount: [] };

/** Element by element, within a millimetre. */
export function compareWithPlaces(drawn: ReadonlyMap<number, Box>, places: ReadonlyMap<number, Box>): Differences {
  const result: Differences = { missing: [], misplaced: [], extra: [], wrongCount: [] };
  for (const [id, right] of places) {
    const box = drawn.get(id);
    if (!box) result.missing.push(id);
    else if (![...box.min, ...box.max].every((v, i) => Math.abs(v - [...right.min, ...right.max][i]) < 0.001)) {
      result.misplaced.push(id);
    } else if (box.triangles !== right.triangles) result.wrongCount.push(id);
  }
  for (const id of drawn.keys()) if (!places.has(id)) result.extra.push(id);
  return result;
}

/**
 * The places as a viewer shows them for a model far from zero: all moved by the
 * same distance. It is read off the first element; all others have to agree.
 */
export function movedLike(drawn: ReadonlyMap<number, Box>, places: ReadonlyMap<number, Box>): { places: Map<number, Box>; by: number[] } {
  const [[first, right]] = places;
  const by = right.min.map((value, axis) => value - (drawn.get(first)?.min[axis] ?? NaN));
  const move = (corner: number[]) => corner.map((value, axis) => value - by[axis]) as Box['min'];
  return { by, places: new Map([...places].map(([id, box]) => [id, { ...box, min: move(box.min), max: move(box.max) }])) };
}

interface PlacedMesh {
  expressId: number;
  ifcType?: string;
  geometryClass?: number;
  origin?: [number, number, number];
  positions: Float32Array;
  indices: Uint32Array;
}

/**
 * The FZK house from `tests/models`, and the right box of each element a viewer
 * shows, from the engine's complete result. `null` if the file isn't there.
 */
export async function loadHouse(
  process: (bytes: Uint8Array) => Promise<{ meshes: PlacedMesh[] }>,
): Promise<{ bytes: Uint8Array; places: Map<number, Box> } | null> {
  if (!housePath) return null;
  const bytes = new Uint8Array(await readFile(housePath));
  const boxes = new ElementBoxes();
  for (const mesh of (await process(bytes)).meshes) {
    if (mesh.geometryClass === 1 || mesh.geometryClass === 2) continue; // shapes of types
    if (/^Ifc(Opening|Spa|Virtual)/.test(mesh.ifcType ?? '')) continue;
    const [ox, oy, oz] = mesh.origin ?? [0, 0, 0];
    boxes.addTriangles(mesh.expressId, mesh.indices.length / 3);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      boxes.add(mesh.expressId, mesh.positions[i] + ox, mesh.positions[i + 1] + oy, mesh.positions[i + 2] + oz);
    }
  }
  return { bytes, places: boxes.boxes };
}

const file = fileURLToPath(new URL('../../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url));
const housePath = existsSync(file) ? file : null;
if (!housePath && globalThis.process.env.IFC_LITE_REQUIRE_FIXTURES === '1') {
  throw new Error(`${file} is missing and IFC_LITE_REQUIRE_FIXTURES=1`);
}

/** Reason to skip the test with the house, or `false`. */
export const skipHouse: string | false = housePath
  ? false
  : 'fetch the file first: node scripts/fixtures/fetch-fixtures.mjs ara3d/AC20-FZK-Haus.ifc';
