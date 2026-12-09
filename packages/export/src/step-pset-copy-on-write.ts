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
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import type { ExportPass } from './step-export-types.js';
import { filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import {
  type PropertySetContext,
  entityLineText,
  getPropertyIdsInSet,
  getTypeOwnedHasPropertySetIds,
} from './step-property-set-readers.js';
import { isTypeClass } from './type-owned-psets.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';
import { readLeadingGuid } from './merged-guid.js';

/**
 * By set name, the source set a regenerated set replaces and the relations the
 * element reached it through (none for a type object's own set); null when two
 * distinct source sets share the name, so neither is the one replaced (#12616).
 */
export type SourceSetIds = ReadonlyMap<string, SourceSet | null>;
export type SourceSetMap = Map<string, SourceSet | null>;
interface SourceSet { setId: number; relIds: number[] }

/**
 * Notes that the element reached source set `setId`, named `name`, through
 * `relId`. Says whether it is the first set seen under the name, the same set
 * again, or a conflict: two distinct sets share the name, so it has no source set.
 */
export function noteSourceSet(sets: SourceSetMap, name: string, setId: number, relId?: number): 'first' | 'conflict' | 'again' {
  const seen = sets.get(name);
  if (seen === undefined) {
    sets.set(name, { setId, relIds: relId === undefined ? [] : [relId] });
    return 'first';
  }
  if (seen === null) return 'conflict';
  if (seen.setId !== setId) {
    sets.set(name, null);
    return 'conflict';
  }
  if (relId !== undefined) seen.relIds.push(relId);
  return 'again';
}

/** The `StepExportOptions` part {@link keptSourceGlobalIds} reads. */
export interface KeptSetGlobalIdOptions {
  /**
   * Give every regenerated set and relation a new GlobalId, as before #12616.
   * Set it when the output is merged with other models before it is saved
   * (`bakeMutatedModels` does): the merge unifies records by GlobalId without
   * comparing content (#12648), so a kept GlobalId would unify the edited set
   * onto another model's copy and lose the edit.
   */
  freshEditedSetGlobalIds?: boolean;
}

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
 * rows. Keep every untouched occurrence when a file repeats a name.
 */
export function unmodifiedSourceMembers(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  setId: number,
): Map<string, number[]> {
  const members = new Map<string, number[]>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function') return members;
  for (const memberId of getPropertyIdsInSet(ctx, setId)) {
    if (typeof view.isDeleted === 'function' && view.isDeleted(memberId)) continue;
    // @raw-entity-enumeration-ok point lookup for a source member's decoded Name
    const ref = ctx.dataStore.entityIndex.byId.get(memberId);
    if (!ref || !ctx.isReadableSourceRef(ref)) continue;
    const name = extractor.extractEntity(ref)?.attributes[0];
    if (typeof name !== 'string' || view.getPropertyMutation(entityId, setName, name) !== undefined) continue;
    const ids = members.get(name);
    if (ids) ids.push(memberId);
    else members.set(name, [memberId]);
  }
  return members;
}

/**
 * The GlobalId a regenerated set, or the relation written for it, keeps from
 * the source record it replaces (#12616), so a tool tracking the set by
 * GlobalId still finds it. Only a record this export withholds qualifies: a
 * set or relation still shared with another element is written too, and must
 * not see its GlobalId twice. A malformed one gives way to the next withheld
 * candidate. Only once, so when two elements copy one withheld
 * set, the element edited first keeps it (both writers walk edits in that
 * order). `claimed` spans the whole export. An element the session
 * created, such as a copied wall, keeps none; the caller does not ask for one (#9296).
 */
export function keptSourceGlobalIds(
  pass: ExportPass,
  ctx: PropertySetContext,
  sourceSets: SourceSetIds,
  claimed: Set<number>,
): (setName: string, part: 'set' | 'rel') => string | undefined {
  return (setName, part) => {
    const source = sourceSets.get(setName);
    const withheld = part === 'set' ? pass.skipPropertySetIds : pass.skipRelationshipIds;
    const candidates = part === 'set' ? (source ? [source.setId] : []) : source?.relIds ?? [];
    for (const id of candidates) {
      if (!withheld.has(id) || claimed.has(id)) continue;
      const guid = sourceGlobalIdOf(ctx, id);
      if (guid === null) continue; // a malformed one gives way to the next
      claimed.add(id);
      return guid;
    }
    return undefined;
  };
}

/**
 * New GlobalIds for the export's regenerated sets and relations. With a
 * seeded `guidRandom` and kept GlobalIds (#12616), a draw that equals the
 * GlobalId of a withheld source set or relation is drawn again: the file may
 * come from an export with the same seed, whose draws are those GlobalIds,
 * and a copy may keep one. Every draw is a function of the seed, so the
 * output stays reproducible.
 */
export function freshSetGlobalIds(
  pass: ExportPass,
  ctx: PropertySetContext,
  options: KeptSetGlobalIdOptions & { guidRandom?: RandomSource },
): () => string {
  const random = options.guidRandom;
  if (random === undefined || options.freshEditedSetGlobalIds) return () => generateIfcGuid(random);
  let reserved: Set<string> | undefined;
  return () => {
    reserved ??= withheldSourceGlobalIds(pass, ctx);
    for (let draw = 0; draw <= reserved.size; draw++) {
      const guid = generateIfcGuid(random);
      if (!reserved.has(guid)) return guid;
    }
    return generateIfcGuid(); // a source that only draws reserved GlobalIds
  };
}

function sourceGlobalIdOf(ctx: PropertySetContext, id: number): string | null {
  const text = entityLineText(ctx, id);
  return text === null ? null : readLeadingGuid(text);
}

function withheldSourceGlobalIds(pass: ExportPass, ctx: PropertySetContext): Set<string> {
  const guids = new Set<string>();
  for (const { replaces } of [...pass.newPropertySets, ...pass.newQuantitySets]) {
    for (const source of replaces.values()) {
      if (!source) continue;
      for (const id of [source.setId, ...source.relIds]) {
        if (!pass.skipPropertySetIds.has(id) && !pass.skipRelationshipIds.has(id)) continue;
        const guid = sourceGlobalIdOf(ctx, id);
        if (guid !== null) guids.add(guid);
      }
    }
  }
  return guids;
}

/**
 * The `Unit` reference of each source member the session EDITED without
 * naming a unit of its own, by property name. An edit changes the value, not
 * the unit it is measured in, and the regenerated member can only name a
 * length unit from the symbol the overlay carries, so a mass, angle or
 * derived unit would otherwise come back as `$`. Members the session did not
 * touch are referenced whole (see {@link unmodifiedSourceMembers}) and need
 * no entry. `IfcPropertyBoundedValue` keeps its `Unit` one slot later.
 */
export function editedSourceMemberUnits(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  setId: number,
): Map<string, number> {
  const units = new Map<string, number>();
  const extractor = ctx.entityExtractor;
  if (!extractor || typeof view.getPropertyMutation !== 'function') return units;
  const seen = new Set<string>();
  for (const memberId of getPropertyIdsInSet(ctx, setId)) {
    if (typeof view.isDeleted === 'function' && view.isDeleted(memberId)) continue;
    // @raw-entity-enumeration-ok point lookup for a source member's Name and Unit
    const ref = ctx.dataStore.entityIndex.byId.get(memberId);
    if (!ref || !ctx.isReadableSourceRef(ref)) continue;
    const entity = extractor.extractEntity(ref);
    const name = entity?.attributes[0];
    if (!entity || typeof name !== 'string' || seen.has(name)) continue;
    seen.add(name);
    const mutation = view.getPropertyMutation(entityId, setName, name);
    if (mutation === undefined || mutation.unit !== undefined) continue;
    const type = entity.type.toUpperCase();
    const slot = type === 'IFCPROPERTYBOUNDEDVALUE' ? 4
      : type === 'IFCPROPERTYSINGLEVALUE' || type === 'IFCPROPERTYLISTVALUE' ? 3 : -1;
    const unitRef = slot >= 0 ? entity.attributes[slot] : undefined;
    if (typeof unitRef === 'number') units.set(name, unitRef);
  }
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
