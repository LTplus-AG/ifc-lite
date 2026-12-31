/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The live members of each source property set an export regenerates
 * (#12585): every member the set lists once the session's edits apply
 * (`getPropertyIdsInSet`), less the ones it deleted, each read from the record
 * the export writes for it (`nativeSetLine`, a created member's included), so
 * its name, class, value, data type and unit are the edited ones. A member
 * with no Name is not a property and is left out.
 * Base rows carry no member ids, and a host's base may read the source rather
 * than the edits, so the rows of a set whose membership or members the session
 * edited are rebuilt from these records by id. The reused atoms, enumerations
 * and units are collected from the same list, so every row lines up with the
 * member it came from. Twin of `rust/export/src/step_log/live_members.rs`.
 */

import { deletePassesThroughMember, memberHiddenByRemoval, renameHiddenIds, type MutablePropertyView, type RenameHiddenIds } from '@ifc-lite/mutations';
import type { Property, PropertySet } from '@ifc-lite/data';
import { ComplexPropertyBudget, type EntityExtractor, type IfcEntity, extractPsetMemberRows } from '@ifc-lite/parser';
import { type PropertySetContext, getPropertyIdsInSet } from './step-property-set-readers.js';
import { decodeNativeSetLine, nativeSetLine } from './step-native-set-record.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { attributeEdit } from './step-native-set-record.js';
import { overlayMemberName, renameRemovalHidesMember, type SourceMembers } from './step-pset-copy-on-write.js';
import { asMetadataReadView, copySetIdentity } from './step-overlay-property-base.js';

/** `IfcProperty.Name`: the slot a rename edits. */
const PROPERTY_NAME_SLOT = 0;

/** `IfcPropertySet.HasProperties`: an edit of this slot changes the set's membership. */
const HAS_PROPERTIES_SLOT = 4;

/** A live member of a set: its express id, its Name and its record as the export writes it. */
export interface LiveMember {
  readonly id: number;
  readonly name: string;
  /** File name when the extractor still addresses this member by its old Name. */
  readonly sourceName?: string;
  readonly record: IfcEntity;
  readonly reusable?: boolean;
  readonly removed?: boolean;
}

/** A set or member whose overlay edit the writer cannot serialize (`nativeSetLine`), retained so regeneration validates it unless deleted or reused untouched in a delta-only export. */
export interface UnwritableMember {
  readonly id: number;
  readonly name: string;
  readonly sourceName?: string;
  readonly setLevel?: boolean;
  readonly error: unknown;
}

function originalMemberName(
  ctx: PropertySetContext, extractor: EntityExtractor, view: MutablePropertyView,
  id: number, name: string, changed: boolean, renamed: boolean,
): string | undefined {
  if (!renamed || !changed || attributeEdit(view, id, PROPERTY_NAME_SLOT, 'Name') === undefined) return undefined;
  const original = memberRecord(ctx, extractor, view, id, false);
  return original.name && original.name !== name ? original.name : undefined;
}

interface MemberRead { readonly record: IfcEntity | null; readonly name: string; readonly error?: unknown }

/** A created member, or one the session retyped or edited by name or position. */
export function isEditedMember(view: MutablePropertyView, id: number): boolean {
  return !!view.getNewEntity?.(id) || !!view.getEntityTypeMutation?.(id)
    || (view.getAttributeMutationsForEntity?.(id).length ?? 0) > 0 || (view.getPositionalMutationsForEntity?.(id)?.size ?? 0) > 0;
}

/** Set name → its live members in set order. A set name left out reuses nothing from its source. */
export type LiveMembers = ReadonlyMap<string, readonly LiveMember[]>;

/**
 * Member `id` as the export writes it (`nativeSetLine`); `null` when it has no
 * readable record. A source member with an edit the writer cannot spell reads
 * as its source record under the Name the session gives it while carrying its
 * serialization error, so regeneration validates and refuses it whenever the
 * member is not deleted (or reused untouched in a delta-only export).
 */
export function memberRecord(ctx: PropertySetContext, extractor: EntityExtractor, view: MutablePropertyView, id: number, edited: boolean): MemberRead {
  // @raw-entity-enumeration-ok point lookup: an unedited source member is its own source record
  const ref = ctx.dataStore.entityIndex.byId.get(id);
  const source = () => (ref && ctx.isReadableSourceRef(ref) ? extractor.extractEntity(ref) : null);
  if (!edited) {
    const record = source();
    return { record, name: typeof record?.attributes[0] === 'string' ? record.attributes[0] : '' };
  }
  let line: string;
  try {
    const named = new Map((view.getAttributeMutationsForEntity?.(id) ?? []).map((m) => [m.name, m.value]));
    line = nativeSetLine(ctx, id, ctx.dataStore.schemaVersion as IfcSchemaVersion, named);
  } catch (error) {
    // swallow-ok: error is preserved on unwritable and rethrown by refuseUnwritableMembers whenever the member is not deleted or untouched in a delta export
    const record = source();
    const editName = attributeEdit(view, id, PROPERTY_NAME_SLOT, 'Name');
    const createdName = view.getNewEntity?.(id)?.attributes[0];
    const literalOf = (value: unknown): string | undefined => typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string' ? value.literal : undefined;
    const fallbackName = editName !== undefined
      ? (literalOf(editName) ?? '')
      : typeof record?.attributes[0] === 'string'
        ? record.attributes[0]
        : literalOf(createdName) ?? '';
    const patched = record && editName !== undefined
      ? { ...record, attributes: [fallbackName, ...record.attributes.slice(1)] }
      : record;
    return { record: patched, name: fallbackName, error };
  }
  try {
    const record = decodeNativeSetLine(line, id);
    return { record, name: typeof record.attributes[0] === 'string' ? record.attributes[0] : '' };
  } catch {
    // swallow-ok: a written line that does not scan is no readable member, as the Rust writer's extractor reads it
    return { record: null, name: '' };
  }
}

/**
 * Refuse any unwritable edit on a member of a regenerated property set that
 * will actually need serialization (i.e. host is emitted, set is regenerated,
 * property is not deleted, and member is not reused untouched in deltaOnly).
 */
export function refuseUnwritableMembers(
  view: MutablePropertyView,
  entityId: number,
  regeneratedPsets: ReadonlyArray<PropertySet & { readonly renamedFrom?: string }>,
  unwritable: ReadonlyMap<string, readonly UnwritableMember[]>,
  sourceMembers: SourceMembers,
  hostWillBeEmitted: boolean,
  deltaOnly: boolean,
  destination: (name: string) => string | undefined,
  moved?: ReadonlyMap<number, string>,
): void {
  if (!hostWillBeEmitted || unwritable.size === 0) return;
  const regeneratedPsetNames = new Set(regeneratedPsets.map((pset) => pset.name));
  const renamedFromBySet = new Map<string, string>();
  for (const pset of regeneratedPsets) {
    if (pset.renamedFrom !== undefined) renamedFromBySet.set(pset.name, pset.renamedFrom);
  }
  const reused = new Map<string, Set<number>>();
  const reusedIds = (setName: string): Set<number> => {
    let ids = reused.get(setName);
    if (!ids) {
      ids = new Set([...(sourceMembers.get(setName) ?? [])].flatMap(([propName, rows]) =>
        rows.flatMap(member => (member?.name === propName ? [member.id] : []))));
      reused.set(setName, ids);
    }
    return ids;
  };
  const getPropMutation = (set: string, prop: string) => view.getPropertyMutation?.(entityId, set, prop);
  const getSetMutations = (set: string) => view.getPropertyMutationsForSet?.(entityId, set) ?? [];
  const isDeletedSet = (set: string) => view.isPropertySetDeleted?.(entityId, set) === true;
  const hiddenBySet = new Map<string, RenameHiddenIds | undefined>();
  let originsBySource: Map<string, { ids: Map<number, string>; idlessNames: Map<string, string> }> | undefined;
  const destinationOriginSet = (sourceSetName: string, id: number, name: string, memberSourceName?: string): string | undefined => {
    if (!originsBySource) {
      originsBySource = new Map();
      for (const pset of regeneratedPsets) {
        for (const prop of pset.properties) {
          const mut = getPropMutation(pset.name, prop.name);
          const origin = mut?.operation === 'SET' ? mut.renamedFrom : undefined;
          if (!origin) continue;
          let bucket = originsBySource.get(origin.psetName);
          if (!bucket) originsBySource.set(origin.psetName, bucket = { ids: new Map(), idlessNames: new Map() });
          if (origin.sourceId !== undefined) bucket.ids.set(origin.sourceId, pset.name);
          else bucket.idlessNames.set(origin.property.name, pset.name);
        }
      }
    }
    const bucket = originsBySource.get(sourceSetName);
    if (!bucket) return undefined;
    return bucket.ids.get(id)
      ?? (name !== '' ? bucket.idlessNames.get(name) : undefined)
      ?? (memberSourceName !== undefined ? bucket.idlessNames.get(memberSourceName) : undefined);
  };
  for (const [sourceName, entries] of unwritable) {
    const destName = destination(sourceName);
    const deletedSelf = destName === sourceName
      && renamedFromBySet.get(sourceName) !== sourceName
      && isDeletedSet(sourceName);
    for (const { id, name, sourceName: memberSourceName, setLevel, error } of entries) {
      const movedTo = setLevel ? undefined : (moved?.get(id) ?? destinationOriginSet(sourceName, id, name, memberSourceName));
      const setName = movedTo ?? (setLevel || !deletedSelf ? destName : undefined);
      if (!setName || !regeneratedPsetNames.has(setName)) continue;
      // A moved member's source tombstone does not delete its live destination or another member sharing that path.
      if (!setLevel && !movedTo && name !== '') {
        const removal = getPropMutation(setName, name);
        if (renamedFromBySet.get(setName) === sourceName
          && !(removal?.operation === 'SET' && !removal.renamedFrom && !removal.deleteAll)) continue;
        if (removal?.operation === 'DELETE' && !deletePassesThroughMember(removal, id)) continue;
        if (!hiddenBySet.has(setName)) hiddenBySet.set(setName, renameHiddenIds(getSetMutations(setName), setName));
        if (memberHiddenByRemoval(removal, id, setName, hiddenBySet.get(setName), memberSourceName)) continue;
      }
      if (deltaOnly && !setLevel && reusedIds(setName).has(id)) continue;
      throw error;
    }
  }
}

/**
 * The live members of each set name one source set carries among `offers`,
 * and the base of `entityId`'s sets (`sourceBase`, else the view's own) with
 * the rows of every set whose membership, or one of whose members, the
 * session edited or deleted rebuilt from those members. A set whose name the
 * base lists twice is left out, so it reuses nothing.
 */
export function liveSetMembers(
  ctx: PropertySetContext,
  view: MutablePropertyView,
  entityId: number,
  offers: ReadonlyArray<readonly [name: string, setId: number, relId?: number]>,
  sourceBase: PropertySet[] | undefined,
  complexBudget?: ComplexPropertyBudget,
  renamed = false,
  keptNamesakes?: ReadonlySet<string>,
): { base: PropertySet[] | undefined; live: LiveMembers; unwritable: ReadonlyMap<string, readonly UnwritableMember[]>; conflictLive: LiveMembers } {
  const live = new Map<string, LiveMember[]>();
  const conflictLive = new Map<string, LiveMember[]>();
  const unwritable = new Map<string, UnwritableMember[]>();
  const extractor = ctx.entityExtractor;
  if (!extractor) return { base: sourceBase, live, unwritable, conflictLive };
  const readBase = () => view.getBasePropertiesForEntity?.(entityId);
  const deleted = (id: number) => view.isDeleted?.(id) === true;
  const edited = (id: number) => isEditedMember(view, id);
  const metadataView = asMetadataReadView(view);
  let budget = complexBudget;
  const memberRows = (setId: number, members: readonly LiveMember[]) => {
    budget ??= ComplexPropertyBudget.forInput(ctx.dataStore.source?.length ?? 0);
    return extractPsetMemberRows(ctx.dataStore, extractor, setId, members.map((m) => m.record), metadataView, budget);
  };
  const sets = new Map<string, number[]>();
  for (const [name, id] of offers) {
    const ids = sets.get(name);
    if (!ids) sets.set(name, [id]);
    else if (!ids.includes(id)) ids.push(id);
  }
  let base: PropertySet[] | undefined;
  for (const [setName, setIds] of sets) {
    // Retained siblings also disable same-set reuse so delta validates moved members (#12585, #13362).
    if (setIds.length > 1 || keptNamesakes?.has(setName)) {
      const conflictUnwritable: UnwritableMember[] = [];
      const conflictMembers: LiveMember[] = [];
      const seenConflictIds = new Set<number>();
      for (const offerId of setIds) {
        const createdSet = Boolean(view.getNewEntity?.(offerId));
        let offerMemberIds: number[];
        try {
          offerMemberIds = getPropertyIdsInSet(ctx, offerId);
        } catch (error) {
          // swallow-ok: preserved on unwritable so refuseUnwritableMembers refuses if regenerated on an emitted host (#12585)
          conflictUnwritable.push({ id: offerId, name: '', setLevel: true, error });
          continue;
        }
        for (const propId of offerMemberIds) {
          if (deleted(propId)) continue;
          const changed = edited(propId);
          if (!changed && !renamed) continue;
          const read = memberRecord(ctx, extractor, view, propId, changed);
          const sourceName = originalMemberName(ctx, extractor, view, propId, read.name, changed, renamed);
          if (read.error !== undefined) conflictUnwritable.push({ id: propId, name: read.name, sourceName, error: read.error });
          if (renamed && read.error === undefined && read.record && read.name !== '' && !seenConflictIds.has(propId)) {
            seenConflictIds.add(propId);
            const reusable = createdSet && view.getNewEntity?.(propId) ? false : undefined;
            conflictMembers.push({ id: propId, name: read.name, sourceName, record: read.record, ...(reusable === false ? { reusable } : {}) });
          }
        }
      }
      if (conflictUnwritable.length > 0) unwritable.set(setName, conflictUnwritable);
      if (conflictMembers.length > 0) conflictLive.set(setName, conflictMembers);
      continue;
    }
    const setId = setIds[0];
    const members: LiveMember[] = [];
    const setUnwritable: UnwritableMember[] = [];
    let touched = attributeEdit(view, setId, HAS_PROPERTIES_SLOT, 'HasProperties') !== undefined;
    let ids: number[];
    try {
      ids = getPropertyIdsInSet(ctx, setId);
    } catch (error) {
      // swallow-ok: preserved on unwritable so refuseUnwritableMembers refuses if regenerated on an emitted host,
      // while a deleted set or hidden host withholds #setId cleanly (#12585)
      unwritable.set(setName, [{ id: setId, name: '', setLevel: true, error }]);
      continue;
    }
    for (const id of ids) {
      if (deleted(id)) { touched = true; continue; }
      const changed = edited(id);
      touched ||= changed;
      const read = memberRecord(ctx, extractor, view, id, changed);
      const sourceName = originalMemberName(ctx, extractor, view, id, read.name, changed, renamed);
      if (read.error !== undefined) setUnwritable.push({ id, name: read.name, sourceName, error: read.error });
      if (!read.record || read.name === '') continue;
      members.push({ id, name: read.name, sourceName, record: read.record });
    }
    if (setUnwritable.length > 0) unwritable.set(setName, setUnwritable);
    const setMutations = view.getPropertyMutationsForSet?.(entityId, setName) ?? [];
    const mutationsByName = new Map(setMutations);
    const setHiddenIds = renameHiddenIds(setMutations, setName);
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      const mut = mutationsByName.get(member.name);
      if (memberHiddenByRemoval(mut, member.id, setName, setHiddenIds, member.sourceName)) {
        members[i] = { ...member, removed: true };
      }
    }
    if (touched) {
      const current = base ?? sourceBase ?? readBase();
      // Without base rows a touched set cannot be rebuilt or withheld safely (renames and entity deletions hide
      // members the caller would re-add), so refuse rather than rewrite members lossily.
      if (!current) throw new Error(`Cannot rebuild edited property set "${setName}" on #${entityId}: the view returned no base property rows`);
      const matchesLive = (set: PropertySet) => {
        if (set.predefined || set.name !== setName) return false;
        const id = 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : undefined;
        return id === undefined || id === setId || view.isPropertySetDeleted?.(entityId, set.name, id) !== true;
      };
      const at = current.findIndex(matchesLive);
      const present = at >= 0;
      if (present && current.some((set, i) => i > at && matchesLive(set))) continue;
      if (!present && !(
        members.length > 0
        && view.getForEntity?.(entityId, () => [])?.some((set) => !set.predefined && set.name === setName)
      )) continue;
      const properties = memberRows(setId, members);
      const viewSets = sourceBase
        ? (readBase() ?? []).filter((set) => !set.predefined && set.name === setName)
        : [];
      const memberIds = new Set(members.map((m) => m.id));
      // Prefer readBase for overlay-created owners only when its rows belong to this set (or omit expressIds altogether).
      const matchedView = viewSets.find((set) => set.properties.some((row) => {
        const rowId = (row as Property & { expressId?: number }).expressId;
        return rowId !== undefined && memberIds.has(rowId);
      })) ?? (viewSets.length === 1 && viewSets[0].properties.length > 0
        && viewSets[0].properties.every((row) => (row as Property & { expressId?: number }).expressId === undefined)
        ? viewSets[0]
        : undefined);
      const extracted = matchedView?.properties ?? (present ? current[at].properties : undefined);
      let extractedById: Map<number, string> | undefined;
      const extractedName = (id: number) => {
        if (!extractedById) {
          extractedById = new Map();
          for (const row of extracted ?? []) {
            const rowId = (row as Property & { expressId?: number }).expressId;
            if (rowId !== undefined) extractedById.set(rowId, row.name);
          }
        }
        return extractedById.get(id);
      };
      const viewNameOf = (member: LiveMember) => (member.sourceName && extractedName(member.id) !== member.name
        ? member.sourceName
        : member.name);
      const retainedProperties: Property[] = [];
      const retainedRemovedNames = new Set<string>();
      members.forEach((member, i) => {
        if (member.removed) {
          const viewName = viewNameOf(member);
          const viewMut = mutationsByName.get(viewName);
          if (viewMut?.operation === 'SET' && !retainedRemovedNames.has(viewName)) {
            const restoredId = viewMut.renamedFrom?.psetName === setName ? viewMut.renamedFrom.sourceId : undefined;
            const deferredToRestored = restoredId !== undefined && restoredId !== member.id
              && members.some((other) => other.removed && other.id === restoredId && viewNameOf(other) === viewName);
            if (!deferredToRestored) {
              retainedRemovedNames.add(viewName);
              properties[i].name = viewName;
              retainedProperties.push(properties[i]);
            }
          }
          return;
        }
        const { name, sourceName } = member;
        if (sourceName) {
          const original = view.getPropertyMutation?.(entityId, setName, sourceName);
          // Match extracted rows by expressId rather than position so deleted or reordered entries never alias.
          const useLive = extractedName(member.id) === name && !renameRemovalHidesMember(original, member.id);
          if (useLive) members[i] = { ...member, sourceName: undefined };
          else properties[i].name = overlayMemberName(view, entityId, setName, member);
        }
        retainedProperties.push(properties[i]);
      });
      base ??= [...current];
      if (present) {
        base[at] = copySetIdentity(base[at], { ...base[at], properties: retainedProperties });
      } else {
        // Source sets omitted from base extraction (e.g. only empty-named members before rename) still rebuild their full live base row (#12585).
        base.push({
          name: setName,
          globalId: '',
          properties: retainedProperties,
        });
      }
    }
    // The Rust writer offers only source sets, so a created set keeps row-aligned positions while marking its created members non-reusable.
    live.set(setName, view.getNewEntity?.(setId)
      ? members.map((m) => (view.getNewEntity?.(m.id) ? { ...m, reusable: false } : m))
      : members);
  }
  return { base: base ?? sourceBase, live, unwritable, conflictLive };
}
