/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import { historyForMember } from './indexed-mutation-history.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { propertyMeasureKind } from './property-unit-kind.js';
import { memberId } from './rename-member-visibility.js';
import type { Mutation, PropertyMutation } from './types.js';

function sameUnit(a: Property, b: Property): boolean {
  return a.unit === b.unit && a.unitSiScale === b.unitSiScale && a.unitSiOffset === b.unitSiOffset;
}

/** Older snapshots kept an inherited length unit on a renamed property edited to mass (#14996).
 * A repeated named unit and an earlier override can have identical records. Neither is evidence
 * of file inheritance. Only project the intact inherited case, as journal import already does. */
export function readsLegacyMassWithoutUnit(
  history: Mutation[], entityId: number, set: string, name: string, row: PropertyMutation,
  fileSets: () => readonly PropertySet[],
): boolean {
  const origin = row.renamedFrom;
  if (!origin || origin.edited !== true || origin.unitChanged !== false || row.unit !== undefined
    || row.operation !== 'SET' || origin.sourceId === undefined || origin.sourceId <= 0) return false;
  const saved = origin.property;
  if (!saved.unit?.trim() || saved.unitSiScale === undefined || !(saved.unitSiScale > 0)
    || saved.type !== PropertyValueType.Real || row.valueType !== saved.type
    || typeof saved.value !== 'number' || !Number.isFinite(saved.value) || row.value !== saved.value
    || row.dataType !== saved.dataType || propertyMeasureKind(saved.dataType) !== 'MASSUNIT') return false;

  // Check the current write, never an older matching value underneath a reset or another edit.
  const records = historyForMember(history, entityId, set, name);
  let i = records.length - 1;
  while (i >= 0 && records[i].undone) i--;
  const edit = records[i];
  if (!edit || edit.type !== 'UPDATE_PROPERTY' || edit.propertyRename !== true || edit.renamedPath
    || edit.unitRemoved || edit.unitDropped || edit.unitUnscaled || edit.unitSiScale !== undefined
    || edit.unitSiOffset !== undefined || edit.valueType !== saved.type || edit.dataType !== saved.dataType
    || edit.newValue !== saved.value || !sameOverlayValue(edit.rows?.after, row)) return false;
  // Before #15349 inheritance omitted both fields. Later journals recorded the file symbol.
  const marked = edit.unitFromFile === true && edit.unit === saved.unit;
  const unmarked = edit.unitFromFile === undefined && edit.unit === undefined;
  if (!marked && !unmarked) return false;

  const before = edit.rows?.before;
  const prior = before?.renamedFrom;
  if (before?.operation !== 'SET' || !prior || prior.unitChanged === true
    || prior.sourceId !== origin.sourceId || prior.psetName !== origin.psetName
    || prior.property.name !== saved.name || !sameUnit(prior.property, saved)
    || prior.property.type !== PropertyValueType.Real || prior.property.value !== edit.oldValue
    || prior.property.dataType !== edit.oldDataType
    || propertyMeasureKind(prior.property.dataType) !== 'LENGTHUNIT') return false;

  // An id-less or ambiguous lookup by name could select a different property with the same symbol.
  let file: Property | undefined;
  for (const pset of fileSets()) {
    if (pset.predefined || pset.name !== origin.psetName) continue;
    for (const member of pset.properties) {
      if (memberId(member) !== origin.sourceId) continue;
      if (file) return false;
      file = member;
    }
  }
  return !!file && file.name === saved.name && file.type === PropertyValueType.Real
    && !file.dataTypeMixed && propertyMeasureKind(file.dataType) === 'LENGTHUNIT'
    && sameUnit(file, saved);
}
