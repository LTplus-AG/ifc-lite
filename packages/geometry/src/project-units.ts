/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A file whose projects differ in their units (#14634): the pre-pass names the
 * elements written in other units than the first project's, and each engine
 * instance that meshes them has to know. Any other file has no such table.
 */

import type { UnitRefusedEvent } from './byte-streaming-prepass-result.js';

/** `ids[i]` is written in `unitScales[groups[i]]` metres and `planeAngles[groups[i]]` radians per unit. */
export interface ProjectUnitColumns {
  ids: Uint32Array;
  groups: Uint32Array;
  /** NaN when geometry refuses the unit. */
  unitScales: Float64Array;
  planeAngles: Float64Array;
}

export interface GeometryWorkerSetProjectUnitsMessage extends ProjectUnitColumns {
  type: 'set-project-units';
}

/** Absent on an engine predating the setter, which meshes every element in the first project's units. */
export interface ProjectUnitsApi {
  setProjectUnits?: (ids: Uint32Array, groups: Uint32Array, unitScales: Float64Array, planeAngles: Float64Array) => void;
}

/** Forward the pre-pass `project-units` event to every worker, before the first `jobs` chunk. Returns what to tell the host. */
export function forwardProjectUnits(broadcast: (setup: (w: Worker) => void) => void, evt: Record<string, unknown>): UnitRefusedEvent[] {
  const ids = evt.ids as Uint32Array, groups = evt.groups as Uint32Array;
  const unitScales = evt.unitScales as Float64Array, planeAngles = evt.planeAngles as Float64Array;
  console.log(`[stream] project-units (${ids.length} objects in ${unitScales.length} other units)`);
  broadcast((w) => {
    const message: GeometryWorkerSetProjectUnitsMessage = { type: 'set-project-units', ids, groups, unitScales, planeAngles };
    w.postMessage(message);
  });
  return laterUnitRefusal({ unitScales });
}

/** The event that tells a host about objects geometry refuses because the length unit of their project is unusable. */
export function laterUnitRefusal(units: Pick<ProjectUnitColumns, 'unitScales'> | undefined): UnitRefusedEvent[] {
  return units?.unitScales.some(Number.isNaN) ? [{ type: 'unitRefused', laterProjects: true }] : [];
}

/** Install the table on one engine instance, after its entity index. */
export function applyProjectUnits(api: ProjectUnitsApi, units: ProjectUnitColumns | null | undefined): void {
  if (!units) return;
  if (typeof api.setProjectUnits !== 'function') {
    console.warn('[Worker] this engine lacks setProjectUnits; every element is meshed in the first project\'s units');
    return;
  }
  api.setProjectUnits(units.ids, units.groups, units.unitScales, units.planeAngles);
}
