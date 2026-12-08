/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copy-on-write for property and quantity sets an edit reaches through a
 * SHARED `IfcRelDefinesByProperties` (#5794).
 *
 * Authoring tools routinely relate one `IfcPropertySet` to many elements
 * through one relation. The viewer edits ONE element's properties, so the
 * export must change that element only: it gets its own regenerated set and
 * its own relation (the generators already write both), it leaves the shared
 * relation's `RelatedObjects`, and every other element keeps the original
 * set, byte for byte. The relation and the set are withheld only when no
 * surviving element is left on them.
 *
 * A type object's own set (`HasPropertySets`) follows the same rule: another
 * type object naming the same set keeps it.
 *
 * The regenerated copy references the source member atom of every property
 * the session did not edit instead of re-serializing it as a single value, so
 * list, enumerated, bounded, table, reference and complex members keep their
 * IFC class. IFC allows the sharing: `IfcProperty.PartOfPset` is
 * `SET [0:?]` in IFC4/IFC4X3, and IFC2X3 declares no such inverse.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ExportPass } from './step-export-types.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { escapeStepString } from './step-serialization.js';
import {
  type PropertySetContext,
  getPropertyIdsInSet,
  getTypeOwnedHasPropertySetIds,
} from './step-property-set-readers.js';
import { AMBIGUOUS_ENUM_MEMBER } from './step-property-set-generators.js';
import { isTypeClass } from './type-owned-psets.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';

/** What `settle` reads to tell whether anything else still names a set. */
export interface RelationIndex {
  /** Every effective IfcRelDefinesByProperties → its RelatedObjects. */
  readonly relatedByRel: ReadonlyMap<number, readonly number[]>;
  /** Element → the relations (and their set) that relate it. */
  readonly relDefinesByEntity: ReadonlyMap<number, ReadonlyArray<{ relId: number; psetId: number }>>;
}

/**
 * The shared sets one collection pass has taken an edited owner off: a
 * relation's related element, or a type object's `HasPropertySets` entry.
 */
export class SharedSetDetachments {
  private readonly byRel = new Map<number, { setId: number; detached: Set<number> }>();
  /** Type-owned set id → the type objects whose own copy replaces it. */
  private readonly typeOwned = new Map<number, Set<number>>();

  /** `entityId` gets its own copy of the set `relId` relates it to. */
  detach(relId: number, setId: number, entityId: number): void {
    let entry = this.byRel.get(relId);
    if (!entry) {
      entry = { setId, detached: new Set() };
      this.byRel.set(relId, entry);
    }
    entry.detached.add(entityId);
  }

  /** Type object `typeId` drops `setId` from its `HasPropertySets`. */
  withholdTypeOwned(setId: number, typeId: number): void {
    let owners = this.typeOwned.get(setId);
    if (!owners) {
      owners = new Set();
      this.typeOwned.set(setId, owners);
    }
    owners.add(typeId);
  }

  /**
   * Decide, once every edit is collected, what each touched set becomes. A
   * relation that still relates an element this export writes is narrowed at write time
   * (`pass.detachedRelatedObjects`) and keeps its set and members; so does a
   * type-owned set another type object or a surviving relation still names.
   * Anything left with nobody is withheld with its member atoms, as before
   * #5794; `retainSharedAtoms` still rescues an atom another set names.
   */
  settle(pass: ExportPass, ctx: PropertySetContext, index: RelationIndex): void {
    // The export filter's own predicate: an owner that is deleted, hidden or
    // unwritable keeps nothing, or a kept set's relation would be narrowed to
    // nobody at write time and the set shipped as an orphan.
    const survives = (id: number): boolean => !isOmittedFromPassOutput(pass, id);
    const withhold = (setId: number): void => {
      pass.skipPropertySetIds.add(setId);
      for (const memberId of getPropertyIdsInSet(ctx, setId)) pass.skipPropertySetIds.add(memberId);
    };
    const candidates = new Set(this.typeOwned.keys());
    const keptByRelation = new Set<number>();
    const touchedSetByRel = new Map<number, number>();
    for (const [relId, { setId, detached }] of this.byRel) {
      touchedSetByRel.set(relId, setId);
      candidates.add(setId);
      const related = index.relatedByRel.get(relId) ?? [];
      if (related.some((id) => !detached.has(id) && survives(id))) {
        pass.detachedRelatedObjects.set(relId, detached);
        keptByRelation.add(setId);
        continue;
      }
      pass.skipRelationshipIds.add(relId);
    }
    if (candidates.size === 0) return;

    // A copied occurrence can have a separate relationship to the same set
    // (#9296). Withhold the definition only after checking every surviving
    // relationship and type owner, not just the relationship being detached.
    const stillNamed = new Set(keptByRelation);
    for (const [entityId, rels] of index.relDefinesByEntity) {
      if (!survives(entityId)) continue;
      for (const { relId, psetId } of rels) {
        if (touchedSetByRel.has(relId) || !candidates.has(psetId)) continue;
        if (!pass.skipRelationshipIds.has(relId)) stillNamed.add(psetId);
      }
    }
    for (const [type, ids] of pass.effective.byType) {
      if (!isTypeClass(type.toUpperCase())) continue;
      for (const typeId of ids) {
        if (!survives(typeId)) continue;
        for (const setId of getTypeOwnedHasPropertySetIds(ctx, typeId, pass.effective)) {
          if (candidates.has(setId) && !this.typeOwned.get(setId)?.has(typeId)) stillNamed.add(setId);
        }
      }
    }
    for (const setId of candidates) {
      if (!stillNamed.has(setId)) withhold(setId);
    }
  }
}

/**
 * Source member ids by property name, in the same order as the base property
 * rows, a renamed member under its `renamed` name. Keep every untouched
 * occurrence when a file repeats a name.
 */
export function unmodifiedSourceMembers(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  setId: number,
  renamed?: ReadonlyMap<number, string>,
): Map<string, number[]> {
  const members = new Map<string, number[]>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function') return members;
  for (const memberId of getPropertyIdsInSet(ctx, setId)) {
    if (typeof view.isDeleted === 'function' && view.isDeleted(memberId)) continue;
    // @raw-entity-enumeration-ok point lookup for a source member's decoded Name
    const ref = ctx.dataStore.entityIndex.byId.get(memberId);
    if (!ref || !ctx.isReadableSourceRef(ref)) continue;
    const name = renamed?.get(memberId) ?? extractor.extractEntity(ref)?.attributes[0];
    if (typeof name !== 'string' || view.getPropertyMutation(entityId, setName, name) !== undefined) continue;
    const ids = members.get(name);
    if (ids) ids.push(memberId);
    else members.set(name, [memberId]);
  }
  return members;
}

/** An edited `IfcPropertyEnumeratedValue`'s enumeration: its reference, member tokens, optional unedited Unit ref, and any edit-declared dataType. */
export interface SourceEnumeration {
  readonly ref: number;
  readonly tokens: ReadonlyMap<string, string>;
  /** Source `IfcPropertyEnumeration.Unit` reference (slot 2), when present and unedited. */
  readonly unitRef?: number;
  /** Explicit `IfcValue` wrapper declared by the edit (`mutation.dataType`, uppercase), or `null` when the edit declared none. */
  readonly declaredDataType?: string | null;
}

/** `IfcProperty.Name`: a positional edit of this slot renames the member. */
export const PROPERTY_NAME_SLOT = 0;
/** `IfcPropertyEnumeration.EnumerationValues`: a positional edit of this slot changes what the enumeration allows. */
const ENUMERATION_VALUES_SLOT = 1;
/** `IfcPropertyEnumeration.Unit`: a positional edit of this slot changes the enumeration's unit. */
const ENUMERATION_UNIT_SLOT = 2;
/** `IfcPropertyEnumeratedValue.EnumerationReference` in every bundled schema. */
const ENUMERATION_REFERENCE_SLOT = 3;

/** The session's edit of attribute `name` (slot `slot`) of `id`, positional before named as the writer applies them; `undefined` when none. */
export function attributeEdit(view: MutablePropertyView, id: number, slot: number, name: string): unknown {
  // Probed: callers pass partial, duck-typed views.
  const positional = view.getPositionalMutationsForEntity?.(id);
  return positional?.has(slot) ? positional.get(slot) : view.getAttributeMutationsForEntity?.(id).find((edit) => edit.name === name)?.value;
}

/** The session edited attribute `name` (slot `slot`) of `id`, positionally or by name. */
const attributeEdited = (view: MutablePropertyView, id: number, slot: number, name: string): boolean =>
  attributeEdit(view, id, slot, name) !== undefined;

/** The string-valued `IfcValue` wrappers an enumeration uses: the label, text and descriptive-measure types and the IFC4 date, time and duration types, all `STRING` in the schema. */
const STRING_ENUM_MEMBER = new Set(['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER', 'IFCDESCRIPTIVEMEASURE', 'IFCDATE', 'IFCDATETIME', 'IFCTIME', 'IFCDURATION']);

/**
 * The enumeration of each source member that is an `IfcPropertyEnumeratedValue`
 * the session EDITED, by property name. An edit changes the chosen value, not
 * the class: the regenerated member is written back as an enumerated value
 * naming the same `IfcPropertyEnumeration` when the new value is one of that
 * enumeration's values (`IfcPropertyEnumeratedValue` WR1). Only enumerations
 * of string members are carried; any other member kind, a missing
 * enumeration, a name several source members share (one name-based edit
 * reaches all of them) or a renamed member the base still lists under its
 * source name (a property edited under that name is not it) leaves the
 * property to the single-value path. `renamed` keys a member by the Name the
 * session gave it, as `renameBaseMembers` listed it (#12585).
 */
export function editedSourceEnumerations(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  setId: number,
  renamed?: ReadonlyMap<number, string>,
): Map<string, SourceEnumeration> {
  const found = new Map<string, SourceEnumeration>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function'
    || typeof view.getPositionalMutationsForEntity !== 'function'
    || typeof view.getAttributeMutationsForEntity !== 'function'
    || typeof view.isDeleted !== 'function'
    || typeof view.getTypeMutations !== 'function') return found;
  const seen = new Set<string>();
  // getTypeMutations() copies the whole retype map, so take one snapshot per call and only once a member needs it.
  let retypes: ReturnType<MutablePropertyView['getTypeMutations']> | undefined;
  for (const memberId of getPropertyIdsInSet(ctx, setId)) {
    // @raw-entity-enumeration-ok point lookup for a source member's Name and EnumerationReference
    const ref = ctx.dataStore.entityIndex.byId.get(memberId);
    if (!ref || !ctx.isReadableSourceRef(ref)) continue;
    const entity = extractor.extractEntity(ref);
    const name = renamed?.get(memberId) ?? entity?.attributes[0];
    if (!entity || typeof name !== 'string') continue;
    // One name-based edit reaches every member of that name, so no one of them can say whose enumeration it keeps.
    if (seen.has(name)) { found.delete(name); continue; }
    seen.add(name);
    if (entity.type.toUpperCase() !== 'IFCPROPERTYENUMERATEDVALUE') continue;
    const mutation = view.getPropertyMutation(entityId, setName, name);
    if (mutation === undefined) continue;
    const enumRef = entity.attributes[3];
    if (typeof enumRef !== 'number') continue;
    // A member renamed where the base kept its source name is not the property edited under that name; one whose own EnumerationReference it edited names another enumeration than the source's.
    if ((!renamed?.has(memberId) && attributeEdited(view, memberId, PROPERTY_NAME_SLOT, 'Name'))
      || attributeEdited(view, memberId, ENUMERATION_REFERENCE_SLOT, 'EnumerationReference')) continue;
    // A member the session retyped or deleted is no longer an enumerated value, whatever its source type says: an explicit retype stays a single value.
    if (view.isDeleted(memberId) || (retypes ??= view.getTypeMutations()).has(memberId)) continue;
    // An enumeration whose values the same session edited, retyped or deleted is not the one in the source: its allowed values are not these.
    if (view.isDeleted(enumRef) || (retypes ??= view.getTypeMutations()).has(enumRef)
      || attributeEdited(view, enumRef, ENUMERATION_VALUES_SLOT, 'EnumerationValues')) continue;
    // @raw-entity-enumeration-ok point lookup of the source enumeration; a deleted, retyped or edited one was skipped on the lines above
    const enumEntry = ctx.dataStore.entityIndex.byId.get(enumRef);
    if (!enumEntry || !ctx.isReadableSourceRef(enumEntry)) continue;
    const enumAttrs = extractor.extractEntity(enumEntry)?.attributes;
    const members = enumAttrs?.[1];
    if (!Array.isArray(members)) continue;
    const unitRef = !attributeEdited(view, enumRef, ENUMERATION_UNIT_SLOT, 'Unit') && typeof enumAttrs?.[2] === 'number' ? enumAttrs[2] : undefined;
    const declaredDataType = mutation.dataType?.trim().toUpperCase() || null;
    const tokens = new Map<string, string>();
    let writable = true;
    for (const m of members) {
      if (!Array.isArray(m) || m.length !== 2 || typeof m[1] !== 'string'
        || !STRING_ENUM_MEMBER.has(String(m[0]).toUpperCase())) { writable = false; break; }
      const token = `${String(m[0]).toUpperCase()}('${escapeStepString(m[1])}')`;
      // One string under two wrappers (`IFCLABEL('ON')` and `IFCTEXT('ON')`) cannot say which member an edited value is:
      // only that string is marked, so a value naming another member still keeps the enumeration.
      const seenToken = tokens.get(m[1]);
      tokens.set(m[1], seenToken !== undefined && seenToken !== token ? AMBIGUOUS_ENUM_MEMBER : token);
    }
    if (writable && tokens.size > 0) found.set(name, { ref: enumRef, tokens, ...(unitRef !== undefined ? { unitRef } : {}), declaredDataType });
  }
  return found;
}

/**
 * The `Unit` reference of each source member the session EDITED without
 * naming a unit of its own, by property name. An edit changes the value, not
 * the unit it is measured in, and the regenerated member can only name a
 * length unit from the symbol the overlay carries, so a mass, angle or
 * derived unit would otherwise come back as `$`. Members the session did not
 * touch are referenced whole (see {@link unmodifiedSourceMembers}) and need
 * no entry. `IfcPropertyBoundedValue` keeps its `Unit` one slot later. A
 * repeated name lists every live occurrence in set order, `null` where that
 * occurrence carries no unit to keep, as the base lists the rows.
 */
export function editedSourceMemberUnits(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  setId: number,
  renamed?: ReadonlyMap<number, string>,
): Map<string, Array<number | null>> {
  const units = new Map<string, Array<number | null>>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function') return units;
  for (const memberId of getPropertyIdsInSet(ctx, setId)) {
    if (typeof view.isDeleted === 'function' && view.isDeleted(memberId)) continue;
    // @raw-entity-enumeration-ok point lookup for a source member's Name and Unit
    const ref = ctx.dataStore.entityIndex.byId.get(memberId);
    if (!ref || !ctx.isReadableSourceRef(ref)) continue;
    const entity = extractor.extractEntity(ref);
    const name = renamed?.get(memberId) ?? entity?.attributes[0];
    if (!entity || typeof name !== 'string') continue;
    const mutation = view.getPropertyMutation(entityId, setName, name);
    if (mutation === undefined || mutation.unit !== undefined) continue;
    const type = entity.type.toUpperCase();
    const slot = type === 'IFCPROPERTYBOUNDEDVALUE' ? 4
      : type === 'IFCPROPERTYSINGLEVALUE' || type === 'IFCPROPERTYLISTVALUE' ? 3 : -1;
    const unitRef = slot >= 0 ? entity.attributes[slot] : undefined;
    // A member renamed where the base kept its source name is not the property edited under that name.
    const unit = typeof unitRef === 'number' && (renamed?.has(memberId) || !attributeEdited(view, memberId, PROPERTY_NAME_SLOT, 'Name')) ? unitRef : null;
    const list = units.get(name);
    if (list) list.push(unit);
    else units.set(name, [unit]);
  }
  for (const [name, list] of units) if (list.every((unit) => unit === null)) units.delete(name);
  return units;
}

/**
 * Keep every member atom a regenerated copy references. Runs after all skip
 * decisions: an atom deduplicated across sets can be withheld by a different
 * edit, and the copy would then name a line nobody wrote.
 */
export function retainReusedSourceMembers(pass: ExportPass): void {
  for (const { sourceMembers } of pass.newPropertySets) {
    for (const members of sourceMembers?.values() ?? []) {
      for (const ids of members.values()) {
        for (const memberId of ids) pass.skipPropertySetIds.delete(memberId);
      }
    }
  }
}

/**
 * Take the elements that got their own copy out of a shared relation's
 * `RelatedObjects`. `null` when nothing would remain, which `settle` rules out
 * for the effective relation; the caller withholds the line in that case.
 */
export function detachRelatedObjects(pass: ExportPass, relId: number, line: string): string | null {
  const detached = pass.detachedRelatedObjects.get(relId);
  if (!detached) return line;
  return filterHiddenRefsFromRelationshipLine(line, (id) => detached.has(id));
}
