/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The effective member an overlay row shows, and the source a renamed one keeps across edits (#14996). */
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import { readsLegacyMassWithoutUnit } from './legacy-mass-unit.js';
import { fileMemberOf } from './property-history-before.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import { isRealValuedProperty, keepsPropertyDataType, keepsPropertyKind, keepsPropertyUnit } from './property-unit-kind.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import type { PropertyMutation, PropertyValue } from './types.js';

type Origin = NonNullable<PropertyMutation['renamedFrom']>;

/** The member with the edit on it. What the edit does not name comes from `base`, its unit only while the
 * measure kind stays the same, so 42 mm set to a mass or to text is not shown in mm. */
export function overlayProperty(name: string, mutation: PropertyMutation, base?: Property): Property {
  if (mutation.renamedFrom) return snapshotAttributeValue({ ...mutation.renamedFrom.property, name });
  const keepDataType = keepsPropertyDataType(base?.type, mutation.valueType, mutation.dataType, base?.dataType);
  const keepUnit = keepsPropertyUnit(base?.type, base?.dataType, mutation.valueType, mutation.dataType, base?.value, mutation.value);
  const sameUnit = mutation.unit === undefined ? keepUnit : mutation.unit === base?.unit
    && keepsPropertyKind(base?.type, base?.dataType, mutation.valueType, mutation.dataType, base?.value);
  // A whole number typed into a length is still a length: callers infer Integer from the value alone.
  const real = mutation.valueType === PropertyValueType.Integer
    && (keepDataType ? isRealValuedProperty(base?.type, base?.dataType) : isRealValuedProperty(undefined, mutation.dataType));
  return {
    name,
    type: real ? PropertyValueType.Real : mutation.valueType ?? base?.type ?? PropertyValueType.String,
    value: mutation.value ?? null,
    unit: mutation.unit ?? (keepUnit ? base?.unit : undefined),
    ...(sameUnit && base?.unitSiScale !== undefined ? { unitSiScale: base.unitSiScale } : {}),
    ...(sameUnit && base?.unitSiOffset !== undefined ? { unitSiOffset: base.unitSiOffset } : {}),
    dataType: mutation.dataType ?? (keepDataType ? base?.dataType : undefined),
  };
}

/** Whether an edit takes the unit of `source` away. Text over text without a unit has none to lose. */
export function dropsSourceUnit(source: Property, valueType: PropertyValueType, dataType: string | undefined, value: unknown): boolean {
  if (keepsPropertyUnit(source.type, source.dataType, valueType, dataType, source.value, value)) return false;
  return source.unit !== undefined || !keepsPropertyKind(source.type, source.dataType, valueType, dataType, source.value);
}

/** Reads members of one entity. A mass that an older session saved with the length unit of the file shows without it. */
export function overlayPropertyReader(ctx: PropertyOverlayContext, entityId: number) {
  let originals: PropertySet[] | undefined;
  const fileSets = () => originals ??= ctx.originalPropertySets(entityId);
  return (setName: string) => (name: string, mutation: PropertyMutation, base?: Property): Property => {
    const property = overlayProperty(name, mutation, base);
    if (mutation.renamedFrom
      && readsLegacyMassWithoutUnit(ctx.mutationHistory, entityId, setName, name, mutation, fileSets)) {
      // `overlayProperty` returned a copy, so the saved row and both undo sides stay intact.
      delete property.unit;
      delete property.unitSiScale;
      delete property.unitSiOffset;
    }
    return property;
  };
}

/** The origin, unit and measure type after an edit of a member that was renamed before. An unnamed unit is
 * judged against the member in the file, so an earlier edit to a mass or to text does not decide for later ones.
 * `withoutFile` is judged where the file no longer has that member. */
export function editedRenamedProperty(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, prior: PropertyMutation, origin: Origin,
  edit: { value: PropertyValue; valueType: PropertyValueType; givenUnit: string | null | undefined; unit?: string; dataType?: string },
  basePsets: PropertySet[], withoutFile: Property,
): { renamedFrom: Origin; unit: string | undefined; dataType: string | undefined } {
  const { value, valueType, givenUnit } = edit, before = origin.property;
  let { unit, dataType } = edit;
  if (keepsPropertyDataType(before.type, valueType, dataType, before.dataType)) dataType ??= prior.dataType; // kept and named like the unit
  const sameKindAsBefore = keepsPropertyKind(before.type, before.dataType, valueType, dataType, before.value);
  const keepsBefore = keepsPropertyUnit(before.type, before.dataType, valueType, dataType, before.value, value);
  if (givenUnit === undefined && !keepsBefore) unit = undefined;

  const originSets = origin.psetName === psetName ? basePsets
    : ctx.getBasePropertiesForEntity(entityId, name => name === origin.psetName);
  const file = fileMemberOf(origin, originSets) ?? fileMemberOf(origin, ctx.originalPropertySets(entityId));
  const source = file ?? withoutFile;
  const wasDropped = origin.unitChanged === true && before.unit === undefined;
  const keepsFile = keepsPropertyUnit(source.type, source.dataType, valueType, dataType, source.value, value);
  const dropped = dropsSourceUnit(source, valueType, dataType, value) || (!file && wasDropped && givenUnit === undefined);
  const property = overlayProperty(before.name, { operation: 'SET', value, valueType, unit, dataType }, source);
  if (unit !== undefined && unit === before.unit && sameKindAsBefore) {
    // The unit was named before, and a replay may have given it its recorded scale, or recorded that it has none (#14989).
    delete property.unitSiScale;
    delete property.unitSiOffset;
    if (before.unitSiScale !== undefined) property.unitSiScale = before.unitSiScale;
    if (before.unitSiOffset !== undefined) property.unitSiOffset = before.unitSiOffset;
  } else if (unit === undefined && givenUnit === undefined && wasDropped && keepsBefore && keepsFile
    && keepsPropertyUnit(source.type, source.dataType, before.type, before.dataType, source.value, before.value)) {
    // Neither a change of kind nor a text took this unit away: a session saved by 6.1.0 shows the row without one (#14989).
    delete property.unit;
    delete property.unitSiScale;
    delete property.unitSiOffset;
  }
  return { renamedFrom: { ...origin, property, edited: true, unitChanged: unit !== undefined || dropped }, unit, dataType };
}
