/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, PropertySet } from '@ifc-lite/data';
import { memberId } from './rename-member-visibility.js';
import type { Mutation, PropertyMutation } from './types.js';

type Origin = NonNullable<PropertyMutation['renamedFrom']>;

/** What an undo needs beside the old value: whether it was the file's own, without any row of the session,
 * the type, and the unit and measure type an earlier edit had set. `null` as the unit says that no edit
 * had set one (#14668). */
export function propertyHistoryBefore(
  old: PropertyMutation | (Property & { authored?: boolean }), fromFile: boolean,
): Pick<Mutation, 'oldFromFile' | 'oldValueType' | 'oldUnit' | 'oldDataType'> {
  let type: Mutation['oldValueType'], unit: string | undefined, dataType: string | undefined;
  if (!('operation' in old)) {
    type = old.type;
    if (old.authored) ({ unit, dataType } = old);
  } else if (old.renamedFrom) {
    const { property, unitChanged } = old.renamedFrom;
    type = property.type;
    unit = unitChanged ? property.unit : undefined;
    dataType = old.dataType ?? property.dataType;
  } else ({ valueType: type, unit, dataType } = old);
  return { ...(fromFile && { oldFromFile: true }), ...(type !== undefined && { oldValueType: type }), oldUnit: unit ?? null, ...(dataType !== undefined && { oldDataType: dataType }) };
}

/** The same for a deletion, whose record names the effective type and unit itself. A renamed property
 * loses its source with the deletion, so its unit can only come from the record. */
export function deletedPropertyBefore(prior: PropertyMutation | undefined, authored: boolean): Pick<Mutation, 'oldFromFile' | 'oldUnit'> {
  if (!prior) return authored ? {} : { oldFromFile: true };
  return prior.operation === 'SET' && !prior.renamedFrom && prior.unit === undefined ? { oldUnit: null } : {};
}

/** The source of a renamed property as the file has it again, without a unit set in this session. */
export function withFileUnit(origin: Origin, baseSets: readonly PropertySet[]): Origin {
  const file = baseSets.filter(set => set.name === origin.psetName).flatMap(set => set.properties)
    .find(p => origin.sourceId === undefined ? p.name === origin.property.name : memberId(p) === origin.sourceId);
  if (!file) return origin;
  const { unit, unitSiScale, unitSiOffset } = file;
  return { ...origin, unitChanged: false, property: { ...origin.property, unit, unitSiScale, unitSiOffset } };
}

/** An edit without a unit keeps the one that an earlier edit gave a renamed property. The record names it,
 * so that it does not depend on that edit (#14640). */
export function unitKept(prior: PropertyMutation | undefined): string | undefined {
  return prior?.renamedFrom?.unitChanged ? prior.renamedFrom.property.unit : undefined;
}

/** Unit fields of a property edit record: an explicit unit, or the file's unit kept by a renamed property (#14989). */
export function propertyUnitRecord(
  unit: string | undefined, renamedFrom: PropertyMutation['renamedFrom'],
): Pick<Mutation, 'unit' | 'unitFromFile'> {
  if (unit !== undefined) return { unit };
  const fileUnit = renamedFrom && !renamedFrom.unitChanged ? renamedFrom.property.unit : undefined;
  return fileUnit !== undefined ? { unit: fileUnit, unitFromFile: true } : {};
}

/** Both rows of an edit where a property was renamed: its value alone cannot bring back the source (#14640). */
export function rowsOfEdit(before: PropertyMutation | undefined, after: PropertyMutation | undefined): Pick<Mutation, 'rows'> {
  if (!before?.renamedFrom && !before?.renameDestination && !before?.renameRemoval && !before?.deleteAll) return {};
  return { rows: structuredClone({ before, after: after ?? null }) };
}
