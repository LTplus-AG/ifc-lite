/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, PropertySet, PropertyValueType, QuantitySet } from '@ifc-lite/data';
import type { PropertyValue } from './types.js';
import type { MutablePropertyView } from './mutable-property-view.js';

/** Function type for on-demand property extraction. */
export type PropertyExtractor = (entityId: number, view?: MutablePropertyView, occurrenceId?: number) => Array<{
  name: string;
  globalId?: string;
  properties: Array<{
    expressId?: number; name: string; type: number; value: unknown; values?: string[];
    unit?: string; unitSiScale?: number; unitSiOffset?: number; dataType?: string;
    structure?: Property['structure']; members?: Property[];
    valueDataTypes?: Array<string | undefined>; dataTypeMixed?: true;
  }>;
  predefined?: true;
}>;
/**
 * A property extractor that can read by name, registered with `{ readsByName: true }`. With `options.asked`, it may
 * leave out the sets whose name the test refuses, which saves reading them.
 */
export type NamedPropertyExtractor = (...args: [...Parameters<PropertyExtractor>, options?: { asked?: (setName: string) => boolean }]) => ReturnType<PropertyExtractor>;

/** Function type for on-demand quantity extraction. */
export type QuantityExtractor = (entityId: number, view: MutablePropertyView, occurrenceId: number) => QuantitySet[];
/** A set the view's quantity base reads differently from the file (a refreshed `Qto_*` of an edited element). */
export type QuantityBaseRevision = {
  readonly entityId: number;
  readonly setName: string;
  /** GlobalId of the set, when known: an element can have two sets of one name. */
  readonly globalId?: string;
  /** The quantities whose value is measured from the shape; the others of the set keep the file's value. Absent: not known. */
  readonly measured?: readonly string[];
};

/** An on-demand extractor's answer as `PropertySet[]` (`globalId` defaults to an empty string). */
export function normalizeExtractedSets(sets: ReturnType<PropertyExtractor>): PropertySet[] {
  return sets.map(pset => {
    const out: PropertySet = {
      name: pset.name,
      globalId: pset.globalId || '',
      properties: pset.properties.map(prop => {
        const p: Property = {
          name: prop.name,
          type: prop.type as PropertyValueType,
          value: prop.value as PropertyValue,
          dataType: prop.dataType,
          // The extractor already resolved the current child records, including edits.
          // Keep that bounded tree alongside the complex property's display string.
          ...(prop.members && { members: prop.members }),
          ...(prop.valueDataTypes && { valueDataTypes: [...prop.valueDataTypes] }),
          ...(prop.dataTypeMixed && { dataTypeMixed: true }),
        };
        if (prop.expressId !== undefined) Object.defineProperty(p, 'expressId', { value: prop.expressId });
        if (prop.values) p.values = [...prop.values];
        // Rules read a list / table member by member (#5475); a base
        // property seen through the overlay must keep saying it is one.
        if (prop.structure) p.structure = prop.structure;
        if (prop.unit) p.unit = prop.unit;
        if (prop.unitSiScale !== undefined) p.unitSiScale = prop.unitSiScale;
        if (prop.unitSiOffset !== undefined) p.unitSiOffset = prop.unitSiOffset;
        return p;
      }),
    };
    // A predefined set (door lining ...) is read-only; the view refuses edits to it.
    if ('expressId' in pset) Object.defineProperty(out, 'expressId', { value: pset.expressId });
    if ('attachedBy' in pset) Object.defineProperty(out, 'attachedBy', { value: pset.attachedBy }); // for `later-sets.ts`
    if (pset.predefined) out.predefined = true;
    return out;
  });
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
  preferOrdinaryOwner = false,
): string | null {
  const named = sets.filter(set => set.name === psetName);
  let hasPredefined = named.some(set => set.predefined);
  // Include base sets that `getForEntity` hides:
  // - a predefined base set masked by `deletedPsets` (after deleting an ordinary namesake and renaming) must still refuse edits;
  // - a non-deleted ordinary base set keeps its base properties so undo can restore a deleted member and emptied ordinary sets still claim new members.
  for (const base of baseSets ?? []) {
    if (base.name !== psetName) continue;
    if (base.predefined) {
      if (!hasPredefined) { named.push(base); hasPredefined = true; }
    } else if (!isDeletedPset?.(base.name)) {
      named.push(base);
    }
  }
  // A predefined record with no valued attribute is absent from the display read, but an edit would still
  // create an ordinary set beside it, so the guard asks for the record itself.
  if (!hasPredefined && predefinedNames?.includes(psetName)) {
    named.push({ name: psetName, globalId: '', properties: [], predefined: true });
  }
  const owner = propName === undefined
    ? named.find(set => set.predefined)
    : editableOwner(named, propName, preferOrdinaryOwner) ?? named.find(set => !set.predefined) ?? named[0];
  return owner?.predefined
    ? `Cannot ${action} "${psetName}": it is a predefined property set (its values are attributes of the IFC record), which is read-only.`
    : null;
}

/** Throw `predefinedSetRefusal` for an edit of `psetName`. The shown sets are read only when a predefined set has the name. */
export function refusePredefinedEdit(
  edit: { entityId: number; psetName: string; action: string; propName?: string; preferOrdinary?: boolean },
  baseSets: readonly PropertySet[], predefined: readonly string[] | undefined, shown: () => readonly PropertySet[],
  overlay: { newPsets: ReadonlyMap<number, ReadonlyMap<string, PropertySet>>; deletedPsets: ReadonlySet<string> },
): void {
  const { entityId, psetName } = edit;
  if (!baseSets.some(set => set.predefined && set.name === psetName)
    && !predefined?.includes(psetName)
    && !overlay.newPsets.get(entityId)?.get(psetName)?.predefined) return;
  const refusal = predefinedSetRefusal(
    shown(), psetName, edit.action, edit.propName,
    baseSets, name => overlay.deletedPsets.has(`${entityId}:${name}`), predefined, edit.preferOrdinary,
  );
  if (refusal) throw new Error(refusal);
}

/**
 * The instance of one set name that owns `propName`: an ordinary set before a
 * predefined one, as `getForEntity` claims it. When `preferOrdinary` is set
 * (undo/redo replay via `skipHistory`), any ordinary namesake still claims the
 * restore even if an overlay-only member was deleted after a predefined
 * namesake took the same name. Direct writes leave `preferOrdinary` false so
 * predefined-only members stay refused.
 */
export function editableOwner(
  named: readonly PropertySet[],
  propName: string,
  preferOrdinary = false,
): PropertySet | undefined {
  const has = (set: PropertySet) => set.properties.some(prop => prop.name === propName);
  return named.find(set => !set.predefined && has(set))
    ?? (preferOrdinary ? named.find(set => !set.predefined) : undefined)
    ?? named.find(has);
}

/** The member `editableOwner` claims for `propName`. */
export function editableMember(named: readonly PropertySet[], propName: string): Property | undefined {
  return editableOwner(named, propName)?.properties.find(prop => prop.name === propName);
}
