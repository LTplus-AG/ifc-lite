/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The length unit of each `IfcProject` of a file that holds several (#14634, #16085). */

import { extractProjectUnits } from './project-units.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';
import { resolveLengthUnit } from './unit-extractor.js';

interface ProjectIndex {
  byId: { get(expressId: number): EntityRef | undefined };
  byType: Map<string, number[]>;
}

/** Metres per length unit of one project: `null` when its unit cannot be read, `undefined` when it declares none. */
export function projectLengthScale(
  source: Uint8Array | IfcSourceBytes, entityIndex: ProjectIndex, projectId: number,
): number | null | undefined {
  const units = extractProjectUnits(source, entityIndex, projectId);
  if (units.isUnreadable('LENGTHUNIT')) return null;
  if (units.resolvedForUnitType('LENGTHUNIT') === undefined) return undefined;
  const { scale, unusableFactor } = resolveLengthUnit(source, entityIndex, projectId);
  return !unusableFactor && Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Metres per length unit of each project, by its express id. `fileScale` is
 * that of the first project, which is not read again, and also holds for one
 * that declares no length unit. `null` where a project's unit cannot be read:
 * its contents are not drawn either.
 */
export function projectLengthScales(
  source: Uint8Array | IfcSourceBytes, entityIndex: ProjectIndex, fileScale: number,
): (projectId: number) => number | null {
  return (projectId) => {
    // @raw-entity-enumeration-ok the unit assignments belong to the projects of the parsed file; a session creates no project
    if (projectId === entityIndex.byType.get('IFCPROJECT')?.[0]) return fileScale;
    const scale = projectLengthScale(source, entityIndex, projectId);
    return scale === undefined ? fileScale : scale;
  };
}
