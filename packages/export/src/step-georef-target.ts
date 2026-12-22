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

/**
 * Point the file's own conversion at the IfcProjectedCRS this export creates,
 * when it has none to target (TargetCRS `$`, or its record is gone). A second
 * conversion instead would leave the first without a CRS and put two
 * operations on one context. A conversion onto another live CRS (an
 * IfcGeographicCRS) keeps its target.
 */
export function linkConversionToCrs(
  pass: ExportPass, deltaOnly: boolean, conversionId: number, targetCrsId: number | undefined, crsId: number,
): void {
  if (targetCrsId !== undefined && pass.effective.has(targetCrsId)) return;
  const edits = pass.modifiedAttributes.get(conversionId) ?? new Map<string, string>();
  edits.set('TargetCRS', `#${crsId}`);
  pass.modifiedAttributes.set(conversionId, edits);
  pass.modifiedEntities.add(conversionId);
  if (pass.hasEmittableHostBytes(conversionId)) {
    pass.inPlaceNominees.georeferencing.add(conversionId);
    if (deltaOnly) pass.modifications.nominate(conversionId, 'georeferencing');
  }
}
