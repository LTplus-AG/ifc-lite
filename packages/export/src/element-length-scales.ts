/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  extractLengthUnitScale,
  extractProjectUnits,
  IfcParser,
  resolveEntityLengthUnitScale,
  resolveLengthUnit,
  resolveOwningIfcProjectId,
  scanIfcEntities,
  type EntityRef,
} from '@ifc-lite/parser';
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

/**
 * Whether any `IFCPROJECT` in `input` declares an unusable or unreadable length unit.
 * Checked before LOD1 falls back to LOD0 boxes so a meshing failure before WASM emits
 * `unitRefused` never substitutes boxes for an unconfirmed scale.
 */
export async function hasUnusableProjectLengthUnit(input: ArrayBuffer | Uint8Array): Promise<boolean> {
  const buffer = toIfcArrayBuffer(input);
  const source = new Uint8Array(buffer);
  const { entityRefs } = await scanIfcEntities(buffer);
  const byId = new Map<number, EntityRef>();
  const byType = new Map<string, number[]>();
  for (const ref of entityRefs) {
    const type = String(ref.type || '').toUpperCase();
    const entry: EntityRef = {
      expressId: ref.expressId,
      type,
      byteOffset: ref.byteOffset,
      byteLength: ref.byteLength,
      lineNumber: ref.lineNumber,
    };
    byId.set(entry.expressId, entry);
    const list = byType.get(type);
    if (list) list.push(entry.expressId);
    else byType.set(type, [entry.expressId]);
  }
  const index = { byId, byType };
  for (const projectId of byType.get('IFCPROJECT') ?? []) {
    const resolved = resolveLengthUnit(source, index, projectId, undefined, () => {});
    if (resolved.unusableFactor) return true;
    const units = extractProjectUnits(source, index, projectId);
    if (units.isUnreadable('LENGTHUNIT')) return true;
  }
  return false;
}
