/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';
import { conversionFactorScale, enumToken, referenceAt, unitRecordReader } from './conversion-factor-scale.js';
import { unknownPrefixReason, WITHOUT_PREFIX } from './length-unit-source.js';
import { siPrefixScale } from './unit-extractor.js';

/**
 * Radians per plane-angle unit of the project `projectId`, as geometry is built with: twin of
 * `extract_plane_angle_to_radians` in rust/core/src/units.rs. `undefined` when the project declares none that can be
 * used, where the radian applies. A unit with an unusable factor in its chain is skipped, and the next one answers.
 *
 * The unit shown for a value is another question: `extractProjectUnits` shows none for a chain it cannot follow to its
 * end, while geometry needs a number.
 *
 * An SI prefix that IFC does not define is left out. That is a guess, so it goes to `onDiagnostic` in the words of the
 * native reader (`si_prefix_scale` in rust/core/src/units_prefix.rs, #14565).
 */
export function declaredPlaneAngleToRadians(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined } },
  projectId: number,
  onDiagnostic?: (message: string) => void,
): number | undefined {
  const read = unitRecordReader(source, entityIndex);
  const attributesOf = (ref: unknown, type: string): unknown[] => {
    const entity = typeof ref === 'number' ? read(ref) : undefined;
    return entity?.type === type ? entity.attributes : [];
  };
  // IFCPROJECT[8] = UnitsInContext; IFCUNITASSIGNMENT[0] = Units
  const units = attributesOf(attributesOf(projectId, 'IFCPROJECT')[8], 'IFCUNITASSIGNMENT')[0];
  for (const ref of Array.isArray(units) ? units : []) {
    if (typeof ref !== 'number') continue;
    const unit = read(ref);
    const attrs = unit?.attributes ?? [];
    if (enumToken(attrs[1]) !== 'PLANEANGLEUNIT') continue;
    let report: string | undefined;
    const onUnknownPrefix = (prefix: string, id: number) => { report = `units: ${unknownPrefixReason(prefix)} on unit #${id}, ${WITHOUT_PREFIX}`; };
    const factor = referenceAt(unit, 3);
    const scale = unit?.type === 'IFCSIUNIT' ? siPrefixScale(attrs[2], prefix => onUnknownPrefix(prefix, ref))
      : unit?.type === 'IFCCONVERSIONBASEDUNIT' && factor !== undefined
        ? conversionFactorScale(read, factor, 'PLANEANGLEUNIT', onUnknownPrefix) : undefined;
    if (scale === undefined) continue;
    if (report !== undefined) onDiagnostic?.(report);
    return scale;
  }
  return undefined;
}
