/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractProjectUnits, resolveOwningIfcProjectId, type ProjectUnits } from '@ifc-lite/parser';
import type { State } from '../core/opened-file.js';

const byProject = new WeakMap<State, Map<number | undefined, ProjectUnits>>();

/** A later project can have different units, even in the same STEP file. */
export function unitsOf(state: State, key: number): ProjectUnits {
  const { entityIndex, relationships, source } = state.store;
  const owner = resolveOwningIfcProjectId(entityIndex, relationships, key);
  let units = byProject.get(state);
  if (!units) {
    units = new Map([[undefined, extractProjectUnits(source, entityIndex)]]);
    byProject.set(state, units);
  }
  const known = units.get(owner);
  if (known) return known;
  const own = extractProjectUnits(source, entityIndex, owner).withFileUnits(units.get(undefined)!);
  units.set(owner, own);
  return own;
}
