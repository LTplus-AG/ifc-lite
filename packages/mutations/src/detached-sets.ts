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

export function attached<T extends { name: string; globalId?: string }>(
  masks: DetachedSets, id: number, kind: Kind, sets: T[],
): T[] {
  const rows = masks.get(id);
  return rows ? sets.filter(({ name, globalId }) => !globalId || !rows.has(detachKey({ kind, name, globalId }))) : sets;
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

interface DetachContext {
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
  const before = ctx.captureSetOverlay(kind, entityId, name);
  const row = { kind, name, globalId };
  const rows = ctx.detachedSets.get(entityId) ?? new Map<string, DetachedSet>();
  rows.set(detachKey(row), row);
  ctx.detachedSets.set(entityId, rows);
  const mutation: Mutation = {
    id: generateMutationId(), timestamp: Date.now(), modelId: ctx.modelId, entityId, psetName: name, setGlobalId: globalId,
    type: kind === 'property' ? 'DELETE_PROPERTY_SET' : 'DELETE_QUANTITY_SET',
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
