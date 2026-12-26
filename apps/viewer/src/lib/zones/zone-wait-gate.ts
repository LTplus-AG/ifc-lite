/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single pre-wait pin, wait loop, and synchronous post-await verification gate
 * shared by every async zone UI hook and agent operation (#14770).
 *
 * Pattern enforced for every caller:
 *   1. `const pin = captureZoneWaitPin(zoneSet, signal)` BEFORE the first `await`
 *      (including dynamic imports in agent tools).
 *   2. `const waited = await waitZoneReads(pin, signal)` — loops until no
 *      expected `storedSceneRead` remains and refuses any unexpected new read.
 *   3. `const settled = finalizeZoneExecution(pin, ensureZoneAssignmentsCurrent, waited, opts)`
 *      — runs SYNCHRONOUSLY right after the caller resumes (zero microtask gap),
 *      verifies readiness + pinned stores/zoneSet, flushes stale debounced
 *      assignments, and returns a fixed snapshot for the caller to consume.
 */

import {
  ModelShapesChangedError,
  ModelShapesUnreadableError,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { pendingStoredSceneIds, storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { zoneSetRevision } from '@/lib/zones/apportionment-cache';
import { zoneAssignmentSignature } from '@/lib/zones/assignment-signature';
import type { ZoneSet } from '@/lib/zones/types';
import { useViewerStore, type ViewerState } from '@/store';

interface PinnedModelStore {
  readonly store: unknown;
  readonly geometryResult: ViewerState['geometryResult'] | null;
  readonly idOffset: number;
}

export interface ZoneWaitPin {
  readonly zoneSet: ZoneSet | null;
  readonly hadSet: boolean;
  readonly revision: string | null;
  readonly name: string | null;
  readonly pendingIds: ReadonlySet<string>;
  readonly existingStores: ReadonlyMap<string, PinnedModelStore>;
  readonly legacyStore: unknown;
  readonly existingMutationViews: ReadonlyMap<string, unknown>;
  readonly capturedRead: Promise<unknown> | undefined;
}

export interface ZoneInputsSnapshot {
  readonly hadSet: boolean;
  readonly revision: string;
  readonly name: string;
  readonly assignmentSig: string;
  readonly models: ViewerState['models'];
  readonly placementRevision: number;
  readonly geometryContentVersion: number;
  readonly mutationVersion: number;
}

export interface SettledZoneExecution<TSet extends ZoneSet | null = ZoneSet> {
  readonly zoneSet: TSet;
  readonly assignments: ViewerState['zoneAssignments'];
  readonly models: ViewerState['models'];
  readonly snapshot: TSet extends ZoneSet ? ZoneInputsSnapshot : ZoneInputsSnapshot | null;
  readonly waited: boolean;
}

/**
 * Refuse whenever any reopened model's stored flat shapes are displaced (turned
 * or moved to a shared frame): its flat elements were omitted from
 * `zoneAssignments`, so proceeding would silently omit them from a zone volume
 * table, write-back, or GLB export.
 */
export function assertNoDisplacedStoredModels(state: ViewerState): void {
  for (const model of state.models.values()) {
    if (storedShapesDisplaced(state, model)) {
      throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
    }
  }
}

/** Snapshot of zone-set, assignment-content, and model inputs across an async OPFS readback or worker batch. */
export function captureZoneInputsSnapshot(zoneSet: ZoneSet): ZoneInputsSnapshot {
  const state = useViewerStore.getState();
  return {
    hadSet: state.zoneSets.some((s) => s.id === zoneSet.id),
    revision: zoneSetRevision(zoneSet),
    name: zoneSet.name,
    assignmentSig: zoneAssignmentSignature(state.zoneAssignments, zoneSet.id),
    models: state.models,
    placementRevision: state.modelPlacement.revision,
    geometryContentVersion: state.geometryContentVersion,
    mutationVersion: state.mutationVersion,
  };
}

function sameExcept(a: object, b: object, ignored: string): boolean {
  if (a === b) return true;
  const keys = Object.keys(a).filter((key) => key !== ignored);
  return keys.length === Object.keys(b).filter((key) => key !== ignored).length
    && keys.every((key) => Object.hasOwn(b, key) && Object.is(Reflect.get(a, key), Reflect.get(b, key)));
}

/** Colour-only recolours replace `geometryResult` and mesh wrappers while keeping every buffer (#10669, #10969). */
function sameZoneGeometry(
  a: ViewerState['geometryResult'] | null | undefined,
  b: ViewerState['geometryResult'] | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.meshes.length !== b.meshes.length || !sameExcept(a, b, 'meshes')) return false;
  return a.meshes.every((mesh, index) => sameExcept(mesh, b.meshes[index], 'color'));
}

function sameZoneModels(a: ViewerState['models'], b: ViewerState['models']): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, ma] of a) {
    const mb = b.get(id);
    if (!mb
      || ma.ifcDataStore !== mb.ifcDataStore
      || !sameZoneGeometry(ma.geometryResult, mb.geometryResult)
      || ma.idOffset !== mb.idOffset
      || ma.federationAlignmentStatus !== mb.federationAlignmentStatus
      || ma.sourceContentHash !== mb.sourceContentHash
      || ma.sourceFingerprint !== mb.sourceFingerprint) return false;
  }
  return true;
}

/** Refuse with `ModelShapesChangedError` if zone-set, assignment content, model inputs, or pending reads changed since `before`. */
export function assertZoneInputsCurrent(zoneSet: ZoneSet, before: ZoneInputsSnapshot, requireLiveSet = false): ZoneSet {
  const activeReads = pendingStoredSceneIds();
  if (activeReads.length > 0) {
    throw new ModelShapesChangedError({ id: activeReads[0], name: zoneSet.name });
  }
  const state = useViewerStore.getState();
  assertNoDisplacedStoredModels(state);
  const liveSet = state.zoneSets.find((s) => s.id === zoneSet.id);
  const setChanged = requireLiveSet || before.hadSet
    ? !liveSet || liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision
    : Boolean(liveSet && (liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision));
  if (
    setChanged
    || zoneAssignmentSignature(state.zoneAssignments, zoneSet.id) !== before.assignmentSig
    || !sameZoneModels(state.models, before.models)
    || state.modelPlacement.revision !== before.placementRevision
    || state.geometryContentVersion !== before.geometryContentVersion
    || state.mutationVersion !== before.mutationVersion
  ) {
    throw new ModelShapesChangedError({
      id: state.models.keys().next().value ?? before.models.keys().next().value ?? '',
      name: zoneSet.name,
    });
  }
  return liveSet ?? zoneSet;
}

/**
 * Pin the requested zone set (if any), every already-loaded non-pending model
 * store / mutationView, and any currently in-flight `storedSceneRead` promise.
 * Must be called synchronously BEFORE the first `await`.
 */
export function captureZoneWaitPin(zoneSet: ZoneSet | null, signal?: AbortSignal): ZoneWaitPin {
  const state = useViewerStore.getState();
  const pendingIds = new Set(pendingStoredSceneIds());
  const existingStores = new Map<string, PinnedModelStore>();
  for (const [id, model] of state.models) {
    if (pendingIds.has(id)) continue;
    existingStores.set(id, {
      store: model.ifcDataStore ?? null,
      geometryResult: model.geometryResult ?? null,
      idOffset: model.idOffset,
    });
  }
  const existingMutationViews = new Map<string, unknown>();
  for (const [id, view] of state.mutationViews) {
    if (!pendingIds.has(id)) existingMutationViews.set(id, view);
  }
  const capturedRead = storedSceneRead(signal);
  capturedRead?.catch(() => { /* swallow-ok: awaited in waitZoneReads */ });
  return {
    zoneSet,
    hadSet: zoneSet ? state.zoneSets.some((s) => s.id === zoneSet.id) : false,
    revision: zoneSet ? zoneSetRevision(zoneSet) : null,
    name: zoneSet?.name ?? null,
    pendingIds,
    existingStores,
    legacyStore: state.ifcDataStore ?? null,
    existingMutationViews,
    capturedRead,
  };
}

/**
 * Wait in a loop until all expected `storedSceneRead` publications finish.
 * Rejects immediately with `ModelShapesChangedError` if an unexpected new read
 * starts outside `pin.pendingIds`, or if a captured read withdraws.
 */
export async function waitZoneReads(pin: ZoneWaitPin, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  let waited = false;
  if (pin.capturedRead) {
    await pin.capturedRead;
    waited = true;
    signal?.throwIfAborted();
  }
  for (;;) {
    const activeIds = pendingStoredSceneIds();
    if (activeIds.length === 0) break;
    for (const id of activeIds) {
      if (!pin.pendingIds.has(id)) {
        throw new ModelShapesChangedError({ id, name: pin.name ?? id });
      }
    }
    const pending = storedSceneRead(signal);
    if (!pending) break;
    await pending;
    waited = true;
    signal?.throwIfAborted();
  }
  return waited;
}

function assertZoneWaitPinCurrent(pin: ZoneWaitPin, state: ViewerState, requireLiveSet: boolean): ZoneSet | null {
  const label = pin.name ?? state.models.keys().next().value ?? '';
  let resolvedSet: ZoneSet | null = pin.zoneSet;
  if (pin.zoneSet) {
    const liveSet = state.zoneSets.find((s) => s.id === pin.zoneSet!.id);
    const setChanged = requireLiveSet || pin.hadSet
      ? !liveSet || liveSet.name !== pin.name || zoneSetRevision(liveSet) !== pin.revision
      : Boolean(liveSet && (liveSet.name !== pin.name || zoneSetRevision(liveSet) !== pin.revision));
    if (setChanged) {
      throw new ModelShapesChangedError({ id: state.models.keys().next().value ?? '', name: pin.zoneSet.name });
    }
    resolvedSet = liveSet ?? pin.zoneSet;
  }
  for (const [id, pinned] of pin.existingStores) {
    const afterModel = state.models.get(id);
    if (!afterModel
      || (afterModel.ifcDataStore ?? null) !== pinned.store
      || !sameZoneGeometry(afterModel.geometryResult ?? null, pinned.geometryResult)
      || afterModel.idOffset !== pinned.idOffset) {
      throw new ModelShapesChangedError({ id, name: afterModel?.name ?? label });
    }
  }
  for (const [id, model] of state.models) {
    if (!pin.existingStores.has(id) && !pin.pendingIds.has(id)) {
      throw new ModelShapesChangedError({ id, name: model.name ?? label });
    }
  }
  if (pin.existingStores.size === 0 && state.models.size === 0
    && (pin.pendingIds.size === 0 || pin.legacyStore !== null)
    && (state.ifcDataStore ?? null) !== pin.legacyStore) {
    throw new ModelShapesChangedError({ id: 'legacy', name: label });
  }
  for (const [id, view] of pin.existingMutationViews) {
    if (state.mutationViews.get(id) !== view) {
      throw new ModelShapesChangedError({ id, name: state.models.get(id)?.name ?? label });
    }
  }
  for (const id of state.mutationViews.keys()) {
    if (!pin.existingMutationViews.has(id) && !pin.existingStores.has(id) && !pin.pendingIds.has(id)) {
      throw new ModelShapesChangedError({ id, name: state.models.get(id)?.name ?? label });
    }
  }
  return resolvedSet;
}

/**
 * Synchronous post-await verification + assignment flush + fixed snapshot.
 * Runs in the caller's resumed microtask with ZERO further `await` before the
 * caller consumes or snapshots the returned `{ zoneSet, assignments, models, snapshot }`.
 */
export function finalizeZoneExecution(
  pin: ZoneWaitPin,
  refreshAssignments?: (force: boolean) => void,
  waited = false,
  options: { requireLiveSet?: boolean; checkDisplaced?: boolean } = {},
): SettledZoneExecution<ZoneSet | null> {
  const activeIds = pendingStoredSceneIds();
  if (activeIds.length > 0) {
    throw new ModelShapesChangedError({ id: activeIds[0], name: pin.name ?? activeIds[0] });
  }
  const state = useViewerStore.getState();
  const liveSet = assertZoneWaitPinCurrent(pin, state, options.requireLiveSet ?? false);
  refreshAssignments?.(waited);
  const settledState = useViewerStore.getState();
  if (options.checkDisplaced) assertNoDisplacedStoredModels(settledState);
  return {
    zoneSet: liveSet,
    assignments: settledState.zoneAssignments,
    models: settledState.models,
    snapshot: liveSet ? captureZoneInputsSnapshot(liveSet) : null,
    waited,
  };
}
