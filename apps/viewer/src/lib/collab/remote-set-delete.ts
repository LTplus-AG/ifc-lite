/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreApi } from 'zustand';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PropertyValueType, type QuantityType } from '@ifc-lite/data';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store/index.js';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { collabNotice } from './collab-notices.js';
import { describeEdit, droppedEditKey, droppedEditsNotice } from './dropped-edits-notice.js';
import type { ScalarValue } from './mutation-bridge.js';
import { roomMutationViewFor, roomStoreFor } from './room-model-target.js';
import { dropSetEdits, type SetGroup } from './sent-edits.js';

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
    catch { return; }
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

function isPreservedByReplacement(mutation: Mutation, setName: string, kept?: ReplacedSetValues): boolean {
  if (mutation.psetName !== setName) return false;
  const entry = mutation.propName === undefined ? undefined : kept?.get(mutation.propName);
  if (!entry || entry.value !== (mutation.newValue ?? null)) return false;
  if ((mutation.unit ?? undefined) !== entry.unit) return false;
  if (entry.quantityType !== undefined) {
    return mutation.quantityType === undefined || mutation.quantityType === entry.quantityType;
  }
  const type = mutation.dataType ?? (mutation.valueType === undefined || mutation.valueType === PropertyValueType.String
    ? undefined : PROPERTY_TYPE_NAMES[mutation.valueType]);
  const remoteType = entry.type ?? 'IfcLabel';
  return typeof remoteType === 'string' && (type === undefined || type.toUpperCase() === remoteType.toUpperCase());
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
      const priorCount = view.getMutationCount();
      // Mutate the view BEFORE marking unsent edits dropped: if deletePropertySet
      // throws (e.g. predefined namesake), unsent edits stay intact.
      if (group === 'property') view.deletePropertySet(entityId, setName);
      else view.deleteQuantitySet(entityId, setName);
      const dropped = dropSetEdits(view, entityId, group, setName, revertedMutationIds(api, modelId), priorCount);
      const lost = dropped.filter((mutation) => !isPreservedByReplacement(mutation, setName, kept));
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
