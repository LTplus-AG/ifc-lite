/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Units of the project that owns an entity, for readers of raw source numbers
 * (#14634). An entity without a known owner is in the units of the file's first
 * project, and so is one whose project declares no length unit (#15690).
 */

import {
  extractProjectUnits,
  resolveEntityLengthUnitScale,
  resolveOwningIfcProjectId,
  type IfcDataStore,
  type ProjectUnits,
} from '@ifc-lite/parser';
import { entityProjectUnits } from './entity-project-units.js';

/** The units each entity of the file is written in. A model without source records, such as a shared room, has one
 *  answer: the units stated for it. */
export function projectUnitsByEntity(store: IfcDataStore): (expressId: number) => ProjectUnits {
  if (store.source?.length) {
    const units = entityProjectUnits(store);
    return (expressId) => units.of(expressId);
  }
  const stated = extractProjectUnits(store.source, store.entityIndex);
  return () => stated;
}

type LengthSource = Partial<Pick<IfcDataStore, 'source' | 'entityIndex' | 'relationships' | 'lengthUnitScale'>>;

/** Metres per length unit of each project, for the parsed records of one model. */
const projectScales = new WeakMap<object, Map<number, number>>();

/**
 * Metres per unit of a length written on `expressId`. `fileScale` answers for
 * a file with one project, for an entity without a known owner, and for a
 * model without source records.
 */
export function entityLengthScale(store: LengthSource, expressId: number, fileScale = store.lengthUnitScale ?? 1): number {
  const { source, entityIndex, relationships } = store;
  if (!source?.length || !entityIndex || !relationships) return fileScale;
  const owner = resolveOwningIfcProjectId(entityIndex, relationships, expressId);
  // @raw-entity-enumeration-ok the first parsed IfcProject is the one whose length unit is the file's
  if (owner === undefined || owner === entityIndex.byType.get('IFCPROJECT')?.[0]) return fileScale;
  let scales = projectScales.get(entityIndex);
  if (!scales) projectScales.set(entityIndex, scales = new Map());
  let scale = scales.get(owner);
  if (scale === undefined) scales.set(owner, scale = resolveEntityLengthUnitScale(source, entityIndex, relationships, owner));
  return scale;
}
