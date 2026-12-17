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
  masks: DetachedSets, id: number, kind: Kind, sets: T[],
): T[] {
  const rows = masks.get(id);
  return rows ? sets.filter(({ name, globalId, predefined }) => predefined || !globalId || !rows.has(detachKey({ kind, name, globalId }))) : sets;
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
  return rows.filter(row => {
    if (row.type !== 'DETACH_PROPERTY_SET' && row.type !== 'DETACH_QUANTITY_SET') return true;
    const kind = row.type === 'DETACH_PROPERTY_SET' ? 'property' : 'quantity';
    return row.psetName !== undefined && row.setGlobalId !== undefined && masks.get(row.entityId)?.has(
      detachKey({ kind, name: row.psetName, globalId: row.setGlobalId }));
  });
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
export function detachSet(ctx: DetachContext, entityId: number, kind: Kind, name: string, globalId: string): Mutation {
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
