/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractLengthUnitScale, IfcParser, resolveEntityLengthUnitScale, resolveOwningIfcProjectId, type EntityRef } from '@ifc-lite/parser';
import { toIfcArrayBuffer } from './lod-geometry-utils.js';

/**
 * Metres per length unit of each element: the scale of the project it belongs to (#14634). A file with one project has
 * one answer and is not parsed for relationships.
 */
export async function elementLengthScales(
  source: Uint8Array,
  index: { byId: Map<number, EntityRef>; byType: Map<string, number[]> },
): Promise<(expressId: number) => number> {
  const fileScale = extractLengthUnitScale(source, index);
  if ((index.byType.get('IFCPROJECT')?.length ?? 0) <= 1) return () => fileScale;
  const { relationships } = await new IfcParser().parseColumnar(toIfcArrayBuffer(source), { disableWorkerScan: true });
  const scales = new Map<number | undefined, number>();
  return (expressId) => {
    const project = resolveOwningIfcProjectId(index, relationships, expressId);
    let scale = scales.get(project);
    if (scale === undefined) scales.set(project, scale = resolveEntityLengthUnitScale(source, index, relationships, expressId));
    return scale;
  };
}
