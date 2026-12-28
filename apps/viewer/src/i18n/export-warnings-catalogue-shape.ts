/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { exportWarningsEn } from './catalogues/export-warnings.en';

type Key = keyof typeof exportWarningsEn extends `exportWarning.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy texts of export warnings (#14777); checked against the catalogue in tests. */
const shape = {
  'ofModel': ['model', 'warning'],
  'andAlso': ['line', 'next'],
  'editsLeftOut': ['reason'],
  'notExported': ['reason'],
  'sessionLeftOut': [],
  'sessionLeftOutWhy': ['reason'],
  'georefNoContext': [],
  'georefNoCrs': [],
  'georefPartialPosition': [],
  'georefDifferentTarget': [],
  'georefAmbiguousTarget': [],
  'georefPositionalTarget': [],
  'georefNoPosition': [],
  'georefIfc2x3': [],
  'georefPartialFactors': [],
  'georefFactorsOnUnscaled': [],
  'georefScaledUndeclared': ['schema'],
  'georefMapUnit': ['unit'],
  'propertyRounded': ['element', 'name', 'set', 'value', 'written'],
  'propertyNotWhole': ['element', 'name', 'set', 'value'],
  'propertyNotFinite': ['element', 'name', 'set', 'value'],
  'attributeRounded': ['attribute', 'id', 'type', 'value', 'written'],
  'attributeNotWhole': ['attribute', 'id', 'type', 'value'],
  'attributeNotFinite': ['attribute', 'id', 'type', 'value'],
  'quantityRounded': ['element', 'name', 'set', 'value', 'written'],
  'scheduleNotConverted': ['attributes', 'countDisplay', 'type'],
  'scheduleAsTask': ['attributes', 'countDisplay', 'type'],
  'deltaAttributes': ['countDisplay', 'ids'],
  'deltaGeoreferencing': ['countDisplay', 'ids'],
  'deltaRetypes': ['countDisplay', 'ids'],
  'deltaPositional': ['countDisplay', 'ids'],
  'deltaPropertySets': ['countDisplay', 'ids'],
  'deltaQuantitySets': ['countDisplay', 'ids'],
  'typeAssignmentLost': ['id', 'ids', 'target'],
  'typeAssignmentWithheld': ['id', 'ids', 'target'],
  'propertySetsSwapped': ['ids', 'name'],
  'quantitySetsSwapped': ['ids', 'name'],
  'relationEditDropped': ['edits', 'id'],
  'anonymizePlacementKind': ['id', 'type'],
  'anonymizeSeveralRoots': ['countDisplay'],
  'anonymizePlacementCycle': ['id', 'start'],
  'anonymizePlacementUnreadable': ['id', 'start'],
  'anonymizeSlotUnreadable': ['attribute', 'id', 'target'],
  'anonymizeSlotKind': ['attribute', 'id', 'target', 'type'],
  'anonymizeSlotPoint': ['attribute', 'id', 'point', 'target'],
  'anonymizeRecordUnreadable': ['id', 'type'],
  'anonymizeGlobalIdUnreadable': ['id', 'type'],
  'anonymizeReferenceUnreadable': ['id'],
  'mapUnitsTargetNotCrs': ['id'],
  'mapUnitsUnreadableOperation': ['id'],
  'mapUnitsWkt': ['id'],
  'mapUnitsUnknownUnit': ['id'],
  'mapUnitsOtherOperation': ['id'],
  'mapUnitsInvalidOperation': ['id'],
  'mergeUncoveredSchema': ['model', 'schema'],
  'mergeGeorefKept': ['model'],
  'mergeConversionScale': ['ids', 'model'],
  'mergeImplicitMapUnit': ['ids', 'model'],
  'mergeScaleLeft': ['ids', 'model'],
} as const satisfies Record<Key, readonly string[]>;

export function exportWarningMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
