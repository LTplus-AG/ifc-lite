/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The TargetCRS side of the georeferencing phase: which CRS a map conversion the file already has converts to. */

import type { EffectiveEntityIndex } from './effective-index.js';
import type { ExportPass } from './step-exporter.js';
import type { GeorefLookupContext } from './step-georeferencing.js';

/** The effective TargetCRS reference of a map conversion, or undefined when it names none. */
export function targetCrsOf(effective: EffectiveEntityIndex, ctx: GeorefLookupContext, conversionId: number): number | undefined {
  // @raw-entity-enumeration-ok point read of one effective conversion's source record; queued edits win in effectiveAttributeRef
  const ref = ctx.dataStore.entityIndex.byId.get(conversionId);
  const source = ref ? ctx.entityExtractor?.extractEntity(ref)?.attributes?.[1] : undefined;
  return effective.effectiveAttributeRef(conversionId, 'TargetCRS', typeof source === 'number' ? source : undefined);
}

/** Opens every error that refuses the export over a georeferencing edit; `isGeorefRefusal` knows it by its first word. */
export const UNPLANNED_REFUSAL = 'Georeferencing was not exported:';

const CRS_BESIDE_ANOTHER_TARGET =
  "Cannot create IfcProjectedCRS: the file's IfcMapConversion targets another coordinate reference system (such as an IfcGeographicCRS), which this export cannot edit or replace. Nothing was written.";

/**
 * Refuse a CRS edit that would create an IfcProjectedCRS while the file's
 * conversion targets another live CRS (an IfcGeographicCRS). Nothing would
 * reference the new record, and a new position would go to the conversion onto
 * the other CRS: the edit is lost on reopening and the position is wrong. Call
 * it before the pass is changed, and only when the file has no IfcProjectedCRS.
 */
export function refuseCrsBesideAnotherTarget(pass: ExportPass, targetCrsId: number | undefined): void {
  if (targetCrsId !== undefined && pass.effective.has(targetCrsId)) throw new Error(`${UNPLANNED_REFUSAL} ${CRS_BESIDE_ANOTHER_TARGET}`);
}

/**
 * Point the file's own conversion at the IfcProjectedCRS this export creates.
 * A second conversion instead would leave the first without a CRS and put two
 * operations on one context. The conversion has no live target here (TargetCRS
 * `$`, or its record is gone): {@link refuseCrsBesideAnotherTarget} refused the
 * export otherwise.
 */
export function linkConversionToCrs(pass: ExportPass, deltaOnly: boolean, conversionId: number, crsId: number): void {
  const edits = pass.modifiedAttributes.get(conversionId) ?? new Map<string, string>();
  edits.set('TargetCRS', `#${crsId}`);
  pass.modifiedAttributes.set(conversionId, edits);
  pass.modifiedEntities.add(conversionId);
  if (pass.hasEmittableHostBytes(conversionId)) {
    pass.inPlaceNominees.georeferencing.add(conversionId);
    if (deltaOnly) pass.modifications.nominate(conversionId, 'georeferencing');
  }
}
