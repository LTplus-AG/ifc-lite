/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The TargetCRS side of the georeferencing phase: which CRS a map conversion the file already has converts to. */

import type { EffectiveEntityIndex } from './effective-index.js';
import type { ExportPass } from './step-exporter.js';
import type { GeorefContext, GeorefLookupContext } from './step-georeferencing.js';

/** `TargetCRS` in IfcMapConversion and IfcMapConversionScaled. */
const TARGET_CRS_SLOT = 1;

/** The effective TargetCRS reference of a map conversion, or undefined when it names none. */
export function targetCrsOf(effective: EffectiveEntityIndex, ctx: GeorefLookupContext, conversionId: number): number | undefined {
  // @raw-entity-enumeration-ok point read of one effective conversion's source record; queued edits win in effectiveAttributeRef
  const ref = ctx.dataStore.entityIndex.byId.get(conversionId);
  const source = ref ? ctx.entityExtractor?.extractEntity(ref)?.attributes?.[TARGET_CRS_SLOT] : undefined;
  return effective.effectiveAttributeRef(conversionId, 'TargetCRS', typeof source === 'number' ? source : undefined);
}

/** Opens every error that refuses the export over a georeferencing edit; `isGeorefRefusal` knows it by its first word. */
export const UNPLANNED_REFUSAL = 'Georeferencing was not exported:';

const CRS_BESIDE_ANOTHER_TARGET =
  "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion targets another coordinate reference system (such as an IfcGeographicCRS), which this export cannot edit or replace. Nothing was written.";

const SEVERAL_CRS_WITHOUT_TARGET =
  "Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion references no coordinate reference system that exists, and the file has several IfcProjectedCRS, so it is not known which one is meant. Nothing was written.";

const TARGET_SET_BY_POSITION =
  "Cannot write the IfcProjectedCRS edit: an edit by position in this session leaves the TargetCRS of the file's IfcMapConversion without a coordinate reference system that exists, and would win over the link this export writes. Undo that edit, or point TargetCRS at an IfcProjectedCRS. Nothing was written.";

/**
 * Refuse a CRS edit that would not reach the CRS of the file's conversion:
 * - the conversion targets a live CRS that is not an IfcProjectedCRS (an
 *   IfcGeographicCRS). The edit could only reach a record the conversion does
 *   not reference, a new one or an unrelated one in the file, and a new position
 *   would go to the conversion onto the other CRS: the edit is lost on reopening
 *   and the position is wrong;
 * - it has no live target and the file offers several, so which one belongs to
 *   it would be a guess. A single one is linked ({@link linkConversionToCrs});
 * - it has no live target because the session set TargetCRS by position. Both
 *   STEP writers apply positional edits last, so the link would be lost.
 *
 * Call it before the pass is changed.
 */
export function refuseUnreachableCrsEdit(pass: ExportPass, ctx: GeorefContext, conversionId: number | undefined, targetCrsId: number | undefined, projectedCrsIds: readonly number[] | undefined): void {
  if (conversionId === undefined || (targetCrsId !== undefined && projectedCrsIds?.includes(targetCrsId))) return;
  if (targetCrsId !== undefined && pass.effective.has(targetCrsId)) throw new Error(`${UNPLANNED_REFUSAL} ${CRS_BESIDE_ANOTHER_TARGET}`);
  if ((projectedCrsIds?.length ?? 0) > 1) throw new Error(`${UNPLANNED_REFUSAL} ${SEVERAL_CRS_WITHOUT_TARGET}`);
  if (ctx.mutationView?.getPositionalMutationsForEntity?.(conversionId)?.has(TARGET_CRS_SLOT)) throw new Error(`${UNPLANNED_REFUSAL} ${TARGET_SET_BY_POSITION}`);
}

/**
 * Point the file's own conversion at the IfcProjectedCRS this export creates or
 * edits. A second conversion instead would leave the first without a CRS and put
 * two operations on one context. The conversion has no live target here
 * (TargetCRS `$`, or its record is gone): {@link refuseUnreachableCrsEdit}
 * refused the export otherwise.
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
