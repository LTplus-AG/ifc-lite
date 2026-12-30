/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edits of a view without a property reader (`hasPropertyBase() === false`),
 * which sees only what the session wrote (#14977). The file may hold more, so a
 * deletion must leave a mark, and an export must refuse the edits that went
 * wrong because the session did not see the file's own sets.
 */

import type { PropertySet } from '@ifc-lite/data';
import { attached, liveJournal, recordId } from './detached-sets.js';
import { historyForEntity, historyForMemberBefore } from './indexed-mutation-history.js';
import { withLaterSets } from './later-sets.js';
import { readPropertyMutation, type PropertyOverlayContext } from './property-overlay-ops.js';
import { removedMemberIds } from './rename-member-visibility.js';
import { setPropertyMutations } from './same-name-set-claims.js';
import { overlayRowKey } from './overlay-row-key.js';
import { ownRows } from './stored-set-rows.js';
import type { Mutation } from './types.js';

type Overlay = PropertyOverlayContext & { mutationHistory: Mutation[] };
type Member = Pick<Mutation, 'entityId' | 'psetName' | 'propName'>;

/** Mark a property as deleted where the view cannot see whether the file has it (unless the whole set is already masked). */
export function markDeleted(ctx: PropertyOverlayContext, { entityId, psetName, propName }: Member, force = false): boolean {
  if (psetName === undefined || propName === undefined || (!force && ctx.hasPropertyBase())
    || ctx.deletedPsets.has(`${entityId}:${psetName}`)
    || readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName)) return false;
  ctx.setPropertyMutation(entityId, overlayRowKey(entityId, psetName, propName), { operation: 'DELETE' }, [psetName, propName]);
  return true;
}

/** Mark it again when the newest edit in effect is its deletion: the undo of a creation removes the row with the mark.
 * `undone` is the record that was undone, if the caller names one. Reads the journal first so an undo with no prior deletion never builds `context`. */
export function keepDeletion(history: Mutation[], context: () => Overlay, member: Member, undone?: Mutation): void {
  const { entityId, psetName, propName } = member;
  if (psetName === undefined || propName === undefined) return;
  const restore = (bySet = false) => {
    const overlay = context(), ctx = withLaterSets(overlay, entityId, psetName);
    if (bySet && ctx !== overlay) return; // The deletion of a set is not one of a set attached after it.
    if (!ctx.hasPropertyBase() || ctx.getBasePropertiesForEntity(entityId).some(set => !set.predefined && set.name === psetName && set.properties.some(prop => prop.name === propName))) {
      markDeleted(ctx, member, true);
    }
  };
  for (const row of historyForMemberBefore(history, entityId, psetName, propName, undone)) {
    if (row.undone) continue;
    if (row.setOverlay?.after.kind === 'property') {
      if (ownRows(row.setOverlay.after).some(([name, entry]) => name === propName && entry.operation === 'DELETE')) restore(true);
      return;
    }
    if ((row.type !== 'CREATE_PROPERTY' && row.type !== 'UPDATE_PROPERTY' && row.type !== 'DELETE_PROPERTY') || row.propName !== propName) continue;
    if (row.type === 'DELETE_PROPERTY') restore();
    return;
  }
}

// Quantity operations share psetName and propName with properties, but never edit an IfcPropertySet.
const propertyOperations = new Set<Mutation['type']>([
  'CREATE_PROPERTY', 'UPDATE_PROPERTY', 'DELETE_PROPERTY',
  'CREATE_PROPERTY_SET', 'DELETE_PROPERTY_SET', 'DETACH_PROPERTY_SET',
]);

/** The state of one element that `refuseBlindEdits` reads. */
type Rows = Pick<PropertyOverlayContext, 'propertyMutations' | 'propertyTargets' | 'propertyKeysByEntity' | 'deletedPsets' | 'deletedPsetRecords' | 'newPsets' | 'detachedSets'> & {
  blindPropertyEntities?: ReadonlySet<number>;
  mutationHistory?: Mutation[];
};

function hasBlindEdits(ctx: Rows, entityId: number): boolean {
  if (ctx.blindPropertyEntities?.has(entityId)) return true;
  for (const set of ctx.newPsets.get(entityId)?.values() ?? []) if (set.blindRename || set.blindCreated) return true;
  for (const key of ctx.propertyKeysByEntity.get(entityId) ?? []) if (ctx.propertyMutations.get(key)?.blindRename) return true;
  return false;
}

/**
 * Throw for an edit that a view without a reader accepted and an export cannot
 * write correctly. `base` is what the session could not see: the file's own sets
 * of the element. `predefined` names its predefined sets, also unreadable ones.
 * When `base` is a callback (a view that already has a reader), the check runs
 * only if `entityId` carries blind edits made before the reader connected.
 */
export function refuseBlindEdits(
  ctx: Rows, entityId: number,
  baseOrFn: readonly PropertySet[] | (() => readonly PropertySet[]),
  predefinedOrFn: Iterable<string> | (() => Iterable<string>),
): void {
  const lazy = typeof baseOrFn === 'function';
  if (lazy && !hasBlindEdits(ctx, entityId)) return;
  const base = lazy ? baseOrFn() : baseOrFn;
  const predefined = typeof predefinedOrFn === 'function' ? predefinedOrFn() : predefinedOrFn;
  const rowsOf = (set: string) => setPropertyMutations(entityId, set, ctx.propertyKeysByEntity, ctx.propertyMutations);
  const masked = (set: string) => ctx.deletedPsets.has(`${entityId}:${set}`);
  const created = ctx.newPsets.get(entityId);
  const ordinary = attached(ctx.detachedSets, entityId, 'property', [...base], () => [...base]).filter(set => !set.predefined);
  const ordinaryNames = new Set(ordinary.map(set => set.name));
  const predefinedSet = new Set([...base.filter(set => set.predefined).map(set => set.name), ...predefined]);
  const live = ctx.mutationHistory
    ? liveJournal(historyForEntity(ctx.mutationHistory, entityId), ctx.detachedSets)
      .filter(row => !row.undone && propertyOperations.has(row.type))
    : [];
  // A skipHistory write must match a live member, not a key from a
  // deleted or replaced set. A DELETE never authorizes a later SET.
  if (predefinedSet.size) {
    const recorded = new Map<string, Map<string, 'SET' | 'DELETE'>>();
    for (const row of live) {
      const name = row.psetName;
      if (name === undefined || !predefinedSet.has(name)) continue;
      if (row.type === 'CREATE_PROPERTY_SET' || row.type === 'DELETE_PROPERTY_SET') {
        const members = new Map<string, 'SET' | 'DELETE'>();
        recorded.set(name, members);
        const after = row.setOverlay?.after;
        if (after?.kind !== 'property') continue;
        // A replacement can retain older overlay rows until a reader connects.
        // Only its own properties belong to the new ordinary set.
        if (after.created) for (const property of after.created.properties) members.set(property.name, 'SET');
        for (const [member, edit] of ownRows(after)) {
          if (!after.created || edit.operation === 'DELETE') members.set(member, edit.operation);
        }
      } else if (row.propName !== undefined) {
        const members = recorded.get(name) ?? new Map<string, 'SET' | 'DELETE'>();
        members.set(row.propName, row.type === 'DELETE_PROPERTY' ? 'DELETE' : 'SET');
        recorded.set(name, members);
      }
    }
    for (const key of ctx.propertyKeysByEntity.get(entityId) ?? []) {
      const target = ctx.propertyTargets.get(key);
      if (!target || !predefinedSet.has(target[0]) || ordinaryNames.has(target[0])) continue;
      if (recorded.get(target[0])?.get(target[1]) !== ctx.propertyMutations.get(key)?.operation) refusePredefined(entityId, target[0]);
    }
  }

  const refuseRename = (subject: string, reason: string): never => {
    throw new Error(`Cannot export the rename of ${subject} on #${entityId}: edits made before its properties were loaded are mixed with later changes, ${reason}. Undo the mixed edits or repeat them after loading properties (setOnDemandExtractor).`);
  };
  refuseBlindJournalConflicts(live, entityId, base, predefinedSet, created, lazy, refuseRename);
  // Every place that a rename wrote. A view with a reader names the file's property there, a blind one cannot.
  const targets = new Set([...ctx.propertyKeysByEntity.get(entityId) ?? []].map(key => ctx.propertyTargets.get(key)?.[0]));
  const written = [...targets].flatMap(set => set === undefined ? [] : rowsOf(set).map(([, row]) => row))
    .filter(row => row.operation === 'SET' && row.renameDestination && (!lazy || row.blindRename));
  const claimed = new Set(written.map(row => row.renamedFrom && JSON.stringify([row.renamedFrom.psetName, row.renamedFrom.property.name])));
  const blind = written.some(row => !row.renamedFrom);
  for (const { renamedFrom, name, blindRename, blindCreated, blindDetached } of created?.values() ?? []) {
    if (blindCreated && !ordinaryNames.has(name) && !masked(name)) {
      const ignored = blindDetached?.length ? new Set(blindDetached) : undefined;
      if (base.some(set => !set.predefined && set.name === name && !(ignored && set.globalId && ignored.has(set.globalId)))) {
        throw new Error(`Cannot export the edit of "${name}" on #${entityId}: edits made before its properties were loaded are mixed with later changes after a source set of that name was detached. Undo the mixed edits or repeat them after loading properties (setOnDemandExtractor).`);
      }
    }
    if (renamedFrom === undefined || (lazy && !blindRename)) continue;
    // A blind set rename moved none of the file's other properties; later deletes/detaches cannot retroactively move them.
    const seen = blindRename ? undefined : new Set(rowsOf(renamedFrom).map(([member]) => member));
    const bound = blindRename ? undefined : ctx.deletedPsetRecords?.get(entityId)?.get(renamedFrom);
    const ignored = blindDetached?.length ? new Set(blindDetached) : undefined;
    const sources = blindRename ? base.filter(set => !set.predefined && !(ignored && set.globalId && ignored.has(set.globalId))) : ordinary;
    if (masked(renamedFrom) && sources.some(set => {
      if (set.name !== renamedFrom) return false;
      const id = recordId(set);
      return !(id !== undefined && bound?.has(id)) && set.properties.some(property => !seen?.has(property.name));
    })) {
      refuseRename(`"${renamedFrom}"`, 'so the set\'s other properties were not renamed');
    }
    if (ordinaryNames.has(name) && !masked(name)) refuseRename(`"${renamedFrom}"`, `and the file has a set "${name}" too`);
  }
  for (const row of written) {
    if (row.renamedFrom || !row.blindFrom) continue;
    const [srcSet, srcProp] = row.blindFrom;
    const ignored = row.blindDetached?.length ? new Set(row.blindDetached) : undefined;
    if (base.some(set => !set.predefined && set.name === srcSet && !(ignored && set.globalId && ignored.has(set.globalId))
      && set.properties.some(property => property.name === srcProp))) {
      refuseRename(`"${srcSet}.${srcProp}"`, 'so the type and unit it has in the file are unknown');
    }
  }
  for (const set of ordinary) {
    if (masked(set.name)) continue;
    for (const [name, row] of rowsOf(set.name)) {
      if (!set.properties.some(property => property.name === name)) continue;
      if (lazy && !row.blindRename) continue;
      if (blind && row.renameRemoval && !removedMemberIds(row) && !claimed.has(JSON.stringify([set.name, name]))) {
        refuseRename(`"${set.name}.${name}"`, 'so the type and unit it has in the file are unknown');
      }
      if (row.operation === 'SET' && row.renameDestination && !row.renamedFrom && !row.deleteAll && !row.renameRemoval && !removedMemberIds(row)) {
        refuseRename(`a property to "${set.name}.${name}"`, 'and the file has a property of that name too');
      }
    }
  }
}

function refusePredefined(entityId: number, set: string): never {
  throw new Error(`Cannot export the edit of "${set}" on #${entityId}: it is a predefined property set (its values are attributes of the IFC record), which is read-only.`);
}

/**
 * Walk live (non-undone) records for `entityId` chronologically to catch blind
 * mixes whose intermediate state was later masked or emptied:
 * - a set edited while attached, then detached by GlobalId, then renamed or rewritten;
 * - a blind rename targeting/sourcing an ambiguous duplicate base set, an already
 *   existing base set (including empty ones or targets later deleted), or an existing property.
 * Undoing the mixed steps removes them from the live journal and lifts the refusal.
 */
function refuseBlindJournalConflicts(
  live: readonly Mutation[], entityId: number, base: readonly PropertySet[], predefinedSet: ReadonlySet<string>,
  created: ReadonlyMap<string, PropertySet> | undefined, lazy: boolean,
  refuseRename: (subject: string, reason: string) => never,
): void {
  if (!live.length) return;
  const maskedSets = new Set<string>();
  const detachedGuids = new Set<string>();
  const deletedProps = new Set<string>();
  const editedWhileAttached = new Set<string>();
  const writtenWhileAttached = new Set<string>();
  const detachedAfterEdit = new Set<string>();
  const hiddenByRewrite = new Set<string>();
  const renamedFromNonEmpty = new Map<string, readonly PropertySet[]>();
  const seenRenames = new Set<string>();
  // Only members of an explicitly created ordinary namesake can be edited
  // without claiming a property of the predefined record. Follow live rows
  // in order so a removal or rename ends that ownership.
  const beside = new Map<string, Set<string>>();
  const attachedBase = (name: string) => maskedSets.has(name) ? []
    : base.filter(set => !set.predefined && set.name === name && !(set.globalId && detachedGuids.has(`${name}\0${set.globalId}`)));
  const refuseDetachedMix = (set: string): never => {
    throw new Error(`Cannot export the edit of "${set}" on #${entityId}: edits made before its properties were loaded are mixed with later changes after a source set of that name was detached. Undo the mixed edits or repeat them after loading properties (setOnDemandExtractor).`);
  };

  for (const row of live) {
    const isBlind = !lazy || row.blind === true;
    if (row.renamedPath) {
      const { from, to, operation } = row.renamedPath;
      if (seenRenames.has(operation)) continue;
      seenRenames.add(operation);
      for (const path of [from, to]) {
        const set = path.psetName;
        const members = beside.get(set);
        const ordinarySource = path === from && (path.propName === undefined ? members?.size : members?.has(path.propName));
        if (isBlind && predefinedSet.has(set) && !ordinarySource && !attachedBase(set).length) refusePredefined(entityId, set);
        if (detachedAfterEdit.has(set)) refuseDetachedMix(set);
        if (hiddenByRewrite.has(set)) refuseRename(`"${set}"`, 'so earlier properties on that set were not seen');
      }
      const fromBase = attachedBase(from.psetName), toBase = attachedBase(to.psetName);
      if (isBlind && fromBase.length > 1) refuseRename(`"${from.psetName}"`, `and the file has multiple "${from.psetName}" sets`);
      if (isBlind && toBase.length > 1) refuseRename(`to "${to.psetName}"`, `and the file has multiple "${to.psetName}" sets`);
      if (from.propName === undefined || to.propName === undefined) {
        if ((isBlind && toBase.length > 0) || renamedFromNonEmpty.has(to.psetName)) {
          refuseRename(`"${from.psetName}"`, `and the file has a set "${to.psetName}" too`);
        }
        const nonEmpty = isBlind ? fromBase.filter(set => set.properties.length > 0) : [];
        if (nonEmpty.length) renamedFromNonEmpty.set(to.psetName, nonEmpty);
        else if (renamedFromNonEmpty.has(from.psetName)) renamedFromNonEmpty.set(to.psetName, renamedFromNonEmpty.get(from.psetName)!);
        renamedFromNonEmpty.delete(from.psetName);
        maskedSets.add(from.psetName);
        beside.delete(from.psetName);
      } else {
        beside.get(from.psetName)?.delete(from.propName);
        const missingAtTarget = renamedFromNonEmpty.get(to.psetName) ?? [];
        const targetSets = isBlind ? [...toBase, ...missingAtTarget] : missingAtTarget;
        if (targetSets.some(set => set.properties.some(p => p.name === to.propName)) && !deletedProps.has(`${to.psetName}\0${to.propName}`)) {
          refuseRename(`a property to "${to.psetName}.${to.propName}"`, 'and the file has a property of that name too');
        }
        deletedProps.add(`${from.psetName}\0${from.propName}`);
        deletedProps.delete(`${to.psetName}\0${to.propName}`);
        if (toBase.length > 0) writtenWhileAttached.add(to.psetName);
      }
      continue;
    }
    const name = row.psetName;
    if (name === undefined) continue;
    if (predefinedSet.has(name)) {
      const members = beside.get(name);
      const explicit = row.besidePredefined && (row.type === 'CREATE_PROPERTY_SET' || row.type === 'DELETE_PROPERTY_SET');
      // A connected reader already checked a new member against the predefined record.
      if (members && !row.blind && row.type === 'CREATE_PROPERTY' && row.propName !== undefined) members.add(row.propName);
      const owned = row.propName !== undefined && members?.has(row.propName);
      if (isBlind && !explicit && !owned && !attachedBase(name).length) refusePredefined(entityId, name);
      if (row.type === 'CREATE_PROPERTY_SET' && explicit && row.setOverlay?.after.kind === 'property') {
        beside.set(name, new Set(row.setOverlay.after.created?.properties.map(property => property.name)));
      } else if (row.type === 'DELETE_PROPERTY_SET') beside.delete(name);
      else if (row.type === 'DELETE_PROPERTY' && row.propName !== undefined) members?.delete(row.propName);
    }
    if (row.type === 'DETACH_PROPERTY_SET' && row.setGlobalId !== undefined) {
      const had = attachedBase(name);
      detachedGuids.add(`${name}\0${row.setGlobalId}`);
      if (editedWhileAttached.has(name) && had.some(set => set.globalId === row.setGlobalId) && attachedBase(name).length === 0) {
        detachedAfterEdit.add(name);
      }
    } else if (row.type === 'DELETE_PROPERTY_SET') {
      maskedSets.add(name);
      renamedFromNonEmpty.delete(name);
    } else if (row.type === 'DELETE_PROPERTY' && row.propName !== undefined) {
      deletedProps.add(`${name}\0${row.propName}`);
    } else if (row.type === 'CREATE_PROPERTY' || row.type === 'UPDATE_PROPERTY' || row.type === 'CREATE_PROPERTY_SET') {
      if (detachedAfterEdit.has(name)) refuseDetachedMix(name);
      if (row.propName !== undefined) deletedProps.delete(`${name}\0${row.propName}`);
      if (attachedBase(name).length > 0) {
        if (isBlind && row.type === 'CREATE_PROPERTY_SET' && writtenWhileAttached.has(name)) hiddenByRewrite.add(name);
        if (isBlind && row.type !== 'CREATE_PROPERTY_SET') editedWhileAttached.add(name);
        writtenWhileAttached.add(name);
      }
    }
  }
  for (const name of detachedAfterEdit) if (created?.has(name)) refuseDetachedMix(name);
}
