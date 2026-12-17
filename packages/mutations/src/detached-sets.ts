/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { generateMutationId, type Mutation, type SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];
export interface DetachedSet { kind: Kind; name: string; globalId: string }
export type DetachedSets = Map<number, Map<string, DetachedSet>>;

export function detachKey({ kind, name, globalId }: DetachedSet): string {
  return JSON.stringify([kind, name, globalId]);
}

export function attached<T extends { name: string; globalId?: string; predefined?: boolean }>(
  masks: DetachedSets, id: number, kind: Kind, sets: T[], readOriginal: () => T[],
): T[] {
  const rows = masks.get(id);
  if (!rows) return sets;
  const selected = new Set([...rows.values()].filter(row => row.kind === kind).map(row => row.globalId));
  let original: Set<string> | undefined;
  return sets.filter(({ name, globalId, predefined }) => {
    if (predefined || !globalId) return true;
    if (rows.has(detachKey({ kind, name, globalId }))) return false;
    // A live extractor can report a native rename after the detach. Like STEP,
    // require the original pair to match before hiding a different name.
    if (!selected.has(globalId)) return true;
    if (!original) {
      original = new Set<string>();
      const seen = new Set<string>();
      for (const set of readOriginal()) {
        if (!set.globalId) continue;
        // Duplicate GlobalIds cannot establish which record was renamed.
        if (seen.has(set.globalId)) original.delete(set.globalId);
        else if (!set.predefined && rows.has(detachKey({ kind, name: set.name, globalId: set.globalId }))) original.add(set.globalId);
        seen.add(set.globalId);
      }
    }
    return !original.has(globalId);
  });
}

export function detachedIds(masks: DetachedSets, id: number, kind: Kind, name: string): string[] {
  return [...(masks.get(id)?.values() ?? [])].filter(row => row.kind === kind && row.name === name).map(row => row.globalId);
}

export function restoreDetached(masks: DetachedSets, snapshot: SetOverlaySnapshot): void {
  const { entityId, kind, setName: name, detachedGlobalIds = [] } = snapshot;
  const rows = masks.get(entityId) ?? new Map<string, DetachedSet>();
  for (const [key, row] of rows) if (row.kind === kind && row.name === name) rows.delete(key);
  for (const globalId of detachedGlobalIds) {
    const row = { kind, name, globalId };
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
  refusePredefinedSet(id: number, name: string, action: string): void;
  sourcePropertySets(id: number): { name: string; globalId?: string; predefined?: boolean }[];
  modelId: string;
  detachedSets: DetachedSets;
  captureSetOverlay(kind: Kind, id: number, name: string): SetOverlaySnapshot;
  stampSetOverlay(mutation: Mutation, before: SetOverlaySnapshot): void;
  pushHistory(mutation: Mutation): void;
}

/** Keep name-based member edits intact for the remaining instances (#13829).
 * A replay can precede installation of the base extractor. */
export function detachSet(ctx: DetachContext, entityId: number, kind: Kind, name: string, globalId: string | undefined): Mutation {
  if (typeof globalId !== 'string' || !globalId.trim()) throw new TypeError('A set GlobalId must be non-empty.');
  if (kind === 'property') {
    // A repeated selector must still identify a masked ordinary namesake during replay.
    const matches = ctx.sourcePropertySets(entityId).filter(set => set.name === name && set.globalId === globalId);
    // An unset predefined record may only be known to the name lookup.
    if (!matches.length || matches.some(set => set.predefined)) ctx.refusePredefinedSet(entityId, name, 'detach');
  }
  const before = ctx.captureSetOverlay(kind, entityId, name);
  const row = { kind, name, globalId };
  const rows = ctx.detachedSets.get(entityId) ?? new Map<string, DetachedSet>();
  rows.set(detachKey(row), row);
  ctx.detachedSets.set(entityId, rows);
  const mutation: Mutation = {
    id: generateMutationId(), timestamp: Date.now(), modelId: ctx.modelId, entityId, psetName: name, setGlobalId: globalId,
    type: kind === 'property' ? 'DETACH_PROPERTY_SET' : 'DETACH_QUANTITY_SET',
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
