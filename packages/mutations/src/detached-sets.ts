/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { PARAMETER_VALUES_SET, refuseDerivedParameterValues } from './parameter-values-set.js';
import { generateMutationId, type Mutation, type SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];
export interface DetachedSet { kind: Kind; name: string; globalId: string; expressId?: number }
export type DetachedSets = Map<number, Map<string, DetachedSet>>;

/** What `deletePropertySet` deletes: without options every set of the name, or one source set. With
 * `besidePredefined` the name may also be that of a predefined set, which then stays (#14924). */
export type PropertySetDeletion = { globalId?: string; besidePredefined?: undefined } | { besidePredefined: true; globalId?: undefined };

export function deletesByName(options: PropertySetDeletion | undefined): boolean {
  if (options?.besidePredefined && options.globalId !== undefined) {
    throw new TypeError('A set deletion takes either a GlobalId or besidePredefined, not both.');
  }
  return options === undefined || options.besidePredefined === true;
}

export function detachKey({ kind, name, globalId }: DetachedSet): string {
  return JSON.stringify([kind, name, globalId]);
}

export function recordId(set: object): number | undefined {
  return 'expressId' in set && typeof set.expressId === 'number' && Number.isSafeInteger(set.expressId) && set.expressId > 0
    ? set.expressId : undefined;
}

/** Keep the source record available for rename routing without changing serialized set data. */
export function withSetRecordId<T extends object>(source: object, projected: T): T {
  const id = recordId(source);
  if (id !== undefined) Object.defineProperty(projected, 'expressId', { value: id });
  return projected;
}

/** A predefined or derived set stays visible even when a replay selected it (#13829) or
 * deleted its name (#14963) before the extractor could tell what it was. */
export function isReadOnly(kind: Kind, set: { name: string; globalId?: string; predefined?: boolean }): boolean {
  return set.predefined === true
    || (kind === 'property' && set.name === PARAMETER_VALUES_SET && set.globalId === PARAMETER_VALUES_SET);
}

/** `readOriginal` lists the sets as the file has them, for a selector without a record number. */
export function attached<T extends { name: string; globalId?: string; predefined?: boolean }>(
  masks: DetachedSets, id: number, kind: Kind, sets: T[], readOriginal: () => readonly { name: string; globalId?: string; predefined?: boolean }[],
): T[] {
  const rows = masks.get(id);
  if (!rows) return sets;
  const selectors = [...rows.values()].filter(row => row.kind === kind);
  if (!selectors.length) return sets;
  const sourceIds = new Set(selectors.flatMap(row => row.expressId === undefined ? [] : [row.expressId]));
  const unresolved = new Set(selectors.filter(row => row.expressId === undefined).map(detachKey));
  const sourceGuids = new Map<string, number | undefined>();
  const seen = new Set<string>();
  // The parser preserves the native record id even if both editable fields
  // change. Extractors without ids can only follow an unambiguous GlobalId.
  const resolved = new Set<string>();
  // What a record is now decides, also when the session changed its class (#14736).
  const readOnlyNow = new Map(sets.map(set => [recordId(set), isReadOnly(kind, set)]));
  readOnlyNow.delete(undefined);
  const needOriginal = unresolved.size || sets.some(set => recordId(set) === undefined);
  for (const set of needOriginal ? readOriginal() : []) {
    if (!set.globalId) continue;
    const nativeId = recordId(set);
    const match = !(readOnlyNow.get(nativeId) ?? isReadOnly(kind, set)) && ((nativeId !== undefined && sourceIds.has(nativeId))
      || unresolved.has(detachKey({ kind, name: set.name, globalId: set.globalId })));
    if (match && nativeId !== undefined) {
      sourceIds.add(nativeId);
      resolved.add(detachKey({ kind, name: set.name, globalId: set.globalId }));
    }
    if (seen.has(set.globalId)) sourceGuids.delete(set.globalId);
    else if (match) sourceGuids.set(set.globalId, nativeId);
    seen.add(set.globalId);
  }
  for (const key of resolved) unresolved.delete(key);
  return sets.filter(set => {
    if (isReadOnly(kind, set)) return true;
    const { name, globalId } = set;
    const nativeId = recordId(set);
    if (nativeId !== undefined && sourceIds.has(nativeId)) return false;
    const key = globalId && detachKey({ kind, name, globalId });
    if (key && (nativeId === undefined ? rows.has(key) : unresolved.has(key))) return false;
    if (nativeId !== undefined) {
      // A known, different record wins over a reused GlobalId. Table rows
      // without a record id still need the unique GlobalId fallback below.
      if (globalId && sourceGuids.get(globalId) !== undefined) return true;
    }
    return !globalId || !sourceGuids.has(globalId);
  });
}

/** Whether a selector names only read-only sets, which `attached` never hides:
 * it deletes nothing. Undefined if it names none of the sets. A selector with a
 * record number names that record only, whatever its GlobalId is now. */
export function selectsReadOnly(row: DetachedSet, sets: readonly { name: string; globalId?: string; predefined?: boolean }[]): boolean | undefined {
  const named = sets.filter(set => row.expressId !== undefined ? recordId(set) === row.expressId
    : set.name === row.name && set.globalId === row.globalId);
  return named.length ? named.every(set => isReadOnly(row.kind, set)) : undefined;
}

export function detachedIds(masks: DetachedSets, id: number, kind: Kind, name: string) {
  const rows = [...(masks.get(id)?.values() ?? [])].filter(row => row.kind === kind && row.name === name);
  const detachedRecords: [string, number][] = [];
  for (const row of rows) if (row.expressId !== undefined) detachedRecords.push([row.globalId, row.expressId]);
  return { detachedGlobalIds: rows.map(row => row.globalId), ...(detachedRecords.length ? { detachedRecords } : {}) };
}

/** Older snapshots omit both fields. A malformed one must fail before a
 * restore removes the live selectors. */
export function checkDetachedFields({ detachedGlobalIds, detachedRecords }: { detachedGlobalIds?: unknown; detachedRecords?: unknown }): void {
  if (detachedGlobalIds !== undefined && (!Array.isArray(detachedGlobalIds)
    || detachedGlobalIds.some(globalId => typeof globalId !== 'string' || !globalId.trim()))) {
    throw new TypeError('Invalid detached set GlobalIds.');
  }
  if (detachedRecords !== undefined && (!Array.isArray(detachedRecords) || detachedRecords.some(row => !Array.isArray(row)
    || row.length !== 2 || typeof row[0] !== 'string' || recordId({ expressId: row[1] }) === undefined))) {
    throw new TypeError('Invalid detached set records.');
  }
}

export function restoreDetached(masks: DetachedSets, snapshot: SetOverlaySnapshot): void {
  const { entityId, kind, setName: name, detachedGlobalIds = [] } = snapshot;
  checkDetachedFields(snapshot);
  const records = new Map(snapshot.detachedRecords);
  const rows = masks.get(entityId) ?? new Map<string, DetachedSet>();
  for (const [key, row] of rows) if (row.kind === kind && row.name === name) rows.delete(key);
  for (const globalId of detachedGlobalIds) {
    const expressId = records.get(globalId);
    const row = { kind, name, globalId, ...(expressId !== undefined && { expressId }) };
    rows.set(detachKey(row), row);
  }
  if (rows.size) masks.set(entityId, rows);
  else masks.delete(entityId);
}

// Keep the indexed journal intact for undo/redo, but do not replay or publish
// a selector that has since been undone. The cursor still indexes the journal.
export function liveJournal(rows: Mutation[], masks: DetachedSets): Mutation[] {
  // Work backwards to the operation that established each live mask. A
  // repeated call already saw the mask, whereas a fresh detach after undo
  // starts a new sequence. Earlier sequences must stay out of replay.
  const started = new Set<string>();
  const live: Mutation[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.type === 'DETACH_PROPERTY_SET' || row.type === 'DETACH_QUANTITY_SET') {
      const kind = row.type === 'DETACH_PROPERTY_SET' ? 'property' : 'quantity';
      const { entityId, psetName: name, setGlobalId: globalId } = row;
      if (name === undefined || globalId === undefined) continue;
      const key = detachKey({ kind, name, globalId });
      const selector = entityId + ':' + key;
      if (started.has(selector) || !masks.get(entityId)?.has(key)) continue;
      if (!row.setOverlay?.before.detachedGlobalIds?.includes(globalId)) started.add(selector);
    }
    live.push(row);
  }
  return live.reverse();
}

export interface DetachContext {
  newPsets: ReadonlyMap<number, ReadonlyMap<string, { globalId?: string }>>;
  newQsets: ReadonlyMap<number, ReadonlyMap<string, { globalId?: string }>>;
  refusePredefinedSet(id: number, name: string, action: string): void;
  sourceQuantitySets(id: number): { name: string; globalId?: string }[];
  sourcePropertySets(id: number): { name: string; globalId?: string; predefined?: boolean }[];
  modelId: string;
  detachedSets: DetachedSets;
  captureSetOverlay(kind: Kind, id: number, name: string): SetOverlaySnapshot;
  stampSetOverlay(mutation: Mutation, before: SetOverlaySnapshot): void;
  pushHistory(mutation: Mutation): void;
}

/** Keep name-based member edits intact for the remaining instances (#13829).
 * A replay can precede installation of the base extractor. */
export function detachSet(
  ctx: DetachContext, entityId: number, kind: Kind, name: string, globalId: string | undefined, replayId?: number, replay = false,
): Mutation {
  if (typeof globalId !== 'string' || !globalId.trim()) throw new TypeError('A set GlobalId must be non-empty.');
  const created = kind === 'property' ? ctx.newPsets : ctx.newQsets;
  if (created.get(entityId)?.get(name)?.globalId === globalId) {
    throw new TypeError('Only source sets can be detached by GlobalId.');
  }
  // Resolve the live pair now. It may exist only between two native edits.
  const source = kind === 'property' ? ctx.sourcePropertySets(entityId) : ctx.sourceQuantitySets(entityId);
  const matches = source.filter(set => set.name === name && set.globalId === globalId);
  if (kind === 'property') {
    // The derived set is named by its GlobalId, so refuse it even before the
    // extractor lists it; an ordinary namesake stays selectable. A replay keeps
    // the entry, which attached() never applies: a refusal would drop the whole journal.
    if (!replay) refuseDerivedParameterValues(name, 'detach', [{ name, globalId }]);
    // An unset predefined record may only be known to the name lookup.
    if (!matches.length || matches.some(set => 'predefined' in set && set.predefined)) ctx.refusePredefinedSet(entityId, name, 'detach');
  }
  // An unmatched selector would later detach whichever set takes this
  // GlobalId. Defer when the extractor exposes no property sets, as before
  // installation, or on replay. Quantity extractors omit complex-only sets.
  if (kind === 'property' && !matches.length && source.length && !replay) {
    throw new TypeError('No source set with properties has this name and GlobalId.');
  }
  const before = ctx.captureSetOverlay(kind, entityId, name);
  const rows = ctx.detachedSets.get(entityId) ?? new Map<string, DetachedSet>();
  const previous = rows.get(detachKey({ kind, name, globalId }));
  const selected = matches.length === 1 ? recordId(matches[0]) : undefined;
  const expressId = previous?.expressId ?? replayId ?? selected;
  if (selected !== undefined && expressId !== selected) {
    throw new Error('Detached selector now identifies a different source record.');
  }
  const row = { kind, name, globalId, ...(expressId !== undefined && { expressId }) };
  rows.set(detachKey(row), row);
  ctx.detachedSets.set(entityId, rows);
  const mutation: Mutation = {
    id: generateMutationId(), timestamp: Date.now(), modelId: ctx.modelId, entityId, psetName: name, setGlobalId: globalId,
    ...(expressId !== undefined && { setExpressId: expressId }),
    type: kind === 'property' ? 'DETACH_PROPERTY_SET' : 'DETACH_QUANTITY_SET',
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
