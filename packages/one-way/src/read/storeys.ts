/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { walkPlacementChain } from '@ifc-lite/data';
import { projectUnitSiScale } from '@ifc-lite/parser';
import { classMembers } from '../core/choose.js';
import type { OpenedFile, State } from '../core/opened-file.js';
import { treeOf, type Tree } from '../core/tree.js';
import type { Model, Problem, Storey } from '../types/model.js';
import { unitsOf } from './units.js';

const heights = new WeakMap<State, Map<number, number | null>>();

/** A tilted floor has no single horizontal cut height. Do not treat its local Z as a project height. */
function placedHeight(state: State, start: number): number | null {
  const { store } = state;
  let height = 0;
  const chain = walkPlacementChain(start, (key) => {
    const placement = store.getEntity(key);
    if (placement?.type.toUpperCase() !== 'IFCLOCALPLACEMENT') {
      height = NaN;
      return null;
    }
    const [parent, relative] = placement.attributes;
    const axis = typeof relative === 'number' ? store.getEntity(relative) : null;
    const [location, up] = axis?.attributes ?? [];
    const point = typeof location === 'number' ? store.getEntity(location) : null;
    const coords = point?.attributes[0];
    if (axis?.type.toUpperCase() !== 'IFCAXIS2PLACEMENT3D' || point?.type.toUpperCase() !== 'IFCCARTESIANPOINT'
      || !Array.isArray(coords) || (coords.length !== 2 && coords.length !== 3) || !coords.every(Number.isFinite)
      || (parent !== null && typeof parent !== 'number')) {
      height = NaN;
      return null;
    }
    if (up !== null) {
      const direction = typeof up === 'number' ? store.getEntity(up)?.attributes[0] : null;
      const [x, y, z] = Array.isArray(direction) ? direction.map(Number) : [];
      const tolerance = 1e-9 * Math.hypot(x, y, z);
      if (!(z > 0 && Math.abs(x) < tolerance && Math.abs(y) < tolerance)) {
        height = NaN;
        return null;
      }
    }
    height += Number(coords[2] ?? 0);
    return parent;
  });
  return chain.end === 'root' && Number.isFinite(height) ? height : null;
}

function heightOf(state: State, tree: Tree, key: number): number | null {
  const { store } = state;
  if (store.sourceKind === 'tabular') return store.spatialHierarchy?.storeyElevations.get(key) ?? null;
  const row = store.getEntity(key);
  if (!row || store.lengthUnitUnknown) return null;
  const scale = projectUnitSiScale(unitsOf(state, key), 'LENGTHUNIT');
  if (!Number.isFinite(scale)) return null;
  const placement = row.attributes[5];
  if (typeof placement === 'number') {
    const z = placedHeight(state, placement);
    return z === null ? null : z * scale;
  }
  const raw = row.attributes[9];
  const elevation = Array.isArray(raw) ? raw[1] : raw;
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) return null;
  // Elevation alone is relative to the building. The first ancestor with a
  // placement already includes its own parent offsets.
  const seen = new Set([key]);
  for (let parent = tree.parent(key); parent !== null; parent = tree.parent(parent)) {
    if (seen.has(parent)) return null;
    seen.add(parent);
    if (store.entities.getTypeName(parent) === 'IfcProject') break;
    const base = store.getEntity(parent)?.attributes[5];
    if (typeof base === 'number') {
      const z = placedHeight(state, base);
      return z === null ? null : (z + elevation) * scale;
    }
  }
  return elevation * scale;
}

export function storeyOf(state: State, tree: Tree, key: number): Storey {
  let known = heights.get(state);
  if (!known) heights.set(state, known = new Map());
  if (!known.has(key)) known.set(key, heightOf(state, tree, key));
  const id = state.ids.id(key)!;
  return { id, name: state.store.entities.getName(key).trim() || id, height: known.get(key)! };
}

export async function storeys(file: OpenedFile): ReturnType<Model['storeys']> {
  const state = await file.now();
  const tree = await treeOf(state);
  const floors = classMembers(state, 'IfcBuildingStorey');
  const rows = [...floors.keys].map((key) => storeyOf(state, tree, key));
  rows.sort((a, b) => (a.height ?? Infinity) - (b.height ?? Infinity));
  const problems: Problem[] = [...floors.problems];
  if (rows.length > 1) {
    const unknown = rows.filter((row) => row.height === null);
    if (unknown.length) problems.push({ code: 'unclear', ids: unknown.map((row) => row.id), message: 'The height of these storeys is unknown.' });
    const lowest = rows.filter((row) => row.height !== null && row.height === rows[0].height);
    if (lowest.length > 1) problems.push({ code: 'unclear', ids: lowest.map((row) => row.id), message: 'These storeys share the lowest known height.' });
  }
  return Object.assign(rows, { problems });
}
