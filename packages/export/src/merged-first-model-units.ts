/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The first model of a merge can itself be an earlier merge result that kept a
 * project in other units (#14634). The later models fold into its FIRST
 * project, so nothing of them may join a site, building or storey of the other
 * ones: it would then be read in their units.
 */

import { resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';
import { readDeclaredUnits } from './merged-declared-units.js';
import { differingUnits } from './merged-unit-verdict.js';
import { holdsValueIn } from './merged-unit-values.js';

/**
 * Which entities of the first model belong to a project whose units differ from
 * its first project's. `primaryScale` is the length unit of that one. The Rust
 * twin is `in_other_units` in `rust/export/src/merged/units.rs`.
 */
export function inOtherUnits(store: IfcDataStore, primaryScale: number): (id: number) => boolean {
  // @raw-entity-enumeration-ok MergedExporter reads a reparsed effective STEP snapshot, so these are the current projects
  const projects = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (projects.length < 2) return () => false;
  const [first, ...later] = readDeclaredUnits(store);
  const other = new Set(projects.slice(1).filter((_, i) => {
    const units = later[i];
    const length = units.size === 0 ? primaryScale : units.get('LENGTHUNIT')?.scale ?? 1;
    return differingUnits([{ units, length }], { units: first, length: primaryScale }, unitType => holdsValueIn(store, unitType)).length > 0;
  }));
  if (other.size === 0) return () => false;
  return id => other.has(resolveOwningIfcProjectId(store.entityIndex, store.relationships, id) ?? -1);
}
