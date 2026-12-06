/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, PropertyValueType } from '@ifc-lite/data';
import type { PropertyValue } from './types.js';
import type { PropertyExtractor } from './mutable-property-view.js';

/** An on-demand extractor's answer as `PropertySet[]` (`globalId` defaults to an empty string). */
export function normalizeExtractedSets(sets: ReturnType<PropertyExtractor>): PropertySet[] {
  return sets.map(pset => ({
    name: pset.name,
    globalId: pset.globalId || '',
    properties: pset.properties.map(prop => ({
      name: prop.name,
      type: prop.type as PropertyValueType,
      value: prop.value as PropertyValue,
      ...(prop.values ? { values: [...prop.values] } : {}),
      // Rules read a list / table member by member (#5475); a base
      // property seen through the overlay must keep saying it is one.
      ...(prop.structure ? { structure: prop.structure } : {}),
      ...(prop.unit ? { unit: prop.unit } : {}),
      ...(prop.unitSiScale !== undefined ? { unitSiScale: prop.unitSiScale } : {}),
      ...(prop.unitSiOffset !== undefined ? { unitSiOffset: prop.unitSiOffset } : {}),
      dataType: prop.dataType,
    })),
    // A predefined set (door lining ...) is read-only; the view refuses edits to it.
    ...(pset.predefined ? { predefined: true as const } : {}),
  }));
}

/**
 * The error message for an edit that would land in a predefined set
 * (`IfcDoorLiningProperties` and its kin), or null when it is allowed. Such a
 * set has no `IfcProperty` rows to edit, and the export would write the edit as
 * a second `IfcPropertySet` of the same name. Without `propName` the operation
 * acts on every set of that name (replace, delete), so any predefined one
 * refuses it. With `propName` only the instance that owns that property
 * (an ordinary one before a predefined one, as `getForEntity` claims it)
 * refuses, so an ordinary set sharing the name stays editable; a property no
 * instance has yet lands on the first ordinary one, as `computeSetClaims`
 * claims it (falling back to the predefined one only when no ordinary set
 * shares the name).
 */
export function predefinedSetRefusal(
  sets: readonly PropertySet[],
  psetName: string,
  action: string,
  propName?: string,
  baseSets?: readonly PropertySet[],
  isDeletedPset?: (name: string) => boolean,
  predefinedNames?: readonly string[],
): string | null {
  const effective = [...sets];
  // Include base sets that `getForEntity` hides:
  // - a predefined base set masked by `deletedPsets` (after deleting an ordinary namesake and renaming) must still refuse edits;
  // - a non-deleted ordinary base set keeps its base properties so undo can restore a deleted member and emptied ordinary sets still claim new members.
  for (const base of baseSets ?? []) {
    if (base.predefined) {
      if (!effective.some(set => set.predefined && set.name === base.name)) effective.push(base);
    } else if (!isDeletedPset?.(base.name)) {
      effective.push(base);
    }
  }
  // A predefined record with no valued attribute is absent from the display read, but an edit would still
  // create an ordinary set beside it, so the guard asks for the record itself.
  for (const name of predefinedNames ?? []) {
    if (!effective.some(set => set.name === name && set.predefined)) effective.push({ name, globalId: '', properties: [], predefined: true });
  }
  const named = effective.filter(set => set.name === psetName);
  const owner = propName === undefined
    ? named.find(set => set.predefined)
    : [editableOwner(named, propName) ?? named.find(set => !set.predefined) ?? named[0]].find(set => set?.predefined);
  return owner ? `Cannot ${action} "${psetName}": it is a predefined property set (its values are attributes of the IFC record), which is read-only.` : null;
}

/**
 * The instance of one set name that owns `propName`: an ordinary set before a
 * predefined one, as `getForEntity` claims it. The edit refusal, the value an
 * edit records for undo and the row a delete restores all resolve it here, so
 * they cannot disagree about which same-named set an edit lands in.
 */
export function editableOwner(named: readonly PropertySet[], propName: string): PropertySet | undefined {
  const has = (set: PropertySet) => set.properties.some(prop => prop.name === propName);
  return named.find(set => !set.predefined && has(set)) ?? named.find(has);
}
