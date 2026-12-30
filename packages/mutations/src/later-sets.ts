/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property sets attached after a deletion of their name (#15377).
 *
 * The overlay keeps "delete the set P" as a mask on the name P, together with a
 * DELETE row for each member. That is right for the sets that were attached at
 * that moment. A set of the same name attached later is not deleted: it shows
 * with all its members, and an edit of the name is an edit of that set.
 *
 * Which sets are later follows from the journal: a live row after the last live
 * deletion that attaches the set, as the STEP writers decide it (#15365,
 * `rust/export/src/step_log/reattach.rs`). Nothing is stored for it, so an undo
 * of the attachment or of the deletion, and a session saved before this, need
 * no conversion. Reads and edits get a context in which the name is not masked
 * and only the later sets are in the file.
 */

import type { PropertySet } from '@ifc-lite/data';
import { attached, detachKey, isReadOnly, recordId, type DetachedSet } from './detached-sets.js';
import { historyForMemberBefore, historyPosition, liveHistoryAfter, liveJournalAfter } from './indexed-mutation-history.js';
import { attachedAt, mayAttach, sourceEndpointFor } from './later-set-attachments.js';
import { overlayRowKey } from './overlay-row-key.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import { removedMemberIds } from './rename-member-visibility.js';
import type { IfcAttributeValue, Mutation, MutationStoreShape, NewEntity, PropertyMutation } from './types.js';

/** What the search needs besides the property overlay. A context without a journal finds no later set. */
export interface LaterSetState {
  mutationHistory: Mutation[];
  newEntities: { peek(id: number): Pick<NewEntity, 'creationId' | 'type' | 'attributes'> | undefined };
  positionalAttrMutations: ReadonlyMap<number, ReadonlyMap<number, IfcAttributeValue>>;
  attributeSource: MutationStoreShape | undefined;
  attributeLayout: (entityId: number) => readonly string[] | undefined;
  /** A copy for a file writer has settled them already: the names still masked in it stay so. */
  finalMasks: boolean;
  /** The names with later sets, in a context made for them. */
  later: ReadonlyMap<string, LaterSets>;
}

/** The deletion of a name, and the sets of that name that were attached after it. */
export interface LaterSets { since: Mutation; first: number; records: ReadonlySet<number> }

/** Whether a live write after the last deletion of `name` may have attached a set to `entityId`, for a blind view (#15377). */
export function hasLaterAttachment(ctx: PropertyOverlayContext, entityId: number, name: string): boolean {
  const since = lastDeletion(ctx, entityId, name);
  if (!since || !ctx.mutationHistory) return false;
  const sinceAt = historyPosition(ctx.mutationHistory, since.id);
  const seen = new Set<number>();
  for (const row of liveJournalAfter(ctx.mutationHistory, since.id)) {
    if (!mayAttach(row, entityId) || seen.has(row.entityId)) continue;
    seen.add(row.entityId);
    if (attachedAt(ctx, row.entityId, entityId, undefined, sinceAt) !== undefined) return true;
  }
  return false;
}

/** The records that attach a set, as the reader found them. A host's own reader may not tell. */
export function attachedBy(set: object): readonly number[] {
  return 'attachedBy' in set && Array.isArray(set.attachedBy) ? set.attachedBy : [];
}

/** The last deletion of the whole name in effect. A set detached by GlobalId is another edit. */
function lastDeletion(ctx: PropertyOverlayContext, entityId: number, name: string): Mutation | undefined {
  if (!ctx.mutationHistory) return undefined;
  for (const row of historyForMemberBefore(ctx.mutationHistory, entityId, name, '')) {
    if (!row.undone && row.type === 'DELETE_PROPERTY_SET') return row;
  }
  return undefined;
}

function laterOf(ctx: PropertyOverlayContext, entityId: number, name: string, sets: readonly PropertySet[]): LaterSets | undefined {
  const since = lastDeletion(ctx, entityId, name);
  if (!since || !ctx.mutationHistory) return undefined;
  const sinceAt = historyPosition(ctx.mutationHistory, since.id);
  const records = new Set<number>();
  let first = Infinity;
  for (const set of sets) {
    const record = recordId(set);
    if (set.name !== name || record === undefined || isReadOnly('property', set)) continue;
    const sources = attachedBy(set);
    for (const by of sources) {
      if (!liveHistoryAfter(ctx.mutationHistory, { ...since, entityId: by }).length) continue;
      const at = attachedAt(ctx, by, entityId, record, sinceAt, sourceEndpointFor(sources, by, entityId));
      if (at === undefined) continue;
      records.add(record);
      if (at < first) first = at;
    }
  }
  return records.size ? { since, first, records } : undefined;
}

/** A row that the deletion left for a member of a set it covers, or a blind delete recorded before any later set was attached.
 * The deletion clears the marks of a rename, so a row with one is newer, as a room split leaves it on the set it attaches (#14891). */
function isCovered(
  ctx: PropertyOverlayContext, entityId: number, name: string, propName: string, row: PropertyMutation, found: LaterSets,
): boolean {
  if (row.operation !== 'DELETE' || row.renameRemoval || removedMemberIds(row)) return false;
  if (!row.laterSet) return true;
  const history = ctx.mutationHistory;
  if (!history) return false;
  const sinceAt = historyPosition(history, found.since.id);
  let beforeAttach = false;
  for (const entry of historyForMemberBefore(history, entityId, name, propName)) {
    const at = historyPosition(history, entry.id);
    if (at <= sinceAt) break;
    if (entry.undone || entry.type !== 'DELETE_PROPERTY' || entry.propName !== propName) continue;
    if (at > found.first) return false;
    beforeAttach = true;
  }
  return beforeAttach;
}

/** The overlays whose sets are being read for the search: a reader can ask the view that it reads for. */
const reading = new WeakSet<object>();

/**
 * `ctx` as an edit of `entityId` has to see it: a masked name with later sets is
 * not masked, and the sets that the deletion covers are not in the file. `ctx`
 * itself when there are none. Writes go to the overlay as well. `given`: the
 * sets that the caller has read already.
 */
export function withLaterSets<C extends PropertyOverlayContext>(ctx: C, entityId: number, name?: string, given?: readonly PropertySet[]): C {
  const masked = (set: string) => ctx.deletedPsets.has(`${entityId}:${set}`);
  if (!ctx.deletedPsets.size || !ctx.mutationHistory || ctx.finalMasks || !ctx.hasPropertyBase()
    || (name !== undefined && !masked(name)) || (given && !given.some(set => masked(set.name)))
    || reading.has(ctx.propertyMutations)) return ctx;
  const later = new Map<string, LaterSets>();
  reading.add(ctx.propertyMutations);
  try {
    const sets = given?.some(set => attachedBy(set).length) ? given
      : ctx.getBasePropertiesForEntity(entityId, name === undefined ? undefined : set => set === name);
    for (const set of new Set(sets.map(found => found.name))) {
      const found = masked(set) && (name === undefined || set === name) ? laterOf(ctx, entityId, set, sets) : undefined;
      if (found) later.set(set, found);
    }
  } finally {
    reading.delete(ctx.propertyMutations);
  }
  return later.size ? contextOf(ctx, entityId, later) : ctx;
}

/** Whether a set shows: one of another name, or a later one. */
function shows(later: ReadonlyMap<string, LaterSets>, set: PropertySet): boolean {
  const found = later.get(set.name), record = recordId(set);
  return !found || isReadOnly('property', set) || (record !== undefined && found.records.has(record));
}

function contextOf<C extends PropertyOverlayContext>(ctx: C, entityId: number, later: ReadonlyMap<string, LaterSets>): C {
  const isLater = (set: PropertySet) => shows(later, set);
  const propertyMutations = new Map<string, PropertyMutation>(), keys = new Set<string>();
  for (const key of ctx.propertyKeysByEntity.get(entityId) ?? []) {
    const row = ctx.propertyMutations.get(key), target = ctx.propertyTargets.get(key), found = target ? later.get(target[0]) : undefined;
    if (!row || (found && isCovered(ctx, entityId, target![0], target![1], row, found))) continue;
    propertyMutations.set(key, row);
    keys.add(key);
  }
  const deletedPsets = new Set(ctx.deletedPsets);
  for (const name of later.keys()) deletedPsets.delete(`${entityId}:${name}`);
  let deletedPsetRecords = ctx.deletedPsetRecords;
  const entityRecords = deletedPsetRecords?.get(entityId);
  if (entityRecords) {
    const nextByName = new Map<string, Set<number>>();
    for (const [setName, ids] of entityRecords) {
      const found = later.get(setName);
      if (!found) { nextByName.set(setName, ids); continue; }
      const kept = new Set([...ids].filter(id => !found.records.has(id)));
      if (kept.size) nextByName.set(setName, kept);
    }
    deletedPsetRecords = new Map(deletedPsetRecords);
    if (nextByName.size) deletedPsetRecords.set(entityId, nextByName);
    else deletedPsetRecords.delete(entityId);
  }
  return {
    ...ctx, propertyMutations, propertyKeysByEntity: new Map([[entityId, keys]]), deletedPsets, deletedPsetRecords,
    later, getBasePropertiesForEntity: (id: number, asked?: (setName: string) => boolean) => {
      const sets = ctx.getBasePropertiesForEntity(id, asked);
      return id === entityId ? sets.filter(isLater) : sets;
    },
    setPropertyMutation: (id: number, key: string, row: PropertyMutation, target: readonly [string, string]) => {
      const marked = later.has(target[0]) && row.operation === 'DELETE' ? { ...row, laterSet: true as const } : row;
      ctx.setPropertyMutation(id, key, marked, target);
      propertyMutations.set(key, marked);
      keys.add(key);
    },
    deletePropertyMutation: (id: number, key: string) => {
      propertyMutations.delete(key);
      keys.delete(key);
      const target = ctx.propertyTargets.get(key);
      // What the deletion left for its own sets comes back, for an undo of the attachment.
      if (target && later.has(target[0]) && !ctx.deletedPsetRecords?.get(id)?.has(target[0])
        && ctx.getBasePropertiesForEntity(id, name => name === target[0])
          .some(set => set.name === target[0] && !isLater(set) && set.properties.some(property => property.name === target[1]))) {
        ctx.setPropertyMutation(id, key, { operation: 'DELETE' }, target);
      } else ctx.deletePropertyMutation(id, key);
    },
  };
}

/** Of the sets that a caller read, those that `ctx` has in the file. */
export function shownSets(ctx: PropertyOverlayContext, sets: PropertySet[]): PropertySet[] {
  return ctx.later ? sets.filter(set => shows(ctx.later!, set)) : sets;
}

/** The rows of a set as its members show them: without those of a deletion that a later set does not have. */
export function withoutCoveredRows<R extends readonly [string, Readonly<PropertyMutation>]>(
  rows: R[], context: () => PropertyOverlayContext, entityId: number, name: string,
): R[] {
  if (!rows.some(([, row]) => row.operation === 'DELETE' && !row.renameRemoval && !removedMemberIds(row))) return rows;
  const ctx = context(), found = withLaterSets(ctx, entityId, name).later?.get(name);
  return found ? rows.filter(([prop, row]) => !isCovered(ctx, entityId, name, prop, row, found)) : rows;
}

/**
 * For a file writer: where the session edited a later set or wrote a set of its
 * name, the mask becomes a detachment of each set it covers, record by record,
 * and the edits are those of an ordinary set of the file. A later set without an
 * edit keeps its mask, and the writer leaves its record as it is. `copy` makes
 * the view to change, asked for only if there is a later set. `read` gives
 * the file's sets to a view that has no reader.
 */
export function settleLaterSets<V>(
  given: PropertyOverlayContext, read: ((entityId: number) => PropertySet[]) | undefined, copy: () => { view: V; ctx: PropertyOverlayContext },
): V | undefined {
  let target: { view: V; ctx: PropertyOverlayContext } | undefined;
  for (const mask of given.deletedPsets) {
    const at = mask.indexOf(':'), entityId = Number(mask.slice(0, at)), name = mask.slice(at + 1);
    if (!lastDeletion(given, entityId, name)) continue;
    const all = !given.hasPropertyBase() && read
      ? attached(given.detachedSets, entityId, 'property', read(entityId), () => given.listedInFile(entityId))
      : given.getBasePropertiesForEntity(entityId, set => set === name);
    const sets = all.filter(set => set.name === name && !isReadOnly('property', set));
    const later = laterOf(given, entityId, name, sets);
    if (!later) continue;
    const { ctx } = target ??= copy();
    const rows = [...ctx.propertyKeysByEntity.get(entityId) ?? []].filter(key => ctx.propertyTargets.get(key)?.[0] === name);
    const covered = rows.filter(key => {
      const target = ctx.propertyTargets.get(key);
      return target !== undefined && isCovered(ctx, entityId, name, target[1], ctx.propertyMutations.get(key)!, later);
    });
    if (rows.length === covered.length && !ctx.newPsets.get(entityId)?.has(name)) continue;
    const detached = ctx.detachedSets.get(entityId) ?? new Map<string, DetachedSet>();
    for (const set of sets) {
      const expressId = recordId(set);
      if (expressId === undefined || later.records.has(expressId)) continue;
      const row = { kind: 'property' as const, name, globalId: set.globalId, expressId };
      detached.set(`${detachKey(row)}#${expressId}`, row); // Two of them can share a GlobalId.
    }
    if (detached.size) ctx.detachedSets.set(entityId, detached);
    for (const key of covered) ctx.deletePropertyMutation(entityId, key);
    ctx.deletedPsets.delete(mask);
    const records = ctx.deletedPsetRecords, byName = records?.get(entityId), ids = byName?.get(name);
    if (records && byName && ids) {
      for (const id of later.records) ids.delete(id);
      if (ids.size === 0) byName.delete(name);
      if (byName.size === 0) records.delete(entityId);
    }
  }
  return target?.view;
}

/** Keep a recorded deletion of one member of a name that is masked, where the file cannot be read yet: a later set may have it. */
export function markLaterDeletion(ctx: PropertyOverlayContext, { entityId, psetName, propName }: Mutation): boolean {
  if (psetName === undefined || propName === undefined || ctx.hasPropertyBase()
    || !ctx.deletedPsets.has(`${entityId}:${psetName}`) || !hasLaterAttachment(ctx, entityId, psetName)) return false;
  ctx.setPropertyMutation(entityId, overlayRowKey(entityId, psetName, propName), { operation: 'DELETE', laterSet: true }, [psetName, propName]);
  return true;
}
