/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor } from './entity-extractor.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';
import { conversionFactorScale, enumToken, type UnitRecordReader } from './conversion-factor-scale.js';
import { SI_PREFIX_MULTIPLIERS } from './unit-extractor.js';

/**
 * Radians per plane-angle unit of the project `projectId`, as geometry is built with: twin of
 * `extract_plane_angle_to_radians` in rust/core/src/units.rs. `undefined` when the project declares none that can be
 * used, where the radian applies. A unit with an unusable factor in its chain is skipped, and the next one answers.
 *
 * The unit shown for a value is another question: `extractProjectUnits` shows none for a chain it cannot follow to its
 * end, while geometry needs a number.
 */
export function declaredPlaneAngleToRadians(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined } },
  projectId: number,
): number | undefined {
  const extractor = new EntityExtractor(source);
  const read: UnitRecordReader = id => {
    // @raw-entity-enumeration-ok read a record of the parsed project's unit assignment
    const ref = entityIndex.byId.get(id);
    return ref ? extractor.extractEntity(ref) : null;
  };
  const attributesOf = (ref: unknown, type: string): unknown[] => {
    const entity = typeof ref === 'number' ? read(ref) : null;
    return entity?.type.toUpperCase() === type ? entity.attributes ?? [] : [];
  };
  // IFCPROJECT[8] = UnitsInContext; IFCUNITASSIGNMENT[0] = Units
  const units = attributesOf(attributesOf(projectId, 'IFCPROJECT')[8], 'IFCUNITASSIGNMENT')[0];
  for (const ref of Array.isArray(units) ? units : []) {
    const unit = typeof ref === 'number' ? read(ref) : null;
    const attrs = unit?.attributes ?? [];
    if (enumToken(attrs[1]) !== 'PLANEANGLEUNIT') continue;
    const type = unit?.type.toUpperCase();
    if (type === 'IFCSIUNIT') return SI_PREFIX_MULTIPLIERS[enumToken(attrs[2])] ?? 1.0;
    if (type !== 'IFCCONVERSIONBASEDUNIT' || typeof attrs[3] !== 'number') continue;
    const scale = conversionFactorScale(read, attrs[3], 'PLANEANGLEUNIT');
    if (scale !== undefined) return scale;
  }
  return undefined;
}
