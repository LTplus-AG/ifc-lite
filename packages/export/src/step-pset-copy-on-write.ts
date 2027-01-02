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

import { deletePassesThroughMember, removedMemberIds, type MutablePropertyView } from '@ifc-lite/mutations';
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { retainReusedMember } from './step-shared-atom-retention.js';
import type { ExportPass } from './step-export-types.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { splitRelation, splitRelationIds, type DefinedRelation } from './step-relation-splits.js';
import {
  type PropertySetContext,
  entityLineText,
  getPropertyIdsInSet,
  getSourcePropertyIdsInSet,
  getTypeOwnedHasPropertySetIds,
} from './step-property-set-readers.js';
import { isTypeClass } from './type-owned-psets.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';
import { reusedMember } from './step-renamed-members.js';
import { sourceListType, sourceRecordKeepsKind, sourceRecordKeepsUnit } from './step-property-unit-compat.js';
import type { LiveMember } from './step-pset-live-members.js';
import { readLeadingGuid } from './merged-guid.js';

/**
 * By set name, the source set a regenerated set replaces and the relations the
 * element reached it through (none for a type object's own set); null when two
 * distinct source sets share the name, so neither is the one replaced (#12616).
 */
export type SourceSetIds = ReadonlyMap<string, SourceSet | null>;
export type SourceUnit = number | null | { listType: string; unit: number | null };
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
  /**
   * Write an `IfcQuantityNumber` even where the schema lacks it (#14882). For the same
   * merge: it converts afterwards, and leaves out and reports what its own target lacks.
   */
  keepQuantityNumbers?: boolean;
  /**
   * The schema whose rule for counts the export follows, if not its own (#14817). For the
   * same merge: whether a count keeps a fraction is up to the merged file, not to the bake.
   */
  countSchema?: IfcSchemaVersion;
}

/** What `settle` reads to tell whether anything else still names a set. */
export interface RelationIndex {
  /** Every effective IfcRelDefinesByProperties → its related objects and sets. */
  readonly relations: ReadonlyMap<number, DefinedRelation>;
  /** Element → the relations (and each of their sets) that relate it. */
  readonly relDefinesByEntity: ReadonlyMap<number, ReadonlyArray<{ relId: number; psetId: number }>>;
}

/**
 * The shared sets one collection pass has taken an edited owner off: a
 * relation's related element, or a type object's `HasPropertySets` entry.
 */
export class SharedSetDetachments {
  /** Relation → each set an element was taken off → those elements. */
  private readonly byRel = new Map<number, Map<number, Set<number>>>();
  /** Type-owned set id → the type objects whose own copy replaces it. */
  private readonly typeOwned = new Map<number, Set<number>>();

  /** `entityId` gets its own copy of the set `relId` relates it to. */
  detach(relId: number, setId: number, entityId: number): void {
    let bySet = this.byRel.get(relId);
    if (!bySet) this.byRel.set(relId, bySet = new Map());
    let detached = bySet.get(setId);
    if (!detached) bySet.set(setId, detached = new Set());
    detached.add(entityId);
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
   * relation that still relates an element this export writes is split at write time
   * (`pass.relationSplits`) and keeps those sets and members; so does a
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
      let memberIds: number[];
      try {
        memberIds = getPropertyIdsInSet(ctx, setId);
      } catch {
        // swallow-ok: deleted/hidden sets with an unwritable HasProperties edit still withhold their source member atoms (#12585)
        memberIds = getSourcePropertyIdsInSet(ctx, setId);
      }
      for (const memberId of memberIds) pass.skipPropertySetIds.add(memberId);
      if (pass.allowedEntityIds !== null) {
        const original = pass.effective.hasSourceMutation?.(setId) ? getSourcePropertyIdsInSet(ctx, setId) : memberIds;
        for (const memberId of original) pass.sourceMembersOfWithheldSets.add(memberId);
      }
    };
    const candidates = new Set(this.typeOwned.keys());
    const mint = splitRelationIds(pass, ctx);
    for (const [relId, detached] of this.byRel) {
      for (const setId of detached.keys()) candidates.add(setId);
      const relation = index.relations.get(relId);
      const split = relation ? splitRelation(relation, detached, survives, part => mint(relId, part), pass.schema === 'IFC2X3') : null;
      if (split) pass.relationSplits.set(relId, split);
      else pass.skipRelationshipIds.add(relId);
    }
    if (candidates.size === 0) return;

    // A copied occurrence can have a separate relationship to the same set
    // (#9296). Withhold the definition only after checking every surviving
    // relationship and type owner, not just the relationship being detached.
    const stillNamed = new Set<number>();
    for (const [entityId, rels] of index.relDefinesByEntity) {
      if (!survives(entityId)) continue;
      for (const { relId, psetId } of rels) {
        if (!candidates.has(psetId) || pass.skipRelationshipIds.has(relId)) continue;
        if (!this.byRel.get(relId)?.get(psetId)?.has(entityId)) stillNamed.add(psetId);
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

/** Reuse by destination name. A different source name requires a renamed copy. */
export type SourceMember = Pick<LiveMember, 'id' | 'name'> & { readonly losesUnit?: boolean };
export type SourceMembers = ReadonlyMap<string, ReadonlyMap<string, readonly (SourceMember | null)[]>>;

/** True when `mut` is a rename DELETE that hides member `id` (no named ids means every member at the key). */
export function renameRemovalHidesMember(
  mut: ReturnType<MutablePropertyView['getPropertyMutation']>, id: number,
): boolean {
  if (mut?.operation !== 'DELETE' || !mut.renameRemoval || mut.deleteAll) return false;
  const ids = removedMemberIds(mut);
  return ids === undefined || ids.includes(id);
}

/** Apply a rename's removal to the extractor's row, even when another
 * member has since acquired that name. Unrelated edits keep their live keys. */
export function overlayMemberName(
  view: MutablePropertyView, entityId: number, setName: string, { id, name, sourceName }: LiveMember,
): string {
  if (!sourceName) return name;
  const orig = view.getPropertyMutation?.(entityId, setName, sourceName);
  const curr = view.getPropertyMutation?.(entityId, setName, name);
  const currForeign = curr?.operation === 'DELETE' && !!curr.renameRemoval && !curr.deleteAll && !removedMemberIds(curr)?.includes(id);
  if (renameRemovalHidesMember(orig, id) || currForeign) return sourceName;
  return name;
}

/**
 * Source members by property name, for every live member whose property
 * the session left unedited, in set order, preserving row alignment (`null`
 * at non-reusable positions) so created/source name collisions keep exact rows.
 */
export function unmodifiedSourceMembers(
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  members: readonly LiveMember[],
): Map<string, Array<SourceMember | null>> {
  const found = new Map<string, Array<SourceMember | null>>();
  if (typeof view.getPropertyMutation !== 'function') return found;
  for (const member of members) {
    if (member.removed) continue;
    const { id, reusable } = member;
    const name = overlayMemberName(view, entityId, setName, member);
    const mut = view.getPropertyMutation(entityId, setName, name);
    if (mut !== undefined && !deletePassesThroughMember(mut, id)) continue;
    const entry = reusable === false ? null : reusedMember(view, member, name);
    const rows = found.get(name);
    if (rows) rows.push(entry);
    else found.set(name, [entry]);
  }
  for (const [name, rows] of found) if (rows.every(row => row === null)) found.delete(name);
  return found;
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
 * Keep the source list type and Unit reference by occurrence. The overlay
 * can lose both when a list replaces its display text. An explicitly named
 * unit overrides the reference. Members the session did not
 * touch are referenced whole (see {@link unmodifiedSourceMembers}) and need
 * no entry. `IfcPropertyBoundedValue` keeps its `Unit` one slot later. A
 * repeated name lists every live occurrence in set order, `null` where that
 * occurrence carries no unit to keep, as the rows list them.
 */
export function editedSourceMemberUnits(
  view: MutablePropertyView,
  entityId: number,
  setName: string,
  members: readonly LiveMember[],
): Map<string, SourceUnit[]> {
  const units = new Map<string, SourceUnit[]>();
  if (typeof view.getPropertyMutation !== 'function') return units;
  for (const { id, name, record, reusable, removed } of members) {
    if (removed) continue;
    const mutation = view.getPropertyMutation(entityId, setName, name);
    if (mutation?.operation !== 'SET' || (mutation.deleteAll && !mutation.renamedFrom)) continue;
    const namedUnit = mutation.renamedFrom ? mutation.renamedFrom.unitChanged : mutation.unit !== undefined;
    if (namedUnit && !Array.isArray(mutation.value)) continue;
    const member = sourceListType(record, mutation.value);
    const listType = mutation.dataType ? undefined : member;
    const type = record.type.toUpperCase();
    const slot = type === 'IFCPROPERTYBOUNDEDVALUE' ? 4
      : type === 'IFCPROPERTYSINGLEVALUE' || type === 'IFCPROPERTYLISTVALUE' ? 3 : -1;
    // A rename pinned to another source id keeps this occurrence's slot as null, so later occurrences stay aligned.
    const donates = (mutation.renamedFrom?.sourceId === undefined || mutation.renamedFrom.sourceId === id)
      // A rename alone changes no value, so also a text keeps the unit it has in the file.
      && (mutation.renamedFrom && !mutation.renamedFrom.edited
        ? sourceRecordKeepsKind(record, mutation.valueType, mutation.dataType)
        : sourceRecordKeepsUnit(record, mutation.valueType, mutation.dataType, mutation.value, member));
    const unitRef = !namedUnit && donates && reusable !== false && slot >= 0 ? record.attributes[slot] : undefined;
    const unit = typeof unitRef === 'number' ? unitRef : null;
    const uncertain = Array.isArray(mutation.value) && donates && slot === 3 && typeof record.attributes[3] === 'number' && unit === null && mutation.unit === undefined;
    const list = units.get(name) ?? []; list.push(uncertain ? { listType: '', unit: null } : listType ? { listType, unit } : unit);
    units.set(name, list);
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
  for (const { entityId, psets, sourceMembers } of pass.newPropertySets) {
    if (!sourceMembers) continue;
    for (const pset of psets) {
      const members = sourceMembers.get(pset.name);
      if (!members) continue;
      const occurrences = new Map<string, number>();
      for (const prop of pset.properties) {
        const rows = members.get(prop.name);
        if (!rows) continue;
        const index = occurrences.get(prop.name) ?? 0;
        occurrences.set(prop.name, index + 1);
        // A renamed copy references its own new id; retainSharedAtoms protects surviving shared sets.
        const row = rows[index];
        if (row?.name === prop.name && !row.losesUnit) retainReusedMember(pass, entityId, row.id);
      }
    }
  }
}
