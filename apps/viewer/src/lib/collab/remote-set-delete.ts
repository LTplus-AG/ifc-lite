/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PropertyValueType, type QuantityType } from '@ifc-lite/data';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import { replayPropertyMutation, type MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store/index.js';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { collabNotice } from './collab-notices.js';
import { describeEdit, droppedEditKey, droppedEditsNotice } from './dropped-edits-notice.js';
import type { ScalarValue } from './mutation-bridge.js';
import { roomMutationViewFor, roomStoreFor } from './room-model-target.js';
import { createdMembers, isWholeSetDelete } from './sent-rename-chains.js';
import { dropSetEdits, wasDropped, type SetGroup } from './sent-edits.js';

interface Replacement { value: unknown; type?: string; quantityType?: QuantityType; unit?: string }
export type ReplacedSetValues = ReadonlyMap<string, Replacement>;

export interface RemoteSetDeleter {
  deleteSet(modelId: string, entityId: number, group: SetGroup, setName: string, kept?: ReplacedSetValues): void;
  stop(): void;
}

interface IterableMapLike {
  forEach?(fn: (value: unknown, key: string) => void): void;
}

export function replacedPsetValues(map: unknown): ReplacedSetValues | undefined {
  const m = map as IterableMapLike | undefined;
  if (!m?.forEach) return undefined;
  const values = new Map<string, Replacement>();
  m.forEach((v, k) => {
    const pv = v as { type?: string; value?: ScalarValue; unit?: string } | undefined;
    if (!pv) return;
    const value = pv.value ?? null;
    let dataType: string;
    try { dataType = validatePropertyDataType(value, pv.type ?? 'IfcLabel').dataType; }
    catch {
      // swallow-ok: an invalid remote declaration is refused by remote apply and cannot preserve an unsent edit.
      return;
    }
    const unit = typeof pv.unit === 'string' && pv.unit.length > 0 ? pv.unit : undefined;
    values.set(k, { value, type: dataType, unit });
  });
  return values;
}

export function replacedQsetValues(
  map: unknown,
  parse: (name: string, value: number) => { quantityType: QuantityType; unit?: string } | null,
): ReplacedSetValues {
  const values = new Map<string, Replacement>();
  (map as IterableMapLike | undefined)?.forEach?.((value, name) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const parsed = parse(name, value);
    if (parsed) values.set(name, { value, quantityType: parsed.quantityType, unit: parsed.unit });
  });
  return values;
}

interface EffectiveMember { unit?: string; dataType?: string; quantityType?: QuantityType }

function snapshotEffectiveMembers(
  view: MutablePropertyView, entityId: number, group: SetGroup, setName: string,
): ReadonlyMap<string, EffectiveMember> {
  const members = new Map<string, EffectiveMember>();
  if (group === 'property') {
    for (const set of view.getForEntity(entityId)) {
      if (set.name !== setName || ('predefined' in set && set.predefined)) continue;
      for (const prop of set.properties) {
        members.set(prop.name, { unit: prop.unit || undefined, dataType: prop.dataType || undefined });
      }
    }
  } else {
    for (const set of view.getQuantitiesForEntity(entityId)) {
      if (set.name !== setName) continue;
      for (const q of set.quantities) {
        members.set(q.name, { unit: q.unit || undefined, quantityType: q.type });
      }
    }
  }
  return members;
}

function isPreservedByReplacement(
  mutation: Mutation,
  setName: string,
  kept?: ReplacedSetValues,
  effectiveBefore?: ReadonlyMap<string, EffectiveMember>,
): boolean {
  if (mutation.psetName !== setName) return false;
  const entry = mutation.propName === undefined ? undefined : kept?.get(mutation.propName);
  if (!entry || entry.value !== (mutation.newValue ?? null)) return false;
  const effective = effectiveBefore?.get(mutation.propName!);
  const unit = effective !== undefined ? effective.unit : (mutation.unit ?? undefined);
  if (unit !== entry.unit) return false;
  if (entry.quantityType !== undefined) {
    const qType = effective?.quantityType ?? mutation.quantityType;
    return qType === undefined || qType === entry.quantityType;
  }
  const type = effective?.dataType ?? mutation.dataType ?? (mutation.valueType === undefined || mutation.valueType === PropertyValueType.String
    ? undefined : PROPERTY_TYPE_NAMES[mutation.valueType]);
  const remoteType = entry.type ?? 'IfcLabel';
  return typeof remoteType === 'string' && (type === undefined || type.toUpperCase() === remoteType.toUpperCase());
}

function reapplyPropertyEdit(view: MutablePropertyView, n: Mutation, baseMaskedBefore: boolean): void {
  if (!n.psetName) return;
  if (n.type === 'DELETE_PROPERTY' && n.propName !== undefined) {
    view.deleteProperty(n.entityId, n.psetName, n.propName, true);
  } else if ((n.type === 'CREATE_PROPERTY' || n.type === 'UPDATE_PROPERTY') && n.propName !== undefined && n.newValue !== undefined) {
    const unit = n.unitRemoved ? null : n.unit;
    view.setProperty(n.entityId, n.psetName, n.propName, n.newValue, n.valueType, unit, true, n.dataType);
  } else if (n.type === 'CREATE_PROPERTY_SET' && Array.isArray(n.newValue)) {
    const rows = (createdMembers(n) ?? []).filter(
      (item): item is typeof item & { value: Exclude<Mutation['newValue'], undefined> } => item.value !== undefined,
    );
    // Match `createPropertySetOverlay` / `dropReplacedProperties`: when no unmasked base set
    // exists (session-only set or base already masked before the rename), a whole-set create
    // replaces prior in-session members instead of leaving them beside the new ones.
    const hasUnmaskedBase = !baseMaskedBefore
      && view.getBasePropertiesForEntity(n.entityId).some((set) => set.name === n.psetName && !set.predefined);
    if (!hasUnmaskedBase) {
      const nextNames = new Set(rows.map((row) => row.name));
      for (const set of view.getForEntity(n.entityId)) {
        if (set.name !== n.psetName || set.predefined) continue;
        for (const prop of set.properties) {
          if (!nextNames.has(prop.name)) view.deleteProperty(n.entityId, n.psetName, prop.name, true);
        }
      }
    }
    for (const item of rows) {
      view.setProperty(n.entityId, n.psetName, item.name, item.value, item.type, item.unit, true, item.dataType);
    }
  }
}

/** Roll back dropped sibling rename halves live so the view matches rebuild before any rebuild runs. */
function rollbackDroppedSiblings(
  view: MutablePropertyView, history: readonly Mutation[], siblingDrops: readonly Mutation[], reverted: ReadonlySet<string>,
): void {
  if (siblingDrops.length === 0) return;
  const droppedIds = new Set(siblingDrops.map((m) => m.id));
  for (let i = siblingDrops.length - 1; i >= 0; i--) {
    const m = siblingDrops[i]!;
    if (!m.psetName || !m.type.includes('PROPERTY')) continue;
    const index = history.indexOf(m);
    const later = history.slice(index + 1).filter((n) => !reverted.has(n.id) && !droppedIds.has(n.id) && !wasDropped(view, n.id)
      && n.entityId === m.entityId && n.psetName === m.psetName && n.type.includes('PROPERTY'));
    if (m.propName !== undefined) {
      if (!later.some((n) => n.propName === undefined || n.propName === m.propName)) {
        replayPropertyMutation(view, m, 'undo', true);
      }
    } else if (later.length === 0 && m.setOverlay) {
      view.restoreSetOverlay(m.setOverlay.before);
    } else if (m.type === 'DELETE_PROPERTY_SET' && m.setOverlay && !later.some((n) => isWholeSetDelete(n))) {
      // Un-delete the source set and replay surviving later edits (e.g. a new member or set written after the rename).
      // Replay each surviving record through `replayRecord(..., 'redo')` so `restoreSetOverlay` cannot leave it marked undone.
      const baseMaskedBefore = m.setOverlay.before.masked;
      view.restoreSetOverlay(m.setOverlay.before);
      for (const n of later) view.replayRecord(n, 'redo', () => reapplyPropertyEdit(view, n, baseMaskedBefore));
    } else if (m.type === 'CREATE_PROPERTY_SET' && Array.isArray(m.newValue)) {
      for (const row of m.newValue) {
        const name = (row as { name?: unknown } | null)?.name;
        if (typeof name === 'string' && !later.some((n) => n.propName === undefined || n.propName === name)) {
          view.deleteProperty(m.entityId, m.psetName, name, true);
        }
      }
    }
  }
}

/**
 * Remove a property or quantity set that a peer deleted in the room (#15110).
 *
 * The whole set goes as the peer intended. Active unsent edits in that set are
 * marked dropped so a later rebuild cannot resurrect them, and named to the
 * user in the same notice format as edits lost to a removed element. Dropped
 * names stay pinned in `collabGeometryNotice` until the UI consumes the notice,
 * so a later handler in the same Yjs catch-up update (such as another element's
 * history-cleared notice or a rejected write) cannot silently overwrite them.
 */
export function createRemoteSetDeleter(api: StoreApi<ViewerState>): RemoteSetDeleter {
  const pendingEdits = new Map<string, string>();
  let otherNotices: string[] = [];
  let lastPublished: string | null = null;
  let writing = false;

  const formatPending = (): string => {
    const dropped = droppedEditsNotice([...pendingEdits.values()]);
    return otherNotices.length > 0 ? [dropped, ...otherNotices].join(' ') : dropped;
  };

  const publish = (bumpMutationVersion = false): void => {
    const notice = formatPending();
    lastPublished = notice;
    writing = true;
    try {
      api.setState((s) => ({
        collabGeometryNotice: notice,
        ...(bumpMutationVersion ? { mutationVersion: s.mutationVersion + 1 } : {}),
      }));
    } finally {
      writing = false;
    }
  };

  const reset = (): void => {
    pendingEdits.clear();
    otherNotices = [];
    lastPublished = null;
  };

  const unsubscribe = api.subscribe((now, prev) => {
    if (writing || now.collabGeometryNotice === prev.collabGeometryNotice || pendingEdits.size === 0) return;
    const next = now.collabGeometryNotice;
    if (next === null) {
      reset();
      return;
    }
    if (next === lastPublished) return;
    if (next !== collabNotice.elementHistoryCleared() && !otherNotices.includes(next)) {
      otherNotices.push(next);
    }
    publish();
  });

  return {
    deleteSet: (modelId, entityId, group, setName, kept) => {
      const state = api.getState();
      const view = roomMutationViewFor(state, modelId);
      if (!view) return;
      const store = roomStoreFor(state, modelId);
      const priorNotice = state.collabGeometryNotice;
      const priorHistory = view.getMutations();
      // Read-only snapshot of effective units/types before deletion so value-only
      // edits that inherited a file member's unit compare against their true unit.
      const effectiveBefore = kept ? snapshotEffectiveMembers(view, entityId, group, setName) : undefined;
      // Mutate the view BEFORE marking unsent edits dropped: if deletePropertySet
      // throws (e.g. predefined namesake), unsent edits stay intact.
      if (group === 'property') view.deletePropertySet(entityId, setName);
      else view.deleteQuantitySet(entityId, setName);
      const reverted = revertedMutationIds(api, modelId);
      const siblingDrops: Mutation[] = [];
      const dropped = dropSetEdits(view, entityId, group, setName, reverted, priorHistory, siblingDrops);
      rollbackDroppedSiblings(view, priorHistory, siblingDrops, reverted);
      const lost = dropped.filter((mutation) => !isPreservedByReplacement(mutation, setName, kept, effectiveBefore));
      const entries = store
        ? lost.map((mutation) => [droppedEditKey(modelId, mutation), describeEdit(mutation, view, store)] as const)
        : [];
      api.getState().invalidateHistoryForEntity(modelId, entityId);
      if (entries.length === 0) {
        api.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
        return;
      }
      if (pendingEdits.size === 0 && priorNotice
        && priorNotice !== collabNotice.elementHistoryCleared() && !otherNotices.includes(priorNotice)) {
        otherNotices.push(priorNotice);
      }
      for (const [key, label] of entries) pendingEdits.set(key, label);
      publish(true);
    },
    stop: () => {
      unsubscribe();
      reset();
    },
  };
}
